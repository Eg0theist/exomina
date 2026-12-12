import assert from 'node:assert/strict';
import {setImmediate as afterTurn} from 'node:timers/promises';
import {app, BrowserWindow, session} from 'electron';
import {FeatureLogicHost} from '../../desktop/feature-host.mjs';
import {FeatureSandbox} from '../../desktop/feature-sandbox.mjs';

const id = 'logic-lifecycle';
const manifest = {id, name: 'Logic lifecycle fixture', app: {script: 'logic.js'}};
const files = new Map([['logic.js', Buffer.from(`
  exomina.tools.handle('echo', args => {
    if (args.hold) return new Promise(() => {});
    return args.value;
  });
`)]]);
const record = {manifest, files, enabled: true, generation: 'fixture'};

function deferredStep() {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  return {
    entered: entered.promise,
    release: release.resolve,
    async wait() {
      entered.resolve();
      await release.promise;
    },
  };
}

function observe(promise) {
  const result = {settled: false};
  result.done = promise.then(
    value => ({value}),
    error => ({error: error.message}),
  ).then(value => {
    result.settled = true;
    return value;
  });
  return result;
}

// Hold just this invocation's timer so a slow Windows runner cannot expire it
// before the application has mounted the replacement.
function holdDeadline(timeoutMs) {
  const originalSet = globalThis.setTimeout;
  const originalClear = globalThis.clearTimeout;
  let fire, cleared = false;
  const handle = {};
  globalThis.setTimeout = (callback, delay, ...args) => {
    if (delay !== timeoutMs) {
      return originalSet(callback, delay, ...args);
    }
    assert.equal(fire, undefined);
    fire = () => callback(...args);
    return handle;
  };
  globalThis.clearTimeout = timer => {
    if (timer === handle) {
      cleared = true;
    } else {
      originalClear(timer);
    }
  };
  return {
    advance() {
      assert.ok(fire, 'The Feature call must have armed its deadline.');
      if (cleared) {
        return false;
      }
      fire();
      return true;
    },
    restore() {
      globalThis.setTimeout = originalSet;
      globalThis.clearTimeout = originalClear;
    },
  };
}

async function deadlineCase(host, invoke, restart) {
  assert.equal(await invoke('first'), 'first');
  const first = host.frames.get(id);
  const timeoutMs = 37_461;
  const deadline = holdDeadline(timeoutMs);
  try {
    const call = observe(invoke('held', {timeoutMs, hold: true}));
    await afterTurn();
    assert.equal(host.pending.size, 1);
    if (!restart) {
      assert.equal(deadline.advance(), true);
      return {
        call: await call.done,
        retired: !host.frames.has(id) && !host.sandbox.mounts.has(first.token),
        pending: host.pending.size,
        recovered: await invoke('after timeout'),
      };
    }

    await host.restart(id);
    const fresh = await invoke('replacement');
    const replacement = host.frames.get(id);
    assert.notEqual(replacement.token, first.token);
    const oldDeadlineFired = deadline.advance();
    const later = await invoke('after deadline');
    return {
      call: await call.done,
      oldDeadlineFired,
      fresh,
      later,
      replacementKept: host.frames.get(id) === replacement,
      mounts: host.sandbox.mounts.size,
      pending: host.pending.size,
    };
  } finally {
    deadline.restore();
  }
}

async function restartDuringMount(host, invoke, gate, packageReads) {
  await host.open();
  const retired = observe(invoke('retired'));
  await gate.entered;
  await host.restart(id);
  await afterTurn();
  const settledBeforeRelease = retired.settled;

  const readCount = packageReads();
  const fresh = observe(invoke('fresh'));
  await afterTurn();
  const freshStartedBeforeRelease = packageReads() > readCount;
  if (freshStartedBeforeRelease) {
    await fresh.done;
  }
  const replacement = host.frames.get(id);
  gate.release();
  const [old, result] = await Promise.all([retired.done, fresh.done]);
  await afterTurn();
  return {
    old,
    result,
    settledBeforeRelease,
    freshStartedBeforeRelease,
    replacementKept: !!replacement && host.frames.get(id) === replacement,
    mounts: host.sandbox.mounts.size,
    pending: host.pending.size,
    startups: host.startups.size,
  };
}

export async function featureLogicLifecycle(runtimeRoot, scenario) {
  const gate = deferredStep();
  let reads = 0, windowsCreated = 0;
  const holdMount = ['restart-mount', 'close-mount'].includes(scenario);
  const packages = {
    record: key => key === id ? record : null,
    async packageFiles({id: key}) {
      assert.equal(key, id);
      reads++;
      if (holdMount && reads === 1) {
        await gate.wait();
      }
      return record;
    },
  };
  const host = new FeatureLogicHost({
    sandbox: new FeatureSandbox({packages}),
    runtimeRoot,
  });
  const invoke = (value, {hold = false, ...options} = {}) =>
    host.invoke(id, 'tool', 'echo', {value, hold}, options);
  const onWindow = (_event, window) => {
    windowsCreated++;
    if (scenario === 'close-load') {
      const load = window.loadFile.bind(window);
      window.loadFile = async (...args) => {
        await load(...args);
        await gate.wait();
      };
    }
  };
  app.on('browser-window-created', onWindow);
  const partition = session.fromPartition('feature-logic');
  const setProxy = partition.setProxy;
  if (scenario === 'close-proxy') {
    partition.setProxy = async function (...args) {
      await gate.wait();
      return setProxy.apply(this, args);
    };
  }
  try {
    if (scenario === 'restart-deadline' || scenario === 'active-deadline') {
      return await deadlineCase(host, invoke, scenario === 'restart-deadline');
    }
    if (scenario === 'restart-mount') {
      return await restartDuringMount(host, invoke, gate, () => reads);
    }
    if (scenario === 'close-mount') {
      await host.open();
    }
    const retired = observe(invoke('retired'));
    await gate.entered;
    const opening = host.starting;
    host.close();
    host.close();
    await afterTurn();
    const settledBeforeRelease = retired.settled;
    const windowsBeforeRelease = BrowserWindow.getAllWindows().length;
    gate.release();
    const call = await retired.done;
    await opening?.catch(() => {});
    await afterTurn();
    const atSettlement = {
      windows: BrowserWindow.getAllWindows().length,
      mounts: host.sandbox.mounts.size,
      frames: host.frames.size,
      starts: host.startups.size,
      reads,
      windowsCreated,
    };
    const afterClose = await observe(invoke('after close')).done;
    return {call, afterClose, settledBeforeRelease, windowsBeforeRelease, atSettlement};
  } finally {
    app.removeListener('browser-window-created', onWindow);
    partition.setProxy = setProxy;
    gate.release();
    host.close();
  }
}
