import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { archiveView } from '../desktop/automation-archive-view.mjs';
import { windowLibrary } from '../desktop/chat-window-view.mjs';
import { WATCH_QUIET } from '../desktop/schedule-watch.mjs';
import { Store } from '../desktop/store.mjs';
import { Workbench } from '../desktop/workbench.mjs';
import {
  buildQaRenderer, killQaProcessTree, QA_HEADLESS_LAUNCHER_GUARD,
} from './qa-rendered-output.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const script = fileURLToPath(import.meta.url);
const fixtureFile = new URL('../test/support/project-schedule-navigation-cases.json', import.meta.url);
const ready = { ready: true, mode: 'standard', protected: false, supported: true, needsRecovery: false };
const reportTitle = 'Synthetic saved report';
const sha256 = value => createHash('sha256').update(value).digest('hex');

const listReads = new Set([
  'workspace.window.list', 'features.hosts', 'themes.list', 'themes.live',
  'scratchpad.list', 'notes.list', 'memory.list', 'memory.search'
]);
const objectReads = new Set([
  'window.chat', 'window.hud', 'workspace.browser.owner', 'app.inspection.report', 'browser.status',
  'browser.show', 'memory.quality', 'chat.queue.copy', 'diagnostics.chatScroll', 'data.exportInfo', 'clientScope.view'
]);

// This has real Workbench and Store state. The profile, writes, source descriptors and execution are synthetic.
export function scheduleNavigationBackend(profile, clock) {
  const store = new Store(profile, { workspace: path.join(profile, 'workspace') });
  Object.assign(store.state.settings, {
    provider: 'codex', model: 'auto', interfaceView: 'advanced', autoTitle: false, quickAccess: false,
    autoUpdate: false, closeToTray: false, memoryEnabled: false, chatMemoryEnabled: false, chatMemorySummaries: false,
    browserEnabled: false, desktopEnabled: false, attentionNotifications: false,
    decisionLayer: { enabled: false }, agent: { enabled: false }, sounds: { enabled: false },
    appearance: { motion: 'reduced', companionEnabled: false }
  });

  const counters = { saves: 0, executions: 0, discards: 0, notifications: 0, deliveries: 0 };
  const calls = [], unexpected = [];
  store.save = async () => { counters.saves++; };
  let work, primary, other, target, activeRun, releaseRun;
  let revision = 0;
  const version = () => '0.0.' + revision;

  function snapshot() {
    return { counters: { ...counters }, state: sha256(JSON.stringify(store.state)), calls: calls.length, unexpected: unexpected.slice() };
  }

  async function finish() {
    releaseRun?.();
    await activeRun;
    activeRun = null;
    releaseRun = null;
  }

  function receipt() {
    revision++;
    return { version: version(), primary, other, target, view: work.view(), archives: work.listArchives() };
  }

  async function seed(journey) {
    await finish();
    Object.assign(store.state, {
      projects: [], prompts: [], schedules: [], workflowRuns: [], conversations: [],
      automationArchives: [], agentTriggers: []
    });
    target = null;
    let sourceVersion = 'original';
    let started;
    const executionStarted = new Promise(resolve => { started = resolve; });
    const executionHeld = new Promise(resolve => { releaseRun = resolve; });
    work = new Workbench({
      store, now: () => new Date(clock),
      sourceState: async () => [{ kind: 'fixture', id: 'revision', version: sourceVersion, available: true }],
      execute: async task => {
        counters.executions++;
        assert.equal(task.id, target?.id, 'Only the seeded target may execute');
        switch (journey.task.result) {
          case 'failed': return { error: 'Synthetic failure before a report' };
          case 'hold-before-chat':
            started();
            await executionHeld;
            return { error: 'End of synthetic running fixture' };
          case 'quiet':
          case 'complete': {
            const conversation = store.create('codex');
            conversation.projectId = task.projectId;
            conversation.background = task.watch;
            conversation.title = task.watch ? 'Synthetic scan' : reportTitle;
            await task.onStarted(conversation.id);
            return { text: task.watch ? WATCH_QUIET : 'Synthetic report.', conversationId: conversation.id };
          }
          default: throw Error('Unexpected synthetic execution');
        }
      },
      discard: async id => {
        counters.discards++;
        store.state.conversations = store.state.conversations.filter(chat => chat.id !== id);
        return true;
      },
      found: () => { counters.notifications++; },
      deliver: async () => { counters.deliveries++; assert.fail('External delivery is outside this fixture'); }
    });

    primary = await work.saveProject({ name: journey.projectName || 'Field testing', instructions: journey.instructions });
    other = await work.saveProject({
      name: journey.otherProjectName || 'Operations',
      instructions: journey.id === 'same-project-name' ? 'The freestanding-mount project.' : 'Synthetic comparison project.'
    });
    const assignments = { primary: primary.id, other: other.id, none: '', missing: '' };
    function createTask(spec, prompt, extras) {
      return work.saveSchedule({
        provider: 'codex', model: 'auto', delivery: 'desktop', prompt, name: spec.name,
        projectId: assignments[spec.project || 'primary'], time: '09:00', ...spec.schedule, ...extras
      });
    }
    for (const spec of journey.decoys || []) {
      await createTask(spec, journey.id === 'same-project-name' ? 'Check freestanding mounts and record depth.' : 'Read the comparison sample.');
    }
    if (journey.task) {
      const spec = journey.task;
      const prompt = journey.id === 'same-project-name' ? 'Check rack-mounted units and record depth.' : 'Inspect the synthetic sample.';
      const changed = spec.fixtureState === 'sourceChanged';
      target = await createTask(spec, prompt, changed ? { enabled: true } : {});
      if (spec.fixtureState === 'orphanedProject') target.projectId = 'legacy-missing-project';
      if (spec.fixtureState === 'recoveryRequired') target.recoveryRequired = true;
      if (spec.result === 'hold-before-chat') {
        activeRun = work.run(target.id, true);
        await Promise.race([executionStarted, activeRun.then(() => assert.fail('The synthetic run did not reach its hold'))]);
      } else if (changed || spec.result !== 'none') {
        if (changed) sourceVersion = 'replaced';
        await work.run(target.id, true);
      }
    }
    return receipt();
  }

  async function apply(change) {
    if (change.kind === 'removeSchedule') await work.remove('schedules', target.id);
    if (change.kind === 'renameProject') primary = await work.saveProject({ ...primary, name: change.name });
    if (change.kind === 'saveSchedule') {
      const { project, ...patch } = change.patch;
      target = await work.saveSchedule({ ...target, ...patch, ...(project === 'primary' ? { projectId: primary.id } : {}) });
    }
    return receipt();
  }

  async function invoke(method, payload = {}) {
    calls.push(method);
    if (listReads.has(method)) return [];
    if (objectReads.has(method)) return {};
    switch (method) {
      case 'security.status': return ready;
      case 'bootstrap': return {
        settings: store.state.settings, providers: [{ id: 'codex', mode: 'subscription', name: 'Synthetic AI' }],
        connections: [{ id: 'codex', connected: true, available: true }],
        providerModels: { codex: [{ id: 'auto', label: 'Default', isDefault: true }] },
        libraryCompact: payload.compact === true, conversations: windowLibrary(store.state.conversations, payload),
        workbench: work?.view() || {}, memories: [], memoryReview: { unreviewedCount: 0 }, archive: { documents: 0 },
        activeRuns: [], queues: {}, approvals: [], tools: [], usage: {}, version: version(),
        runtime: { capabilities: { localFiles: true, nativeBrowser: false, desktopControl: false } }, security: ready
      };
      case 'window.state': return { maximized: false };
      case 'notes.view':
      case 'scratchpad.status': return { notes: [], total: 0 };
      case 'features.view': return { packages: [], previews: [] };
      case 'automations.archives': return archiveView(work?.listArchives());
      case 'update.status': return { supported: false };
      case 'plans.view': return [];
      default:
        unexpected.push(method);
        throw Error('Unexpected synthetic IPC: ' + method);
    }
  }

  return { seed, apply, finish, invoke, snapshot, callsSince: index => calls.slice(index) };
}

const lastRunText = new Map([
  [null, 'No recorded run'], ['running', 'Last run recorded as running'], ['quiet', 'Last run quiet · nothing to report'],
  ['complete', 'Last run completed'], ['failed', 'Last run failed'], ['source_changed', 'Source changed']
]);

function projectCard(page, project) {
  return page.locator('.workbench-cards > .workbench-card')
    .filter({ has: page.getByRole('heading', { name: project.name, exact: true }) })
    .filter({ has: page.getByText(project.instructions, { exact: true }) });
}

async function projectRows(page, state, project) {
  const section = projectCard(page, project).locator('.project-schedules');
  const names = await section.locator('li strong').allTextContents();
  const assigned = state.view.schedules.filter(task => task.projectId === project.id && !task.projectMissing);
  assert.deepEqual(names, assigned.map(task => task.name), 'Project must show just its assigned schedules, in Library order');
  assert.equal(await section.count(), assigned.length ? 1 : 0, 'Empty projects must omit the section');
  return section.locator('li > button');
}

async function readTaskCards(page) {
  return page.locator('.workbench-cards').first().locator(':scope > .workbench-card').evaluateAll(cards => cards.map(card => {
    const heading = card.querySelector('h2');
    const metadata = [...card.querySelectorAll(':scope > small')].map(element => element.textContent);
    return {
      name: heading.textContent, id: heading.dataset.scheduleHeading, prompt: card.querySelector(':scope > p').textContent,
      cadence: metadata[0].split(' · ').slice(0, -2).join(' · '),
      project: metadata[1].split(' · ')[0].slice('Project: '.length),
      activity: card.querySelector('.workbench-card-title .tag').textContent,
      last: card.querySelector('.task-result strong')?.textContent ?? null,
      next: metadata.some(text => text.startsWith('Next: ')),
      resultLink: [...card.querySelectorAll('.task-result button')].some(button => button.textContent.trim() === 'Open result'),
      editorDisabled: card.querySelector('.workbench-card-title button').disabled,
      runDisabled: [...card.querySelectorAll('.workbench-actions button')].find(button => button.textContent.trim() === 'Run now').disabled
    };
  }));
}

function identifyTask(rows, journey, project, cadence) {
  let candidates = rows.filter(row => row.name === journey.task.name);
  let checks = 0;
  if (candidates.length > 1 && new Set(candidates.map(row => row.project)).size > 1) {
    candidates = candidates.filter(row => row.project === project.name);
    checks++;
  }
  if (candidates.length > 1) {
    candidates = journey.id === 'same-project-name'
      ? candidates.filter(row => row.prompt === 'Check rack-mounted units and record depth.')
      : candidates.filter(row => row.cadence === cadence);
    checks++;
  }
  assert.equal(candidates.length, 1, 'Use only visible identifiers to resolve the task');
  return { row: candidates[0], checks };
}

async function sendFixture(app, page, method, payload) {
  const state = await app.evaluate(async (_electron, { method, payload }) => {
    const next = await globalThis.qaBackend[method](payload);
    globalThis.qaWindow.webContents.send('studio:event', { type: 'state.changed' });
    return next;
  }, { method, payload });
  // This comes from the same bootstrap response as the workbench, after React has rendered it.
  await page.waitForFunction(version => document.querySelector('.settings-nav')?.title === 'Settings · v' + version, state.version);
  await projectCard(page, state.primary).waitFor();
  return state;
}

async function inspectJourney({ app, page, journey, mode, order, width, capture }) {
  const prototype = mode === 'prototype';
  const tab = name => page.getByRole('tab', { name, exact: true });
  await tab('Projects').press('Enter');
  let state = await sendFixture(app, page, 'seed', journey);
  const original = state;
  const expected = journey.expected;
  const cadence = expected.onceAt
    ? await page.evaluate(instant => 'Once at ' + new Date(instant).toLocaleString(), expected.onceAt)
    : expected.cadence;

  if (prototype && journey.change) {
    await projectRows(page, state, state.other);
    const rows = await projectRows(page, state, state.primary);
    if (journey.id === 'cadence-refreshed') {
      assert.equal(await rows.getByText('Every 120 minutes · no run limit', { exact: true }).count(), 1);
    }
  }
  if (journey.change?.kind === 'visitTasksAndBack') {
    await tab('Scheduled tasks').press('Enter');
    await tab('Projects').press('Enter');
  } else if (journey.change) {
    state = await sendFixture(app, page, 'apply', journey.change);
    assert.equal(state.target.id, original.target.id);
    assert.equal(state.primary.id, original.primary.id);
    if (journey.change.kind === 'renameProject') assert.equal(await projectCard(page, original.primary).count(), 0);
  }

  const { view, primary, target } = state;
  const card = projectCard(page, primary);
  const active = view.schedules.find(task => task.id === target?.id);
  const assigned = view.schedules.filter(task => task.projectId === primary.id && !task.projectMissing);
  const stored = journey.goal !== 'absent';
  assert.equal(!!active && active.projectId === primary.id, stored);
  if (stored) {
    assert.equal(active.enabled, expected.enabled);
    assert.equal(active.last?.status ?? null, expected.last);
    assert.equal(!!active.last?.conversationId, expected.resultLink);
    if (expected.onceAt) assert.equal(active.onceAt, expected.onceAt);
    if (expected.event) {
      const run = view.workflowRuns.find(item => item.id === active.last.workflowId);
      assert.equal(run?.events.at(-1)?.type, expected.event);
    }
  }
  if (expected.archived) assert.equal(state.archives.some(item => item.id === target.id), true);
  const decoyIds = original.view.schedules.filter(task => task.id !== target?.id).map(task => task.id);
  assert.deepEqual(view.schedules.filter(task => task.id !== target?.id).map(task => task.id), decoyIds);
  if (expected.sectionAbsent) assert.equal(assigned.length, 0);

  const before = await app.evaluate(() => ({ ...globalThis.qaBackend.snapshot(), external: globalThis.qaExternal }));
  const counts = { activation: 0, read: 1, identifiers: 0 };
  let focused = false, focusVisible = false, keyTabs = 0;
  const wideSample = width === 1060 && journey.id === 'quiet-without-chat';
  const compactSample = width === 560 && journey.id === 'compact-long-label';
  const captureThis = capture && order === 'forward' && (wideSample || compactSample);

  if (prototype) {
    const rows = await projectRows(page, state, primary);
    if (journey.change) {
      const otherRows = await projectRows(page, state, state.other);
      if (journey.id === 'reassigned-task') {
        const decoyTime = journey.decoys[0].schedule.time;
        assert.equal(await otherRows.getByText('Every day at ' + decoyTime, { exact: true }).count(), 1);
        assert.equal(await otherRows.getByText(cadence, { exact: true }).count(), 0);
      }
    }
    if (expected.unrelatedRemains) assert.ok(decoyIds.length > 0);
    if (expected.archived) assert.equal(await rows.getByText(journey.task.name, { exact: true }).count(), 0);
    if (stored) {
      let matches = rows.filter({ has: page.getByText(journey.task.name, { exact: true }) });
      if (await matches.count() > 1) {
        matches = matches.filter({ has: page.getByText(cadence, { exact: true }) });
        counts.identifiers++;
      }
      assert.equal(await matches.count(), 1);
      assert.equal(await matches.locator('.project-schedule-cadence').innerText(), cadence);
      assert.equal(await matches.locator('.project-schedule-activity').innerText(), expected.enabled ? 'Schedule active' : 'Schedule paused');
      assert.equal(await matches.locator('.project-schedule-last').innerText(), lastRunText.get(expected.last));
      assert.equal(await matches.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true, 'Schedule row must wrap without horizontal overflow');
      if (journey.id === 'cadence-refreshed') {
        assert.equal(await rows.getByText('Every 120 minutes · no run limit', { exact: true }).count(), 0);
      }
      if (expected.last === 'quiet') assert.equal(await card.getByRole('button', { name: reportTitle }).count(), 0);
      if (captureThis) {
        if (compactSample) await matches.scrollIntoViewIfNeeded();
        await capture('projects-' + width);
      }
      if (journey.goal === 'open') {
        // Use the real Tab order starting in the project, then activate the selected row by keyboard.
        await card.getByRole('button', { name: 'New project chat', exact: true }).focus();
        while (!await matches.evaluate(element => element === document.activeElement) && keyTabs < assigned.length) {
          await page.keyboard.press('Tab');
          keyTabs++;
        }
        assert.equal(await matches.evaluate(element => element === document.activeElement), true, 'Schedule row is keyboard reachable');
        await page.keyboard.press(order === 'forward' ? 'Enter' : 'Space');
        counts.activation++;
        await page.waitForFunction(id => document.activeElement?.dataset.scheduleHeading === id, target.id);
        focused = true;
        focusVisible = await page.evaluate(() => {
          const heading = document.activeElement;
          const r = heading.getBoundingClientRect();
          return heading.matches(':focus-visible') && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth;
        });
        assert.equal(focusVisible, true, 'Keyboard focus must be visible in the destination');
        if (captureThis) await capture('focused-task-' + width);
      }
    }
  } else {
    assert.equal(await card.locator('.project-schedules').count(), 0);
    if (captureThis) await capture('projects-' + width);
    await tab('Scheduled tasks').press('Enter');
    counts.activation++;
  }

  // The canonical audit also checks result/recovery controls for read-only project journeys.
  // Those audit visits are not a part of the measured project read-back route.
  if (await tab('Scheduled tasks').getAttribute('aria-selected') !== 'true') await tab('Scheduled tasks').press('Enter');
  const cards = await readTaskCards(page);
  assert.equal(cards.length, view.schedules.length);
  if (stored) {
    const identity = identifyTask(cards, journey, primary, cadence);
    const { row } = identity;
    if (!prototype) {
      counts.identifiers = identity.checks;
      focused = await page.evaluate(() => document.activeElement?.matches('.workbench-card-title h2') === true);
    }
    // Stock has no rendered id. Its visible name, prompt and project signature must map to the seeded id.
    assert.equal(view.schedules[cards.indexOf(row)].id, target.id);
    if (prototype) assert.equal(row.id, target.id);
    assert.equal(row.cadence, cadence);
    assert.equal(row.project, primary.name);
    assert.equal(row.activity, expected.enabled ? 'Active' : 'Paused');
    assert.equal(row.last, expected.last);
    assert.equal(row.resultLink, expected.resultLink);
    if (expected.noNext) assert.equal(row.next, false);
    if (expected.editorDisabled) assert.equal(row.editorDisabled, true);
  } else {
    if (expected.archived) {
      assert.equal(cards.some(row => row.name === journey.task.name), false);
      await page.getByRole('region', { name: 'Recently removed', exact: true })
        .getByRole('heading', { name: journey.task.name, exact: true }).waitFor();
    }
    if (expected.sectionAbsent) assert.equal(cards.some(row => row.project === primary.name), false);
    if (expected.canonicalBlocked) {
      const legacy = cards.find(row => row.name === journey.task.name);
      assert.equal(legacy?.activity, 'Blocked: project missing');
      assert.equal(legacy?.runDisabled, true);
    }
  }

  assert.equal(await tab('Scheduled tasks').getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('.workbench-editor, .chat-page').count(), 0);
  const after = await app.evaluate((_electron, start) => ({
    ...globalThis.qaBackend.snapshot(), external: globalThis.qaExternal, inspectionCalls: globalThis.qaBackend.callsSince(start)
  }), before.calls);
  assert.deepEqual(after.counters, before.counters);
  assert.deepEqual(after.unexpected, []);
  assert.equal(after.state, before.state);
  assert.equal(after.external, before.external);

  return {
    id: journey.id, family: journey.family, goal: journey.goal,
    globalTasks: view.schedules.length, projectTasks: assigned.length, ...counts,
    focused, focusVisible, keyTabs, cadence: cadence ?? null, last: expected.last ?? null,
    calls: [...new Set(after.inspectionCalls)]
  };
}

export async function qualifyProjectScheduleNavigation({ mode = 'prototype', caseIds, onCapture, onProgress = () => {} } = {}) {
  const fixture = await readFile(fixtureFile);
  const { cases, widths, order, seedClock } = JSON.parse(fixture);
  const selected = caseIds ? cases.filter(journey => caseIds.includes(journey.id)) : cases;
  if (caseIds) assert.equal(selected.length, caseIds.length);
  const output = await mkdtemp(path.join(tmpdir(), 'exomina-project-schedule-navigation-'));
  const dist = path.join(output, 'dist');
  const results = { mode, fixtureSha256: sha256(fixture), rows: [], errors: [] };
  let app, watchdog;
  try {
    const { _electron: electron } = await import('playwright');
    onProgress('building renderer');
    const buildStart = performance.now();
    await buildQaRenderer(root, dist);
    const assets = (await readdir(path.join(dist, 'assets'))).filter(name => /\.(css|js)$/.test(name));
    const bundles = await Promise.all(assets.map(name => readFile(path.join(dist, 'assets', name))));
    results.build = {
      milliseconds: Math.round(performance.now() - buildStart),
      bytes: bundles.reduce((sum, bytes) => sum + bytes.length, 0),
      gzipBytes: bundles.reduce((sum, bytes) => sum + gzipSync(bytes).length, 0)
    };
    const launchFile = path.join(output, 'main.cjs');
    await writeFile(launchFile, [
      QA_HEADLESS_LAUNCHER_GUARD,
      "const { app, BrowserWindow, ipcMain, session } = require('electron');",
      "app.commandLine.appendSwitch('mute-audio');",
      "app.setPath('userData', " + JSON.stringify(path.join(output, 'profile')) + ');',
      'app.whenReady().then(async () => {',
      '  globalThis.qaExternal = 0;',
      '  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {',
      '    const cancel = /^(https?|wss?):/.test(details.url);',
      '    if (cancel) globalThis.qaExternal++;',
      '    callback({ cancel });',
      '  });',
      '  session.defaultSession.setPermissionRequestHandler((_sender, _permission, callback) => callback(false));',
      '  const { scheduleNavigationBackend } = await import(' + JSON.stringify(new URL(import.meta.url).href) + ');',
      '  globalThis.qaBackend = scheduleNavigationBackend(' + JSON.stringify(path.join(output, 'data')) + ', ' + JSON.stringify(seedClock) + ');',
      '  const window = globalThis.qaWindow = new BrowserWindow({ show: false, width: 1060, height: 800,',
      '    webPreferences: { contextIsolation: true, sandbox: true,',
      '      nodeIntegration: false, backgroundThrottling: false, offscreen: true,',
      '      preload: ' + JSON.stringify(path.join(root, 'desktop/preload.cjs')) + ' } });',
      // Playwright polls DOM state on animation frames.
      '  window.webContents.setFrameRate(60);',
      "  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));",
      "  ipcMain.handle('studio:invoke', (event, method, payload) => {",
      "    if (event.sender !== window.webContents || event.senderFrame?.parent !== null) throw Error('Unexpected synthetic sender');",
      '    return globalThis.qaBackend.invoke(method, payload);',
      '  });',
      '  await window.loadFile(' + JSON.stringify(path.join(dist, 'index.html')) + ');',
      '}).catch(error => { console.error(error); app.exit(1); });'
    ].join('\n'));

    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    for (const key of Object.keys(env)) {
      if (/token|secret|password|api_?key|credential|authorization/i.test(key)) delete env[key];
    }
    onProgress('launching hidden renderer');
    const launchStart = performance.now();
    app = await electron.launch({ args: [launchFile], cwd: root, env, timeout: 25000 });
    watchdog = setTimeout(() => killQaProcessTree(app.process()), 110000);
    onProgress('waiting for window');
    const page = await app.firstWindow();
    page.setDefaultTimeout(7000);
    page.on('pageerror', error => results.errors.push(error.message));
    await page.getByRole('button', { name: 'Exomina home', exact: true }).waitFor();
    results.startupMs = Math.round(performance.now() - launchStart);
    results.window = await app.evaluate(() => {
      const window = globalThis.qaWindow;
      return { visible: window.isVisible(), offscreen: window.webContents.isOffscreen() };
    });
    await page.getByRole('button', { name: 'Library', exact: true }).first().click();
    await page.getByRole('heading', { name: 'Library', exact: true }).waitFor();
    onProgress('Library ready');
    const capture = onCapture && (async name => {
      const bytes = await page.screenshot({ type: 'jpeg', quality: 46, scale: 'css' });
      await onCapture(name, bytes);
    });

    for (const [width, height] of widths) {
      await page.setViewportSize({ width, height });
      assert.deepEqual(await page.evaluate(() => [innerWidth, innerHeight]), [width, height]);
      for (const direction of order) {
        const sequence = direction === 'reverse' ? [...selected].reverse() : selected;
        for (const journey of sequence) {
          onProgress(direction + ' ' + width + ' ' + journey.id);
          try {
            const result = await inspectJourney({ app, page, journey, mode, order: direction, width, capture });
            results.rows.push({ width, height, order: direction, ...result });
          } catch (error) {
            throw new Error(mode + ' ' + width + '×' + height + ' ' + direction + ' ' + journey.id + ': ' + error.message, { cause: error });
          }
        }
      }
    }

    const final = await app.evaluate(() => ({
      snapshot: globalThis.qaBackend.snapshot(), external: globalThis.qaExternal
    }));
    assert.deepEqual(final.snapshot.unexpected, []);
    assert.equal(final.external, 0);
    assert.deepEqual(results.errors, []);
    results.externalRequests = final.external;
    return results;
  } finally {
    onProgress('closing hidden renderer');
    try {
      if (app) {
        try { await app.evaluate(async () => globalThis.qaBackend?.finish()); }
        finally { await app.close(); }
      }
    } finally {
      clearTimeout(watchdog);
      await rm(output, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === script) {
  const mode = process.argv.includes('--stock') ? 'stock' : 'prototype';
  const onCapture = process.argv.includes('--captures')
    ? (name, bytes) => console.log('QA_VISUAL ' + name + ' ' + bytes.toString('base64'))
    : undefined;
  const caseIds = process.argv.slice(2).filter(arg => arg.startsWith('--case=')).map(arg => arg.slice('--case='.length));
  const onProgress = process.argv.includes('--progress') ? phase => console.log('QA_STAGE ' + phase) : undefined;
  qualifyProjectScheduleNavigation({ mode, caseIds: caseIds.length ? caseIds : undefined, onCapture, onProgress })
    .then(result => console.log('QA_RESULT ' + JSON.stringify(result)))
    .catch(error => { console.error(error); process.exitCode = 1; });
}
