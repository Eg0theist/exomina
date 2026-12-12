import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import {SyncError, SyncStore} from '../cloud/sync-store.mjs';
import {AssetStore, validateImageAsset} from '../desktop/assets.mjs';
import {CloudClient} from '../desktop/cloud-client.mjs';
import {Store} from '../desktop/store.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

async function fixture(t) {
  const origin = 'https://sync.invalid';
  const servers = new Map(), requests = [];
  let client, assets, store, hold;
  const root = await temporaryDirectory(t, 'exomina-sync-incoming-', {
    async dispose() {
      await client?.close();
      await assets?.close();
      for (const server of servers.values()) {
        server.close();
      }
    },
  });
  const dataDir = path.join(root, 'device');
  async function addServer(url) {
    const server = new SyncStore({dataDir: path.join(root, 'server-' + servers.size)});
    await server.init();
    servers.set(url, server);
    return server;
  }
  const server = await addServer(origin);
  assets = new AssetStore(dataDir);
  await assets.init();

  async function fetchImpl(address, {body, method, signal}) {
    const {origin, pathname, searchParams: params} = new URL(address);
    const server = servers.get(origin);
    assert.ok(server, 'Only synthetic sync origins are allowed');
    const command = body ? JSON.parse(body) : null;
    requests.push({origin, pathname, method, command, signal});
    if (pathname === '/api/pair') {
      return Response.json({deviceId: 'fixture-desktop', token: 'exd_' + 'a'.repeat(43)});
    }
    if (hold?.matches(pathname, params, command)) {
      const current = hold;
      hold = null;
      current.entered.resolve();
      await current.release.promise;
    }
    if (pathname === '/api/sync/changes') {
      return Response.json(server.changes(Number(params.get('after'))));
    }
    if (pathname === '/api/sync/get') {
      return Response.json(server.get(params.get('kind'), params.get('id')));
    }
    assert.equal(pathname, '/api/sync/apply');
    try {
      return Response.json(server.apply({...command, deviceId: 'fixture-desktop'}));
    } catch (error) {
      if (error instanceof SyncError) {
        return Response.json({current: error.current}, {status: error.code});
      }
      throw error;
    }
  }

  async function reopen() {
    await client?.close();
    store = new Store(dataDir, {journal: true});
    await store.init();
    client = new CloudClient({
      dataDir, store, assets, fetchImpl, autoSync: false,
      encryption: {
        isEncryptionAvailable: () => true,
        encryptString: value => Buffer.from(value),
        decryptString: value => value.toString(),
      },
      memory: {list: async () => []},
      archive: {syncIndex: () => []},
    });
    await client.init();
  }

  function pair(url = origin) {
    return client.configure({url, pairingCode: 'fixture-code'});
  }

  async function whileTransferring(matches, edit) {
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    hold = {matches, entered, release};
    const completed = client.sync().then(() => null, error => error);
    try {
      await Promise.race([
        entered.promise,
        completed.then(error => assert.fail(error ?? 'Sync completed before the hold.')),
      ]);
      await edit(store);
    } finally {
      hold = null;
      release.resolve();
      await completed;
    }
    return completed;
  }

  await reopen();
  await pair();
  const chat = store.create('codex');
  chat.title = 'Original title';
  chat.messages.push({role: 'user', content: 'Common starting text'});
  await store.save();
  await client.sync();

  return {
    get store() { return store; },
    get client() { return client; },
    id: chat.id, server, assets, origin, requests, reopen, pair, addServer, whileTransferring,
    peer(type, entity, expectedRevision = 0) {
      return server.apply({type, entity, expectedRevision, deviceId: 'fixture-peer',
        operationId: randomUUID()});
    },
  };
}

async function checkLateEdit(f, t, error, lateTitle, lateText, expectedPending) {
  const status = f.client.status();
  const revision = f.client.record('chat', f.id).revision;
  const cursor = f.client.meta('cursor');
  await f.reopen();

  const chats = f.store.state.conversations;
  const original = chats.find(chat => chat.id === f.id);
  t.diagnostic(JSON.stringify({
    title: original?.title ?? null, texts: chats.map(chat => chat.messages[0].content),
    revision, cursor, pending: status.pendingCount,
  }));
  assert.ok(chats.some(chat => chat.messages[0].content === lateText),
    'The acknowledged local edit must survive restart.');
  assert.equal(original?.title, lateTitle);
  assert.equal(original?.messages[0].content, lateText);
  assert.equal(error?.paused, true);
  assert.equal(status.error, '');
  assert.equal(revision, 1);
  assert.equal(cursor, '1');
  assert.equal(status.pendingCount, expectedPending);
  assert.equal(f.client.status().pendingCount, expectedPending);
  await f.client.sync();
}

async function checkCopies(f, expectedTexts) {
  const copies = f.store.state.conversations.filter(chat => chat.id !== f.id);
  assert.deepEqual(copies.map(copy => copy.messages[0].content).sort(), expectedTexts.sort());
  for (const copy of copies) {
    const peer = f.server.get('chat', copy.id);
    assert.equal(peer.deleted, false);
    assert.equal(peer.revision, 1);
    assert.equal(peer.payload.messages[0].content, copy.messages[0].content);
    assert.match(copy.title, /recovered copy/);
  }
  assert.equal(f.client.status().pendingCount, 0);
  const sequence = f.server.maxSeq();
  await f.reopen();
  assert.deepEqual(
    f.store.state.conversations.filter(chat => chat.id !== f.id).map(chat => chat.id),
    copies.map(chat => chat.id),
  );
  await f.client.sync();
  assert.equal(f.server.maxSeq(), sequence, 'A settled sync creates no further revisions.');
  assert.equal(f.client.status().state, 'synced');
}

test('a chat edit saved while fetching its remote image remains recoverable',
  {timeout: 12000}, async t => {
    const f = await fixture(t);
    const {payload} = f.server.get('chat', f.id);
    const part = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0';
    const dataBase64 = part + 'lEQVR42mP8/x8AAwMCAO+/lscAAAAASUVORK5CYII=';
    const image = validateImageAsset(dataBase64).metadata;
    // GET returns the current chat while the pull is still on an older chat event.
    f.peer('put', {kind: 'chat', id: f.id, payload: {...payload, title: 'Peer edit'}}, 1);
    f.peer('put', {kind: 'asset', id: image.id, payload: {...image, dataBase64}});
    const messages = [{...payload.messages[0], attachments: [
      {...image, kind: 'image', name: 'fixture.png'},
    ]}];
    f.peer('put', {
      kind: 'chat', id: f.id, payload: {...payload, title: 'Peer image', messages},
    }, 2);

    const lateTitle = 'Rename during image download', lateText = 'Edit during image download';
    const error = await f.whileTransferring(
      (route, params) => route === '/api/sync/get' && params.get('id') === image.id,
      async store => {
        const chat = store.conversation(f.id);
        chat.title = lateTitle;
        chat.messages[0].content = lateText;
        await store.save();
      },
    );
    await checkLateEdit(f, t, error, lateTitle, lateText, 0);
    assert.equal(f.store.conversation(f.id).title, 'Peer image');
    assert.equal(f.store.conversation(f.id).messages[0].attachments[0].id, image.id);
    assert.equal((await f.assets.get(image.id)).dataBase64, dataBase64);
    await checkCopies(f, [lateText]);
  });

for (const type of ['put', 'delete']) {
  test(`a later edit survives a peer ${type} while the first recovered copy is sent`,
    {timeout: 12000}, async t => {
      const f = await fixture(t);
      const {payload} = f.server.get('chat', f.id);
      const change = type === 'put' ? {payload: {...payload, title: 'Peer version'}} : {};
      f.peer(type, {kind: 'chat', id: f.id, ...change}, 1);

      const first = 'First offline draft';
      f.store.conversation(f.id).messages[0].content = first;
      await f.store.save();

      const lateTitle = 'Rename during recovery upload', lateText = 'A later offline draft';
      const error = await f.whileTransferring(
        (route, params, command) => route === '/api/sync/apply' && command.entity.id !== f.id,
        async store => {
          const chat = store.conversation(f.id);
          chat.title = lateTitle;
          chat.messages[0].content = lateText;
          await store.save();
        },
      );
      await checkLateEdit(f, t, error, lateTitle, lateText, 1);
      const original = f.store.state.conversations.find(chat => chat.id === f.id);
      assert.equal(original?.title, type === 'put' ? 'Peer version' : undefined);
      assert.equal(f.server.get('chat', f.id).deleted, type === 'delete');
      assert.equal(f.server.get('chat', f.id).revision, 2);
      await checkCopies(f, [first, lateText]);
    });
}

function holdStage() {
  const arrived = Promise.withResolvers(), release = Promise.withResolvers();
  return {arrived: arrived.promise, release: release.resolve, wait() {
    arrived.resolve();
    return release.promise;
  }};
}

async function editForSync(f, {conflict = false} = {}) {
  const text = 'An offline edit that must stay on the device';
  const chat = f.store.conversation(f.id);
  if (conflict) {
    const {payload} = f.server.get('chat', f.id);
    f.peer('put', {kind: 'chat', id: f.id, payload: {...payload, title: 'Peer edit'}}, 1);
  }
  chat.messages[0].content = text;
  await f.store.save();
  return text;
}

function outbox(f) {
  return f.client.db.prepare('SELECT body FROM pending').all().map(row => JSON.parse(row.body));
}

function syncPaths(f, start) {
  return f.requests.slice(start).map(({method, pathname}) => method + ' ' + pathname);
}

async function holdSync(f, gate, change) {
  const sync = f.client.sync().then(() => null, error => error);
  try {
    await Promise.race([
      gate.arrived,
      sync.then(error => assert.fail(error ?? 'Sync did not reach the held stage')),
    ]);
    change();
  } finally {
    gate.release();
    await sync;
  }
  return sync;
}

test('disconnect stops sync held in local collection before the first request',
  {timeout: 12_000}, async t => {
    const f = await fixture(t);
    const text = await editForSync(f);
    const gate = holdStage();
    const start = f.requests.length;
    t.mock.method(f.client.memory, 'list', async () => {
      await gate.wait();
      return [];
    });

    let disconnected;
    const failure = await holdSync(f, gate, () => { disconnected = f.client.disconnect(); });
    assert.equal((await disconnected).state, 'disabled');
    assert.deepEqual(syncPaths(f, start), []);
    assert.equal(failure?.paused, true);
    assert.equal(f.server.get('chat', f.id).revision, 1);
    assert.deepEqual(outbox(f), []);

    await f.reopen();
    assert.equal(f.client.status().state, 'disabled');
    assert.equal(f.store.conversation(f.id).messages[0].content, text);
    await f.pair();
    await f.client.sync();
    assert.equal(f.server.get('chat', f.id).payload.messages[0].content, text);
    assert.equal(f.server.get('chat', f.id).revision, 2);
  });

test('disconnect leaves an uncertain conflicting write for same-origin replay',
  {timeout: 12_000}, async t => {
    const f = await fixture(t);
    const text = await editForSync(f, {conflict: true});
    const start = f.requests.length;
    let disconnected;
    const failure = await f.whileTransferring(
      (route, params, command) => route === '/api/sync/apply' && command.entity.id === f.id,
      () => { disconnected = f.client.disconnect(); },
    );
    assert.equal((await disconnected).state, 'disabled');
    const sent = f.requests[start];
    assert.equal(sent.signal.aborted, true);
    assert.deepEqual(syncPaths(f, start), ['POST /api/sync/apply']);
    assert.equal(failure?.paused, true);
    assert.deepEqual(outbox(f), [sent.command]);

    await f.reopen();
    assert.equal(f.store.conversation(f.id).messages[0].content, text);
    assert.deepEqual(outbox(f), [sent.command]);
    await f.pair();
    const replay = f.requests.length;
    await f.client.sync();
    assert.deepEqual(f.requests[replay].command, sent.command);
    assert.equal(f.client.status().state, 'synced');
    await checkCopies(f, [text]);
  });

test('disconnect stops a recovery upload whose local copy is still saving',
  {timeout: 12_000}, async t => {
    const f = await fixture(t);
    const text = await editForSync(f, {conflict: true});
    const gate = holdStage();
    const save = f.store.save.bind(f.store);
    t.mock.method(f.store, 'save', async () => {
      await gate.wait();
      return save();
    });
    let disconnected, start;
    const pending = f.requests.length;
    const failure = await holdSync(f, gate, () => {
      start = f.requests.length;
      disconnected = f.client.disconnect();
    });
    assert.equal((await disconnected).state, 'disabled');
    assert.deepEqual(syncPaths(f, start), []);
    assert.equal(failure?.paused, true);
    const sent = f.requests[pending].command;
    assert.deepEqual(outbox(f), [sent]);

    await f.reopen();
    const copy = f.store.state.conversations.find(chat => chat.id !== f.id);
    assert.equal(copy?.messages[0].content, text);
    assert.deepEqual(outbox(f), [sent]);
    await f.pair();
    await f.client.sync();
    assert.equal(f.store.state.conversations.filter(chat => chat.id !== f.id)[0].id, copy.id);
    await checkCopies(f, [text]);
  });

test('disconnect preserves an acknowledgement received for an already issued write',
  {timeout: 12_000}, async t => {
    const f = await fixture(t);
    const text = await editForSync(f);
    const start = f.requests.length;
    let disconnected;
    const failure = await f.whileTransferring(
      (route, params, command) => route === '/api/sync/apply' && command.entity.id === f.id,
      () => { disconnected = f.client.disconnect(); },
    );
    assert.equal((await disconnected).state, 'disabled');
    assert.deepEqual(syncPaths(f, start), ['POST /api/sync/apply']);
    assert.equal(failure?.paused, true);
    assert.deepEqual(outbox(f), []);
    assert.equal(f.client.record('chat', f.id).revision, 2);

    await f.reopen();
    assert.equal(f.store.conversation(f.id).messages[0].content, text);
    await f.pair();
    const replay = f.requests.length;
    await f.client.sync();
    assert.deepEqual(syncPaths(f, replay), ['GET /api/sync/changes']);
    assert.equal(f.server.get('chat', f.id).revision, 2);
  });

test('pairing to another origin retires previous dispatch and does not replay its outbox',
  {timeout: 12_000}, async t => {
    const f = await fixture(t);
    const replacementOrigin = 'https://replacement.invalid';
    const replacement = await f.addServer(replacementOrigin);
    const text = await editForSync(f, {conflict: true});
    const start = f.requests.length;
    let paired;
    const failure = await f.whileTransferring(
      (route, params, command) => route === '/api/sync/apply' && command.entity.id === f.id,
      () => { paired = f.pair(replacementOrigin); },
    );
    assert.equal((await paired).url, replacementOrigin);
    assert.deepEqual(syncPaths(f, start), ['POST /api/sync/apply', 'POST /api/pair']);
    assert.deepEqual(f.requests.slice(start).map(request => request.origin),
      [f.origin, replacementOrigin]);
    assert.equal(failure?.paused, true);
    const sent = f.requests[start].command;
    assert.deepEqual(outbox(f), []);
    assert.equal(f.server.maxSeq(), 2);

    await f.reopen();
    assert.equal(f.client.status().url, replacementOrigin);
    assert.equal(f.store.conversation(f.id).messages[0].content, text);
    const first = f.requests.length;
    await f.client.sync();
    const put = f.requests[first].command;
    assert.notEqual(put.operationId, sent.operationId);
    assert.equal(put.expectedRevision, 0);
    assert.equal(f.requests[first].origin, replacementOrigin);
    assert.equal(replacement.get('chat', f.id).payload.messages[0].content, text);
  });
