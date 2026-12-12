import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {CloudClient} from '../desktop/cloud-client.mjs';
import {Store} from '../desktop/store.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

async function fixture(t, {messages = true, respond} = {}) {
  let client;
  const root = await temporaryDirectory(t, 'exomina-sync-status-', {
    dispose: () => client?.close(),
  });
  const store = new Store(path.join(root, 'store'));
  if (messages) {
    store.state.conversations = [{
      id: 'fixture-chat', title: 'Fixture chat', messages: [{
        id: 'fixture-message', role: 'user', content: 'Initial passage',
      }],
    }];
  }
  let busy = false, scans = 0;
  const requests = [];
  client = new CloudClient({
    dataDir: path.join(root, 'sync'), store, memory: {list: async () => []},
    archive: {syncIndex: () => []}, autoSync: false, isBusy: () => busy,
    fetchImpl: address => {
      requests.push(address);
      assert.ok(respond, 'Unexpected sync request');
      return respond(address);
    },
  });
  await client.init();
  client.config = {url: 'https://sync.invalid', deviceId: 'fixture', name: 'Fixture'};
  client.token = 'synthetic';
  client.lastFingerprint = client.fingerprint();

  const fingerprint = client.fingerprint.bind(client);
  t.mock.method(client, 'fingerprint', () => {
    scans++;
    return fingerprint();
  });
  return {client, store, requests, scans: () => scans, setBusy: value => { busy = value; }};
}

test('an active chat leaves the periodic sync poll waiting without scanning the library', async t => {
  const f = await fixture(t);
  const before = f.client.status();
  assert.equal(before.state, 'synced');
  const scans = f.scans();
  f.setBusy(true);
  f.store.state.conversations[0].messages[0].content = 'Edited while busy';

  const waiting = {...before, state: 'waiting', paused: true};
  assert.deepEqual(f.client.status(), waiting);
  assert.deepEqual(await f.client.sync(), waiting);
  assert.deepEqual(f.requests, []);
  assert.equal(f.scans() - scans, 0, 'A paused status and poll need no fingerprint');

  f.setBusy(false);
  assert.deepEqual(f.client.status(), {...before, state: 'waiting'});
  assert.equal(f.scans() - scans, 1, 'The first eligible status checks the edited library');
});

test('status skips fingerprints when waiting or error takes precedence', async t => {
  const f = await fixture(t);
  const {client} = f;
  const clean = client.status();
  const scans = f.scans();
  client.db.prepare('INSERT INTO pending (kind, id, body, local_id) VALUES (?, ?, ?, ?)')
    .run('chat', 'fixture-chat', '{}', 'fixture-chat');

  assert.deepEqual(client.status(), {...clean, state: 'waiting', pendingCount: 1});
  for (const [error, state] of [
    ['Could not reach the fixture', 'offline'],
    ['The fixture refused a record', 'error'],
  ]) {
    client.lastError = error;
    assert.deepEqual(client.status(), {...clean, state, error, pendingCount: 1});
  }

  const hold = Promise.withResolvers();
  const reconfiguring = client.changingConnection(() => hold.promise);
  try {
    assert.deepEqual(client.status(), {
      ...clean, state: 'waiting', error: client.lastError, pendingCount: 1,
    });
  } finally {
    hold.resolve();
    await reconfiguring;
  }

  f.setBusy(true);
  assert.deepEqual(client.status(), {
    ...clean, state: 'waiting', paused: true, error: client.lastError, pendingCount: 1,
  });
  client.token = '';
  assert.equal(client.status().state, 'disabled');
  assert.equal(f.scans() - scans, 0, 'None of these decisions needs a fingerprint');
});

test('status stays responsive while an admitted pull is held', async t => {
  const reply = Promise.withResolvers(), entered = Promise.withResolvers();
  const f = await fixture(t, {
    messages: false,
    respond: address => {
      entered.resolve(address);
      return reply.promise;
    },
  });
  const {client} = f;
  const clean = client.status();
  client.lastError = 'Could not reach the fixture';
  const run = client.sync();
  try {
    assert.match(await Promise.race([
      entered.promise,
      run.then(() => assert.fail('Sync returned before pull')),
    ]), /\/api\/sync\/changes\?after=0/);
    const scans = f.scans();
    f.setBusy(true);
    assert.deepEqual(client.status(), {
      ...clean, state: 'syncing', syncing: true, paused: true, error: client.lastError,
    });
    assert.equal(client.sync(), run, 'An additional poll shares the admitted pull');
    assert.equal(f.scans() - scans, 0, 'An ongoing sync needs no status fingerprint');
  } finally {
    f.setBusy(false);
    reply.resolve(Response.json({events: [], cursor: 0, hasMore: false}));
    const result = await run;
    assert.equal(result.state, 'synced');
    assert.equal(client.meta('lastFingerprint'), client.lastFingerprint);
  }
  assert.equal(f.requests.length, 1);
});
