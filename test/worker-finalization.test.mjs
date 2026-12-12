import test from 'node:test';
import assert from 'node:assert/strict';
import {getEventListeners} from 'node:events';
import {writeFile} from 'node:fs/promises';
import {WORKER_FINALIZATION_FAMILIES, WORKER_OUTPUT_LIMIT} from './support/worker-finalization-cases.mjs';
import {workerFixture, gate, within} from './support/worker-finalization-fixture.mjs';

function family(index, run) {
  test('worker finalization: ' + WORKER_FINALIZATION_FAMILIES[index], async t => {
    t.mock.timers.enable({apis: ['setTimeout']});
    await run(t);
  });
}

async function advance(t, ms) {
  // Let promise reactions run between timer callbacks, as the real loop does.
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(ms);
  await new Promise(resolve => setImmediate(resolve));
}
const released = (f, count = 1) => { assert.equal(f.workers.running.size, 0); assert.equal(f.events.length, count); };
const lateEvents = child => { child.emit('close', 0, null); child.stdout.emit('data', 'LATE'); child.stderr.emit('data', 'LATE'); child.emit('error', Error('late process error')); child.stdout.emit('error', Error('late stdout error')); child.stderr.emit('error', Error('late stderr error')); };

family(0, async t => {
  const f = await workerFixture(t);
  for (const code of [0, 7]) {
    const {pending, child} = await f.start();
    const bytes = Buffer.from('Grüße 🧪\n'); child.stdout.write(bytes.subarray(0, 3)); child.stdout.write(bytes.subarray(3)); child.stderr.write('stderr\n');
    child.emit('close', code, null);
    const result = await within(pending);
    assert.equal(result.output, 'Grüße 🧪\nstderr\n'); assert.equal(result.exitCode, code); assert.equal(result.outputClosed, true);
    assert.equal(result.abandoned, undefined); assert.equal(result.stopReason, undefined); assert.equal(child.kills, 0);
    const frozen = JSON.stringify(result); lateEvents(child); f.workers.cancel('origin'); assert.equal(JSON.stringify(result), frozen);
  }
  released(f, 2); assert.equal(f.cleanups.length, 0);
});
family(1, async t => {
  const f = await workerFixture(t);
  for (const throwing of [false, true]) {
    const {pending, child} = await f.start(); child.stdout.write('before stop');
    if (throwing) child.kill = () => { child.kills++; throw Error('synthetic kill refused'); };
    else child.kill = () => { child.kills++; child.emit('error', Error('synchronous kill error')); return false; };
    f.workers.cancel('origin');
    child.stderr.emit('error', Error('pipe error during stopping'));
    await advance(t, f.workers.stopGraceMs - 1);
    assert.equal(f.workers.running.size, 1, 'Stop grace has not elapsed');
    assert.equal(child.stdout.destroyed, false);
    assert.equal(child.kills, 1);
    f.workers.cancel('origin');
    await advance(t, 1);
    const result = await within(pending);
    assert.equal(child.kills, 1);
    assert.equal(child.unrefs, 1);
    assert.equal(result.stopReason, 'cancelled'); assert.equal(result.cancelled, true); assert.equal(result.outputClosed, false); assert.equal(result.exitCode, null);
    assert.equal(result.output, 'before stop'); assert.deepEqual(result.observedErrors, [...(throwing ? [] : [{source: 'process', message: 'synchronous kill error'}]), {source: 'stderr', message: 'pipe error during stopping'}]); assert.equal(result.observedErrorCount, throwing ? 1 : 2); assert.match(result.abandoned, /Termination is unconfirmed/); assert.equal(child.stdout.destroyed, true); assert.equal(child.stdout.listenerCount('data'), 0); assert.equal(child.listenerCount('close'), 0);
    if (throwing) assert.equal(result.stopError, 'synthetic kill refused');
    const frozen = JSON.stringify(result); lateEvents(child); assert.equal(JSON.stringify(result), frozen);
  }
  released(f, 2);
});
family(2, async t => {
  const f = await workerFixture(t);
  const already = new AbortController(); already.abort();
  await assert.rejects(f.workers.call({action: 'run', id: 'fixture', command: 'SYNTHETIC ONLY'}, 'pre-abort', {signal: already.signal}), /stopped/);
  assert.equal(f.jobs.length, 0);
  const controller = new AbortController(), {pending, child} = await f.start({signal: controller.signal});
  assert.equal(getEventListeners(controller.signal, 'abort').length, 1);
  controller.abort(); child.stdout.write('during grace'); child.emit('close', 0, null);
  const result = await within(pending);
  assert.equal(result.cancelled, true); assert.equal(result.stopReason, 'cancelled'); assert.equal(result.exitCode, 0); assert.equal(result.outputClosed, true);
  assert.equal(result.output, 'during grace'); assert.equal(getEventListeners(controller.signal, 'abort').length, 0); assert.equal(child.kills, 1);
  released(f);
});
family(3, async t => {
  const f = await workerFixture(t), a = await f.start(), b = await f.start({chat: 'other'});
  f.workers.close(); f.workers.close();
  await advance(t, f.workers.stopGraceMs);
  const results = await within(Promise.all([a.pending, b.pending]));
  assert.equal(results.every(result => result.cancelled && !result.outputClosed), true);
  assert.equal(a.child.kills, 1); assert.equal(b.child.kills, 1); released(f, 2);
});
family(4, async t => {
  const f = await workerFixture(t), {pending, child} = await f.start({timeoutSeconds: 1});
  await advance(t, 999);
  assert.equal(child.kills, 0, 'The worker deadline has not elapsed');
  await advance(t, 1);
  assert.equal(child.kills, 1, 'The worker stops at its configured deadline');
  child.stdout.write('deadline tail');
  child.emit('error', Error('error after deadline'));
  await advance(t, f.workers.stopGraceMs);
  const result = await within(pending);
  assert.equal(result.timedOut, true); assert.equal(result.cancelled, false); assert.deepEqual(result.observedErrors, [{source: 'process', message: 'error after deadline'}]); assert.equal(result.stopReason, 'timeout'); assert.equal(result.outputClosed, false);
  assert.equal(result.output, 'deadline tail'); assert.equal(child.kills, 1); released(f);
});
family(5, async t => {
  const f = await workerFixture(t), {pending, child} = await f.start();
  const prefix = 'a'.repeat(WORKER_OUTPUT_LIMIT - 3); child.stdout.write(prefix); child.stderr.write('XYZoverflow');
  for (let i = 0; i < 12; i++) child.stdout.emit('error', Error('overflow follow-up ' + i));
  await advance(t, f.workers.stopGraceMs);
  const result = await within(pending);
  assert.equal(result.output, prefix + 'XYZ'); assert.equal(result.output.length, WORKER_OUTPUT_LIMIT); assert.equal(result.truncated, true);
  assert.equal(result.observedErrorCount, 12); assert.equal(result.observedErrors.length, 8); assert.equal(result.errorsTruncated, true); assert.equal(result.observedErrors[0].message, 'overflow follow-up 0');
  assert.equal(result.stopReason, 'output-limit'); assert.equal(result.cancelled, false); assert.equal(result.outputClosed, false); assert.equal(child.kills, 1); released(f);
});
for (const [index, source] of [[6, 'process'], [7, 'stdout'], [8, 'stderr']]) family(index, async t => {
  const f = await workerFixture(t), {pending, child} = await f.start();
  child.stdout.write('prefix');
  (source === 'process' ? child : child[source]).emit('error', Error('synthetic ' + source + ' failure'));
  child.stderr.write(' tail'); child.emit('error', Error('second observed error'));
  await advance(t, f.workers.stopGraceMs);
  let receipt;
  await assert.rejects(within(pending), error => { assert.match(error.message, /Worker process or output failed: synthetic/); assert.match(error.message, /second observed error/); assert.match(error.message, /Stopping SSH/); receipt = error.workerResult; return true; });
  assert.equal(receipt.observedErrorCount, 2); assert.equal(receipt.observedErrors[1].message, 'second observed error');
  assert.equal(receipt.workerId, 'fixture'); assert.equal(receipt.backend, 'ssh'); assert.equal(typeof receipt.id, 'string');
  assert.equal(receipt.output, 'prefix tail'); assert.equal(receipt.stopReason, 'error'); assert.equal(receipt.outputClosed, false); assert.equal(receipt.exitCode, null);
  const frozen = JSON.stringify(receipt); assert.doesNotThrow(() => lateEvents(child)); assert.equal(JSON.stringify(receipt), frozen); assert.equal(child.kills, 1); released(f);
});
family(9, async t => {
  const f = await workerFixture(t);
  const first = await f.start(); f.workers.cancel('origin'); first.child.stdout.write('tail before close'); first.child.emit('close', 0, null);
  const closed = await within(first.pending); assert.equal(closed.outputClosed, true); assert.equal(closed.cancelled, true); assert.equal(closed.abandoned, undefined);
  assert.equal(closed.output, 'tail before close'); assert.equal(first.child.stdout.destroyed, false);
  await advance(t, f.workers.stopGraceMs);
  assert.equal(first.child.kills, 1);
  const second = await f.start();
  f.workers.cancel('origin');
  await advance(t, f.workers.stopGraceMs);
  const abandoned = await within(second.pending);
  const frozen = JSON.stringify(abandoned); lateEvents(second.child); assert.equal(JSON.stringify(abandoned), frozen); assert.equal(abandoned.outputClosed, false);
  released(f, 2);
});
family(10, async t => {
  const f = await workerFixture(t), old = await f.start();
  f.workers.cancel('origin');
  await advance(t, f.workers.stopGraceMs);
  const result = await within(old.pending), frozen = JSON.stringify(result);
  const replacement = await f.start(); lateEvents(old.child); f.workers.cancel('unrelated');
  assert.equal(f.workers.running.size, 1); assert.equal(replacement.child.kills, 0); assert.equal(JSON.stringify(result), frozen);
  replacement.child.stdout.write('new result'); replacement.child.emit('close', 0, null);
  const next = await within(replacement.pending); assert.equal(next.output, 'new result'); assert.notEqual(result.id, next.id); assert.equal(f.approvals.length, 2); released(f, 2);
});
family(11, async t => {
  for (const changed of [false, true]) {
    const f = await workerFixture(t, {backend: 'docker'}), old = await f.start(), verification = gate();
    const recheck = f.workers.recheckExecutable.bind(f.workers);
    let checked;
    f.workers.recheckExecutable = (...args) => {
      checked = verification.promise.then(() => recheck(...args));
      return checked;
    };
    try {
      f.workers.cancel('origin');
      old.child.emit('close', null, 'SIGTERM');
      assert.ok(checked, 'Stop started cleanup verification');
      await advance(t, f.workers.stopGraceMs);
      const result = await within(old.pending), frozen = JSON.stringify(result);
      assert.equal(result.outputClosed, true);
      assert.equal(result.cleanup.status, 'pending');
      assert.match(result.abandoned, /Cleanup verification or dispatch is still pending/);
      f.workers.recheckExecutable = recheck;
      const next = await f.start();
      if (changed) {
        await writeFile(f.executable, 'unapproved replacement');
      }
      verification.release();
      if (changed) {
        await assert.rejects(checked, /approved worker executable changed/);
      } else {
        await checked;
      }
      assert.equal(f.cleanups.length, changed ? 0 : 1);
      if (!changed) {
        const originalName = old.job.args[old.job.args.indexOf('--name') + 1];
        assert.equal(f.cleanups[0].args.at(-1), originalName);
        assert.notEqual(originalName, next.job.args[next.job.args.indexOf('--name') + 1]);
        assert.doesNotThrow(() => f.cleanups[0].child.emit('error', Error('late cleanup failure')));
      }
      assert.equal(next.child.kills, 0);
      assert.equal(f.workers.running.size, 1);
      assert.equal(JSON.stringify(result), frozen);
      next.child.emit('close', 0, null);
      await within(next.pending);
      released(f, 2);
    } finally {
      f.workers.recheckExecutable = recheck;
      verification.release();
      await Promise.allSettled([checked]);
    }
  }
});
