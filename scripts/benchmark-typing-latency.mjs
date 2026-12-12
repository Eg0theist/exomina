// Standing typing-latency benchmark: how long a keypress takes to reach the
// screen in the real renderer while replies stream, and how much renderer time
// replies nobody is looking at take away from typing. Production renderer
// build, offscreen Electron window at 60 frames a second, a Meridian-layout
// theme live, synthetic data only (no app profile, accounts or provider calls).
//
//   node scripts/benchmark-typing-latency.mjs [--out DIR] [--dist DIR]
//     [--theme DIR] [--size WxH] [--keys N]
//
// Exit 0: every check within its limit. 1: a check over its limit.
// 2: no valid measurement (the scenario could not be set up or measured).
// The latest result.json stays in --out. Failed and unmeasured runs keep their
// scratch directory, as do passing runs with EXOMINA_QA_KEEP_OUTPUT=1.
import os from 'node:os';
import path from 'node:path';
import {copyFile, mkdir, mkdtemp, readdir, readFile, rename, writeFile} from 'node:fs/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {removeQaOutput} from './qa-output-cleanup.mjs';

// Both limits guard how typing feels; changing either, or the scenarios,
// needs the owner's approval. A check gets up to three attempts: machine noise
// only ever adds time, so its best attempt is the fairest reading of the build.
export const LIMITS = Object.freeze({
  // Keypress to the end of the next rendered frame, 95th percentile, in every
  // typing scenario: two frames at 60 Hz.
  keypressP95Ms: 33,
  // Renderer script, style and layout time per second taken by two replies
  // streaming in chats that are not open, above the same two replies running
  // silently. Wasted work here turns into typing lag once the app holds a lot
  // of state. Before the 0.7.137 typing fix it was about 62 ms/s; 0.7.138
  // spends about 14 (the theme's activity pulses and counts are legitimate).
  hiddenWorkMsPerS: 30,
  attempts: 3,
  minShare: 0.9
});

export const SCENARIOS = Object.freeze([
  {id: 'quiet', label: 'no replies running', streams: []},
  {id: 'background', label: 'two background replies streaming', streams: ['bench-bg-1', 'bench-bg-2']},
  {
    id: 'foreground',
    label: 'the open chat and two background replies streaming',
    streams: ['bench-bg-1', 'bench-bg-2', 'bench-open']
  }
]);

// A 32:9 window: a 5120x1440 screen at 175% scaling, in CSS pixels.
const DEFAULTS = {size: '2926x823', keys: 120, delayMs: 60, chunkMs: 40};
// Retries stop here, so a run that keeps failing still ends inside R&D's
// two-minute command limit with a verdict.
const RETRY_BUDGET_MS = 60000;
const PREFIX = '/__bench/';
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json'
};

const tenth = value => Math.round(value * 10) / 10;

/** Nearest-rank percentile of the finite samples; null when there are none. */
export function percentile(values, p) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}

export function summarize(samples, keys) {
  const at = p => {
    const value = percentile(samples, p);
    return value === null ? null : tenth(value);
  };
  return {keys, measured: samples.length, p50Ms: at(50), p95Ms: at(95), maxMs: at(100)};
}

/**
 * An attempt counts only with a measured value, no setup problem and, for
 * typing, at least minShare of its keys measured.
 */
export function validAttempt(attempt, limits = LIMITS) {
  if (!Number.isFinite(attempt.value) || attempt.problems?.length) return false;
  return attempt.keys === undefined || attempt.measured >= Math.ceil(attempt.keys * limits.minShare);
}

/**
 * Each check passes when its best valid attempt is within its limit. Any
 * failing check fails the run; otherwise an unmeasured one leaves the run
 * unmeasured, never passed.
 */
export function judge(checks, limits = LIMITS) {
  const verdicts = checks.map(({id, limit, attempts}) => {
    const valid = attempts.filter(attempt => validAttempt(attempt, limits));
    const best = valid.reduce((min, a) => (!min || a.value < min.value ? a : min), null);
    let status = 'unmeasured';
    if (best) status = best.value <= limit ? 'pass' : 'fail';
    return {id, status, limit, value: best ? best.value : null, attempts: attempts.length, best};
  });
  let status = verdicts.length ? 'pass' : 'unmeasured';
  if (verdicts.some(verdict => verdict.status === 'fail')) status = 'fail';
  else if (verdicts.some(verdict => verdict.status !== 'pass')) status = 'unmeasured';
  return {status, checks: verdicts};
}

export function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i];
    const value = argv[i + 1];
    if (!['--out', '--dist', '--theme', '--size', '--keys'].includes(name) || value === undefined)
      throw Error(`Unknown or incomplete option: ${name}`);
    options[name.slice(2)] = value;
    i++;
  }
  if (options.size !== undefined && !/^\d{3,4}x\d{3,4}$/.test(options.size))
    throw Error('--size takes WIDTHxHEIGHT in CSS pixels, for example 1920x1080.');
  if (options.keys !== undefined) {
    options.keys = Number(options.keys);
    if (!Number.isInteger(options.keys) || options.keys < 40 || options.keys > 400)
      throw Error('--keys takes a whole number from 40 to 400.');
  }
  return options;
}

/**
 * The fixture theme keeps its film and key sprite as base64 in media.json, so
 * it stays text and reaches R&D candidates. Writes it out as a real package.
 * A folder without media.json is a ready package and is used as it is.
 */
export async function prepareTheme(dir, scratch) {
  let media;
  try {
    media = JSON.parse(await readFile(path.join(dir, 'media.json'), 'utf8')).files;
  } catch (error) {
    if (error.code === 'ENOENT') return dir;
    throw error;
  }
  const target = path.join(scratch, 'theme');
  await mkdir(target);
  for (const name of await readdir(dir)) {
    if (name !== 'media.json') await copyFile(path.join(dir, name), path.join(target, name));
  }
  for (const [name, base64] of Object.entries(media)) {
    if (path.basename(name) !== name) throw Error(`media.json names a path: ${name}`);
    await writeFile(path.join(target, name), Buffer.from(base64, 'base64'));
  }
  return target;
}

/** Serves the production build under PREFIX with the synthetic backend injected. */
function serveBuild(dist) {
  const inject = '<head><script type="module" src="/preview/mock-studio.mjs"></script>';
  return {
    name: 'typing-bench-build',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url.startsWith(PREFIX)) return next();
        const relative = decodeURIComponent(
          new URL(req.url, 'http://localhost').pathname.slice(PREFIX.length)
        );
        if (!relative || relative.split('/').some(part => !part || part === '.' || part === '..')) {
          res.statusCode = 400;
          return res.end();
        }
        try {
          const bytes = await readFile(path.join(dist, relative));
          res.setHeader('Content-Type', TYPES[path.extname(relative)] || 'application/octet-stream');
          if (relative !== 'index.html') return res.end(bytes);
          const html = bytes.toString('utf8').replaceAll('./assets/', PREFIX + 'assets/');
          res.end(html.replace('<head>', inject));
        } catch {
          res.statusCode = 404;
          res.end();
        }
      });
    }
  };
}

function cpuTimes() {
  let busy = 0;
  let all = 0;
  for (const cpu of os.cpus()) {
    const total = Object.values(cpu.times).reduce((sum, ms) => sum + ms, 0);
    busy += total - cpu.times.idle;
    all += total;
  }
  return {busy, all};
}

const cpuPercent = (before, after) =>
  Math.round((100 * (after.busy - before.busy)) / Math.max(1, after.all - before.all));

// In the page: a long open chat, two background chats, a full sidebar and the
// theme switched on through the synthetic backend.
async function setupPage({theme}) {
  const now = Date.now();
  const iso = ago => new Date(now - ago).toISOString();
  const body = Array.from({length: 12}, (_, i) => [
    `### Observation ${i + 1}`,
    `Some **bold** text and [a source](https://example.com/${i}) with a concrete result. ` +
      'This paragraph gives enough content to exercise long conversations.',
    '- Evidence collected\n- A result was verified\n\n'
  ].join('\n\n')).join('');
  const history = Array.from({length: 140}, (_, i) => ({
    id: 'history-' + i,
    role: i % 2 ? 'assistant' : 'user',
    provider: 'codex',
    content: body,
    createdAt: iso((141 - i) * 60000),
    ...(i % 2 ? {finishedAt: iso((140 - i) * 60000)} : {}),
    ...(i % 2 ? {activity: [{id: 'note-' + i, kind: 'note', text: body.slice(0, 500), status: 'done'}]} : {})
  }));
  const live = id => [
    {id: id + '-ask', role: 'user', content: 'Keep going with the next part.', createdAt: iso(5000)},
    {id: id + '-live', role: 'assistant', provider: 'codex', content: '', activity: []}
  ];
  const fillers = Array.from({length: 120}, (_, i) => ({
    id: 'filler-' + i,
    title: 'Earlier chat ' + (i + 1),
    provider: i % 3 ? 'claude' : 'codex',
    updatedAt: iso((i + 3) * 3600000),
    messages: [
      {id: 'filler-q-' + i, role: 'user', content: 'Question ' + i},
      {id: 'filler-a-' + i, role: 'assistant', provider: 'codex', content: 'Answer ' + i}
    ]
  }));
  window.__exominaFeatureQa = async method => (method === 'themes.live' ? [theme] : undefined);
  window.__exominaPreviewSetChats([
    {id: 'bench-open', title: 'Typing benchmark', provider: 'codex', updatedAt: iso(0),
      messages: [...history, ...live('bench-open')], sessions: {}},
    {id: 'bench-bg-1', title: 'Background reply one', provider: 'codex', updatedAt: iso(1000),
      messages: live('bench-bg-1')},
    {id: 'bench-bg-2', title: 'Background reply two', provider: 'claude', updatedAt: iso(2000),
      messages: live('bench-bg-2')},
    ...fillers
  ]);
  await window.studio.invoke('settings.save', {appearance: {theme: theme.id, motion: 'system'}});
  window.__exominaPreviewEmit({type: 'state.changed'});
  window.__exominaPreviewEmit({type: 'themes.changed'});
}

// In the page: per keystroke, the time from keydown to the end of the next
// frame after its text input (rAF, then a message that runs once the frame's
// style, layout and paint are done). Also counts key lamps on the theme's
// keyboard and long tasks for diagnosis.
function installProbe() {
  const bench = {samples: [], pending: [], longTasks: [], lamps: 0, streams: []};
  window.__typingBench = bench;
  const printable = event =>
    event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && !event.repeat;
  addEventListener('keydown', event => {
    if (printable(event)) bench.pending.push(event.timeStamp);
  }, true);
  addEventListener('input', () => {
    const start = bench.pending.shift();
    if (start === undefined) return;
    requestAnimationFrame(() => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => bench.samples.push(performance.now() - start);
      channel.port2.postMessage(null);
    });
  }, true);
  const keyboard = document.querySelector('.meridian-keyboard');
  new MutationObserver(records => {
    for (const record of records) if (record.target.hasAttribute('data-down')) bench.lamps++;
  }).observe(keyboard, {subtree: true, attributes: true, attributeFilter: ['data-down']});
  if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) bench.longTasks.push(entry.duration);
    }).observe({type: 'longtask'});
  }
}

// In the page: start replies in the given chats, then stream about 25 chunks a
// second into each, with a tool step every ten chunks. `reset` empties the open
// reply; `announce: false` streams into replies that are already running, and
// `chunkMs: 0` starts them without streaming.
function startStreams({ids, chunkMs, reset = false, announce = true}) {
  const bench = window.__typingBench;
  const words = ('The renderer keeps up while replies stream. Each chunk carries a few words, ' +
    'sometimes **bold**, sometimes `code`, and every so often a paragraph ends.').split(' ');
  const startedAt = new Date().toISOString();
  bench.emitted = 0;
  bench.samples.length = 0;
  bench.pending.length = 0;
  bench.longTasks.length = 0;
  bench.lamps = 0;
  for (const id of ids) {
    if (announce) {
      window.__exominaPreviewSetRun(id, startedAt);
      window.__exominaPreviewEmit({type: 'chat.started', conversationId: id,
        messageId: id + '-live', provider: 'codex', startedAt});
    }
    if (reset && id === 'bench-open') {
      window.__exominaPreviewEmit({type: 'chat.segment', conversationId: id, content: '',
        step: {id: 'reset-' + Date.now(), kind: 'note', text: 'Next attempt', status: 'done'}});
    }
    if (!chunkMs) continue;
    let n = 0;
    bench.streams.push(setInterval(() => {
      n++;
      bench.emitted++;
      const text = ' ' + words.slice((n * 3) % words.length, (n * 3) % words.length + 3).join(' ');
      window.__exominaPreviewEmit({type: 'chat.delta', conversationId: id,
        text: n % 40 === 0 ? text + '\n\n' : text});
      if (n % 10 === 0) {
        window.__exominaPreviewEmit({type: 'chat.activity', conversationId: id,
          step: {id: 'step-' + Math.floor(n / 50), kind: 'tool', status: 'running',
            title: 'Synthetic work', name: 'fixture'}, append: '.'});
      }
    }, chunkMs));
  }
}

function stopStreams({ids}) {
  const bench = window.__typingBench;
  for (const timer of bench.streams) clearInterval(timer);
  bench.streams.length = 0;
  for (const id of ids) {
    window.__exominaPreviewSetRun(id, null);
    window.__exominaPreviewEmit({type: 'chat.complete', conversationId: id});
  }
  const open = document.querySelector('[data-message-index="141"] .message-content');
  return {
    samples: bench.samples.splice(0),
    emitted: bench.emitted,
    lamps: bench.lamps,
    longTaskMs: Math.round(bench.longTasks.splice(0).reduce((sum, ms) => sum + ms, 0)),
    openReplyChars: open?.textContent.length || 0
  };
}

async function measureTyping(page, input, scenario, {keys, delayMs, chunkMs}, attemptIndex) {
  const text = 'the quick brown fox jumps over the lazy dog while the replies keep streaming in '
    .repeat(8).slice(0, keys);
  await input.fill('');
  await input.focus();
  await page.evaluate(startStreams, {ids: scenario.streams, chunkMs, reset: attemptIndex > 0});
  await page.waitForTimeout(500);
  const cpuBefore = cpuTimes();
  const started = performance.now();
  await page.keyboard.type(text, {delay: delayMs});
  const typedMs = performance.now() - started;
  await page.waitForTimeout(250);
  const cpuAfter = cpuTimes();
  const raw = await page.evaluate(stopStreams, {ids: scenario.streams});
  const typed = await input.inputValue();
  await page.waitForTimeout(300);
  const summary = summarize(raw.samples, keys);
  const attempt = {
    value: summary.p95Ms,
    ...summary,
    typedMs: Math.round(typedMs),
    machineCpuPercent: cpuPercent(cpuBefore, cpuAfter),
    chunksEmitted: raw.emitted,
    keyLamps: raw.lamps,
    longTaskMs: raw.longTaskMs
  };
  // A number only counts when the scenario it describes really ran.
  const problems = [];
  if (typed !== text) problems.push('the message box did not receive every key');
  if (raw.lamps < keys * LIMITS.minShare) problems.push('the theme keyboard did not light up');
  if (raw.emitted < ((scenario.streams.length * typedMs) / chunkMs) * 0.5)
    problems.push('the replies did not stream');
  if (scenario.streams.includes('bench-open') && raw.openReplyChars < 500)
    problems.push('the open reply did not grow on screen');
  if (problems.length) attempt.problems = problems;
  return attempt;
}

// Renderer script, style and layout time per second (CDP metrics) while two
// background replies stream, minus the same two replies running silently. The
// screen is identical in both windows, so the difference is work spent on
// output the user cannot see. Total task time is reported too, but it also
// carries video, raster and garbage collection noise, so it does not decide.
async function measureHiddenWork(page, cdp, {chunkMs}) {
  const ids = ['bench-bg-1', 'bench-bg-2'];
  const metrics = async () => {
    const {metrics: list} = await cdp.send('Performance.getMetrics');
    return Object.fromEntries(list.map(item => [item.name, item.value]));
  };
  const measureWindow = async () => {
    const cpuBefore = cpuTimes();
    const before = await metrics();
    const started = performance.now();
    await page.waitForTimeout(3000);
    const after = await metrics();
    const seconds = (performance.now() - started) / 1000;
    const perSecond = (...names) =>
      tenth(names.reduce((sum, name) => sum + after[name] - before[name], 0) * 1000 / seconds);
    return {
      workMsPerS: perSecond('ScriptDuration', 'RecalcStyleDuration', 'LayoutDuration'),
      taskMsPerS: perSecond('TaskDuration'),
      seconds,
      cpu: cpuPercent(cpuBefore, cpuTimes())
    };
  };
  await page.evaluate(startStreams, {ids, chunkMs: 0});
  await page.waitForTimeout(600);
  const quiet = await measureWindow();
  await page.evaluate(startStreams, {ids, chunkMs, announce: false});
  await page.waitForTimeout(400);
  const background = await measureWindow();
  background.chunks = (await page.evaluate(stopStreams, {ids})).emitted;
  await page.waitForTimeout(400);
  const attempt = {
    value: tenth(background.workMsPerS - quiet.workMsPerS),
    quietWorkMsPerS: quiet.workMsPerS,
    backgroundWorkMsPerS: background.workMsPerS,
    quietTaskMsPerS: quiet.taskMsPerS,
    backgroundTaskMsPerS: background.taskMsPerS,
    chunksEmitted: background.chunks,
    machineCpuPercent: background.cpu
  };
  if (background.chunks < ((2 * background.seconds * 1000) / chunkMs) * 0.5)
    attempt.problems = ['the replies did not stream'];
  return attempt;
}

async function attempts(check, measure, retryUntil) {
  for (let i = 0; i < LIMITS.attempts; i++) {
    if (i > 0 && Date.now() > retryUntil) {
      check.retriesSkipped = 'time budget reached';
      break;
    }
    const attempt = await measure(i);
    check.attempts.push(attempt);
    console.error(`${check.id} attempt ${i + 1}: ${attempt.value} ${check.unit}` +
      (attempt.problems ? ' (' + attempt.problems.join('; ') + ')' : ''));
    if (validAttempt(attempt) && attempt.value <= check.limit) break;
  }
}

async function run(options) {
  const startedAt = Date.now();
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const out = path.resolve(options.out ?? path.join(os.tmpdir(), 'exomina-typing-latency'));
  const theme = path.resolve(options.theme ?? path.join(root, 'test/fixtures/typing-latency-theme'));
  const settings = {
    ...DEFAULTS,
    ...(options.size ? {size: options.size} : {}),
    ...(options.keys ? {keys: options.keys} : {})
  };
  await mkdir(out, {recursive: true});
  const scratch = await mkdtemp(path.join(out, 'qa-typing-'));
  const report = {
    at: new Date().toISOString(),
    measures: {
      keypress: 'Keydown to the end of the next rendered frame, timed in the page ' +
        '(event timestamp, then requestAnimationFrame and a message after the frame).',
      hiddenWork: 'Renderer script, style and layout time per second (CDP metrics) with two ' +
        'replies streaming in chats that are not open, minus the same window with none running.'
    },
    scope: 'Production renderer build, offscreen Electron window at 60 frames a second, ' +
      'synthetic data and theme package; no app profile, accounts or provider calls.',
    limits: {...LIMITS},
    settings: {
      ...settings, theme, dist: options.dist ? path.resolve(options.dist) : 'built from source'
    },
    scratchDirectory: scratch,
    checks: []
  };
  const save = async (archive = false) => {
    const staged = path.join(scratch, 'result.pending');
    await writeFile(staged, JSON.stringify(report, null, 2) + '\n', 'utf8');
    if (archive) {
      await copyFile(staged, path.join(scratch, 'result.json'));
    }
    await rename(staged, path.join(out, 'result.json'));
  };
  let app;
  let page;
  let server;
  const errors = [];
  const shutdownErrors = [];
  try {
    await save();
    const themePackage = await prepareTheme(theme, scratch);
    // The synthetic backend comes from the private source tree's design preview.
    try {
      await readFile(path.join(root, 'preview/mock-studio.mjs'));
    } catch {
      throw Error('This benchmark needs the design preview backend (preview/mock-studio.mjs), ' +
        'which is not part of this source tree.');
    }
    const {build, createServer} = await import('vite');
    const {_electron: electron} = await import('playwright');
    const dist = options.dist ? path.resolve(options.dist) : path.join(scratch, 'dist');
    const buildStarted = performance.now();
    if (!options.dist) {
      await build({root, logLevel: 'error', build: {outDir: dist, emptyOutDir: true}});
    }
    report.buildMs = Math.round(performance.now() - buildStarted);
    server = await createServer({
      root,
      configFile: false,
      plugins: [serveBuild(dist)],
      server: {port: 0, hmr: false},
      logLevel: 'error'
    });
    await server.listen();
    const env = {
      ...process.env,
      EXOMINA_BENCH_ROOT: root,
      EXOMINA_BENCH_DIR: scratch,
      EXOMINA_BENCH_THEME: themePackage,
      EXOMINA_BENCH_SIZE: settings.size,
      EXOMINA_BENCH_URL: `http://localhost:${server.config.server.port}${PREFIX}index.html`
    };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await electron.launch({
      args: [path.join(root, 'scripts/benchmark-typing-latency-main.cjs')],
      env,
      cwd: root,
      timeout: 45000
    });
    page = await app.firstWindow();
    page.setDefaultTimeout(20000);
    page.on('pageerror', error => errors.push(error.message));
    await page.getByRole('button', {name: 'Exomina home', exact: true}).waitFor();
    report.environment = await page.evaluate(() => ({
      window: `${innerWidth}x${innerHeight}`,
      devicePixelRatio,
      userAgent: navigator.userAgent.replace(/^.*?(Chrome\/\S+).*?(Electron\/\S+).*$/, '$1 $2')
    }));
    report.environment.cpu = os.cpus()[0]?.model?.trim();
    report.environment.logicalCpus = os.cpus().length;
    // Fractional display scaling rounds the window by a few pixels; more means the
    // system shrank it to fit the screen, which changes the layout being measured.
    const requested = settings.size.split('x').map(Number);
    const actual = report.environment.window.split('x').map(Number);
    if (actual.some((value, i) => Math.abs(value - requested[i]) > 8)) {
      throw Error(`The system sized the window to ${report.environment.window} instead of ` +
        `${settings.size}; pass a --size that fits this screen.`);
    }
    const themeEntry = await app.evaluate(() => globalThis.__benchThemes?.[0]);
    if (!themeEntry) throw Error('The theme package did not load.');
    report.theme = {id: themeEntry.id, name: themeEntry.name};
    await page.evaluate(setupPage, {theme: themeEntry});
    await page.locator('[data-chat-id="bench-open"] .chat-open').click();
    await page.locator('[data-message-index="140"]').waitFor({state: 'attached'});
    await page.locator('.scene-holder[data-scene="ready"]').waitFor({state: 'attached'});
    await page.locator('.scene-video video').first().waitFor({state: 'attached'});
    await page.getByRole('button', {name: 'Hide HUD', exact: true}).click();
    const chatMode = page.locator('.meridian-modes button').filter({hasText: 'Chat'});
    if (await chatMode.count()) await chatMode.first().click();
    await page.locator('.app-frame[data-hud="hidden"][data-meridian-bay="docked"]')
      .waitFor({state: 'attached'});
    await page.locator('.meridian-keyboard').waitFor({state: 'attached'});
    const input = page.locator('.composer textarea[aria-label="Message"]');
    await input.waitFor();
    await page.evaluate(installProbe);
    // Warm-up: the first keystrokes compile code paths and fill caches.
    await input.focus();
    await page.keyboard.type('warming up the composer before measuring', {delay: 30});
    await page.waitForTimeout(300);
    const retryUntil = startedAt + RETRY_BUDGET_MS;
    for (const scenario of SCENARIOS) {
      const check = {id: scenario.id, label: scenario.label, limit: LIMITS.keypressP95Ms,
        unit: 'ms p95', attempts: []};
      report.checks.push(check);
      await attempts(check, i => measureTyping(page, input, scenario, settings, i), retryUntil);
      await save();
    }
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const hidden = {id: 'hidden-work', label: 'renderer time taken by two replies in chats that are not open',
      limit: LIMITS.hiddenWorkMsPerS, unit: 'ms/s', attempts: []};
    report.checks.push(hidden);
    await attempts(hidden, () => measureHiddenWork(page, cdp, settings), retryUntil);
  } catch (error) {
    report.error = error.stack || String(error);
    await page?.screenshot({path: path.join(scratch, 'failure.png')}).catch(() => {});
    report.failureState = await page?.evaluate(() => {
      const attributes = el => el && Object.fromEntries([...el.attributes].map(a => [a.name, a.value]));
      return {
        frame: attributes(document.querySelector('.app-frame')),
        scene: attributes(document.querySelector('.scene-holder')),
        video: attributes(document.querySelector('.scene-video video')),
        window: [innerWidth, innerHeight],
        keydecks: document.querySelectorAll('.meridian-keydeck').length,
        composer: !!document.querySelector('.composer textarea[aria-label="Message"]')
      };
    }).catch(() => null);
  } finally {
    report.pageErrors = errors;
    await app?.close().catch(error => shutdownErrors.push(`Electron: ${error.message}`));
    await server?.close().catch(error => shutdownErrors.push(`Vite: ${error.message}`));
  }
  // A measured failure stands even if a later check could not be set up.
  const judged = judge(report.checks);
  report.verdict = report.error && judged.status !== 'fail'
    ? {...judged, status: 'unmeasured'}
    : judged;
  report.seconds = Math.round((Date.now() - startedAt) / 1000);
  if (shutdownErrors.length) {
    report.shutdownErrors = shutdownErrors;
  }
  const keep = report.verdict.status !== 'pass' || shutdownErrors.length > 0 ||
    process.env.EXOMINA_QA_KEEP_OUTPUT === '1';
  if (!keep) {
    delete report.scratchDirectory;
  }
  await save(keep);
  if (!keep) {
    try {
      await removeQaOutput(scratch, {work: out});
    } catch (error) {
      console.warn(`Could not remove benchmark scratch ${scratch}: ${error.message}`);
    }
  }
  return {report, out};
}

function describe(check, best) {
  if (check.id === 'hidden-work') {
    return `${best.backgroundWorkMsPerS} ms/s with two replies streaming against ` +
      `${best.quietWorkMsPerS} ms/s with none (machine CPU ${best.machineCpuPercent}%)`;
  }
  return `p50 ${best.p50Ms} ms, max ${best.maxMs} ms, ${best.measured}/${best.keys} keys, ` +
    `machine CPU ${best.machineCpuPercent}%`;
}

function print({report, out}) {
  const lines = ['Typing latency benchmark (limits change only with the owner\'s approval)'];
  for (const check of report.checks) {
    const verdict = report.verdict.checks.find(item => item.id === check.id);
    const head = `  ${check.id.padEnd(12)}${(verdict?.status || 'unmeasured').padEnd(11)}`;
    if (!verdict?.best) {
      const problems = check.attempts.flatMap(attempt => attempt.problems || []);
      lines.push(head + 'no valid attempt' + (problems.length ? ': ' + problems.join('; ') : ''));
      continue;
    }
    lines.push(head + `${verdict.value} ${check.unit} (limit ${check.limit}), ` +
      `${describe(check, verdict.best)}, attempts ${check.attempts.length}`);
  }
  if (report.error) lines.push('  could not measure: ' + report.error.split('\n')[0]);
  for (const error of report.shutdownErrors ?? []) {
    lines.push(`  could not close ${error}`);
  }
  if (report.scratchDirectory) {
    lines.push(`  scratch kept at: ${report.scratchDirectory}`);
  }
  lines.push(`${report.verdict.status.toUpperCase()}  in ${report.seconds} s, report: ` +
    path.join(out, 'result.json'));
  console.log(lines.join('\n'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const guard = setTimeout(() => {
    console.error('UNMEASURED  the benchmark took longer than 110 seconds');
    process.exit(2);
  }, 110000);
  guard.unref();
  try {
    const result = await run(parseArgs(process.argv.slice(2)));
    print(result);
    process.exitCode = {pass: 0, fail: 1}[result.report.verdict.status] ?? 2;
  } catch (error) {
    console.error('UNMEASURED  ' + (error.message || error));
    process.exitCode = 2;
  }
}
