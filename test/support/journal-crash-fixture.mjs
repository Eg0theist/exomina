import { fork } from 'node:child_process';
import { temporaryDirectory } from './temporary-directory.mjs';

export async function journalCrashFixture(t, prefix) {
  const children = [];
  const dir = await temporaryDirectory(t, prefix, {
    dispose: async () => {
      await Promise.all(children.map(async ({ child, closed }) => {
        if (child.pid && child.exitCode === null && child.signalCode === null) {
          child.kill('SIGKILL');
        }
        await closed;
      }));
    },
  });

  function launch(script, args, { execPath = process.execPath } = {}) {
    const child = fork(script, args, {
      execPath, execArgv: [], windowsHide: true, silent: true,
    });
    let error;
    let stderr = '';
    child.on('error', failure => { error ??= failure; });
    child.stdout?.resume();
    child.stderr?.on('data', chunk => {
      stderr = (stderr + chunk).slice(-4000);
    });
    // A failed launch emits close without exit.
    const closed = new Promise(resolve => {
      child.once('close', (code, signal) => resolve({ code, signal, error, stderr }));
    });
    const owned = { child, closed };
    children.push(owned);
    return owned;
  }

  return { dir, launch };
}

export async function crashCheckpoint({ child, closed }, key, checkpoint) {
  const ready = Promise.withResolvers();
  const message = value => {
    if (value?.[key] === checkpoint) {
      ready.resolve(value);
    }
  };
  child.on('message', message);
  const timer = setTimeout(() => {
    ready.reject(Error(`Synthetic child did not reach ${checkpoint}.`));
  }, 10000);

  try {
    return await Promise.race([
      ready.promise,
      closed.then(({ code, signal, error, stderr }) => {
        const reason = signal ?? code;
        const detail = stderr ? '\n' + stderr.trim() : '';
        throw error ?? Error(`Child closed before ${checkpoint} (${reason}).${detail}`);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    child.off('message', message);
  }
}
