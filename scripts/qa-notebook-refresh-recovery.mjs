// Production-built Notes panel in a hidden window over the real Scratchpad and
// a journaled Store in a temp profile. IPC, model replies and the clock are
// synthetic, so the hour-scale recovery schedule runs in seconds.
// Usage: node scripts/qa-notebook-refresh-recovery.mjs [--keep]
import {build} from 'vite';
import {_electron} from 'playwright';
import {mkdtemp, mkdir, writeFile, rm, lstat} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {Store} from '../desktop/store.mjs';
import {Scratchpad} from '../desktop/scratchpad.mjs';
import {UpdateRestartGuard} from '../desktop/update-restart-guard.mjs';
import {killQaProcessTree, QA_HEADLESS_LAUNCHER_GUARD} from './qa-rendered-output.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LEGACY_REASON = 'Overview refresh failed: The AI returned an unreadable notebook '
  + 'overview. Your notes are unchanged.. Use Refresh overview to try again.';
const STYLES = ['theme.css', 'styles.css', 'mobile.css', 'refresh.css',
  'shell-redesign.css', 'views-redesign.css'];

function answer(request) {
  if (request.stage === 'group') {
    return {text: JSON.stringify({
      overview: 'Synthetic overview.',
      groups: [{title: 'Ideas', summary: 'Ideas.', itemIds: request.items.map(item => item.id)}],
    })};
  }
  return {text: JSON.stringify({
    overview: 'Synthetic overview.',
    groups: [{title: 'Ideas', summary: 'Ideas.', items: request.parts.map(part => ({
      sourceId: part.id, title: 'Idea', summary: 'A synthetic idea.',
      quote: part.text.slice(0, 80),
    }))}],
  })};
}

const unreadable = () => ({text: 'not json'});

async function buildRenderer(output) {
  const normalize = file => JSON.stringify(path.join(root, 'src', file).replaceAll('\\', '/'));
  const native = `window.qaListeners = new Set();
window.qaEmit = event => { for (const fn of window.qaListeners) fn(event); };
window.studio = {
  invoke: async (method, payload = {}) => {
    const reply = await window.qaCall({method, payload});
    if (reply.error) throw Error(reply.error);
    return reply.value;
  },
  onEvent: fn => { window.qaListeners.add(fn); return () => window.qaListeners.delete(fn); },
};`;
  const entry = `import 'qa-native';
import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import Scratchpad from ${normalize('Scratchpad.jsx')};
${STYLES.map(file => `import ${normalize(file)};`).join('\n')}
function Harness() {
  const [generation, setGeneration] = useState(0);
  window.qaReset = () => setGeneration(value => value + 1);
  return React.createElement(Scratchpad, {
    key: generation, embedded: true, workspace: 'Synthetic workspace',
    providers: [{id: 'synthetic', name: 'Synthetic AI', mode: 'subscription'}],
    connections: [{id: 'synthetic', connected: true}],
    onInsert: () => {}, onOpenChat: () => {},
  });
}
createRoot(document.getElementById('root')).render(React.createElement(Harness));`;
  const modules = {'\0qa-native': native, '\0qa-entry': entry};
  const outDir = path.join(output, 'renderer');
  await build({
    root, configFile: false, logLevel: 'error',
    plugins: [{
      name: 'notebook-recovery-entry',
      resolveId: id => (['qa-native', 'qa-entry'].includes(id) ? '\0' + id : undefined),
      load: id => modules[id],
    }],
    build: {outDir, rollupOptions: {input: 'qa-entry', output: {
      format: 'iife', entryFileNames: 'entry.js', assetFileNames: '[name][extname]',
    }}},
  });
  const html = '<!doctype html><html data-theme="nocturne"><head><meta charset="utf-8">'
    + '<link rel="stylesheet" href="style.css"></head><body><div id="root"></div>'
    + '<script src="entry.js"></script></body></html>';
  await writeFile(path.join(outDir, 'index.html'), html);
  return path.join(outDir, 'index.html');
}

export async function qualifyNotebookRefreshRecovery({keep = false} = {}) {
  const output = await mkdtemp(path.join(os.tmpdir(), 'exomina-notebook-recovery-ui-'));
  const data = path.join(output, 'data');
  const report = {
    output,
    scope: 'Production-built Notes panel in hidden Electron over the real Scratchpad and '
      + 'journaled Store in a temp profile. Synthetic IPC, model replies and clock. '
      + 'Full App/main routing and real subscriptions are not exercised.',
    checks: {}, observed: {}, errors: [],
  };
  const clock = {t: Date.parse('2026-11-20T09:00:00Z')};
  const calls = [];
  let reply = answer;
  let app, page, pad, watchdog, handover, beforeConfigure, releaseReply;

  const notify = () => {
    if (page && !page.isClosed()) {
      void page.evaluate(() => window.qaEmit?.({type: 'notes.changed'})).catch(() => {});
    }
  };
  const open = async () => {
    const store = new Store(data, {journal: true});
    await store.init();
    const guard = new UpdateRestartGuard({launch: async () => {}, finish: () => {}});
    return new Scratchpad({
      store, emit: notify, available: () => true,
      organizationProvider: () => 'synthetic', now: () => new Date(clock.t),
      updating: () => guard.handingOver || guard.completed,
      admitPlanning: task => {
        if (handover) {
          handover.resolve(guard.run(null));
          handover = null;
        }
        return guard.work(task);
      },
      choose: async request => {
        calls.push(clock.t);
        return reply(request);
      },
    });
  };
  // A restart: close the service, reopen the Store from disk and remount the panel.
  const restart = async () => {
    pad.close();
    await pad.organizer.pending;
    await pad.store.queue;
    pad = await open();
    pad.start();
    await page.evaluate(() => window.qaReset());
    await page.getByRole('button', {name: 'Overview', exact: true}).click();
  };
  const invoke = async ({method, payload = {}}) => {
    const organizer = pad.organizer;
    const routes = {
      'notes.view': () => pad.view(),
      'notes.save': () => pad.update(payload),
      'notes.organization.refresh': () => organizer.refresh(payload),
      'notes.organization.configure': async () => {
        await beforeConfigure?.();
        return organizer.configure(payload);
      },
      'notes.organization.prepare': () => organizer.prepare(payload),
      'notes.organization.apply': () => organizer.apply(payload),
      'notes.organization.discard': () => organizer.discard(payload),
      'notes.organization.undo': () => organizer.undo(),
      'notes.organization.stop': () => organizer.stop(),
    };
    try {
      if (!routes[method]) {
        throw Error('Unexpected fixture IPC: ' + method);
      }
      return {value: structuredClone(await routes[method]())};
    } catch (error) {
      return {error: error.message};
    }
  };
  // The production 30 s interval calls this same Scratchpad.tick.
  const tickAt = async time => {
    clock.t = time;
    await pad.tick();
    await pad.organizer.pending;
  };
  const statusLine = () => page.locator('.notebook-progress[role="status"]');
  const shown = async expected => {
    const line = statusLine();
    await line.filter({hasText: expected}).waitFor();
    return (await line.innerText()).trim();
  };

  try {
    // An older build saved this failure pause with no retry record.
    pad = await open();
    const created = await pad.create();
    const note = await pad.update({
      ...created, title: 'Product', text: 'Keep the layout clear.', allowAI: true,
    });
    await pad.organizer.prepare({provider: 'synthetic'});
    await pad.organizer.pending;
    await pad.organizer.apply({id: pad.view().organization.proposal.id});
    await pad.update({...pad.view().notes.find(item => item.id === note.id),
      text: 'A revised layout idea.'});
    Object.assign(pad.data().organization, {
      pausedSignature: pad.organizer.fingerprint(), pauseReason: LEGACY_REASON,
    });
    delete pad.data().organization.pauseRetry;
    await pad.save();
    calls.length = 0;
    pad.close();
    await pad.store.queue;

    const html = await buildRenderer(output);
    await mkdir(path.join(output, 'profile'));
    const launcher = path.join(output, 'launcher.cjs');
    await writeFile(launcher, `${QA_HEADLESS_LAUNCHER_GUARD}
const {app, BrowserWindow, session} = require('electron');
app.setPath('userData', ${JSON.stringify(path.join(output, 'profile'))});
app.whenReady().then(() => {
  session.defaultSession.webRequest.onBeforeRequest(
    (details, callback) => callback({cancel: /^https?:/.test(details.url)}));
  new BrowserWindow({show: false, width: 760, height: 900,
    webPreferences: {backgroundThrottling: false}}).loadFile(${JSON.stringify(html)});
});`);
    const env = {...process.env};
    delete env.ELECTRON_RUN_AS_NODE;
    for (const key of Object.keys(env)) {
      if (/token|secret|password|api_?key|credential|authorization/i.test(key)) {
        delete env[key];
      }
    }
    app = await _electron.launch({args: [launcher], cwd: root, env, timeout: 30000});
    watchdog = setTimeout(() => killQaProcessTree(app.process()), 150000);
    page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => report.errors.push(error.message));
    await page.exposeFunction('qaCall', invoke);
    // The first start of the new build over the legacy pause.
    pad = await open();
    pad.start();
    await page.reload();
    await page.getByRole('button', {name: 'Overview', exact: true}).click();

    report.observed.legacyBeforeTick = await shown('Use Refresh overview to try again');
    assert.equal(calls.length, 0, 'start alone dispatches nothing');
    reply = unreadable;
    await tickAt(clock.t);
    assert.equal(calls.length, 1, 'the first tick retries a legacy failure pause');
    const legacyRetry = await shown('retries automatically after');
    report.observed.legacyAfterFirstTick = legacyRetry;
    assert.doesNotMatch(legacyRetry, /\.\./);
    report.checks.legacyPauseRetriesOnFirstTickAndShowsSchedule = true;

    const legacyAt = clock.t;
    await tickAt(legacyAt + 6 * HOUR - 1);
    assert.equal(calls.length, 1);
    await restart();
    report.observed.scheduleAfterRestart = await shown('retries automatically after');
    reply = answer;
    await tickAt(legacyAt + 6 * HOUR);
    assert.equal(calls.length, 2, 'the scheduled retry runs once after a restart');
    report.observed.afterSuccessfulRecovery = await shown('Overview is up to date.');
    await page.getByRole('heading', {name: 'Your organized notebook'}).waitFor();
    assert.equal(await page.locator('.notebook-stale').count(), 0);
    report.checks.scheduledRetrySurvivesRestartAndAppliesLatestNotes = true;

    // A fresh failure from an edit, through the panel's own save route.
    reply = unreadable;
    await page.getByRole('button', {name: 'Your notes', exact: true}).click();
    const editor = page.getByRole('textbox', {name: 'Note text', exact: true});
    await editor.fill('A newer layout idea.');
    const deadline = Date.now() + 15000;
    while (calls.length < 3 && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(calls.length, 3, 'the edit dispatches one automatic refresh');
    await pad.organizer.pending;
    const failedAt = clock.t;
    await page.getByRole('button', {name: 'Overview', exact: true}).click();
    report.observed.freshFailure = await shown('retries automatically after');
    report.observed.freshFailureNextAt = new Date(failedAt + HOUR).toISOString();
    await tickAt(failedAt + HOUR - 1);
    assert.equal(calls.length, 3, 'no retry before one hour');
    const due = [failedAt + HOUR];
    due.push(due[0] + 6 * HOUR, due[0] + 6 * HOUR + DAY);
    for (const [index, time] of due.entries()) {
      if (index === 2) {
        // Enter the handover after the claim saves, before planning admission.
        const completion = Promise.withResolvers();
        handover = completion;
        const slot = structuredClone(pad.data().organization.pauseRetry);
        await tickAt(time);
        assert.equal(handover, null, 'the fixture starts the synthetic handover');
        assert.equal(calls.length, 5, 'handover refuses the due request before dispatch');
        report.observed.updateWait = await shown('waiting for the approved update');
        await completion.promise;
        await restart();
        assert.deepEqual(pad.data().organization.pauseRetry, slot);
        report.checks.finalRecoveryRemainsDueAfterUpdateHandover = true;
      }
      await tickAt(time);
      assert.equal(calls.length, 4 + index, `recovery ${index + 1} dispatches once`);
      if (index === 1) {
        await restart();
      }
    }
    report.observed.afterThreeRecoveries = await shown('Automatic retries stopped after 3.');
    for (let time = clock.t + HOUR; time <= due[2] + 7 * DAY; time += HOUR) {
      await tickAt(time);
    }
    assert.equal(calls.length, 6, 'no automatic request for seven days after three recoveries');
    report.checks.freshFailureRecoversAtOneSixAndTwentyFourHoursThenStops = true;

    reply = answer;
    await page.locator('.notebook-setup>summary').click();
    report.observed.autoRefreshHint = (await page.locator('.notebook-setup .scratchpad-check')
      .innerText()).trim();
    await page.getByRole('button', {name: 'Refresh overview', exact: true}).click();
    report.observed.afterManualRefresh = await shown('Overview is up to date.');
    assert.equal(calls.length, 7);
    report.checks.manualRefreshStillAvailableAfterRetriesStop = true;

    // The automatic refresh starts after the click, before the host receives the toggle.
    const active = pad.organizer;
    active.refreshDelay = 60_000;
    const updated = await pad.update({
      ...pad.view().notes.find(item => item.id === note.id), text: 'Final layout idea.',
    });
    await shown('Overview refresh is pending.');
    const checkbox = page.getByRole('checkbox', {name: 'Keep overview up to date'});
    assert.equal(await checkbox.isChecked(), true);

    const entered = Promise.withResolvers();
    const held = Promise.withResolvers();
    releaseReply = held.resolve;
    reply = async request => {
      entered.resolve();
      await held.promise;
      return answer(request);
    };
    beforeConfigure = async () => {
      beforeConfigure = null;
      clearTimeout(active.refreshTimer);
      active.refreshTimer = null;
      assert.equal(await active.tick(), true);
      await entered.promise;
    };
    const refusal = 'Synthetic Overview settings save rejected.';
    const save = pad.store.save.bind(pad.store);
    let rejectedSaves = 0;
    pad.store.save = (...args) => {
      if (pad.data().organization.autoRefresh === false) {
        rejectedSaves++;
        return Promise.reject(Error(refusal));
      }
      return save(...args);
    };

    await checkbox.click();
    await page.getByRole('alert').filter({hasText: refusal}).waitFor();
    assert.equal(await checkbox.isChecked(), true);
    assert.equal(calls.length, 8);
    held.resolve();
    await active.pending;
    await pad.store.queue;
    assert.equal(rejectedSaves, 1);
    assert.equal(pad.data().organization.pausedSignature ?? null, null);
    assert.ok(pad.data().organization.applied.sources[0].revision < updated.revision);

    reply = answer;
    await restart();
    report.observed.rejectedDisableAfterRestart = await shown('Overview refresh is pending.');
    clearTimeout(pad.organizer.refreshTimer);
    pad.organizer.refreshTimer = null;
    await tickAt(clock.t);
    report.observed.rejectedDisableRecovery = await shown('Overview is up to date.');
    assert.equal(calls.length, 9);
    assert.deepEqual(pad.data().organization.applied.sources,
      [{id: updated.id, revision: updated.revision}]);
    assert.equal(await page.locator('.notebook-stale').count(), 0);
    report.checks.rejectedLiveDisableRefreshesAfterRestart = true;

    const layout = await page.evaluate(() => ({
      width: innerWidth, scrollWidth: document.documentElement.scrollWidth,
    }));
    assert.ok(layout.scrollWidth <= layout.width, JSON.stringify(layout));
    if (keep) {
      await page.screenshot({path: path.join(output, 'overview.png')});
    }
    report.calls = calls.map(time => new Date(time).toISOString());
    report.passed = report.errors.length === 0;
  } catch (error) {
    report.failure = error.stack;
    report.passed = false;
    report.calls = calls.map(time => new Date(time).toISOString());
    if (keep && page && !page.isClosed()) {
      await page.screenshot({path: path.join(output, 'failure.png')}).catch(() => {});
    }
  } finally {
    clearTimeout(watchdog);
    pad?.close();
    releaseReply?.();
    await pad?.organizer.pending;
    await pad?.store.queue;
    if (app) {
      await app.close().catch(async error => {
        await killQaProcessTree(app.process());
        report.closeError = error.message;
        report.passed = false;
      });
    }
    if (!keep) {
      assert.equal(path.dirname(output), path.resolve(os.tmpdir()));
      const info = await lstat(output);
      assert.ok(info.isDirectory() && !info.isSymbolicLink());
      await rm(output, {recursive: true, force: true, maxRetries: 0});
      report.scratchRemoved = true;
    }
  }
  return report;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const report = await qualifyNotebookRefreshRecovery({keep: process.argv.includes('--keep')});
  console.log('QA_REPORT ' + JSON.stringify(report, null, 2));
  if (!report.passed) {
    process.exitCode = 1;
  }
}
