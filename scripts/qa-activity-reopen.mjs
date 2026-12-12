// Production-built chat and preload with a freshly reopened synthetic journal.
import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {RunActivity} from '../desktop/activity.mjs';
import {stepDetails, windowChat, windowLibrary} from '../desktop/chat-window-view.mjs';
import {Store} from '../desktop/store.mjs';
import {findTextQuestions, textQuestionGroup} from '../desktop/text-questions.mjs';
import {UserQuestions} from '../desktop/user-questions.mjs';
import {closeRenderedQa, createRenderedQaOutput} from './qa-rendered-output.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const budget = 400_000;
const ready = {
  ready: true, mode: 'standard', protected: false, supported: true, needsRecovery: false
};
const answer = 'The synthetic measurements are complete.';
const previousNote = 'The first progress update remains identifiable.';
const firstThought = 'Start with the initial dimensions.';
const recentThought = 'The most recent reasoning is intact.';
const recentNote = 'The most recent progress update is intact.';
const question = 'Which shape should the report use?';
const exampleName = 'Which example direction belongs in the report?';
const permission = 'The synthetic write was denied.';

function fillReply(chat) {
  const reply = {id: 'activity-reply', role: 'assistant', provider: 'codex', content: ''};
  const activity = new RunActivity(reply, {conversationId: chat.id, emit: () => {}});
  const filler = 'A synthetic measurement in centimetres, α🚲. '.repeat(130);
  activity.delta(previousNote + '\n\n' + filler);
  activity.cut();
  activity.delta(filler + '\n\n' + question + '\n- Circle\n- Square');
  activity.cut();
  const questionNote = activity.steps.at(-1);
  const detected = findTextQuestions(questionNote.text);
  assert.equal(detected.length, 1);
  const {source} = textQuestionGroup(reply, questionNote.id, detected[0]);

  const input = {path: 'measurements.txt'};
  activity.tool({id: 'failed', name: 'workspace_read', input, status: 'error'});
  activity.tool({id: 'retried', name: 'workspace_read', input, status: 'done',
    outcomeConfirmed: true});
  activity.tool({id: 'denied', name: 'workspace_write', input, status: 'running'});
  activity.permission(permission, {denied: true});

  for (let index = 0; index < 112; index++) {
    activity.lateThinking('thought-' + index, firstThought + '\n\n' + filler, {seconds: 1});
  }
  const example = exampleName + '\n- East\n- West\n- North\n- South\n- Round\n- Deep\n- Tall';
  const prefix = 'Illustrative list.'.padEnd(4_000 - example.indexOf('\n- North') - 2, ' Data.');
  activity.delta(prefix + '\n\n' + example);
  activity.cut();
  assert.deepEqual(findTextQuestions(activity.steps.at(-1).text), []);

  activity.lateThinking('recent', recentThought, {seconds: 2});
  activity.delta(recentNote);
  activity.cut();
  const before = JSON.stringify(activity.steps).length;
  const rows = activity.steps.map(step => step.id);
  activity.finish(answer);
  chat.messages.push({id: 'activity-user', role: 'user', content: 'Inspect the sample.'}, reply);
  return {source, before, rows};
}

// The isolated launcher calls this after Electron has selected its synthetic profile.
export async function openFixtureWindow({BrowserWindow, ipcMain, session}, scratch) {
  const data = path.join(scratch, 'data');
  const seed = new Store(data, {journal: true});
  await seed.init();
  Object.assign(seed.state.settings, {
    autoTitle: false, memoryEnabled: false, chatMemoryEnabled: false,
    chatMemorySummaries: false, browserEnabled: false, desktopEnabled: false,
    sounds: {enabled: false}, appearance: {motion: 'reduced', companionEnabled: false}
  });
  const chat = seed.create('codex');
  chat.title = 'Reopened activity fixture';
  chat.titleSource = 'manual';
  await seed.save();
  const baseline = fillReply(chat);
  await seed.save();
  assert.ok(seed.journalAppends > 0, 'A saved reply must reach the journal');

  const store = new Store(data, {journal: true});
  const saved = () => store.conversation(chat.id).messages.at(-1);
  await store.init();
  const rows = saved().activity.map(step => step.id);
  assert.deepEqual(rows, baseline.rows);
  const activitySize = {
    before: baseline.before, reopened: JSON.stringify(saved().activity).length, rows: rows.length
  };

  let outsideRequests = 0;
  session.defaultSession.webRequest.onBeforeRequest((request, done) => {
    const cancel = /^(https?|wss?):/.test(request.url);
    if (cancel) {
      outsideRequests++;
    }
    done({cancel});
  });
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  const win = new BrowserWindow({
    show: false, width: 1100, height: 900,
    webPreferences: {
      preload: path.join(root, 'desktop', 'preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      offscreen: true, backgroundThrottling: false
    }
  });
  win.webContents.setFrameRate(60);
  win.webContents.setWindowOpenHandler(() => ({action: 'deny'}));

  const deliveries = [];
  const questions = new UserQuestions({
    getRun: () => null, getChat: id => store.conversation(id),
    save: () => store.save(),
    emit: event => win.webContents.send('studio:event', event),
    deliver: async (id, text) => {
      deliveries.push({id, text});
      return {conversationId: id};
    }
  });
  const lists = new Set([
    'themes.list', 'themes.live', 'features.hosts', 'workspace.window.list',
    'memory.list', 'memory.search', 'scratchpad.list', 'notes.list'
  ]);
  const objects = new Set([
    'window.state', 'window.chat', 'window.hud', 'workspace.browser.owner',
    'browser.status', 'browser.show', 'app.inspection.report', 'chat.queue.copy',
    'data.exportInfo', 'memory.quality', 'update.status'
  ]);
  const unexpected = [];
  ipcMain.handle('studio:invoke', (event, method, payload = {}) => {
    assert.equal(event.sender, win.webContents);
    assert.equal(event.senderFrame?.parent, null);
    if (lists.has(method)) {
      return [];
    }
    if (objects.has(method)) {
      return {};
    }
    switch (method) {
      case 'security.status': return ready;
      case 'bootstrap': return {
        settings: store.state.settings,
        providers: [{id: 'codex', mode: 'subscription', name: 'Synthetic AI'}],
        connections: [{id: 'codex', connected: true, available: true}],
        providerModels: {codex: [{id: 'auto', label: 'Default', isDefault: true}]},
        libraryCompact: payload.compact === true,
        conversations: windowLibrary(store.state.conversations, payload),
        workbench: {projects: [], tasks: [], schedules: [], running: []},
        runtime: {capabilities: {localFiles: true, nativeBrowser: false, desktopControl: false}},
        memories: [], approvals: [], tools: [], usage: {}, queues: {},
        version: 'synthetic', security: ready
      };
      case 'conversations.get': return windowChat(store.conversation(payload.id));
      case 'conversations.step': return stepDetails(store.state.conversations, payload);
      case 'features.view': return {packages: [], previews: [], warning: ''};
      case 'notes.view': return {notes: [], total: 0};
      case 'scratchpad.status': return {notes: [], total: 0};
      case 'chat.question.answerText':
        return questions.answerText(payload.conversationId, payload);
      default:
        unexpected.push(method);
        throw Error('Unexpected synthetic route: ' + method);
    }
  });
  globalThis.qa = {
    chatId: chat.id, storage: activitySize,
    async answerReceipt() {
      const reopened = new Store(data, {journal: true});
      await reopened.init();
      const [group] = reopened.conversation(chat.id).messages.at(-1).questions || [];
      return {
        exactSource: JSON.stringify(group?.source) === JSON.stringify(baseline.source),
        selected: group?.answers?.answer?.answers,
        delivered: group?.deliveryState,
        deliveries: deliveries.length
      };
    },
    coverage: () => ({outsideRequests, unexpected: unexpected.slice()}),
    close: () => store.queue
  };
  await win.loadFile(path.join(scratch, 'renderer', 'index.html'));
}

export async function qualifyActivityReopen() {
  const {output, scratch, finish} = await createRenderedQaOutput('exomina-activity-reopen-');
  const report = {output, passed: false, checks: {}, errors: [], closed: false};
  let app, child, page, stage = 'build renderer';
  try {
    const {build} = await import('vite');
    await build({
      root, configLoader: 'native', logLevel: 'error',
      cacheDir: path.join(scratch, 'vite-cache'),
      build: {outDir: path.join(scratch, 'renderer'), emptyOutDir: false}
    });
    report.checks.productionRendererBuilt = true;
    stage = 'launch synthetic journal and renderer';
    const profile = path.join(scratch, 'profile');
    await mkdir(profile);
    const launcher = path.join(scratch, 'launcher.cjs');
    await writeFile(launcher, [
      'const electron = require("electron");',
      'const {app} = electron;',
      'const profile = ' + JSON.stringify(profile) + ';',
      'app.setPath("userData", profile);',
      'app.setPath("sessionData", profile);',
      'app.commandLine.appendSwitch("mute-audio");',
      'app.whenReady().then(async () => {',
      '  const {openFixtureWindow} = await import(' + JSON.stringify(import.meta.url) + ');',
      '  await openFixtureWindow(electron, ' + JSON.stringify(scratch) + ');',
      '}).catch(error => { console.error(error); app.exit(1); });'
    ].join('\n'));
    const env = {...process.env};
    delete env.ELECTRON_RUN_AS_NODE;
    for (const key of Object.keys(env)) {
      if (/token|secret|password|api_?key|credential|authorization/i.test(key)) {
        delete env[key];
      }
    }
    const {_electron: electron} = await import('playwright');
    app = await electron.launch({args: [launcher], cwd: root, env, timeout: 20_000});
    child = app.process();
    app.once('close', () => { report.closed = true; });
    page = await app.firstWindow();
    page.setDefaultTimeout(9_000);
    page.on('pageerror', error => report.errors.push(error.message));
    report.storage = await app.evaluate(() => qa.storage);
    assert.ok(report.storage.before > budget && report.storage.reopened <= budget);
    report.checks.journalReopenFitsBudgetAndKeepsRows = true;

    stage = 'open saved reply';
    const chatId = await app.evaluate(() => qa.chatId);
    await page.getByRole('button', {name: 'Exomina home', exact: true}).waitFor();
    await page.locator('[data-chat-id="' + chatId + '"] .chat-open').click();
    const timeline = page.getByRole('region', {name: 'What the AI did'});
    await timeline.waitFor();
    assert.match(await timeline.getAttribute('class'), /\bis-plain\b/);
    await page.locator('.message.assistant .message-content')
      .getByText(answer, {exact: true}).waitFor();
    await timeline.locator('.activity-cot-chip').click();
    await timeline.locator('.cot-body').getByText(recentThought, {exact: true}).waitFor();
    assert.ok(await timeline.locator('.cot-body .cot-beat')
      .filter({hasText: firstThought}).count() > 0);
    report.checks.finalAnswerAndReasoningReadable = true;

    stage = 'review history and current outcomes';
    const details = timeline.locator('.activity-work-details');
    const updates = timeline.locator('.activity-updates');
    await timeline.locator('.activity-head').click();
    await details.getByText(recentNote, {exact: true}).waitFor();
    await details.getByText(previousNote + '…', {exact: true}).waitFor();
    await details.getByText('The same action succeeded on a later attempt.', {exact: true})
      .waitFor();
    await details.getByText(permission, {exact: true}).waitFor();
    assert.equal(await updates.locator('.status-error').count(), 0);
    assert.equal(await updates.locator('.status-denied').count(), 1);
    assert.equal(await details.locator('.tool.status-done').count(), 1);
    report.checks.historyDistinguishesRecoveryDenialAndSuccess = true;

    stage = 'inspect the reopened question';
    const card = updates.locator('.question-card').filter({hasText: question});
    await card.getByRole('button', {name: 'Send answer', exact: true}).waitFor();
    assert.deepEqual(await card.locator('.question-option strong').allTextContents(),
      ['Circle', 'Square']);
    report.questionCards = await timeline.locator('.question-card legend').allTextContents();
    assert.deepEqual(report.questionCards, [question],
      'Shortening an example must not create another question card');
    const chronology = await updates.locator(':scope > li').evaluateAll(rows => rows.map(row =>
      row.querySelector('.question-card') ? 'question' :
        row.classList.contains('status-denied') ? 'denied' : 'other'
    ));
    assert.deepEqual(chronology, ['question', 'denied']);
    report.checks.onlyOriginalQuestionShownInOrder = true;

    stage = 'submit original choice and reopen its receipt';
    await card.getByRole('radio', {name: 'Square', exact: true}).check();
    await card.getByRole('button', {name: 'Send answer', exact: true}).click();
    // In Standard view the answered note moves into the expanded work history.
    await details.locator('.question-card[data-status="answered"]')
      .getByText('Square · ' + question, {exact: true}).waitFor();
    report.receipt = await app.evaluate(() => qa.answerReceipt());
    assert.deepEqual(report.receipt, {
      exactSource: true, selected: ['Square'], delivered: 'delivered', deliveries: 1
    });
    report.checks.exactQuestionAnswerSurvivesReopen = true;

    stage = 'verify isolation';
    report.isolation = await app.evaluate(() => qa.coverage());
    assert.deepEqual(report.isolation, {outsideRequests: 0, unexpected: []});
    assert.deepEqual(report.errors, []);
    report.passed = true;
  } catch (error) {
    report.failureStage = stage;
    report.failure = error.stack || String(error);
    if (app) {
      report.isolation = await app.evaluate(() => qa.coverage()).catch(() => null);
      if (page) {
        report.visibleText = await page.evaluate(() => document.body.innerText.slice(0, 1000))
          .catch(() => null);
      }
    }
  } finally {
    if (app) {
      await closeRenderedQa(app, child, report);
    }
    report.passed &&= report.closed;
    await finish(report);
  }
  return report;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const report = await qualifyActivityReopen();
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.passed ? 0 : 1;
}
