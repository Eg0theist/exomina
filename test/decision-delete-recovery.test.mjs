import test from 'node:test';
import assert from 'node:assert/strict';
import * as realFs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DecisionLayer} from '../desktop/decision-layer.mjs';

const quiet = {
  busy: async () => ({busy: false}),
  releaseServer: async () => false,
  probe: async () => ({platform: 'win32', cpu: 'x', threads: 8, ramGb: 16, freeRamGb: 8, gpus: [], npus: [], battery: false, onBattery: false}),
  findServer: async () => null
};

test('a newer file format is refused without quarantining or resetting valid newer history', async t => {
  const {file,dir}=await fixture(t,'exomina-decision-future-');
  const original=JSON.stringify({version:3,gates:{future:{format:'new'}}});await realFs.writeFile(file,original,'utf8');
  const layer=new DecisionLayer({...quiet,file});
  await assert.rejects(layer.forgetSource('chat-a'),error=>error.code==='DECISION_HISTORY_NEWER_VERSION');
  assert.equal(await realFs.readFile(file,'utf8'),original);assert.deepEqual(await realFs.readdir(dir),['decision-layer.json']);
});

async function fixture(t, prefix) {
  const dir = await realFs.mkdtemp(path.join(tmpdir(), prefix));
  t.after(() => realFs.rm(dir, {recursive: true, force: true}));
  return {dir, file: path.join(dir, 'decision-layer.json')};
}

async function rejected(promise) {
  let caught;
  try { await promise; } catch (error) { caught = error; }
  assert.ok(caught, 'expected the promise to reject');
  return caught;
}

const invalidSchema = {
  version: 2,
  gates: {
    risk: {
      kind: 'noul',
      labels: ['false', 'true'],
      examples: [{text: 'synthetic', label: 'not-an-integer', source: 'chat-a'}]
    }
  }
};

test('status refuses corrupt history without changing its bytes or exposing its content', async t => {
  const {file} = await fixture(t, 'exomina-decision-status-corrupt-');
  const damaged = Buffer.from('{private-training-label: unfinished', 'utf8');
  await realFs.writeFile(file, damaged);
  const layer = new DecisionLayer({...quiet, file});

  const error = await rejected(layer.status());
  assert.equal(error.code, 'DECISION_HISTORY_INVALID');
  assert.match(error.message, /invalid JSON/);
  assert.match(error.message, /kept unchanged/);
  assert.doesNotMatch(error.message, /private-training-label/);
  assert.deepEqual(await realFs.readFile(file), damaged);
});

test('forgetSource quarantines corrupt JSON, defeats stale saves, and supports concurrent deletion attempts', async t => {
  const {dir, file} = await fixture(t, 'exomina-decision-forget-corrupt-');
  const damaged = Buffer.from('{broken-json', 'utf8');
  await realFs.writeFile(file, damaged);

  let releaseWrite;
  let markWriteStarted;
  const writeStarted = new Promise(resolve => { markWriteStarted = resolve; });
  const holdWrite = new Promise(resolve => { releaseWrite = resolve; });
  let writes = 0;
  const fileSystem = {
    ...realFs,
    writeFile: async (...args) => {
      await realFs.writeFile(...args);
      if (writes++ === 0) {
        markWriteStarted();
        await holdWrite;
      }
    }
  };
  const layer = new DecisionLayer({...quiet, file, fileSystem});
  layer.gates.set('stale', {kind: 'noul', labels: ['false', 'true'], examples: [{text: 'old', label: 1, source: 'chat-a'}], model: {stale: true}});
  const staleSave = layer.save();
  await writeStarted;

  const forgetting = Promise.all([layer.forgetSource('chat-a'), layer.forgetSource('chat-b')]);
  while (layer.saveGeneration === 0) await new Promise(resolve => setImmediate(resolve));
  releaseWrite();
  await staleSave;
  assert.deepEqual(await forgetting, [0, 0]);

  const names = await realFs.readdir(dir);
  const quarantines = names.filter(name => name.includes('.unreadable-') && name.endsWith('.quarantine'));
  assert.equal(quarantines.length, 1);
  assert.deepEqual(await realFs.readFile(path.join(dir, quarantines[0])), damaged);

  const clean = JSON.parse(await realFs.readFile(file, 'utf8'));
  assert.equal(clean.version, 2);
  assert.deepEqual(clean.gates, {});
  assert.deepEqual(clean.recovery, {
    labelsReset: true,
    reason: 'invalid-json',
    recoveredAt: clean.recovery.recoveredAt,
    quarantinedFile: quarantines[0]
  });

  const reloaded = new DecisionLayer({...quiet, file});
  const status = await reloaded.status();
  assert.deepEqual(status.gates, []);
  assert.equal(status.recovery.labelsReset, true);
  assert.equal(status.recovery.reason, 'invalid-json');
  assert.equal(status.recovery.quarantinedFile, quarantines[0]);
});

test('forgetSource classifies malformed gate examples as invalid schema and recovers them', async t => {
  const {dir, file} = await fixture(t, 'exomina-decision-forget-schema-');
  const damaged = Buffer.from(JSON.stringify(invalidSchema), 'utf8');
  await realFs.writeFile(file, damaged);
  const layer = new DecisionLayer({...quiet, file});

  await assert.rejects(layer.status(), error => error.code === 'DECISION_HISTORY_INVALID' && error.reason === 'invalid-schema');
  assert.deepEqual(await realFs.readFile(file), damaged);
  assert.equal(await layer.forgetSource('chat-a'), 0);

  const names = await realFs.readdir(dir);
  const quarantine = names.find(name => name.endsWith('.quarantine'));
  assert.ok(quarantine);
  assert.deepEqual(await realFs.readFile(path.join(dir, quarantine)), damaged);
  assert.deepEqual(JSON.parse(await realFs.readFile(file, 'utf8')).gates, {});
});

test('read IO errors propagate from forgetSource without resetting state or moving the file', async t => {
  const {dir, file} = await fixture(t, 'exomina-decision-read-io-');
  const original = Buffer.from(JSON.stringify(invalidSchema), 'utf8');
  await realFs.writeFile(file, original);
  const denied = Object.assign(new Error('read denied'), {code: 'EACCES'});
  const layer = new DecisionLayer({...quiet, file, fileSystem: {...realFs, readFile: async () => { throw denied; }}});
  const sentinel = {kind: 'noul', labels: ['false', 'true'], examples: [], model: {kept: true}};
  layer.gates.set('sentinel', sentinel);

  await assert.rejects(layer.forgetSource('chat-a'), error => error === denied);
  assert.equal(layer.gates.get('sentinel'), sentinel);
  assert.deepEqual(await realFs.readFile(file), original);
  assert.deepEqual(await realFs.readdir(dir), ['decision-layer.json']);
});

test('a recovery save failure propagates and restores the damaged file', async t => {
  const {dir, file} = await fixture(t, 'exomina-decision-save-io-');
  const damaged = Buffer.from('{cannot-recover-yet', 'utf8');
  await realFs.writeFile(file, damaged);
  const writeFailure = Object.assign(new Error('disk write failed'), {code: 'EIO'});
  const layer = new DecisionLayer({...quiet, file, fileSystem: {...realFs, writeFile: async () => { throw writeFailure; }}});
  const sentinel = {kind: 'noul', labels: ['false', 'true'], examples: [], model: {kept: true}};
  layer.gates.set('sentinel', sentinel);

  const error = await rejected(layer.forgetSource('chat-a'));
  assert.match(error.message, /could not save a clean version-2 history/);
  assert.match(error.message, /restored to its original path/);
  assert.match(error.message, /Chat deletion was not completed/);
  assert.equal(error.cause, writeFailure);
  assert.equal(layer.gates.get('sentinel'), sentinel);
  assert.equal(layer.recoveryInfo, null);
  assert.deepEqual(await realFs.readFile(file), damaged);
  assert.deepEqual(await realFs.readdir(dir), ['decision-layer.json']);
  await assert.rejects(layer.status(), {code: 'DECISION_HISTORY_INVALID'});
});

test('forgetSource retains valid history behavior and returns the removed count', async t => {
  const {file} = await fixture(t, 'exomina-decision-valid-prune-');
  await realFs.writeFile(file, JSON.stringify({
    version: 2,
    gates: {
      risk: {
        kind: 'noul',
        labels: ['false', 'true'],
        examples: [
          {text: 'remove', label: 1, source: 'chat-a'},
          {text: 'keep source', label: 0, source: 'chat-b'},
          {text: 'keep unscoped', label: 1}
        ]
      }
    }
  }), 'utf8');

  const layer = new DecisionLayer({...quiet, file});
  assert.equal(await layer.forgetSource('chat-a'), 1);
  const saved = JSON.parse(await realFs.readFile(file, 'utf8'));
  assert.deepEqual(saved.gates.risk.examples.map(row => row.text), ['keep source', 'keep unscoped']);
  assert.equal(saved.recovery, undefined);

  const reloaded = new DecisionLayer({...quiet, file});
  const status = await reloaded.status();
  assert.equal(status.gates[0].examples, 2);
  assert.equal(status.recovery, null);
});
