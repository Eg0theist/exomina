import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {_electron as electron} from 'playwright';

const root = fileURLToPath(new URL('../', import.meta.url));
const support = new URL('./support/feature-logic-lifecycle.mjs', import.meta.url).href;

async function replay(scenario) {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'exomina-feature-logic-'));
  try {
    const launcher = path.join(scratch, 'main.cjs');
    await writeFile(launcher, `
      const {app, protocol} = require('electron');
      app.setPath('userData', ${JSON.stringify(scratch)});
      app.on('window-all-closed', () => {});
      protocol.registerSchemesAsPrivileged([
        {scheme: 'exomina-feature', privileges: {standard: true, secure: true}}
      ]);
      globalThis.runFeatureLogicLifecycle = async scenario => {
        const fixture = await import(${JSON.stringify(support)});
        return fixture.featureLogicLifecycle(${JSON.stringify(root)}, scenario);
      };
    `);
    const env = {...process.env};
    delete env.ELECTRON_RUN_AS_NODE;
    const application = await electron.launch({
      args: [launcher], cwd: root, env, timeout: 30_000,
    });
    try {
      return await application.evaluate(
        (_electron, scenario) => globalThis.runFeatureLogicLifecycle(scenario),
        scenario,
      );
    } finally {
      await application.close();
    }
  } finally {
    await rm(scratch, {recursive: true, force: true});
  }
}

test('Feature restart clears the old deadline before the replacement runs', {
  timeout: 55_000,
}, async () => {
  assert.deepEqual(await replay('restart-deadline'), {
    call: {error: 'Stopped.'},
    oldDeadlineFired: false,
    fresh: 'replacement',
    later: 'after deadline',
    replacementKept: true,
    mounts: 1,
    pending: 0,
  });
});

test('a live Feature deadline still restarts the timed-out frame', {
  timeout: 55_000,
}, async () => {
  const result = await replay('active-deadline');
  assert.match(result.call.error, /did not finish within 37 seconds and was restarted/);
  assert.deepEqual({...result, call: null}, {
    call: null,
    retired: true,
    pending: 0,
    recovered: 'after timeout',
  });
});

test('Feature restart can replace a startup while its package read is held', {
  timeout: 55_000,
}, async () => {
  assert.deepEqual(await replay('restart-mount'), {
    old: {error: 'Stopped.'},
    result: {value: 'fresh'},
    settledBeforeRelease: true,
    freshStartedBeforeRelease: true,
    replacementKept: true,
    mounts: 1,
    pending: 0,
    startups: 0,
  });
});

for (const [phase, windowsCreated, reads] of [
  ['proxy', 0, 0],
  ['load', 1, 0],
  ['mount', 1, 1],
]) {
  test('Feature shutdown retires startup during ' + phase, {
    timeout: 55_000,
  }, async () => {
    assert.deepEqual(await replay('close-' + phase), {
      call: {error: 'Exomina is closing.'},
      afterClose: {error: 'Exomina is closing.'},
      settledBeforeRelease: true,
      windowsBeforeRelease: 0,
      atSettlement: {windows: 0, mounts: 0, frames: 0, starts: 0, reads, windowsCreated},
    });
  });
}
