import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setImmediate} from 'node:timers/promises';
import {ProviderManager} from '../desktop/providers.mjs';
import {acquireAntigravityStart} from '../desktop/antigravity-profile.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

async function fixture(t) {
  let manager;
  const dataDir = await temporaryDirectory(t, 'provider-start-shutdown-', {
    dispose: () => manager?.close(),
  });
  const executable = path.join(dataDir, 'synthetic-runtime');
  await writeFile(executable, '');
  const launches = [];
  function spawn() {
    launches.push(manager.closed);
    throw new Error('Synthetic launch reached');
  }
  manager = new ProviderManager({
    dataDir,
    workspace: path.join(dataDir, 'workspace'),
    getRuntimePath: async () => executable,
    grokPath: executable,
    isProviderEnabled: () => true,
    spawnImpl: spawn,
  });
  const muse = manager.adapters.get('muse-code');
  muse.runtimePath = executable;
  muse.spawnMsp = spawn;
  const gemini = manager.adapters.get('antigravity');
  gemini.executablePath = executable;
  return {manager, muse, gemini, launches};
}

function pauseAfter(target, method, call = 1) {
  const original = target[method].bind(target);
  const ready = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let remaining = call;
  target[method] = async (...args) => {
    const value = await original(...args);
    if (--remaining === 0) {
      ready.resolve();
      await resume.promise;
    }
    return value;
  };
  return {ready: ready.promise, resume: resume.resolve};
}

async function reachPause(gate, outcome) {
  const paused = await Promise.race([gate.ready.then(() => true), outcome.then(() => false)]);
  if (!paused) {
    assert.fail(`Request settled before reaching the pause: ${await outcome}`);
  }
}

const cases = [
  ['Codex startup', ({manager}) => ({
    gate: pauseAfter(manager, 'executable'),
    start: () => manager.getCodex(),
  })],
  ['Codex fresh model list', ({manager}) => ({
    gate: pauseAfter(manager, 'executable'),
    start: () => manager.freshCodexModels(),
  })],
  ['Claude status', ({manager}) => ({
    gate: pauseAfter(manager, 'prepare'),
    start: () => manager.claudeStatus(),
  })],
  ['Grok model list', ({manager}) => ({
    gate: pauseAfter(manager.adapters.get('grok'), 'executable'),
    start: () => manager.modelsFor('grok', true),
  })],
  ['Muse model list', async ({manager, muse}) => {
    await writeFile(await muse.accountMarker(), JSON.stringify({
      method: 'official-account',
      completedAt: '2026-01-01T00:00:00.000Z',
    }));
    // The first profile read checks the marker. The second prepares the MSP host.
    return {
      gate: pauseAfter(muse, 'profile', 2),
      start: () => manager.modelsFor('muse-code', true),
    };
  }],
];

for (const closed of [true, false]) {
  const phase = closed ? 'after shutdown' : 'while open';
  for (const [label, setup] of cases) {
    test(`${label} launch ${phase}`, {timeout: 10000}, async t => {
      const f = await fixture(t);
      const {gate, start} = await setup(f);
      const outcome = start().catch(error => error);
      try {
        await reachPause(gate, outcome);
        if (closed) {
          f.manager.close();
        }
      } finally {
        gate.resume();
      }
      const error = await outcome;
      assert.deepEqual(f.launches, closed ? [] : [false], 'native launch attempts');
      assert.match(error?.message ?? '', closed ? /connection is closed|manager is closed/i
        : /Synthetic launch reached/);
    });
  }

  test(`Gemini releases the startup slot when a model list launch fails ${phase}`,
    {timeout: 10000}, async t => {
      const {manager, gemini, launches} = await fixture(t);
      const first = await acquireAntigravityStart(manager.dataDir);
      // environment() and commandOnce() each ask for the prepared profile.
      const gate = pauseAfter(gemini, 'profile', 2);
      const outcome = manager.modelsFor('antigravity', true).catch(error => error);
      let nextStarted = false;
      try {
        await reachPause(gate, outcome);
        gate.resume();
        // The metadata request is now queued behind the first startup slot.
        await setImmediate();
        assert.deepEqual(launches, []);
        if (closed) {
          manager.close();
        }
        void acquireAntigravityStart(manager.dataDir).then(release => {
          nextStarted = true;
          release();
        });
      } finally {
        gate.resume();
        first();
      }
      const error = await outcome;
      await setImmediate();
      assert.deepEqual(launches, closed ? [] : [false], 'native launch attempts');
      assert.match(error?.message ?? '', closed ? /connection is closed/i
        : /Synthetic launch reached/);
      assert.equal(nextStarted, true, 'the next caller receives the startup slot immediately');
    });
}
