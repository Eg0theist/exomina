// Production Library, real Workbench, and a hidden synthetic Electron profile.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { archiveView } from '../desktop/automation-archive-view.mjs';
import { windowLibrary } from '../desktop/chat-window-view.mjs';
import { Store } from '../desktop/store.mjs';
import {
  buildQaRenderer, createDisposableRenderedQaOutput, finishRenderedQaMatrix,
  killQaProcessTree, QA_HEADLESS_LAUNCHER_GUARD,
} from './qa-rendered-output.mjs';
import { loadRunLimitCases, runLimitRecord, seedRunLimitCase, unchangedScheduleFields } from '../test/support/schedule-run-limit-fixture.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const script = fileURLToPath(import.meta.url);
const ready = { ready: true, mode: 'standard', protected: false, supported: true, needsRecovery: false };
const listReads = new Set(['workspace.window.list', 'features.hosts', 'themes.list', 'themes.live', 'scratchpad.list', 'notes.list', 'memory.list', 'memory.search']);
const objectReads = new Set(['window.chat', 'window.hud', 'workspace.browser.owner', 'app.inspection.report', 'browser.status',
  'browser.show', 'memory.quality', 'chat.queue.copy', 'diagnostics.chatScroll', 'data.exportInfo', 'clientScope.view']);
// This upper-bound wording check is separate from the frozen before/after matrix.
const maxedOutEditor = {
  id: 'exhausted-at-maximum',
  task: { frequency: 'interval', intervalMinutes: 60, maxRuns: 100, runsStarted: 100, watch: true, enabled: false },
  editor: {
    initial: 'continuous-blocked', edit: { name: 'Renamed maximum fixture' },
    draft: 'continuous-blocked', reopen: [60, 100, 100, false]
  }
};

export async function scheduleRunLimitBackend(profile) {
  const fixture = JSON.parse(await loadRunLimitCases());
  const store = new Store(profile, { workspace: path.join(profile, 'workspace') });
  Object.assign(store.state.settings, {
    provider: 'codex', model: 'auto', interfaceView: 'advanced', autoTitle: false, autoUpdate: false, closeToTray: false,
    memoryEnabled: false, chatMemoryEnabled: false, chatMemorySummaries: false, browserEnabled: false, desktopEnabled: false,
    attentionNotifications: false, decisionLayer: { enabled: false }, agent: { enabled: false }, sounds: { enabled: false },
    appearance: { motion: 'reduced', companionEnabled: false }
  });
  const unexpected = [];
  let current, taskId, saves, revision = 0;
  return {
    async seed(caseId) {
      const journey = caseId === maxedOutEditor.id ? maxedOutEditor : fixture.cases.find(caseItem => caseItem.id === caseId);
      current = await seedRunLimitCase(fixture, journey, store);
      taskId = current.task.id;
      saves = 0;
      revision++;
    },
    snapshot() {
      return structuredClone({ task: store.state.schedules.find(task => task.id === taskId), saves, ...current.counters });
    },
    unexpected,
    async invoke(method, payload = {}) {
      if (listReads.has(method)) return [];
      if (objectReads.has(method)) return {};
      switch (method) {
        case 'security.status': return ready;
        case 'bootstrap': return {
          settings: store.state.settings, providers: [{ id: 'codex', mode: 'subscription', name: 'Synthetic AI' }],
          connections: [{ id: 'codex', connected: true, available: true }],
          providerModels: { codex: [{ id: 'fixture-model', label: 'Fixture model', efforts: [{ id: 'high', label: 'High' }] }] },
          libraryCompact: payload.compact === true, conversations: windowLibrary(store.state.conversations, payload),
          workbench: current?.work.view() || {}, memories: [], memoryReview: { unreviewedCount: 0 }, archive: { documents: 0 },
          activeRuns: [], queues: {}, approvals: [], tools: [], usage: {}, version: '0.0.' + revision,
          runtime: { capabilities: { localFiles: true, nativeBrowser: false, desktopControl: false } }, security: ready
        };
        case 'window.state': return { maximized: false };
        case 'notes.view':
        case 'scratchpad.status': return { notes: [], total: 0 };
        case 'features.view': return { packages: [], previews: [] };
        case 'automations.archives': return archiveView(current?.work.listArchives());
        case 'update.status': return { supported: false };
        case 'plans.view': return [];
        case 'schedules.save':
          assert.equal(payload.id, taskId, 'Save must address the selected synthetic task');
          saves++;
          return current.work.saveSchedule(payload);
        default:
          unexpected.push(method);
          throw Error('Unexpected synthetic IPC: ' + method);
      }
    }
  };
}

const runLimitControl = '.workbench-editor input[aria-label="Task run limit"], .workbench-editor input[aria-label="Stored task run limit"]';
const expectedLabel = mode => mode.startsWith('continuous') ? 'Stored task run limit' : 'Task run limit';

function editorObservation(form) {
  return form.evaluate(element => {
    const field = element.querySelector('input[aria-label="Task run limit"], input[aria-label="Stored task run limit"]');
    if (!field) return { mode: 'calendar', label: null, value: null, accessible: null };
    const explanation = element.querySelector('.workbench-run-limit-status');
    const text = explanation?.textContent || [...element.querySelectorAll('p')].find(p => p.textContent.includes('Each started run counts'))?.textContent || '';
    let mode = 'counted';
    if (text.includes('Choose a run limit') || text.includes('Choose an interval')) mode = 'invalid';
    else if (text.includes('New starts do not count')) mode = text.includes('already counted') ? 'continuous-blocked' : 'continuous';
    else if (text.includes('already counted')) mode = 'counted-blocked';
    return {
      mode, label: field.getAttribute('aria-label'), value: field.value,
      accessible: explanation?.getAttribute('role') === 'status' && field.getAttribute('aria-describedby') === explanation.id,
      text,
      valid: field.validity.valid,
      overflow: element.scrollWidth > element.clientWidth + 1
    };
  });
}

function checkObservation(observation, expected, expectedCap) {
  if (observation.mode !== expected) return false;
  if (expected === 'calendar') return observation.label === null;
  return observation.accessible === true && !observation.overflow
    && (expected === 'invalid' || observation.label === expectedLabel(expected))
    && Number(observation.value) === expectedCap;
}

function expectedCadence(record, mode) {
  const [minutes, limit, count] = record;
  if (mode === 'calendar') return 'Every day at 10:30';
  const prefix = 'Every ' + minutes + ' minutes · ';
  if (mode === 'continuous') return prefix + 'no run limit';
  if (mode === 'continuous-blocked') return prefix + 'run limit reached (' + count + '/' + limit + ' counted)';
  return prefix + (count ?? 0) + '/' + limit + ' runs started';
}

function taskCard(page, taskName) {
  return page.locator('section.workbench-card').filter({ has: page.getByRole('heading', { name: taskName, exact: true }) });
}

async function runJourney(app, page, journey, mode, capture) {
  const before = await app.evaluate(async (_electron, id) => {
    await globalThis.qaBackend.seed(id);
    globalThis.qaWindow.webContents.send('studio:event', { type: 'state.changed' });
    return globalThis.qaBackend.snapshot();
  }, journey.id);
  await page.getByRole('tab', { name: 'Scheduled tasks', exact: true }).press('Enter');
  await page.locator('h2[data-schedule-heading="' + before.task.id + '"]').waitFor();
  const snapshot = () => app.evaluate(() => globalThis.qaBackend.snapshot());
  const target = taskCard(page, before.task.name);
  const cadence = async card => (await card.locator(':scope > small').first().innerText()).split(' · ').slice(0, -2).join(' · ');
  const initialCard = await cadence(target);
  const open = name => page.getByRole('button', { name: 'Edit ' + name, exact: true })
    .and(page.locator('button:not(:disabled)')).press('Enter');
  await open(before.task.name);
  const form = page.locator('.workbench-editor');
  const { editor } = journey;
  const initial = await editorObservation(form);
  let focusKept = true;
  for (const [key, value] of Object.entries(editor.edit)) {
    let input;
    if (key === 'watch') {
      input = form.getByRole('checkbox', { name: 'Only report when something is found', exact: true });
      assert.notEqual(await input.isChecked(), value);
      await input.press('Space');
      assert.equal(await input.isChecked(), value);
    } else {
      if (key === 'intervalMinutes') input = form.getByLabel('Task interval minutes', { exact: true });
      if (key === 'name') input = form.getByLabel('Task name', { exact: true });
      if (key === 'maxRuns') input = page.locator(runLimitControl);
      assert.ok(input, 'Unsupported fixture edit ' + key);
      await input.fill(String(value));
    }
    focusKept &&= await input.evaluate(element => document.activeElement === element);
  }
  const draft = await editorObservation(form);
  assert.deepEqual(await snapshot(), before, 'Opening and editing the draft must leave the saved task untouched');
  if (capture && journey.id === 'exhausted-short-to-hourly') {
    await page.locator(runLimitControl).evaluate(element => element.scrollIntoView({ block: 'center' }));
    const box = await page.locator(runLimitControl).boundingBox();
    const formBox = await form.boundingBox();
    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    const x = Math.max(0, Math.floor(formBox.x)), y = Math.max(0, Math.floor(box.y - 77));
    const clip = { x, y, width: Math.min(viewport.width - x, Math.ceil(formBox.width)), height: Math.min(viewport.height - y, 315) };
    await capture(await page.screenshot({ clip, type: 'jpeg', quality: 47, scale: 'css' }));
  }

  const valid = await form.evaluate(element => !element.querySelector(':invalid'));
  await form.getByRole('button', { name: 'Save', exact: true }).click();
  let outcome, reopen = null, savedCard = null;
  if (!valid) {
    outcome = 'native';
    assert.deepEqual(await snapshot(), before);
  } else if (editor.refusal === 'sites') {
    await form.locator('..').getByRole('alert').filter({ hasText: 'Named sites apply only to a watch' }).waitFor();
    outcome = 'sites';
    const after = await snapshot();
    assert.deepEqual(after, { ...before, saves: before.saves + 1 });
  } else {
    await form.waitFor({ state: 'detached' });
    const after = await snapshot();
    assert.equal(after.saves - before.saves, 1);
    assert.equal(after.writes - before.writes, 1);
    assert.equal(after.task.id, before.task.id);
    assert.deepEqual(unchangedScheduleFields(before.task, after.task, editor.edit), []);
    for (const [key, value] of Object.entries(editor.edit)) assert.equal(after.task[key], value);
    assert.deepEqual(runLimitRecord(after.task), editor.reopen);
    const saved = taskCard(page, after.task.name);
    await open(after.task.name);
    reopen = await editorObservation(form);
    savedCard = await cadence(saved);
    outcome = 'saved';
  }
  const after = await snapshot();
  assert.equal(after.starts + after.deliveries + after.notifications, 0);
  assert.equal(focusKept, true);
  const initialCap = before.task.maxRuns ?? 100;
  const draftCap = editor.edit.maxRuns ?? initialCap;
  const initialMatch = checkObservation(initial, editor.initial, initialCap);
  const draftMatch = checkObservation(draft, editor.draft, draftCap);
  const reopenMatch = outcome === 'saved' ? checkObservation(reopen, editor.draft, editor.reopen[1]) : null;
  const cardMatch = initialCard === expectedCadence(runLimitRecord(before.task), editor.initial);
  const savedCardMatch = outcome === 'saved' ? savedCard === expectedCadence(editor.reopen, editor.draft) : null;
  const routeMatch = outcome === (editor.refusal || 'saved');
  if (mode === 'corrected') {
    assert.ok(initialMatch, JSON.stringify({ expected: editor.initial, actual: initial }));
    assert.ok(draftMatch, JSON.stringify({ expected: editor.draft, actual: draft }));
    assert.notEqual(reopenMatch, false);
    assert.ok(cardMatch && savedCardMatch !== false, JSON.stringify({ initialCard, savedCard }));
    assert.ok(routeMatch, 'Unexpected editor save outcome: ' + outcome);
  }
  return { id: journey.id, initial, draft, reopen, outcome, initialMatch, draftMatch, reopenMatch, cardMatch, savedCardMatch,
    initialModeMatch: initial.mode === editor.initial, draftModeMatch: draft.mode === editor.draft,
    routeMatch, initialCard, savedCard, focusKept, counts: { saves: after.saves, starts: after.starts, sends: after.deliveries + after.notifications } };
}

export async function qualifyScheduleRunLimits({ mode = 'corrected', caseIds, orders = ['forward', 'reverse'], onCapture } = {}) {
  const fixtureBytes = await loadRunLimitCases();
  const { sizes, cases } = JSON.parse(fixtureBytes);
  const allCases = caseIds ? [...cases, maxedOutEditor] : cases;
  const selected = allCases.filter(journey => journey.editor && (!caseIds || caseIds.includes(journey.id)));
  if (caseIds) assert.equal(selected.length, caseIds.length);
  const qaOutput = await createDisposableRenderedQaOutput('exomina-run-limits-', {
    splitScratch: true,
  });
  const { output, scratch } = qaOutput;
  const renderer = path.join(scratch, 'renderer');
  const report = {
    output, mode, closed: false, rows: [], errors: [],
    fixtureSha256: createHash('sha256').update(fixtureBytes).digest('hex'),
  };
  let app, watchdog, failure;
  try {
    const { _electron: electron } = await import('playwright');
    const buildStarted = performance.now();
    await buildQaRenderer(root, renderer);
    const files = (await readdir(path.join(renderer, 'assets'))).filter(file => /\.(?:css|js)$/.test(file));
    const bundles = await Promise.all(files.map(file => readFile(path.join(renderer, 'assets', file))));
    report.build = {
      ms: Math.round(performance.now() - buildStarted), bytes: bundles.reduce((sum, value) => sum + value.length, 0),
      gzip: bundles.reduce((sum, value) => sum + gzipSync(value).length, 0)
    };
    const launcher = path.join(scratch, 'launch.cjs');
    const js = JSON.stringify;
    await writeFile(launcher, [
      QA_HEADLESS_LAUNCHER_GUARD,
      "const { app, BrowserWindow, ipcMain, session } = require('electron');",
      "app.commandLine.appendSwitch('mute-audio');",
      "app.setPath('userData', " + js(path.join(scratch, 'profile')) + ');',
      'app.whenReady().then(async () => {',
      '  globalThis.qaExternal = 0;',
      '  session.defaultSession.webRequest.onBeforeRequest((details, done) => {',
      '    const cancel = /^(https?|wss?):/.test(details.url); if (cancel) globalThis.qaExternal++; done({ cancel });',
      '  });',
      '  session.defaultSession.setPermissionRequestHandler((_sender, _permission, done) => done(false));',
      '  const { scheduleRunLimitBackend } = await import(' + js(import.meta.url) + ');',
      '  globalThis.qaBackend = await scheduleRunLimitBackend(' + js(path.join(scratch, 'data')) + ');',
      '  const window = globalThis.qaWindow = new BrowserWindow({ show: false, width: 1060, height: 800,',
      '    webPreferences: { contextIsolation: true, sandbox: true,',
      '      nodeIntegration: false, backgroundThrottling: false, offscreen: true,',
      '      preload: ' + js(path.join(root, 'desktop/preload.cjs')) + ' } });',
      // Playwright waits for consecutive frames before clicking a stable element.
      '  window.webContents.setFrameRate(60);',
      "  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));",
      "  ipcMain.handle('studio:invoke', (event, method, payload) => {",
      "    if (event.sender !== window.webContents || event.senderFrame?.parent !== null) throw Error('Unexpected synthetic sender');",
      '    return globalThis.qaBackend.invoke(method, payload);',
      '  });',
      '  await window.loadFile(' + js(path.join(renderer, 'index.html')) + ');',
      '}).catch(error => { console.error(error); app.exit(1); });'
    ].join('\n'));
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    for (const key of Object.keys(env)) if (/token|secret|password|api_?key|credential|authorization/i.test(key)) delete env[key];

    const start = performance.now();
    app = await electron.launch({ args: [launcher], cwd: root, env, timeout: 25000 });
    watchdog = setTimeout(() => killQaProcessTree(app.process()), 105000);
    const page = await app.firstWindow();
    page.setDefaultTimeout(6500);
    page.on('pageerror', error => report.errors.push(error.message));
    await page.getByRole('button', { name: 'Exomina home', exact: true }).waitFor();
    report.startupMs = Math.round(performance.now() - start);
    report.window = await app.evaluate(() => {
      const window = globalThis.qaWindow;
      return { visible: window.isVisible(), offscreen: window.webContents.isOffscreen() };
    });
    await page.getByRole('button', { name: 'Library', exact: true }).first().click();
    await page.getByRole('heading', { name: 'Library', exact: true }).waitFor();

    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      assert.deepEqual(await page.evaluate(() => [innerWidth, innerHeight]), [width, height]);
      for (const order of orders) {
        const journeys = order === 'forward' ? selected : [...selected].reverse();
        for (const journey of journeys) {
          const capture = onCapture && order === 'forward' ? bytes => onCapture(width, bytes) : null;
          try {
            const row = await runJourney(app, page, journey, mode, capture);
            report.rows.push({ width, height, order, ...row });
          } catch (error) {
            throw new Error(width + 'x' + height + ' ' + order + ' ' + journey.id + ': ' + error.message, { cause: error });
          }
        }
      }
    }
    if (orders.includes('forward') && orders.includes('reverse')) {
      const evidenceInOrder = direction => report.rows.filter(row => row.order === direction)
        .map(({ order, ...evidence }) => evidence).sort((left, right) => left.width - right.width || left.id.localeCompare(right.id));
      assert.deepEqual(evidenceInOrder('forward'), evidenceInOrder('reverse'));
    }
    const final = await app.evaluate(() => ({ external: globalThis.qaExternal, unexpected: globalThis.qaBackend.unexpected }));
    assert.deepEqual(final, { external: 0, unexpected: [] });
    assert.deepEqual(report.errors, []);
    report.externalRequests = final.external;
  } catch (error) {
    failure = error;
  }
  try {
    return await finishRenderedQaMatrix(qaOutput, report, { app, failure });
  } finally {
    clearTimeout(watchdog);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === script) {
  const mode = process.argv.includes('--stock') ? 'stock' : 'corrected';
  const onCapture = process.argv.includes('--captures')
    ? (width, bytes) => console.log('QA_VISUAL ' + width + ' ' + bytes.toString('base64'))
    : undefined;
  qualifyScheduleRunLimits({ mode, onCapture }).then(report => {
    const { rows, ...rest } = report;
    const flags = ['initialModeMatch', 'draftModeMatch', 'initialMatch', 'draftMatch', 'reopenMatch', 'cardMatch', 'savedCardMatch', 'routeMatch', 'focusKept'];
    const checks = Object.fromEntries(flags.map(key => [key, {
      matched: rows.filter(row => row[key] === true).length, missed: rows.filter(row => row[key] === false).length
    }]));
    const outcomes = Object.groupBy(rows, row => row.outcome);
    console.log('QA_RESULT ' + JSON.stringify({ ...rest, total: rows.length, checks,
      outcomes: Object.fromEntries(Object.entries(outcomes).map(([outcome, entries]) => [outcome, entries.length])),
      starts: rows.reduce((sum, row) => sum + row.counts.starts, 0),
      sends: rows.reduce((sum, row) => sum + row.counts.sends, 0),
      examples: rows.filter(row => row.width === 560 && row.order === 'forward' &&
        ['continuous-60', 'exhausted-short-to-hourly', 'compatibility-no-stored-cap'].includes(row.id))
    }));
  }).catch(error => { console.error(error); process.exitCode = 1; });
}
