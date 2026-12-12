import assert from 'node:assert/strict';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { _electron as electron } from 'playwright';

const root = fileURLToPath(new URL('../', import.meta.url));
const locales = {
  en: {
    file: 'index.html', model: 'Continue with ', leave: 'Close it and come back in four weeks →',
    source: 'Open the original message', restart: 'Start over', flip: 'Space or tap flips gravity',
    latest: n => 'The latest version is ' + n + '.',
    preview: n => 'When you left, the preview was on version ' + n + '.',
    cases: {
      game: ['A game', 'A game about hopping between floating islands.',
        'Make an island game with <blue> islands & “small” frogs.',
        { flip: 'Make each press flip gravity.', night: 'Make it night.' }],
      money: ['A subscription tool', 'Show me what my subscriptions cost.',
        'A subscription tracker for Café & Library.',
        { usage: 'Which ones do I barely use?', year: 'Show me the yearly total.', cancel: 'What do I save if I cancel those?' }],
      beat: ['A beat machine', 'A little beat machine to mess about with.',
        'A beat machine for a “slow” song & handclaps.',
        { bass: 'Add a bassline.', dark: 'Slower and darker.' }],
    },
  },
  de: {
    file: 'de/index.html', model: 'Weiter mit ', leave: 'Schließen und in vier Wochen wiederkommen →',
    source: 'Originalnachricht öffnen', restart: 'Neu starten', flip: 'Leertaste oder Tippen kehrt die Schwerkraft um',
    latest: n => 'Die neueste Version ist ' + n + '.',
    preview: n => 'Beim Schließen war in der Vorschau Version ' + n + ' geöffnet.',
    cases: {
      game: ['Ein Spiel', 'Ein Spiel, in dem ich zwischen schwebenden Inseln springe.',
        'Ein Inselspiel mit <blauen> Inseln & „kleinen“ Fröschen.',
        { flip: 'Jeder Druck soll die Schwerkraft umkehren.', night: 'Mach es Nacht.' }],
      money: ['Ein Abo-Werkzeug', 'Zeig mir, was meine Abos mich kosten.',
        'Ein Abo-Werkzeug für Café & Bibliothek.',
        { usage: 'Welche nutze ich kaum?', year: 'Zeig mir die Summe pro Jahr.', cancel: 'Was spare ich, wenn ich die kündige?' }],
      beat: ['Eine Beatmaschine', 'Eine kleine Beatmaschine zum Herumspielen.',
        'Eine Beatmaschine für „ruhige“ Musik & Klatschen.',
        { bass: 'Füg eine Basslinie hinzu.', dark: 'Langsamer und düsterer.' }],
    },
  },
};
const examples = [
  { kind: 'game', entry: 'guided', edits: ['flip', 'night'], model: 'Claude', view: 1,
    preview: { flip: false, night: false }, latest: { flip: true, night: true } },
  { kind: 'game', entry: 'typed', edits: ['night', 'flip'], model: 'Gemini', view: 3,
    preview: { flip: true, night: true }, latest: { flip: true, night: true } },
  { kind: 'money', entry: 'guided', edits: ['usage', 'year'], model: 'Gemini', view: 2,
    preview: { monthly: '€109', yearly: false, usage: true, saving: false },
    latest: { monthly: '€109', yearly: true, usage: true, saving: false } },
  { kind: 'money', entry: 'typed', edits: ['usage', 'cancel'], model: 'Claude', view: 2,
    preview: { monthly: '€109', yearly: false, usage: true, saving: false },
    latest: { monthly: '€34', yearly: false, usage: true, saving: true } },
  { kind: 'beat', entry: 'guided', edits: ['bass'], model: 'Claude', view: 2,
    preview: { bass: true, tempo: '118', firstKick: false }, latest: { bass: true, tempo: '118', firstKick: false } },
  { kind: 'beat', entry: 'typed', edits: ['dark', 'bass'], model: 'Gemini', view: 2,
    preview: { bass: false, tempo: '88', firstKick: false }, latest: { bass: true, tempo: '88', firstKick: false } },
];
const widths = [{ width: 1280, height: 900 }, { width: 390, height: 844 }];
const replay = process.env.EXOMINA_WEBSITE_DEMO_REPLAY;
const capture = process.env.EXOMINA_WEBSITE_DEMO_CAPTURE === '1';

async function siteDirectory(scratch) {
  const overlay = join(root, 'scripts', 'public-template', 'package-overlay.json');
  const hasTemplate = await access(overlay).then(() => true, error => {
    if (error.code !== 'ENOENT') throw error;
    return false;
  });
  if (!hasTemplate) return join(root, 'docs');
  const { applyPublicTemplate } = await import('../scripts/public-export.mjs');
  const output = join(scratch, 'public');
  await applyPublicTemplate(root, output);
  return join(output, 'docs');
}

function previewState(demo, example, words) {
  return demo.locator('.d-toy').evaluate((node, { kind, flip }) => {
    if (kind === 'game') {
      return { flip: node.querySelector('.g-help').textContent === flip, night: !!node.querySelector('.g-night') };
    }
    if (kind === 'money') {
      return {
        monthly: node.querySelector('[data-m]').textContent,
        yearly: !node.querySelector('[data-y]').hidden,
        usage: !!node.querySelector('.y-usage'),
        saving: !node.querySelector('[data-sv]').hidden,
      };
    }
    return {
      bass: !node.querySelector('.b-row:last-child').hidden,
      tempo: node.querySelector('.b-tempo output').textContent,
      firstKick: node.querySelector('.b-cell').getAttribute('aria-pressed') === 'true',
    };
  }, { kind: example.kind, flip: words.flip });
}

async function runExample(page, docs, words, example, viewport, takeFrame) {
  const [tile, guided, typed, edits] = words.cases[example.kind];
  const request = example.entry === 'guided' ? guided : typed;
  const lastVersion = example.edits.length + 1;
  await page.setViewportSize(viewport);
  const started = performance.now();
  await page.goto(pathToFileURL(join(docs, words.file)).href, { waitUntil: 'load' });
  const demo = page.locator('.demo');
  const log = demo.locator('.d-log');
  const versions = demo.locator('.d-vers');
  const version = value => versions.getByRole('button', { name: String(value), exact: true });
  const currentVersion = async () => Number(await versions.locator('[aria-pressed="true"]').textContent());
  const button = (name, parent = demo) => parent.getByRole('button', { name, exact: true });
  const picker = demo.getByRole('button', { name: new RegExp('^' + tile + ' ') });
  await picker.waitFor();
  const mountMs = performance.now() - started;
  if (example.entry === 'guided') {
    await picker.press('Enter');
  } else {
    const input = demo.locator('.d-compose input');
    await input.fill(typed);
    await input.press('Enter');
  }
  const originalInChat = await log.locator('.m-user').first().textContent();
  if (example.kind === 'money') await demo.locator('.y-price input').first().fill('17');
  if (example.kind === 'beat') await demo.locator('.b-cell').first().press('Enter');
  for (const edit of example.edits) await button(edits[edit]).press('Enter');

  await button(words.model + example.model).press('Enter');
  if (example.view !== lastVersion) await version(example.view).press('Enter');
  const before = await previewState(demo, example, words);
  assert.equal(await currentVersion(), example.view);
  await button(words.leave).press('Enter');
  const answer = log.locator('.m-ai').last();
  const disclosure = answer.getByText(words.source, { exact: true });
  await disclosure.waitFor();
  const reply = await answer.innerText();
  const quote = answer.locator('.m-src');
  await disclosure.focus();
  await page.keyboard.press('Enter');
  await quote.waitFor({ state: 'visible' });
  const quoted = await quote.evaluate(node =>
    node.querySelector('q')?.textContent ??
    [...node.childNodes].find(child => child.nodeType === Node.TEXT_NODE)?.textContent.slice(1, -1));
  const stableFocus = await disclosure.count() === 1 &&
    await disclosure.evaluate(node => node === document.activeElement);
  let repeatable = false;
  let frame;
  if (takeFrame) {
    frame = (await answer.screenshot({ type: 'jpeg', quality: 58, scale: 'css' })).toString('base64');
  }
  if (stableFocus) {
    await disclosure.press('Space');
    await quote.waitFor({ state: 'hidden' });
    await disclosure.press('Enter');
    await quote.waitFor({ state: 'visible' });
    repeatable = await disclosure.evaluate(node => node === document.activeElement) &&
      await quote.locator('q').textContent() === request;
  }
  const after = await previewState(demo, example, words);
  const returnedView = await currentVersion();
  const count = await versions.getByRole('button').count();
  const model = await demo.locator('.d-bar [data-model]').textContent();
  if (returnedView !== lastVersion) await version(lastVersion).press('Enter');
  const latest = await previewState(demo, example, words);
  await button(words.restart).press('Enter');
  await picker.waitFor();
  const reset = await log.locator('.m-user,.m-src').count() === 0 &&
    await versions.getByRole('button').count() === 0 &&
    await demo.locator('.d-bar [data-model]').textContent() === 'ChatGPT';

  return {
    mountMs, frame,
    checks: {
      originalInChat: originalInChat === request,
      readBack: quoted === request && reply.includes(request),
      latestVersion: count === lastVersion && reply.includes(words.latest(lastVersion)),
      previewVersion: returnedView === example.view &&
        (example.view === lastVersion ? !reply.includes(words.preview(example.view)) : reply.includes(words.preview(example.view))),
      stage: JSON.stringify(before) === JSON.stringify(example.preview) &&
        JSON.stringify(after) === JSON.stringify(example.preview) &&
        JSON.stringify(latest) === JSON.stringify(example.latest),
      model: model === example.model,
      keyboard: stableFocus && repeatable,
      reset,
    },
  };
}

test('website demo returns to the exact opening request and identifies the previewed version', {
  timeout: replay ? 180000 : 90000,
}, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'exomina-public-demo-test-'));
  let app;
  try {
    const docs = await siteDirectory(scratch);
    const args = [join(root, 'scripts', 'qa-design-main.cjs')];
    const env = { ...process.env, EXOMINA_DESIGN_QA_DIR: scratch, EXOMINA_DESIGN_QA_URL: 'about:blank' };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await electron.launch({ args, env, timeout: 30000 });
    const page = await app.firstWindow();
    await page.waitForLoadState();
    page.setDefaultTimeout(8000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const network = [];
    const errors = [];
    await page.route(/^(?:https?|wss?):/i, route => {
      network.push(route.request().url());
      return route.abort();
    });
    page.on('websocket', socket => network.push(socket.url()));
    page.on('pageerror', error => errors.push(error.message));

    const matrix = widths.flatMap(viewport => Object.keys(locales).flatMap(locale =>
      examples.map(example => ({ viewport, locale, example }))));
    const selected = replay ? matrix : matrix.filter(({ viewport, locale, example }) =>
      (viewport.width === 1280 && locale === 'en' && example.entry === 'guided') ||
      (viewport.width === 390 && locale === 'de' && example.entry === 'typed'));
    const failures = [];
    const traces = [];
    const order = replay === 'reverse' ? [...selected].reverse() : selected;
    for (const { viewport, locale, example } of order) {
      const key = [locale, viewport.width, example.kind, example.entry].join('-');
      const takeFrame = capture && ['en-1280-game-guided', 'de-390-money-guided'].includes(key);
      const obs = await runExample(page, docs, locales[locale], example, viewport, takeFrame);
      const failed = Object.keys(obs.checks).filter(check => !obs.checks[check]);
      traces.push({ key, mountMs: Math.round(obs.mountMs * 100) / 100, failed });
      if (failed.length) failures.push(key + ' ' + failed.join(', '));
      if (obs.frame) console.log('DEMO_FRAME ' + key + ' ' + obs.frame);
    }
    if (replay) console.log('DEMO_REPLAY ' + JSON.stringify(traces));
    assert.deepEqual(network, []);
    assert.deepEqual(errors, []);
    assert.deepEqual(failures, []);
  } finally {
    try {
      await app?.close();
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }
});
