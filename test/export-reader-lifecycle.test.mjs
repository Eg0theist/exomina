import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {EventEmitter} from 'node:events';
import {writeFile} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import path from 'node:path';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {readExportFile} from '../desktop/export-files.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

async function selectedArchive(t) {
  const directory = await temporaryDirectory(t, 'exomina-reader-test-');
  const file = path.join(directory, 'synthetic.zip');
  await writeFile(file, '');
  return {directory, file};
}

async function controlledReader(t) {
  const {file} = await selectedArchive(t);
  t.mock.timers.enable({apis: ['setTimeout']});
  const worker = new EventEmitter();
  worker.pid = 123;
  worker.stdout = new EventEmitter();
  worker.stderr = new EventEmitter();
  const signals = [];
  worker.kill = signal => {
    signals.push(signal);
    return true;
  };
  const started = Promise.withResolvers();
  t.mock.method(childProcess, 'spawn', () => {
    started.resolve();
    return worker;
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const result = readExportFile(file, {timeoutMs: 100});
  let settled = false;
  const markSettled = () => { settled = true; };
  result.then(markSettled, markSettled);
  await started.promise;
  return {worker, signals, result, isSettled: () => settled};
}

for (const [kind, expected] of [
  ['timeout', /Reading this export took too long/],
  ['malformed reply', /invalid metadata/],
]) {
  test(`ZIP ${kind} waits for reader close`, async t => {
    const {worker, signals, result, isSettled} = await controlledReader(t);
    if (kind === 'timeout') {
      t.mock.timers.tick(100);
    } else {
      worker.stdout.emit('data', Buffer.from('invalid frame\n'));
    }
    assert.equal(signals.length, 1);
    worker.emit('exit', null, 'SIGKILL');
    await nextTurn();
    const settledBeforeClose = isSettled();
    worker.emit('close', null, 'SIGKILL');
    await assert.rejects(result, expected);
    assert.equal(settledBeforeClose, false);
    assert.deepEqual(signals, ['SIGKILL']);
  });
}

test('an unconfirmed ZIP reader stop has a bounded, distinct failure', async t => {
  const {worker, signals, result, isSettled} = await controlledReader(t);
  t.mock.timers.tick(100);
  worker.emit('error', Error('synthetic signal failure'));
  t.mock.timers.tick(1999);
  await nextTurn();
  assert.equal(isSettled(), false);
  t.mock.timers.tick(1);
  await assert.rejects(result, /export reader did not close/i);
  worker.emit('close', null, 'SIGKILL');
  assert.deepEqual(signals, ['SIGKILL']);
});

for (const pipe of ['stdout', 'stderr']) {
  test(`ZIP ${pipe} pipe failure waits for reader close`, async t => {
    const {worker, signals, result, isSettled} = await controlledReader(t);
    const rejected = result.catch(error => error);
    try {
      worker[pipe].emit('error', Error('Synthetic pipe fault'));
      worker.emit('exit', null, 'SIGKILL');
      await nextTurn();
      assert.equal(isSettled(), false);
      assert.deepEqual(signals, ['SIGKILL']);
    } finally {
      worker.emit('close', null, 'SIGKILL');
    }
    assert.equal((await rejected).message, 'The ZIP export reader lost an output pipe.');
  });

  test(`late ZIP ${pipe} pipe failure leaves a completed import alone`, async t => {
    const {worker, signals, result} = await controlledReader(t);
    const source = 'sample.txt';
    const text = 'a';
    const header = JSON.stringify({type: 'file', source, bytes: 1});
    const done = JSON.stringify({type: 'done', bytes: 1, inputCount: 1, warnings: []});
    worker.stdout.emit('data', Buffer.from(`${header}\n${text}\n${done}\n`));
    worker.emit('close', 0);
    assert.deepEqual(await result, {inputs: [{source, text}], bytes: 1, warnings: []});

    worker[pipe].emit('error', Error('Synthetic late pipe fault'));
    t.mock.timers.tick(2200);
    assert.deepEqual(signals, []);
  });
}

test('a missing ZIP reader executable still receives the startup diagnostic', async t => {
  const {directory, file} = await selectedArchive(t);
  await assert.rejects(readExportFile(file, {
    python: path.join(directory, 'absent-reader'),
  }), /bundled export reader could not start/);
});

test('a complete ZIP reader reply preserves exact text and warnings on close', async t => {
  const {worker, signals, result, isSettled} = await controlledReader(t);
  const text = '\uFEFFSynthetic café 🧪\r\n';
  const body = Buffer.from(text);
  const source = 'conversations.json';
  const warnings = ['Synthetic warning'];
  const header = JSON.stringify({type: 'file', source, bytes: body.length}) + '\n';
  const done = JSON.stringify({type: 'done', bytes: body.length, inputCount: 1, warnings});
  const split = body.indexOf(Buffer.from('🧪')) + 1;
  worker.stdout.emit('data', Buffer.concat([Buffer.from(header), body.subarray(0, split)]));
  worker.stdout.emit('data', Buffer.concat([body.subarray(split), Buffer.from(`\n${done}\n`)]));
  await nextTurn();
  assert.equal(isSettled(), false);
  worker.emit('close', 0);
  assert.deepEqual(await result, {inputs: [{source, text}], bytes: body.length, warnings});
  assert.deepEqual(signals, []);
});

for (const [code, stderr, expected] of [
  [2, 'EXPORT_ERROR: The ZIP is incomplete.\n', /The ZIP is incomplete/],
  [2, 'synthetic internal details\n', /The ZIP export could not be read safely/],
  [0, '', /stopped before completing the ZIP/],
]) {
  test(`ZIP reader close reports ${expected} without a redundant kill`, async t => {
    const {worker, signals, result} = await controlledReader(t);
    worker.stderr.emit('data', Buffer.from(stderr));
    worker.emit('close', code);
    await assert.rejects(result, expected);
    assert.deepEqual(signals, []);
  });
}
