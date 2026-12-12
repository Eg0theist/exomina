import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { HALL, RAIL, defaultRaptureUrls, raptureGeometry, startRapture } from '../src/rapture.js';
import { THEMES, THEME_PROFILE, normalizeAppearance, validateAppearance, resolveTheme } from '../desktop/themes.mjs';

test('Rapture Derelict resolves in the personal catalog with its own palette, thumbnail and artwork', () => {
  if (THEME_PROFILE !== 'personal') return;
  assert.equal(normalizeAppearance({ theme: 'rapture' }).theme, 'rapture');
  assert.equal(validateAppearance({ theme: 'rapture' }, {}).theme, 'rapture');
  assert.equal(resolveTheme({ theme: 'rapture' }, true).id, 'rapture');

  const theme = THEMES.find(t => t.id === 'rapture');
  const solaris = THEMES.find(t => t.id === 'solaris');
  assert.ok(theme, 'rapture should exist in personal THEMES');
  assert.equal(theme.name, 'Rapture Derelict');
  assert.equal(theme.effect, 'rapture');
  assert.equal(theme.scheme, 'dark');
  assert.equal(theme.preview, 'theme-art/rapture-thumb.webp');
  assert.notEqual(theme.colors.ground, solaris.colors.ground);
  assert.notEqual(theme.colors.accent, solaris.colors.accent);

  for (const asset of ['rapture-hall.webp', 'rapture-rail.webp', 'rapture-screen.jpg', 'rapture-steel.jpg', 'rapture-sheet.webp', 'rapture-console.webp', 'rapture-thumb.webp']) {
    const info = statSync(new URL(`../public/theme-art/${asset}`, import.meta.url));
    assert.ok(info.isFile() && info.size > 1000, `${asset} should exist and be non-empty`);
  }
});

test('the hall covers every window shape with scene, from narrow to 32:9, without side walls', () => {
  const cases = [[1920, 1080], [2560, 1080], [3440, 1440], [5120, 1440], [4890, 1440], [720, 820], [1280, 2000]];
  for (const [w, h] of cases) {
    const g = raptureGeometry(w, h, 1);
    assert.ok(g.sceneX <= 0 && g.sceneX + g.sceneW >= w, `${w}x${h}: hall spans the full width`);
    assert.ok(g.sceneY <= 0 && g.sceneY + g.sceneH >= h, `${w}x${h}: hall spans the full height`);
    assert.ok(Math.abs(g.sceneW / g.sceneH - 3) < 0.01, `${w}x${h}: plate keeps its 3:1 shape`);
    assert.ok(Math.abs((g.sceneX + g.sceneW / 2) - w / 2) <= 1, `${w}x${h}: stage stays centred`);
    assert.ok(w * h * g.fxDpr * g.fxDpr <= 2_600_000 * 1.01 || g.fxDpr === 0.6, `${w}x${h}: drawing cost stays capped`);
  }
  // A 16:9 window shows a bit under 60% of the room; 32:9 shows all of it, trimming under a quarter of its height.
  assert.ok(raptureGeometry(1920, 1080, 1).visible < 0.6);
  const superwide = raptureGeometry(5120, 1440, 2);
  assert.ok(superwide.visible > 0.96);
  assert.ok(superwide.sceneH / 1440 < 1.24);
  assert.equal(superwide.tier, 'ultrawide');
  assert.equal(raptureGeometry(1920, 1080, 1).tier, 'standard');
  assert.equal(raptureGeometry(720, 820, 1).tier, 'narrow');
  assert.equal(raptureGeometry(720, 820, 1).caps, false);
  assert.equal(raptureGeometry(1920, 1080, 1).caps, true);

  const fallback = raptureGeometry(0, NaN, -1);
  assert.equal(fallback.width, 1280);
  assert.equal(fallback.height, 720);
});

test('scene anchors stay inside the plate and the rail slices are ordered', () => {
  for (const lamp of HALL.lamps) assert.ok(lamp.x > 0 && lamp.x < 1 && lamp.y > 0 && lamp.y < 1);
  assert.ok(HALL.arch.x + HALL.arch.w < 1 && HALL.arch.y + HALL.arch.h < HALL.floor);
  assert.ok(HALL.arch.x > 0.37 && HALL.arch.x + HALL.arch.w < 0.54, 'the title card stays on the stage wall, clear of the work lamp');
  assert.ok(HALL.work.x > HALL.arch.x + HALL.arch.w && HALL.work.y < HALL.floor);
  assert.ok(RAIL.leftCap > RAIL.gauge.x + RAIL.gauge.r && RAIL.rightCap < RAIL.intercom.x);
  assert.ok(RAIL.plain[0] >= RAIL.leftCap && RAIL.once.every(([from, to]) => from < to && to <= RAIL.rightCap && from >= RAIL.plain[1]));
  assert.ok(RAIL.bulbs.every(b => b.x > RAIL.intercom.x && b.x < RAIL.intercom.x + RAIL.intercom.w));
  const g = raptureGeometry(1920, 1080, 1);
  assert.equal(g.railH, Math.round(RAIL.height * g.railK));
});

test('defaultRaptureUrls resolves relative to file:// and http:// base URIs', () => {
  const urls = defaultRaptureUrls('file:///C:/Exomina/dist/index.html');
  assert.equal(urls.hall, 'file:///C:/Exomina/dist/theme-art/rapture-hall.webp');
  assert.equal(urls.rail, 'file:///C:/Exomina/dist/theme-art/rapture-rail.webp');
  assert.equal(urls.screen, 'file:///C:/Exomina/dist/theme-art/rapture-screen.jpg');
  assert.equal(defaultRaptureUrls('http://localhost:5173/').steel, 'http://localhost:5173/theme-art/rapture-steel.jpg');
});

test('the stylesheet takes its textures from variables, so a build without the artwork still loads', () => {
  const css = readFileSync(new URL('../src/rapture.css', import.meta.url), 'utf8');
  assert.equal(/url\(/.test(css), false);
  assert.match(css, /var\(--rap-steel,none\)/);
  assert.match(css, /var\(--rap-cloth,none\)/);
  assert.match(css, /border-image-source:var\(--rap-sheet,none\)/);
  assert.match(css, /border-image-source:var\(--rap-console,none\)/);
  assert.match(css, /\.message\.assistant:not\(\.message-placeholder\)/);
  assert.match(css, /\[data-hud="hidden"\].*\.message\.assistant:not\(\.message-placeholder\)/);
  assert.match(css, /--rap-paper:/);
  assert.match(css, /--rap-ink:/);
  assert.match(css, /\.message\.assistant \.message-content \.code-header \.copy-button/);
});

test('startRapture respects reduced motion, pauses when hidden, and cleans up on stop', () => {
  const keys = ['window', 'document', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame', 'Image'];
  const original = Object.fromEntries(keys.map(k => [k, globalThis[k]]));
  try {
    let rafCalls = 0, cancelCalls = 0, clearCalls = 0, disconnected = 0, unsubscribed = 0;
    const winHandlers = {}, docHandlers = {};
    const media = { matches: false, addEventListener() {}, removeEventListener() {} };
    const gradient = () => ({ addColorStop() {} });
    const makeCtx = () => new Proxy({}, {
      get: (target, key) => key === 'clearRect' ? () => { clearCalls++; }
        : ['createRadialGradient', 'createLinearGradient'].includes(key) ? gradient
        : key in target ? target[key] : () => {},
      set: (target, key, value) => { target[key] = value; return true; },
    });
    const makeCanvas = () => ({ width: 0, height: 0, getContext: () => makeCtx() });
    const makeElements = (w = 1920, h = 1080) => ({
      container: { getBoundingClientRect: () => ({ width: w, height: h }) },
      scene: { style: {} }, railLayer: { style: {} }, fittings: { style: {} },
      fx: makeCanvas(), over: makeCanvas(), rail: makeCanvas(),
    });
    globalThis.window = {
      innerWidth: 1920, innerHeight: 1080, devicePixelRatio: 1, matchMedia: () => media,
      addEventListener: (k, fn) => { winHandlers[k] = fn; }, removeEventListener: k => { delete winHandlers[k]; },
    };
    globalThis.document = {
      hidden: false, baseURI: 'file:///C:/Exomina/dist/index.html',
      addEventListener: (k, fn) => { docHandlers[k] = fn; }, removeEventListener: k => { delete docHandlers[k]; },
    };
    globalThis.ResizeObserver = class { observe() {} disconnect() { disconnected++; } };
    globalThis.requestAnimationFrame = () => ++rafCalls;
    globalThis.cancelAnimationFrame = () => { cancelCalls++; };
    globalThis.Image = undefined;

    // Reduced motion: one still frame on every canvas, no animation loop, no drift.
    const stillEls = makeElements(5120, 1440);
    let reported = null;
    const still = startRapture(stillEls, { motion: 'reduced', onGeometry: g => { reported = g; } });
    assert.equal(rafCalls, 0);
    assert.equal(still.moving(), false);
    assert.ok(clearCalls >= 3);
    assert.equal(reported.tier, 'ultrawide');
    assert.equal(stillEls.scene.style.width, `${reported.sceneW}px`);
    assert.equal(stillEls.scene.style.transform, 'translate3d(0.00px, 0.00px, 0)');
    assert.equal(stillEls.railLayer.style.height, `${reported.railH}px`);
    assert.equal(stillEls.fittings.style.transform, stillEls.railLayer.style.transform);
    assert.doesNotThrow(() => { still.setScene({ mode: 'working' }); still.pulse(); still.refresh(); });
    still.stop();

    let setVisible;
    const moving = startRapture(makeElements(), { motion: 'system', subscribeVisibility: fn => { setVisible = fn; return () => { unsubscribed++; }; } });
    assert.equal(moving.moving(), true);
    assert.equal(rafCalls, 1);
    setVisible(false);
    assert.equal(moving.moving(), false);
    assert.equal(cancelCalls, 1);
    setVisible(true);
    assert.equal(rafCalls, 2);
    globalThis.document.hidden = true;
    docHandlers.visibilitychange?.();
    assert.equal(moving.moving(), false);
    assert.equal(cancelCalls, 2);
    moving.stop();
    assert.equal(disconnected, 2);
    assert.equal(unsubscribed, 1);
    assert.deepEqual(winHandlers, {});
    assert.deepEqual(docHandlers, {});

    assert.doesNotThrow(() => startRapture({}).refresh());
  } finally {
    for (const [k, v] of Object.entries(original)) {
      if (v === undefined) delete globalThis[k]; else globalThis[k] = v;
    }
  }
});
