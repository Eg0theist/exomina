import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {WORKER_STOP_GRACE_MS} from './support/worker-finalization-cases.mjs';
import {workerFixture, gate, within} from './support/worker-finalization-fixture.mjs';

// Actual local child and pipes; only kill/taskkill failure is injected. No SSH,
// Docker, account, network, renderer or external runtime is exercised.
test('real worker pipes finish locally after default grace with termination explicitly unconfirmed', {timeout: 15000}, async t => {
  const ready = gate(), exited = gate(); let originalKill, processChild, kills = 0, physicallyExited = false;
  const f = await workerFixture(t, {stopGraceMs: null, spawnJob: () => {
    const script = "process.stdout.on('error',()=>{});process.stderr.on('error',()=>{});process.stdout.write('ready\\n');setTimeout(()=>{process.stdout.write('late\\n');process.exit(0);},7000);";
    processChild = spawn(process.execPath, ['-e', script], {windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    originalKill = processChild.kill.bind(processChild);
    processChild.kill = () => { kills++; return false; };
    processChild.stdout.once('data', () => ready.release());
    processChild.once('exit', () => { physicallyExited = true; exited.release(); });
    return processChild;
  }});
  t.after(async () => { if (!physicallyExited) { originalKill?.(); await within(exited.promise, 2500); } });
  assert.equal(f.workers.stopGraceMs, WORKER_STOP_GRACE_MS);
  const {pending} = await f.start(); await within(ready.promise, 2500);
  const began = performance.now(); f.workers.cancel('origin');
  const result = await within(pending, WORKER_STOP_GRACE_MS + 1500), elapsed = performance.now() - began;
  assert.ok(elapsed >= WORKER_STOP_GRACE_MS - 40 && elapsed < WORKER_STOP_GRACE_MS + 1500, 'default grace bound: ' + elapsed);
  assert.equal(result.output, 'ready\n'); assert.equal(result.exitCode, null); assert.equal(result.signal, null);
  assert.equal(result.outputClosed, false); assert.equal(result.cancelled, true); assert.equal(result.stopReason, 'cancelled');
  assert.match(result.abandoned, /Termination is unconfirmed/); assert.equal(physicallyExited, false);
  assert.equal(f.workers.running.size, 0); assert.equal(kills, 1);
  const frozen = JSON.stringify(result);
  await within(exited.promise, 3000);
  assert.equal(JSON.stringify(result), frozen);
  t.diagnostic(JSON.stringify({scope: 'actual local Node pipes; failed kill/taskkill adapters; no SSH/Docker', stopGraceMs: f.workers.stopGraceMs, elapsedMs: elapsed, physicalExitObservedAtReturn: false, eventualPhysicalExitObserved: physicallyExited, cleanupDispatches: f.cleanups.length, output: result.output, outputClosed: result.outputClosed}));
});
