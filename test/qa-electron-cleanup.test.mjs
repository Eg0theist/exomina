import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import * as qaRendered from '../scripts/qa-rendered-output.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const electronExecutable = require('electron');

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

async function waitForExit(pid, timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) {
      return true;
    }
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  return !isAlive(pid);
}

function forceCleanupPid(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || !isAlive(pid)) {
    return Promise.resolve();
  }
  if (process.platform === 'win32') {
    const killer = spawn(
      path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'),
      ['/PID', String(pid), '/T', '/F'],
      {windowsHide: true, stdio: 'ignore', shell: false},
    );
    return new Promise(resolve => {
      killer.once('close', resolve);
      killer.once('error', () => {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {}
        resolve();
      });
    });
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {}
  return Promise.resolve();
}

test('closeRenderedQa terminates shell-wrapped grandchild processes on Windows', async t => {
  const inlineCode = "console.log('GRANDCHILD_PID=' + process.pid); setInterval(() => {}, 60000);";
  const child = process.platform === 'win32'
    ? spawn(`"${process.execPath}" -e "${inlineCode}"`, [], {
        shell: true,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    : spawn(process.execPath, ['-e', inlineCode], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
  let grandchildPid = null;
  t.after(async () => {
    await forceCleanupPid(grandchildPid);
    await forceCleanupPid(child.pid);
  });

  grandchildPid = await new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error('Timed out waiting for grandchild PID')), 5000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      buffer += chunk;
      const match = /GRANDCHILD_PID=(\d+)/.exec(buffer);
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
    child.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', code => {
      clearTimeout(timer);
      reject(new Error('Child exited early with code ' + code));
    });
  });

  assert.ok(isAlive(grandchildPid), 'grandchild process must be running before teardown');
  const app = {
    async evaluate() {},
    async close() {
      throw new Error('Synthetic Electron close failure');
    },
  };
  const report = {passed: true};
  await qaRendered.closeRenderedQa(app, child, report);

  const exited = await waitForExit(grandchildPid, 2500);
  assert.equal(exited, true, 'closeRenderedQa must terminate the full process tree, not only cmd.exe');
});

test('QA_HEADLESS_LAUNCHER_GUARD exits cleanly on EPIPE, uncaughtException, and showErrorBox', {
  timeout: 45000,
}, async t => {
  assert.equal(typeof qaRendered.QA_HEADLESS_LAUNCHER_GUARD, 'string');
  assert.ok(qaRendered.QA_HEADLESS_LAUNCHER_GUARD.length > 0);

  const dir = await mkdtemp(path.join(tmpdir(), 'exomina-qa-guard-'));
  t.after(() => rm(dir, {recursive: true, force: true}));

  const env = {...process.env};
  delete env.ELECTRON_RUN_AS_NODE;

  async function runElectronFixture(name, body, {destroyPipesOnReady = false} = {}) {
    const profile = path.join(dir, name + '-profile');
    const script = path.join(dir, name + '.cjs');
    await writeFile(script, [
      qaRendered.QA_HEADLESS_LAUNCHER_GUARD,
      "const {app, dialog} = require('electron');",
      `app.setPath('userData', ${JSON.stringify(profile)});`,
      `app.setPath('sessionData', ${JSON.stringify(profile)});`,
      "app.on('window-all-closed', () => {});",
      // Trigger the broken-pipe fault only after Electron finishes initializing.
      // Otherwise app.exit can race native startup before the test owns its pipes.
      'app.whenReady().then(() => {',
      body,
      '});',
    ].join('\n'), 'utf8');

    const child = spawn(electronExecutable, [script], {
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    t.after(() => forceCleanupPid(child.pid));

    let stdout = '';
    let stderr = '';
    let destroyed = false;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      stdout += chunk;
      if (destroyPipesOnReady && !destroyed && stdout.includes('READY')) {
        destroyed = true;
        child.stdout.destroy();
        child.stderr.destroy();
      }
    });
    child.stderr.on('data', chunk => {
      stderr += chunk;
    });

    const [code, signal] = await once(child, 'exit', {signal: AbortSignal.timeout(10000)});
    return {code, signal, stdout, stderr};
  }

  const epipeResult = await runElectronFixture(
    'epipe',
    [
      "process.stdout.write('READY\\n');",
      "setInterval(() => { console.error('synthetic-epipe-write'); }, 50);",
    ].join('\n'),
    {destroyPipesOnReady: true},
  );
  assert.equal(epipeResult.code, 1, 'Electron must exit with code 1 when stderr pipe breaks');

  const uncaughtResult = await runElectronFixture(
    'uncaught',
    "setTimeout(() => { throw new Error('Synthetic uncaught main exception'); }, 50);",
  );
  assert.equal(uncaughtResult.code, 1, 'Electron must exit with code 1 on uncaughtException');
  assert.match(uncaughtResult.stderr, /Synthetic uncaught main exception/);

  const errorBoxResult = await runElectronFixture(
    'errorbox',
    [
      "process.stdout.write('READY\\n');",
      "setTimeout(() => { dialog.showErrorBox('Synthetic Error', 'Broken pipe body'); }, 150);",
    ].join('\n'),
    {destroyPipesOnReady: true},
  );
  assert.equal(errorBoxResult.code, 1, 'dialog.showErrorBox must exit 1 even when stderr is broken');
});

test('Playwright Electron QA scripts use tree-kill and qa-mcp-session guards headless errors', async () => {
  const scriptsDir = path.join(root, 'scripts');
  const files = (await readdir(scriptsDir))
    .filter(name => name.startsWith('qa-') && name.endsWith('.mjs'))
    .sort();
  const rawKillOffenders = [];
  for (const name of files) {
    const source = await readFile(path.join(scriptsDir, name), 'utf8');
    const usesPlaywrightElectron = (/_electron|playwright/.test(source)) && /\.launch\(/.test(source);
    if (!usesPlaywrightElectron) {
      continue;
    }
    if (/\.process\(\)\.kill\(|child\.kill\(/.test(source)) {
      rawKillOffenders.push(name);
    }
  }
  assert.deepEqual(
    rawKillOffenders,
    [],
    'Playwright Electron QA scripts must use killQaProcessTree instead of raw .kill()',
  );

  const mcpSource = await readFile(path.join(scriptsDir, 'qa-mcp-session.mjs'), 'utf8');
  assert.match(mcpSource, /QA_HEADLESS_LAUNCHER_GUARD/);
});
