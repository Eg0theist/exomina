import {spawn} from 'node:child_process';
import {mkdirSync, mkdtempSync} from 'node:fs';
import {once} from 'node:events';
import {lstat, mkdir, mkdtemp, rename, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

export async function buildQaRenderer(root, outDir) {
  const {build} = await import('vite');
  // Load the real config without staging a bundled copy in the dependency tree.
  await build({
    root,
    configLoader: 'native',
    cacheDir: path.join(path.dirname(outDir), 'vite-cache'),
    logLevel: 'error',
    build: {outDir},
  });
}

// Standalone Electron checks set both profile paths before app readiness.
export function prepareNativeQaProfile(app, prefix) {
  const output = mkdtempSync(path.join(tmpdir(), prefix));
  const profile = path.join(output, 'profile');
  mkdirSync(profile);
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  return {output, profile};
}

export async function createRenderedQaOutput(prefix, {
  destination,
  reportName = 'report.json',
} = {}) {
  const temporaryPrefix = path.join(tmpdir(), prefix);
  let output, scratch;
  if (destination) {
    output = path.resolve(destination);
    await mkdir(output, {recursive: true});
    scratch = await mkdtemp(temporaryPrefix);
  } else {
    output = await mkdtemp(temporaryPrefix);
    scratch = path.join(output, 'scratch');
    await mkdir(scratch);
  }
  const reportFile = path.join(output, reportName);
  return {
    output,
    scratch,
    reportFile,
    async finish(report) {
      const writeReport = () => writeFile(reportFile, JSON.stringify(report, null, 2) + '\n');
      await writeReport();
      if (report.passed !== true) {
        return;
      }
      // Each run owns this scratch directory. Preserve its evidence beside it.
      try {
        await rm(scratch, {recursive: true, force: true, maxRetries: 10, retryDelay: 100});
      } catch (error) {
        report.passed = false;
        report.cleanupError = error.message;
        await writeReport();
      }
    },
  };
}

// A fully disposable fixture has no artifacts to retain on success.
export async function createDisposableRenderedQaOutput(prefix, {splitScratch = false} = {}) {
  const output = await mkdtemp(path.join(tmpdir(), prefix));
  const scratch = splitScratch ? path.join(output, 'scratch') : output;
  if (splitScratch) {
    await mkdir(scratch);
  }
  const requireDirectory = async () => {
    if (!(await lstat(output)).isDirectory()) {
      throw Error('Rendered QA output was replaced: ' + output);
    }
  };

  return {
    output,
    scratch,
    async finish(report, {discardClosedScratch = false} = {}) {
      report.scratchRemoved = false;
      if (report.passed === true) {
        try {
          await requireDirectory();
          await rm(output, {recursive: true, force: true, maxRetries: 10, retryDelay: 100});
          report.scratchRemoved = true;
          return;
        } catch (error) {
          report.passed = false;
          report.cleanupError = error.message;
        }
      }
      const reportFile = path.join(output, 'report.json');
      const writeReport = file => writeFile(file, JSON.stringify(report, null, 2) + '\n', {
        flag: 'wx',
      });
      try {
        await requireDirectory();
        await writeReport(reportFile);
        if (splitScratch && discardClosedScratch) {
          // Publish the case evidence before removing the renderer and profile.
          try {
            await rm(scratch, {recursive: true, force: true, maxRetries: 10, retryDelay: 100});
            report.scratchRemoved = true;
          } catch (error) {
            report.cleanupError = error.message;
          }
          const revised = path.join(output, 'report-after-cleanup.json');
          await writeReport(revised);
          await rename(revised, reportFile);
        }
      } catch (error) {
        report.reportError = error.message;
      }
    },
  };
}

// Headless QA Electron launchers must never pop up interactive Win32 error dialogs
// or linger after the parent runner closes stdout/stderr (EPIPE).
export const QA_HEADLESS_LAUNCHER_GUARD = [
  '(() => {',
  "  const {app, dialog} = require('electron');",
  '  let exiting = false;',
  '  const stop = detail => {',
  '    if (exiting) return;',
  '    exiting = true;',
  "    if (detail) { try { process.stderr.write(detail + '\\n'); } catch {} }",
  '    try { app.exit(1); } catch { process.exit(1); }',
  '  };',
  '  for (const stream of [process.stdout, process.stderr]) {',
  "    stream?.on?.('error', error => {",
  "      if (error?.code === 'EPIPE' || error?.code === 'ERR_STREAM_DESTROYED') stop();",
  '    });',
  '  }',
  "  dialog.showErrorBox = (title, message) => stop((title || 'Error') + ': ' + (message || ''));",
  "  process.on('uncaughtException', error => stop(error?.stack || String(error)));",
  '})();',
].join('\n');

// On Windows, Playwright launches Electron via cmd.exe (shell: true), so child.kill()
// only terminates cmd.exe and orphans electron.exe. Terminate the full process tree.
export async function killQaProcessTree(child, {mainPid, timeoutMs = 5000} = {}) {
  const childRunning = Boolean(
    child && (child.exitCode === null || child.exitCode === undefined) && !child.signalCode,
  );
  const pids = [];
  if (childRunning && Number.isInteger(child.pid) && child.pid > 0) {
    pids.push(child.pid);
  }
  if (Number.isInteger(mainPid) && mainPid > 0 && !pids.includes(mainPid)) {
    pids.push(mainPid);
  }
  const errors = [];
  if (process.platform === 'win32') {
    if (pids.length === 0) {
      if (childRunning && typeof child.kill === 'function') {
        try {
          child.kill();
        } catch (error) {
          errors.push(error.message);
        }
      }
      return errors.join('\n');
    }
    const taskkill = path.win32.join(
      process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe',
    );
    await Promise.all(pids.map(pid => new Promise(resolve => {
      let settled = false;
      const done = () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const fallback = () => {
        try {
          if (pid === child?.pid && typeof child.kill === 'function') {
            child.kill();
          } else {
            process.kill(pid, 'SIGKILL');
          }
        } catch (error) {
          if (error.code !== 'ESRCH') {
            errors.push(error.message);
          }
        }
        done();
      };
      const timer = setTimeout(fallback, timeoutMs);
      timer.unref?.();
      try {
        const killer = spawn(taskkill, ['/PID', String(pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
          shell: false,
        });
        killer.once('close', done);
        killer.once('error', fallback);
      } catch {
        fallback();
      }
    })));
    return errors.join('\n');
  }
  if (childRunning && typeof child.kill === 'function') {
    try {
      child.kill('SIGKILL');
    } catch (error) {
      errors.push(error.message);
    }
  }
  if (Number.isInteger(mainPid) && mainPid > 0 && mainPid !== child?.pid) {
    try {
      process.kill(mainPid, 'SIGKILL');
    } catch (error) {
      if (error.code !== 'ESRCH') {
        errors.push(error.message);
      }
    }
  }
  return errors.join('\n');
}

async function waitForQaOperation(promise, timeoutMs, label) {
  if (timeoutMs === undefined) {
    return promise;
  }
  let timer;
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label + ' timed out')), timeoutMs);
    });
    return await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function closeQaElectron(app, child, timeoutMs) {
  try {
    await waitForQaOperation(app.close(), timeoutMs, 'Electron close');
    return '';
  } catch (error) {
    let message = 'Electron: ' + error.message;
    if (child?.exitCode === null && child.signalCode === null) {
      const stopError = await killQaProcessTree(child);
      if (stopError) {
        message += '\nElectron termination: ' + stopError;
      }
    }
    return message;
  }
}

// The backend must drain before Electron closes. Either failure invalidates the run.
export async function closeRenderedQa(app, child, report, timeoutMs) {
  const deadline = timeoutMs === undefined ? undefined : performance.now() + timeoutMs;
  try {
    await waitForQaOperation(
      app.evaluate(() => globalThis.qa.close()), timeoutMs, 'Synthetic services drain',
    );
  } catch (error) {
    report.passed = false;
    report.closeError = 'Synthetic services: ' + error.message;
  }
  const remainingMs = deadline === undefined
    ? undefined
    : Math.max(1, deadline - performance.now());
  const closeError = await closeQaElectron(app, child, remainingMs);
  if (closeError) {
    report.passed = false;
    report.closeError = [report.closeError, closeError].filter(Boolean).join('\n');
  }
}

async function observeQaElectronExit(child, timeoutMs = 3000) {
  if (!child) {
    return {closed: false, exit: null, exitError: 'Electron process handle is unavailable'};
  }
  const errors = [];
  if (child.exitCode === null && child.signalCode === null) {
    try {
      await once(child, 'exit', {signal: AbortSignal.timeout(timeoutMs)});
    } catch (error) {
      errors.push('Electron exit was not observed: ' + error.message);
    }
  }
  const exit = {code: child.exitCode, signal: child.signalCode};
  const closed = exit.code !== null || exit.signal !== null;
  if (closed && exit.code !== 0) {
    const status = exit.signal ? 'signal ' + exit.signal : 'code ' + exit.code;
    errors.push('Electron exited with ' + status);
  }
  return {closed, exit, exitError: errors.join('\n')};
}

export async function finishRenderedQaRecovery(run, report, {
  app, child = app?.process(), closeTimeoutMs, exitTimeoutMs,
}) {
  report.childExitConfirmed = false;
  let discardClosedScratch = false;
  if (app) {
    await closeRenderedQa(app, child, report, closeTimeoutMs);
    const {closed, exit, exitError} = await observeQaElectronExit(child, exitTimeoutMs);
    report.childExitConfirmed = closed;
    report.childExit = exit;
    if (exitError) {
      report.exitError = exitError;
    }
    discardClosedScratch = closed && !report.closeError && !exitError;
  }
  report.passed = report.passed === true && report.childExitConfirmed && discardClosedScratch;
  await run.finish(report, {discardClosedScratch});
}

export async function finishRenderedQaMatrix(run, report, {
  app, page, server, failure, closeTimeoutMs,
}) {
  if (failure) {
    report.failure = failure.stack || String(failure);
    if (page) {
      try {
        await page.screenshot({path: path.join(run.output, 'failure.png'), timeout: 3000});
      } catch (error) {
        report.captureError = error?.message || String(error);
      }
    }
  }
  if (app) {
    const child = app.process();
    const closeError = await closeQaElectron(app, child, closeTimeoutMs);
    const {closed, exit, exitError} = await observeQaElectronExit(child);
    if (closeError || exitError) {
      report.closeError = [closeError, exitError].filter(Boolean).join('\n');
    }
    report.closed = closed;
    report.exit = exit;
  }
  if (server) {
    try {
      await server.close();
      report.serverClosed = true;
    } catch (error) {
      report.serverClosed = false;
      report.serverCloseError = 'Fixture server: ' + error.message;
    }
  }
  const discardClosedScratch = report.closed === true && !report.serverCloseError;
  report.passed = discardClosedScratch && !failure && !report.closeError;
  try {
    await run.finish(report, {discardClosedScratch});
  } catch (error) {
    report.passed = false;
    report.reportError = error.message;
  }
  if (report.passed) {
    return report;
  }
  const detail = [
    failure?.message, report.closeError, report.serverCloseError,
    report.cleanupError && 'Scratch cleanup: ' + report.cleanupError,
    report.reportError && 'QA report write: ' + report.reportError,
    'QA report: ' + (run.reportFile ?? path.join(run.output, 'report.json')),
  ].filter(Boolean).join('\n');
  throw new Error(detail, {cause: failure});
}
