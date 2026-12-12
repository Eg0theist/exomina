// Exercises the built tutorials in a hidden window with a signed-out synthetic backend.
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { _electron as electron } from 'playwright';
import { buildQaRenderer } from './qa-rendered-output.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

async function bundleSizes(renderer) {
  const assets = path.join(renderer, 'assets');
  const sizes = { js: { bytes: 0, gzip: 0 }, css: { bytes: 0, gzip: 0 } };
  for (const filename of await readdir(assets)) {
    const kind = path.extname(filename).slice(1);
    if (kind !== 'js' && kind !== 'css') continue;
    const bytes = await readFile(path.join(assets, filename));
    sizes[kind].bytes += bytes.length;
    sizes[kind].gzip += gzipSync(bytes).length;
  }
  return sizes;
}

export async function withTutorialRenderer({ size, measure = false }, run) {
  const output = await mkdtemp(path.join(tmpdir(), 'exomina-tutorial-demos-'));
  let app;
  try {
    const renderer = path.join(output, 'renderer');
    const started = performance.now();
    await buildQaRenderer(root, renderer);
    const buildMs = Math.round(performance.now() - started);
    const bundles = measure ? await bundleSizes(renderer) : undefined;
    const launcher = path.join(output, 'launcher.cjs');
    const backend = pathToFileURL(path.join(root, 'scripts/qa-context-dialogs-backend.mjs')).href;
    const [width, height] = size;
    await writeFile(launcher, `const { app, BrowserWindow, ipcMain, session } = require('electron');
app.setPath('userData', ${JSON.stringify(path.join(output, 'browser'))});
app.commandLine.appendSwitch('mute-audio');
globalThis.tutorialQA = { methods: [], http: 0, permissions: 0, windowOpens: 0 };
app.whenReady().then(async () => {
  const log = globalThis.tutorialQA;
  session.defaultSession.webRequest.onBeforeRequest((request, done) => {
    const cancel = /^https?:/.test(request.url);
    if (cancel) log.http++;
    done({ cancel });
  });
  session.defaultSession.setPermissionRequestHandler((_window, _permission, done) => {
    log.permissions++;
    done(false);
  });

  const { contextDialogsBackend } = await import(${JSON.stringify(backend)});
  let window;
  const qa = await contextDialogsBackend({
    profile: ${JSON.stringify(path.join(output, 'data'))},
    emit: event => window?.webContents.send('studio:event', event)
  });
  window = new BrowserWindow({
    show: false, width: ${width}, height: ${height},
    webPreferences: {
      preload: ${JSON.stringify(path.join(root, 'desktop/preload.cjs'))},
      contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false
    }
  });
  window.webContents.setWindowOpenHandler(() => {
    log.windowOpens++;
    return { action: 'deny' };
  });
  ipcMain.handle('studio:invoke', async (event, method, payload) => {
    if (event.sender !== window.webContents || event.senderFrame?.parent !== null) {
      throw Error('Unexpected tutorial QA sender');
    }
    log.methods.push(method);
    const result = await qa.invoke(method, payload);
    return method === 'bootstrap' ? { ...result, conversations: [], connections: [] } : result;
  });
  await window.loadFile(${JSON.stringify(path.join(renderer, 'index.html'))});
}).catch(error => {
  console.error(error);
  app.exit(1);
});`);

    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    for (const key of Object.keys(env)) {
      if (/token|secret|password|api_?key|credential|authorization/i.test(key)) delete env[key];
    }

    const launchStarted = performance.now();
    app = await electron.launch({ args: [launcher], cwd: root, env, timeout: 20000 });
    const page = await app.firstWindow();
    page.setDefaultTimeout(6500);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.getByRole('heading', { name: 'What do you want to get done?', exact: true }).waitFor();
    const startupMs = Math.round(performance.now() - launchStarted);
    const opened = performance.now();
    const logStart = await app.evaluate(() => globalThis.tutorialQA.methods.length);
    await page.getByRole('button', { name: 'Getting started', exact: true }).click();
    const region = page.getByRole('region', { name: 'Quick illustrated demos', exact: true });
    await region.waitFor();
    const openMs = Math.round(performance.now() - opened);
    const metrics = { buildMs, startupMs, openMs, bundles };
    const evidence = await run({ app, page, region, output, metrics });
    const log = await app.evaluate((_electron, start) => {
      const { methods, http, permissions, windowOpens } = globalThis.tutorialQA;
      return { methods: methods.slice(start), http, permissions, windowOpens };
    }, logStart);
    assert.ok(log.methods.every(method => method === 'app.inspection.report'), JSON.stringify(log.methods));
    assert.deepEqual({ http: log.http, permissions: log.permissions, windowOpens: log.windowOpens, errors },
      { http: 0, permissions: 0, windowOpens: 0, errors: [] });
    return { metrics, log, evidence };
  } finally {
    try {
      await app?.close();
    } finally {
      await rm(output, { recursive: true, force: true });
    }
  }
}

export function hasAccessibleText(snapshot, value) {
  return snapshot.split('\n').some(line => {
    const text = /^\s*-\s+[\w-]+: (.+)$/.exec(line)?.[1];
    return text === value || text === JSON.stringify(value);
  });
}

export async function checkSceneText(stage, scene, exampleInTree = true) {
  await stage.getByRole('heading', { name: scene.title, exact: true }).waitFor();
  for (const value of [scene.caption, scene.label, scene.detail]) {
    assert.ok(await stage.getByText(value, { exact: true }).isVisible(), value);
  }
  const snapshot = await stage.ariaSnapshot();
  assert.ok(hasAccessibleText(snapshot, scene.caption), snapshot);
  assert.equal(hasAccessibleText(snapshot, 'Example ' + scene.label), exampleInTree, snapshot);
  assert.equal(hasAccessibleText(snapshot, scene.detail), exampleInTree, snapshot);
}

export async function checkTranscript(details, scenes) {
  const rows = details.getByRole('listitem');
  assert.equal(await rows.count(), scenes.length);
  for (const [index, scene] of scenes.entries()) {
    const row = rows.nth(index);
    await row.getByRole('heading', { name: scene.title, exact: true }).waitFor();
    const snapshot = await row.ariaSnapshot();
    for (const value of [scene.caption, scene.label, scene.detail]) {
      assert.ok(await row.getByText(value, { exact: true }).isVisible(), value);
      assert.ok(hasAccessibleText(snapshot, value), snapshot);
    }
  }
}
