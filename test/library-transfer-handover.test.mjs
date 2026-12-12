import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import path from 'node:path';
import test from 'node:test';
import {verifyLibraryBackup} from '../desktop/library-backup.mjs';
import {handleDataIpc} from '../desktop/main-ipc-data.mjs';
import {Store} from '../desktop/store.mjs';
import {UPDATE_HANDOVER, UpdateRestartGuard} from '../desktop/update-restart-guard.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

const message = 'A saved turn in the transfer fixture.';
const previousExport = '{"previous":true}\n';
const interruption = Error('The transfer fixture could not read its source.');

function hold() {
  const started = Promise.withResolvers();
  const finished = Promise.withResolvers();
  return {
    entered: started.promise,
    resolve: finished.resolve,
    async wait() {
      started.resolve();
      return finished.promise;
    },
  };
}

const observe = promise => promise.then(value => ({value}), error => ({error}));

function reaches(gate, result) {
  return Promise.race([
    gate.entered,
    result.then(outcome => assert.fail(outcome.error ?? 'The transfer left before the hold.')),
  ]);
}

async function fixture(t, journal, method) {
  const root = await temporaryDirectory(t, 'exomina-transfer-handover-');
  const dataDir = path.join(root, 'profile');
  const destination = path.join(root, 'destination');
  const exportPath = path.join(destination, 'library.json');
  await mkdir(destination);
  for (const relative of ['archive.sqlite', 'memory/notes.sqlite', 'chat-memory/tree.sqlite']) {
    const file = path.join(dataDir, relative);
    await mkdir(path.dirname(file), {recursive: true});
    new DatabaseSync(file).close();
  }
  const store = new Store(dataDir, {journal});
  await store.init();
  store.create('codex').messages.push({id: 'request', role: 'user', content: message});
  await store.save();

  const exporting = method === 'data.export';
  if (exporting) {
    await writeFile(exportPath, previousExport);
  }
  const unchangedFiles = exporting ? ['library.json'] : [];
  const handshake = hold();
  let launches = 0, finishes = 0, saves = 0, syncs = 0, reads = 0, busy = false;
  let restartRequested = false, restarted, publishedAtLaunch;
  const guard = new UpdateRestartGuard({
    async launch() {
      launches++;
      const files = readdirSync(destination);
      publishedAtLaunch = files.length === 1 && (exporting
        ? readFileSync(exportPath, 'utf8') !== previousExport
        : files[0].startsWith('Exomina-backup-'));
      await handshake.wait();
    },
    finish() { finishes++; },
    settled() {
      if (restartRequested && guard.idle) {
        restartRequested = false;
        restarted = guard.run();
      }
    },
  });
  const choice = {canceled: false, filePath: exportPath, filePaths: [destination]};
  const control = {
    picker: async () => choice,
    beforeSource: async () => {},
  };
  const save = store.save.bind(store);
  store.save = async () => {
    saves++;
    await control.beforeSource();
    return save();
  };
  const ctx = {
    app: {getVersion: () => 'fixture'},
    dataDir, store, active: new Set(), restartGuard: guard,
    dialog: {
      showSaveDialog: () => control.picker(),
      showOpenDialog: () => control.picker(),
    },
    chatMemory: {async sync() { syncs++; }},
    chatUploads: {records: {}},
    sharedSkills: {state: {version: 1, skills: []}},
    workspaceTools: {excludePrivate: async () => {}},
    memory: {
      async exportSnapshot() {
        reads++;
        await control.beforeSource();
        return {rows: [], close() {}};
      },
    },
    archive: {exportSnapshot: () => ({rows: [], close() {}})},
    isLibraryBackupActive: () => busy,
    setLibraryBackupActive(value) { busy = value; },
  };
  const controlState = () => ({syncs, saves, reads, busy});
  async function checkUnchanged() {
    assert.deepEqual(await readdir(destination), unchangedFiles);
    if (exporting) {
      assert.equal(await readFile(exportPath, 'utf8'), previousExport);
    }
  }
  async function checkPublication(result) {
    assert.deepEqual(await readdir(destination), [path.basename(result.path)]);
    const statePath = exporting ? result.path : path.join(result.path, 'state.json');
    const data = JSON.parse(await readFile(statePath, 'utf8'));
    const chats = exporting ? data.chats : data.conversations;
    assert.equal(chats[0].messages[0].content, message);
    if (!exporting) {
      const verified = await verifyLibraryBackup(result.path);
      assert.deepEqual(verified.checks, ['file-checksums', 'database-quick-check']);
    }
  }
  return {
    guard, control, controlState, handshake, choice, checkUnchanged, checkPublication,
    launchCount: () => launches,
    publishedAtLaunch: () => publishedAtLaunch,
    finishCount: () => finishes,
    transfer: () => handleDataIpc(method, {}, ctx),
    requestRestart() {
      restartRequested = true;
      return observe(guard.run());
    },
    waitForRestart: () => restarted,
  };
}

for (const journal of [false, true]) {
  const mode = journal ? 'journal' : 'snapshot';
  for (const kind of ['backup', 'export']) {
    const method = 'data.' + kind;
    test(`${mode} ${kind} holds the restart through publication`, {timeout: 15_000}, async t => {
      const f = await fixture(t, journal, method);
      const source = hold();
      f.control.beforeSource = () => source.wait();
      const transfer = observe(f.transfer());
      let during, outcome, denied;
      try {
        await reaches(source, transfer);
        const restart = f.requestRestart();
        during = {launches: f.launchCount(), idle: f.guard.idle};
        // Resolve even an unexpected launch so the baseline completes.
        f.handshake.resolve();
        denied = (await restart).error;
      } finally {
        source.resolve();
        outcome = await transfer;
        await f.waitForRestart();
      }
      t.diagnostic(JSON.stringify({during, gateRefused: Boolean(denied),
        launches: f.launchCount(), finishes: f.finishCount(), issue: outcome.error?.message}));
      assert.deepEqual(during, {launches: 0, idle: false});
      assert.match(denied?.message ?? '', /update is waiting/i);
      assert.ifError(outcome.error);
      await f.checkPublication(outcome.value);
      assert.ok(f.waitForRestart(), 'Settlement should trigger the waiting restart.');
      assert.equal(f.launchCount(), 1);
      assert.equal(f.publishedAtLaunch(), true);
      assert.equal(f.finishCount(), 1);
      assert.equal(f.controlState().busy, false);
    });

    test(`${mode} ${kind} picker returning during handover cannot start work`,
      {timeout: 15_000}, async t => {
        const f = await fixture(t, journal, method);
        const picker = hold();
        f.control.picker = () => picker.wait();
        const transfer = observe(f.transfer());
        let during, restart, outcome;
        try {
          await reaches(picker, transfer);
          assert.equal(f.guard.idle, true, 'An unanswered picker must not hold the update.');
          restart = observe(f.guard.run());
          await reaches(f.handshake, restart);
          picker.resolve(f.choice);
          outcome = await transfer;
          during = f.controlState();
        } finally {
          picker.resolve({canceled: true});
          f.handshake.resolve();
          await Promise.all([transfer, restart]);
        }
        t.diagnostic(JSON.stringify({during, errorCode: outcome?.error?.code,
          issue: outcome?.error?.message, launches: f.launchCount()}));
        assert.deepEqual(during, {syncs: 0, saves: 0, reads: 0, busy: false});
        assert.equal(outcome.error?.code, UPDATE_HANDOVER);
        assert.equal(f.finishCount(), 1);
        await f.checkUnchanged();
      });

    test(`${mode} ${kind} cancellation leaves the restart and destination untouched`,
      {timeout: 15_000}, async t => {
        const f = await fixture(t, journal, method);
        f.control.picker = async () => ({canceled: true});
        const expected = kind === 'export' ? {path: null} : {canceled: true};
        assert.deepEqual(await f.transfer(), expected);
        assert.equal(f.guard.idle, true);
        assert.deepEqual(f.controlState(), {syncs: 0, saves: 0, reads: 0, busy: false});
        await f.checkUnchanged();
      });

    test(`${mode} ${kind} failure releases the restart gate and preserves the destination`,
      {timeout: 15_000}, async t => {
        const f = await fixture(t, journal, method);
        f.control.beforeSource = async () => { throw interruption; };
        await assert.rejects(f.transfer(), error => error === interruption);
        assert.equal(f.guard.idle, true);
        assert.equal(f.controlState().busy, false);
        await f.checkUnchanged();
        const restart = f.guard.run();
        f.handshake.resolve();
        await restart;
        assert.equal(f.finishCount(), 1);
      });
  }
}
