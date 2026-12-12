import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';

const srcUrl = name => new URL('../src/' + name, import.meta.url);
const readSrc = name => readFile(srcUrl(name), 'utf8');

test('no stylesheet combines :has() with ::placeholder or :has(:focus-visible)', async () => {
  const files = (await readdir(new URL('../src', import.meta.url))).filter(name => name.endsWith('.css'));
  const placeholderHas = [];
  const focusVisibleHas = [];
  for (const file of files) {
    const css = (await readSrc(file)).replace(/\/\*[\s\S]*?\*\//g, '');
    const selectors = css.split('}').map(block => block.split('{')[0].trim()).filter(Boolean);
    for (const selector of selectors) {
      if (selector.includes(':has(') && selector.includes('::placeholder')) placeholderHas.push(`${file}: ${selector}`);
      if (selector.includes(':has(:focus-visible)')) focusVisibleHas.push(`${file}: ${selector}`);
    }
  }
  assert.deepEqual(placeholderHas, [], 'Combining :has() with ::placeholder forces subtree style invalidation on every textarea keystroke');
  assert.deepEqual(focusVisibleHas, [], 'Using :has(:focus-visible) triggers broad style invalidation on keystrokes');
});

test('hud.css drops dead O(N^2) sibling :has() message rule and reveals keyboard-focused WindowHeader via attribute', async () => {
  const hudCss = await readSrc('hud.css');
  const headerJsx = await readSrc('WindowHeader.jsx');
  assert.doesNotMatch(hudCss, /\.message:has\(~\s*\.message\.user\)/);
  assert.match(hudCss, /\[data-hud="hidden"\] \.window-header\[data-focus-visible\]>\*/);
  assert.match(headerJsx, /data-focus-visible/);
  assert.match(headerJsx, /:focus-visible/);
});

test('Meridian Signal styles the docked placeholder via data-meridian-view instead of .main-shell:has()', async () => {
  const meridianCss = await readSrc('meridian-signal.css');
  const meridianJsx = await readSrc('MeridianSignal.jsx');
  assert.match(meridianJsx, /dataset\.meridianView/);
  assert.match(meridianCss, /\[data-meridian-view="signal"\][^{]*textarea\[aria-label="Message"\]::placeholder/);
});

test('off-screen message placeholders avoid paint containment, clipping, animations and pseudo-elements', async () => {
  const app = await readSrc('App.jsx');
  const refreshCss = await readSrc('refresh.css');
  const placeholderLine = app.split('\n').find(line => line.includes('message-placeholder')) || '';
  assert.ok(placeholderLine.includes("contain:'size layout'") || placeholderLine.includes("contain: 'size layout'"), 'placeholder should use size+layout containment without paint containment');
  assert.ok(!placeholderLine.includes("contain:'strict'") && !placeholderLine.includes("contain: 'strict'"), 'contain:strict creates per-placeholder paint chunks that slow PaintArtifactCompositor::Update');
  assert.ok(!placeholderLine.includes("overflow:'hidden'") && !placeholderLine.includes("overflow: 'hidden'"), 'overflow:hidden creates per-placeholder clip nodes on empty placeholders');
  assert.match(refreshCss, /\.message\.message-placeholder\{[^}]*animation:none!important/);
  assert.match(refreshCss, /\.message\.message-placeholder::before,\s*\.message\.message-placeholder::after\{[^}]*content:none!important/);
});

test('Solaris styles Mind view and ultrawide tier via data attributes instead of :has()', async () => {
  const solarisCss = await readSrc('solaris.css');
  const solarisJsx = await readSrc('Solaris.jsx');
  assert.doesNotMatch(solarisCss, /:has\(/);
  assert.match(solarisJsx, /dataset\.solarisView/);
  assert.match(solarisJsx, /dataset\.solarisTier/);
});
