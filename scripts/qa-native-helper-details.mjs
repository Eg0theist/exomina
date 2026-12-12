import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import { createServer } from 'vite';
import { stepDetails, windowChat } from '../desktop/chat-window-view.mjs';
import { RunActivity } from '../desktop/activity.mjs';
import { nativeHelperStep } from '../desktop/helper-step.mjs';
import {
  buildQaRenderer, createDisposableRenderedQaOutput, finishRenderedQaMatrix,
} from './qa-rendered-output.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const fixtureURL = new URL('../test/fixtures/native-helper-details.json', import.meta.url);
const fixture = await readFile(fixtureURL, 'utf8');
const cases = JSON.parse(fixture);
const prefix = '/__qa_native_helper_details/';
const viewports = [{ width: 1060, height: 800 }, { width: 560, height: 720 }];
const lifecycleText = 'This is a recorded helper lifecycle event.';
const missingText = 'The details of this step are no longer available.';
const errorText = 'Could not load these details. Close and reopen to retry.';
const fieldLabels = { input: 'Request', output: 'Result', detail: 'Detail' };

function record(entry, index) {
  const serial = entry.id + '-' + (index + 1);
  const result = 'Review result ' + serial + '. ';
  const request = { prompt: 'Review ' + serial, scope: 'selected section only' };
  const long = 'Each line in this example belongs to this step. '.repeat(8);
  const fieldsByShape = {
    all: { input: request, output: result + long, detail: 'Associated note ' + serial + '.' },
    input: { input: { prompt: long + serial } },
    output: { output: result + long },
    detail: { detail: long + serial },
    format: { output: result + '\n  Zeile 2 <x> & 🎼\n\n\t' + long + '\nEnde  \n' },
    short: { output: result },
    limit: { output: result.padEnd(240, '.') },
    none: {},
  };
  const { input, output, detail } = fieldsByShape[entry.shape];
  const provider = ['Agent', 'Task'].includes(entry.tool) ? 'claude' : 'codex';
  const messageId = 'reply-' + serial;
  const conversationId = index === 1 && entry.pair === 'chats' ? 'c2' : 'c1';
  const id = entry.continuation ? 'continuation:review-call' : entry.pair === 'shared-helper' || entry.pair === 'siblings' ? 'review-call-' + index : 'review-call';
  const helperThread = entry.pair === 'shared-helper' ? 'one-child' : 'child-' + serial;
  const helper = provider === 'claude' ? null : nativeHelperStep(entry.tool === 'subAgentActivity'
    ? { type: entry.tool, agentThreadId: helperThread, kind: 'completed' }
    : { type: entry.tool, tool: 'wait', receiverThreadIds: [helperThread], agentsStates: { [helperThread]: { status: 'completed' } } });
  const nativeToolUseId = provider === 'claude' ? 'review-call' : undefined;
  const message = { id: messageId, role: 'assistant', provider, content: 'Parent reply ' + serial };
  const activity = new RunActivity(message, { conversationId, emit() {}, now: () => 1795000000000 });
  if (entry.tool !== 'workspace_read') {
    activity.helper({
      id: 'helper-' + serial, kind: 'native', provider, sourceProvider: provider, status: 'complete',
      effectiveModel: provider + '-reported', task: 'Review task ' + serial,
      ...(nativeToolUseId ? { nativeToolUseId } : { nativeThreadId: helperThread }),
    });
  }
  activity.tool({ id, name: entry.tool, input, nativeToolUseId, helper, detail, status: 'running' });
  activity.tool({ id, output, status: 'done', outcomeConfirmed: true });
  activity.finish(message.content);
  const fields = {};
  if (input !== undefined) fields.input = JSON.stringify(input, null, 2);
  if (output !== undefined) fields.output = output;
  if (detail !== undefined) fields.detail = detail;
  return { conversationId, message, args: { messageId, stepId: id }, fields, serial };
}

function setup(entry) {
  const rows = Array.from({ length: entry.pair ? 2 : 1 }, (_, index) => record(entry, index));
  const saved = [...new Set(rows.map(row => row.conversationId))].map(id => ({
    id, title: 'Review fixture ' + id, provider: 'claude', createdAt: '2026-11-20T08:00:00Z',
    updatedAt: '2026-11-20T08:00:00Z',
    messages: [
      { id: 'request-' + id, role: 'user', content: 'Review the saved step evidence.' },
      ...rows.filter(row => row.conversationId === id).map(row => row.message),
    ],
  }));
  const shown = entry.warm ? saved : saved.map(chat => windowChat(chat));
  for (const row of rows) {
    const step = shown.find(chat => chat.id === row.conversationId)
      .messages.find(message => message.id === row.args.messageId).activity[0];
    assert.equal(step.deferred === true, entry.deferred, row.serial);
    if (entry.deferred) for (const field of Object.keys(row.fields)) assert.equal(step[field], undefined, row.serial);
  }
  return { rows, saved, shown };
}

async function qaServer(built, scenarios, scratch) {
  const dist = built ? path.join(root, 'dist') : path.join(scratch, 'renderer');
  if (!built) {
    await buildQaRenderer(root, dist);
  }
  const file = await readFile(path.join(dist, 'index.html'), 'utf8');
  const tag = /(<script type="module"[^>]*src=")(\.\/assets\/[^"]+)(")/.exec(file);
  assert.ok(tag, 'The project build supplies an entry module.');
  const html = file.replace(tag[0], tag[1] + './entry.mjs' + tag[3]);
  const entry = [
    "import '/preview/mock-studio.mjs';",
    'const selection = new URLSearchParams(location.search);',
    "if (selection.has('diagnostics')) localStorage.setItem('exomina.interfaceView', 'diagnostics');",
    "else localStorage.removeItem('exomina.interfaceView');",
    'const all = ' + JSON.stringify(Object.fromEntries(scenarios.map(([id, data]) => [id, data.shown]))) + ';',
    'let trial;',
    'window.qaUseFixture = next => {',
    '  trial = next;',
    '  for (const chat of all[next]) window.__exominaPreviewReplaceChat(chat);',
    '  window.qaLookups = []; window.qaSettled = [];',
    "  window.__exominaPreviewEmit({ type: 'state.changed' });",
    '};',
    "window.qaUseFixture(selection.get('trial'));",
    'window.__exominaPreviewStep = args => {',
    '  window.qaLookups.push(args);',
    '  return window.qaReadStep(trial, args).finally(() => window.qaSettled.push(args));',
    '};',
    'await import(' + JSON.stringify(tag[2]) + ');',
  ].join('\n');
  const plugin = { name: 'native-helper-details-fixture', configureServer(server) {
    server.middlewares.use(async (request, response, next) => {
      const pathname = new URL(request.url, 'http://localhost').pathname;
      if (!pathname.startsWith(prefix)) return next();
      const name = pathname.slice(prefix.length);
      let content;
      if (name === 'index.html') {
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        content = html;
      } else if (name === 'entry.mjs') {
        response.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        content = entry;
      } else if (/^assets\/[\w.-]+\.(?:js|css)$/.test(name)) {
        response.setHeader('Content-Type', name.endsWith('.css') ? 'text/css' : 'application/javascript');
        try { content = await readFile(path.join(dist, name)); }
        catch { response.statusCode = 404; }
      } else response.statusCode = 404;
      response.setHeader('Cache-Control', name === 'index.html' ? 'no-store' : 'private, max-age=300');
      response.end(content);
    });
  } };
  const asset = await readFile(path.join(dist, tag[2]));
  const fingerprint = createHash('sha256').update(asset).digest('hex');
  const server = await createServer({
    root, configFile: false, logLevel: 'error', plugins: [plugin],
    cacheDir: path.join(scratch, 'vite'), optimizeDeps: { noDiscovery: true, include: [] },
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  });
  return { server, fingerprint };
}

function replyFor(page, row) {
  return page.locator('article.message.assistant').filter({ hasText: row.message.content });
}

async function openRow(page, row, diagnostics) {
  const reply = replyFor(page, row);
  if (diagnostics) {
    await reply.locator('.diagnostic-inspector > summary').press('Enter');
    const panel = reply.locator('.diagnostic-inspector');
    const button = panel.locator('.diagnostic-event-head');
    await button.press('Enter');
    return { button, body: panel.locator('.diagnostic-event-body') };
  }
  await reply.locator('.activity-head').press('Enter');
  const button = reply.locator('.activity-work-details .step-head');
  await button.press('Enter');
  return { button, body: reply.locator('.activity-work-details .step-details') };
}

async function fieldsShown(body, diagnostics, expectNote) {
  return body.evaluate((node, { labels, diagnostics, expectNote }) => {
    const fields = {};
    for (const [field, label] of Object.entries(labels)) {
      const header = Array.from(node.querySelectorAll(diagnostics ? 'h4' : '.step-label')).find(el => el.textContent === label);
      const value = header?.nextElementSibling?.textContent;
      if (value !== undefined) fields[field] = value;
    }
    if (!diagnostics && expectNote) {
      const note = Array.from(node.children).find(el => el.tagName === 'P' && !el.className && !el.hasAttribute('role'));
      if (note) fields.detail = note.textContent;
    }
    return fields;
  }, { labels: fieldLabels, diagnostics, expectNote });
}

async function verifyFields(disclosure, row, diagnostics) {
  const { body } = disclosure;
  if (row.fields.output) await body.locator('pre').last().waitFor();
  if (row.fields.detail) await body.getByText(row.fields.detail, { exact: true }).waitFor();
  if (row.fields.input && !row.fields.output && !row.fields.detail) await body.locator('pre').waitFor();
  assert.deepEqual(await fieldsShown(body, diagnostics, !!row.fields.detail), row.fields, row.serial);
  assert.equal(await disclosure.button.getAttribute('aria-expanded'), 'true');
}

const sameKey = (lhs, rhs) => lhs.messageId === rhs.messageId && lhs.stepId === rhs.stepId;

async function waitForHeld(page, trial, total) {
  await page.waitForFunction(count => window.qaLookups.length === count, total);
  const deadline = Date.now() + 4000;
  while (trial.holds.length < total && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(trial.holds.length, total);
}

async function verifyTrial(page, trial, { stock, diagnostics, capture }) {
  const { entry, data, calls, holds } = trial;
  const [row, peer] = data.rows;
  const stockGap = stock && !diagnostics && entry.deferred && entry.tool !== 'workspace_read';
  const bearing = new Set();
  const primaryReply = replyFor(page, row);
  const primaryChat = page.locator('[data-chat-id="c1"] .chat-open');
  if (await primaryChat.isVisible() && !await primaryReply.isVisible()) await primaryChat.press('Enter', { timeout: 12000 });
  await primaryReply.waitFor();
  assert.equal((await page.evaluate(() => window.qaLookups.length)), 0);
  const disclosure = await openRow(page, row, diagnostics);
  assert.ok(await disclosure.button.evaluate(node => node === document.activeElement));
  const missing = diagnostics ? 'The saved payload is no longer available.' : missingText;
  const failed = diagnostics ? 'The saved payload could not be read.' : errorText;
  const other = peer && entry.pair !== 'chats' ? await openRow(page, peer, diagnostics) : null;
  if (stockGap) {
    assert.equal(await disclosure.body.locator('.step-label').count(), 0);
    assert.ok(await disclosure.body.getByText(lifecycleText, { exact: true }).isVisible());
    if (other) assert.equal(await other.body.locator('.step-label').count(), 0);
    assert.deepEqual(calls, []);
    return { recovered: 0, missed: data.rows.length, calls: 0 };
  }

  if (entry.behavior === 'missing') await disclosure.body.getByText(missing, { exact: true }).waitFor();
  else if (entry.lifecycle) {
    await disclosure.body.getByText(diagnostics ? 'No additional payload was recorded for this event.' : lifecycleText, { exact: true }).waitFor();
  } else {
    if (entry.behavior === 'recover') {
      await disclosure.body.getByText(failed, { exact: !diagnostics }).waitFor();
      assert.equal(await disclosure.body.locator('pre').count(), 0);
      await disclosure.button.press('Enter');
      await disclosure.button.press('Enter');
    }
    if (entry.behavior === 'pending') {
      await waitForHeld(page, trial, 1);
      await disclosure.body.getByRole('status').waitFor();
      await disclosure.button.press('Enter');
      assert.equal(await disclosure.body.count(), 0);
      await disclosure.button.press('Enter');
      assert.equal(await page.evaluate(() => window.qaLookups.length), 1);
      holds[0]();
    }
    if (entry.behavior === 'reverse') {
      await waitForHeld(page, trial, 2);
      holds[1]();
      await verifyFields(other, peer, diagnostics);
      assert.equal(await disclosure.body.locator('pre').count(), 0);
      holds[0]();
    }
    if (entry.behavior === 'switch') {
      await waitForHeld(page, trial, 1);
      await page.locator('[data-chat-id="c2"] .chat-open').press('Enter');
      const opened = await openRow(page, peer, diagnostics);
      await waitForHeld(page, trial, 2);
      holds[0]();
      await page.waitForFunction(() => window.qaSettled.length === 1);
        await opened.body.getByRole('status').waitFor();
      assert.equal(await opened.body.locator('pre').count(), 0);
      assert.equal(await replyFor(page, row).count(), 0);
      holds[1]();
      await verifyFields(opened, peer, diagnostics);
      bearing.add(peer);
    } else {
      await verifyFields(disclosure, row, diagnostics);
      bearing.add(row);
    }
    if (entry.behavior === 'cached') {
      await disclosure.button.press('Enter');
      assert.equal(await disclosure.body.count(), 0);
      await disclosure.button.press('Enter');
      await verifyFields(disclosure, row, diagnostics);
    }
  }
  if (other) {
    await verifyFields(other, peer, diagnostics);
    bearing.add(peer);
  }
  if (capture) await capture(disclosure.body);
  const expectedCalls = !entry.deferred ? [] : data.rows.flatMap(item => Array.from(
    { length: entry.behavior === 'recover' && item === row ? 2 : 1 },
    () => ({ ...item.args, ...(diagnostics ? { view: 'diagnostics' } : {}) }),
  ));
  assert.deepEqual(calls, expectedCalls, entry.id);
  assert.equal(await page.evaluate(() => window.qaLookups.length), calls.length);
  return { recovered: bearing.size, missed: 0, calls: calls.length };
}

export async function qualifyNativeHelperDetails({ built = false, stock = false, smoke = false, capture = false, onProgress = () => {} } = {}) {
  const selected = smoke ? cases.filter(entry => ['codex-collaboration', 'claude-continuation', 'ordinary-tool', 'removed-record', 'close-and-reopen-pending'].includes(entry.id)) : cases;
  const data = new Map(selected.map(entry => [entry.id, setup(entry)]));
  const before = JSON.stringify([...data.values()].map(item => item.saved));
  const qaOutput = await createDisposableRenderedQaOutput('exomina-helper-detail-', {
    splitScratch: true,
  });
  const { output, scratch } = qaOutput;
  const report = {
    output, closed: false,
    fixtureSha256: createHash('sha256').update(fixture).digest('hex'),
    runs: [], diagnostics: [], pageErrors: [], blocked: 0, images: [], visualErrors: [],
  };
  let app, server, trial, failure;
  try {
    const harness = await qaServer(built, [...data], scratch);
    server = harness.server;
    await server.listen();
    const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
    const url = new URL(prefix + 'index.html', origin);
    onProgress('Fixture server ready');
    report.rendererSha256 = harness.fingerprint;
    const env = { ...process.env, EXOMINA_DESIGN_QA_DIR: scratch, EXOMINA_DESIGN_QA_URL: 'about:blank' };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await electron.launch({ args: [path.join(root, 'scripts/qa-design-main.cjs')], cwd: root, env, timeout: 25000 });
    const page = await app.firstWindow();
    onProgress('Hidden window ready');
    page.setDefaultTimeout(4000);
    page.on('pageerror', error => report.pageErrors.push(error.message));
    const host = url.host;
    await page.route('**/*', route => {
      if (new URL(route.request().url()).host === host) return route.continue();
      report.blocked++;
      return route.abort();
    });
    await page.exposeBinding('qaReadStep', (_, trialId, args) => {
      assert.ok(trial && trial.entry.id === trialId);
      trial.calls.push(args);
      const [first] = trial.data.rows;
      const primary = sameKey(args, first.args);
      const result = stepDetails(trial.data.saved, args);
      if (primary && trial.entry.behavior === 'missing') return null;
      if (primary && trial.entry.behavior === 'recover' && trial.calls.length === 1) throw Error('Synthetic lookup failure');
      if (['pending', 'reverse', 'switch'].includes(trial.entry.behavior) && !args.view) {
        return new Promise(resolve => trial.holds.push(() => resolve(result)));
      }
      return result;
    });
    const run = async (entry, width, order, diagnostics, reload) => {
      trial = { entry, data: data.get(entry.id), calls: [], holds: [] };
      const screen = capture && !stock && !diagnostics && order === 'forward' && entry.id === 'claude-agent'
        ? async body => {
          const clip = await body.evaluate(node => {
            const card = node.closest('.native-kind-helper');
            card.scrollIntoView({ block: 'center', behavior: 'instant' });
            const rect = card.getBoundingClientRect();
            const x = Math.max(0, Math.floor(rect.left));
            const y = Math.max(0, Math.floor(rect.top));
            return { x, y, width: Math.min(innerWidth, Math.ceil(rect.right)) - x,
              height: Math.min(innerHeight, Math.ceil(rect.bottom)) - y };
          });
          try {
            const bytes = await page.screenshot({ clip, type: 'jpeg', quality: 30, scale: 'css', timeout: 7000 });
            report.images.push({ width, jpeg: bytes.toString('base64') });
          } catch (error) { report.visualErrors.push({ width, error: error.message.split('\n')[0] }); }
        } : null;
      const address = url.href + '?trial=' + entry.id + (diagnostics ? '&diagnostics=1' : '');
      try {
        onProgress('Opening ' + entry.id + (diagnostics ? ' in Diagnostics' : '') + ' at ' + width + ' px');
        if (reload) {
          await page.goto(address, { waitUntil: 'commit', timeout: 10000 });
          await page.locator('[data-chat-id="c1"] .chat-open').waitFor();
        } else await page.evaluate(id => window.qaUseFixture(id), entry.id);
        assert.equal(await page.evaluate(() => innerWidth), width);
        const outcome = await verifyTrial(page, trial, { stock, diagnostics, capture: screen });
        (diagnostics ? report.diagnostics : report.runs).push({ id: entry.id, width, order, ...outcome });
      } catch (error) {
        onProgress('Stopped in ' + entry.id + ': ' + error.message.split('\n')[0]);
        throw new Error(entry.id + ', ' + width + ', ' + order + (diagnostics ? ', Diagnostics' : '') + ': ' + error.message, { cause: error });
      } finally {
        for (const release of trial.holds) release();
      }
    };
    for (const viewport of smoke ? viewports.slice(0, 1) : viewports) {
      await page.setViewportSize(viewport);
      onProgress('Starting ' + viewport.width + ' px');
      for (const [index, entry] of selected.entries()) await run(entry, viewport.width, 'forward', false, index === 0);
      onProgress('Forward cases finished at ' + viewport.width + ' px');
      if (!smoke) {
        for (const [index, entry] of [...selected].reverse().entries()) await run(entry, viewport.width, 'reverse', false, index === 0);
        const controls = selected.filter(item => item.deferred && !['timing', 'unavailable'].includes(item.family));
        if (stock) for (const [index, entry] of controls.entries()) {
          await run(entry, viewport.width, 'forward', true, index === 0);
        }
      }
    }
    assert.deepEqual(report.pageErrors, []);
    assert.equal(JSON.stringify([...data.values()].map(item => item.saved)), before);
  } catch (error) {
    failure = error;
    report.images.length = 0;
  }
  return finishRenderedQaMatrix(qaOutput, report, { app, server, failure });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = await qualifyNativeHelperDetails({
    built: true, stock: process.argv.includes('--stock'), smoke: process.argv.includes('--smoke'),
    capture: process.argv.includes('--capture'), onProgress: value => console.error(value),
  });
  console.log(JSON.stringify(report));
}
