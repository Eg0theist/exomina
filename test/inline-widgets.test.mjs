import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INLINE_WIDGET_MAX_BYTES,
  INLINE_WIDGET_MAX_PER_MESSAGE,
  INLINE_WIDGET_INSTRUCTIONS,
  findInlineWidgets,
  inlineWidgetPolicy,
  sanitizeWidgetTheme,
  buildInlineWidgetDocument,
  InlineWidgetRegistry,
} from '../desktop/inline-widgets.mjs';

test('findInlineWidgets parses closed, titled, untitled, streaming, and nested widget fences accurately', () => {
  const md = [
    'Here is a comparison:',
    '',
    '```exomina-widget title="Latency vs Cost"',
    '<div class="w-card">Hello</div>',
    '```',
    '',
    'And an example inside a markdown fence that must NOT match:',
    '',
    '````markdown',
    '```exomina-widget title="Nested Example"',
    '<div>Not live</div>',
    '```',
    '````',
    '',
    'And a plain-title widget:',
    '~~~exomina-widget Compound Calculator',
    '<input type="range" min="1" max="10" />',
    '~~~',
  ].join('\n');

  const widgets = findInlineWidgets(md);
  assert.equal(widgets.length, 2);
  assert.equal(widgets[0].title, 'Latency vs Cost');
  assert.equal(widgets[0].closed, true);
  assert.equal(widgets[0].code, '<div class="w-card">Hello</div>');
  assert.equal(md.slice(widgets[0].codeStart, widgets[0].codeStart + widgets[0].code.length), widgets[0].code);
  assert.equal(widgets[1].title, 'Compound Calculator');
  assert.equal(widgets[1].closed, true);
  assert.equal(widgets[1].code, '<input type="range" min="1" max="10" />');

  const streaming = 'Intro\n\n```exomina-widget title="Streaming Slider"\n<div class="w-card">building...';
  const live = findInlineWidgets(streaming);
  assert.equal(live.length, 1);
  assert.equal(live[0].title, 'Streaming Slider');
  assert.equal(live[0].closed, false);
  assert.equal(live[0].end, streaming.length);
});

test('findInlineWidgets caps widgets per message and flags oversized blocks cleanly', () => {
  const many = Array.from({ length: INLINE_WIDGET_MAX_PER_MESSAGE + 3 }, (_, i) =>
    `\`\`\`exomina-widget title="W${i}"\n<div>${i}</div>\n\`\`\``
  ).join('\n\n');
  assert.equal(findInlineWidgets(many).length, INLINE_WIDGET_MAX_PER_MESSAGE);

  const big = '```exomina-widget title="Huge"\n' + 'x'.repeat(INLINE_WIDGET_MAX_BYTES + 100) + '\n```';
  const found = findInlineWidgets(big);
  assert.equal(found.length, 1);
  assert.equal(found[0].oversized, true);
});

test('inlineWidgetPolicy enforces opaque sandbox with zero network, frames, or forms', () => {
  const headerCsp = inlineWidgetPolicy({ header: true });
  const metaCsp = inlineWidgetPolicy({ header: false });
  assert.match(headerCsp, /default-src 'none'/);
  assert.match(headerCsp, /script-src 'unsafe-inline'/);
  assert.match(headerCsp, /style-src 'unsafe-inline'/);
  assert.match(headerCsp, /connect-src 'none'/);
  assert.match(headerCsp, /frame-src 'none'/);
  assert.match(headerCsp, /object-src 'none'/);
  assert.match(headerCsp, /form-action 'none'/);
  assert.match(headerCsp, /base-uri 'none'/);
  assert.match(headerCsp, /sandbox allow-scripts/);
  assert.doesNotMatch(headerCsp, /allow-same-origin/);
  assert.doesNotMatch(metaCsp, /sandbox allow-scripts/);
});

test('sanitizeWidgetTheme accepts safe Exomina CSS tokens and drops CSS/HTML injection payloads', () => {
  const clean = sanitizeWidgetTheme({
    scheme: 'light',
    motion: 'reduced',
    vars: {
      '--bg': 'rgb(245, 243, 238)',
      '--accent': 'oklab(0.65 -0.08 0.05)',
      '--font': "'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif",
      '--font-size': '14.5px',
      '--text': 'red; } body { background: url(https://evil.example/x); } /*',
      '--unknown-var': '#ff0000',
    },
  });
  assert.equal(clean.scheme, 'light');
  assert.equal(clean.motion, 'reduced');
  assert.equal(clean.vars['--bg'], 'rgb(245, 243, 238)');
  assert.equal(clean.vars['--accent'], 'oklab(0.65 -0.08 0.05)');
  assert.equal(clean.vars['--font'], "'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif");
  assert.equal(clean.vars['--font-size'], '14.5px');
  assert.equal(clean.vars['--text'], undefined);
  assert.equal(clean.vars['--unknown-var'], undefined);
});

test('buildInlineWidgetDocument injects CSP, Exomina theme tokens, utility kit, and live resize/theme runtime', () => {
  const doc = buildInlineWidgetDocument({
    html: '<div class="w-card"><h3>Demo</h3><button class="w-btn-primary" id="b">Click</button></div><script>document.getElementById("b").onclick=()=>console.log(1);</script>',
    token: 'a'.repeat(32),
    theme: {
      scheme: 'dark',
      motion: 'system',
      vars: { '--bg': 'rgb(18, 22, 20)', '--accent': 'rgb(184, 233, 203)' },
    },
  });
  assert.match(doc, /^<!doctype html>/i);
  assert.match(doc, /http-equiv="Content-Security-Policy"/);
  assert.match(doc, /--bg:rgb\(18, 22, 20\)/);
  assert.match(doc, /--accent:rgb\(184, 233, 203\)/);
  assert.match(doc, /\.w-card\{/);
  assert.match(doc, /exomina-widget:resize/);
  assert.match(doc, /exomina-widget:theme/);
  assert.match(doc, /<div class="w-card"><h3>Demo<\/h3>/);
});

test('InlineWidgetRegistry mounts, serves with strict headers, enforces caps, and unmounts cleanly', async () => {
  const registry = new InlineWidgetRegistry({ maxMounts: 3 });
  const mounted = registry.mount({
    html: '<div class="w-kpi"><span class="w-kpi-label">Score</span><strong class="w-kpi-value">94%</strong></div>',
    theme: { scheme: 'dark', vars: { '--accent': 'rgb(184, 233, 203)' } },
  });
  assert.match(mounted.token, /^[a-f0-9]{32}$/);
  assert.equal(mounted.url, `exomina-feature://w${mounted.token}/widget.html`);

  const response = await registry.serve(new Request(mounted.url));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Content-Type') || '', /text\/html/);
  assert.match(response.headers.get('Content-Security-Policy') || '', /sandbox allow-scripts/);
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
  const html = await response.text();
  assert.match(html, /Score/);

  // Wrong path or method returns 404.
  assert.equal((await registry.serve(new Request(`exomina-feature://w${mounted.token}/other.html`))).status, 404);
  assert.equal((await registry.serve(new Request(mounted.url, { method: 'POST' }))).status, 404);

  // Oversized mount is rejected.
  assert.throws(() => registry.mount({ html: 'a'.repeat(INLINE_WIDGET_MAX_BYTES + 1) }), /64 KiB/);

  // LRU eviction keeps memory bounded.
  const m2 = registry.mount({ html: '<p>2</p>' });
  const m3 = registry.mount({ html: '<p>3</p>' });
  const m4 = registry.mount({ html: '<p>4</p>' });
  assert.equal((await registry.serve(new Request(mounted.url))).status, 404);
  assert.equal((await registry.serve(new Request(m4.url))).status, 200);

  // Explicit unmount revokes immediately.
  assert.equal(registry.unmount(m4.token), true);
  assert.equal((await registry.serve(new Request(m4.url))).status, 404);
  assert.equal(registry.unmount(m2.token), true);
  assert.equal(registry.unmount(m3.token), true);

  assert.match(INLINE_WIDGET_INSTRUCTIONS, /exomina-widget/);
});
