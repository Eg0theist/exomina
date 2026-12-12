import assert from 'node:assert/strict';
import {mkdir, readFile, readdir} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import path from 'node:path';
import test from 'node:test';
import {CloudClient} from '../desktop/cloud-client.mjs';
import {verifyLibraryBackup} from '../desktop/library-backup.mjs';
import {handleDataIpc} from '../desktop/main-ipc-data.mjs';
import {Store} from '../desktop/store.mjs';
import {UpdateRestartGuard} from '../desktop/update-restart-guard.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

const message = 'A local edit made while Private Sync was in flight.';
const settle = promise => promise.catch(error => error);

async function fixture(t, journal = false) {
  let client, busy = false, saves = 0;
  const root = await temporaryDirectory(t, 'exomina-backup-ipc-', {
    dispose: () => client?.close(),
  });
  const dataDir = path.join(root, 'data');
  const folder = path.join(root, 'backups');
  await mkdir(folder);
  for (const relative of ['archive.sqlite', 'memory/notes.sqlite', 'chat-memory/tree.sqlite']) {
    const file = path.join(dataDir, relative);
    await mkdir(path.dirname(file), {recursive: true});
    new DatabaseSync(file).close();
  }
  const store = new Store(dataDir, {journal});
  await store.init();
  const gate = Promise.withResolvers();
  const f = {
    folder, store, started: gate.promise,
    get busy() { return busy; },
    get saves() { return saves; },
    beforeSave: async () => {},
    checkFolder: async () => {},
  };
  const save = store.save.bind(store);
  store.save = async () => {
    saves++;
    await f.beforeSave();
    return save();
  };
  const context = {
    app: {getVersion: () => 'fixture'},
    dataDir, store, active: new Set(),
    restartGuard: new UpdateRestartGuard({}),
    dialog: {showOpenDialog: async () => ({filePaths: [folder]})},
    workspaceTools: {excludePrivate: destination => f.checkFolder(destination)},
    chatMemory: {sync: async () => {}},
    chatUploads: {records: {}},
    sharedSkills: {state: {version: 1, skills: []}},
    isLibraryBackupActive: () => busy,
    setLibraryBackupActive(value) {
      busy = value;
      if (value) {
        gate.resolve();
      }
    },
  };
  f.backup = () => handleDataIpc('data.backup', {}, context);
  f.sync = async () => {
    const entered = Promise.withResolvers(), response = Promise.withResolvers();
    const requests = [];
    const origin = 'https://backup-fixture.invalid';
    client = new CloudClient({
      dataDir, store, autoSync: false, isBusy: () => busy,
      memory: {list: async () => []},
      archive: {syncIndex: () => []},
      fetchImpl: address => {
        requests.push(address);
        assert.equal(address, origin + '/api/sync/changes?after=0&limit=200');
        entered.resolve();
        return response.promise;
      },
    });
    await client.init();
    client.config = {url: origin};
    client.token = 'fixture';
    context.cloudClient = client;
    const run = settle(client.sync());
    await Promise.race([
      entered.promise,
      run.then(value => assert.fail(value ?? 'Sync left before requesting changes.')),
    ]);
    return {client, response, run, requests};
  };
  return f;
}

function edit(store) {
  store.create('codex').messages.push({role: 'user', content: message});
}

async function checkBackup(backup) {
  assert.ok(!(backup instanceof Error), backup?.message);
  assert.equal(backup.counts.messages, 1);
  const state = JSON.parse(await readFile(path.join(backup.path, 'state.json'), 'utf8'));
  assert.equal(state.conversations[0].messages[0].content, message);
  const verified = await verifyLibraryBackup(backup.path);
  assert.deepEqual(verified.checks, ['file-checksums', 'database-quick-check']);
  assert.ok(verified.verifiedFiles >= 7);
}

for (const journal of [false, true]) {
  const mode = journal ? 'journal' : 'snapshot';
  for (const offline of [false, true]) {
    const reason = offline ? 'network failure' : 'backup pause';
    test(`${mode} backup waits for Private Sync through a ${reason}`, {
      timeout: 15_000,
    }, async t => {
      const f = await fixture(t, journal);
      const sync = await f.sync();
      edit(f.store);
      const saving = settle(f.backup());
      let during;
      try {
        await Promise.race([
          f.started,
          saving.then(result => assert.fail(result ?? 'Backup left before acquiring its gate.')),
        ]);
        during = {busy: f.busy, saves: f.saves, files: await readdir(f.folder)};
      } finally {
        if (offline) {
          sync.response.reject(new Error('Fixture connection dropped.'));
        } else {
          sync.response.resolve(Response.json({events: [], cursor: 0, hasMore: false}));
        }
      }
      const [syncError, backup] = await Promise.all([sync.run, saving]);
      const status = sync.client.status();
      const files = await readdir(f.folder);
      t.diagnostic(JSON.stringify({
        during, syncError: syncError.message, backupError: backup.message ?? '',
        saves: f.saves, folders: files.length, requests: sync.requests.length,
      }));
      assert.deepEqual(during, {busy: true, saves: 0, files: []});
      assert.equal(sync.requests.length, 1);
      assert.equal(f.busy, false);
      if (offline) {
        assert.match(syncError.message, /Could not reach/);
        assert.equal(status.error, syncError.message);
      } else {
        assert.equal(syncError.paused, true);
        assert.equal(status.error, '');
      }
      await checkBackup(backup);
      assert.deepEqual(files, [path.basename(backup.path)]);
      assert.equal(f.saves, 1);
    });
  }
}

test('overlapping backup folder choices cannot acquire or release another backup gate', {
  timeout: 15_000,
}, async t => {
  const f = await fixture(t, true);
  edit(f.store);
  const destinations = Array.from({length: 2}, () => ({
    entered: Promise.withResolvers(), release: Promise.withResolvers(),
  }));
  const firstSave = Promise.withResolvers(), releaseSave = Promise.withResolvers();
  let choices = 0;
  f.checkFolder = async () => {
    const choice = destinations[choices++];
    choice.entered.resolve();
    await choice.release.promise;
  };
  f.beforeSave = async () => {
    if (f.saves === 1) {
      firstSave.resolve();
      await releaseSave.promise;
    }
  };

  const accepted = settle(f.backup());
  let contender, duplicate, during, backup;
  try {
    await Promise.race([
      destinations[0].entered.promise,
      accepted.then(result => assert.fail(result ?? 'First backup skipped the folder check.')),
    ]);
    contender = settle(f.backup());
    await Promise.race([
      destinations[1].entered.promise,
      contender.then(result => assert.fail(result ?? 'Second backup skipped the folder check.')),
    ]);
    destinations[0].release.resolve();
    await firstSave.promise;
    destinations[1].release.resolve();
    duplicate = await contender;
    during = {busy: f.busy, saves: f.saves, files: (await readdir(f.folder)).length};
  } finally {
    for (const choice of destinations) {
      choice.release.resolve();
    }
    releaseSave.resolve();
    [backup] = await Promise.all([accepted, contender]);
  }
  t.diagnostic(JSON.stringify({
    during, contenderError: duplicate.message ?? '',
    completedFolders: (await readdir(f.folder)).length,
  }));
  assert.match(duplicate.message ?? '', /A library backup is being saved/);
  assert.deepEqual(during, {busy: true, saves: 1, files: 0});
  assert.equal(f.busy, false);
  await checkBackup(backup);
  assert.deepEqual(await readdir(f.folder), [path.basename(backup.path)]);
});

test('a failed local save remains visible and permits another backup', async t => {
  const f = await fixture(t);
  edit(f.store);
  const failure = new Error('Fixture local save failed.');
  f.beforeSave = async () => { throw failure; };
  await assert.rejects(f.backup(), error => error === failure);
  assert.equal(f.busy, false);
  assert.deepEqual(await readdir(f.folder), []);

  f.beforeSave = async () => {};
  const backup = await f.backup();
  await checkBackup(backup);
  assert.deepEqual(await readdir(f.folder), [path.basename(backup.path)]);
});
