import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { THEMES, THEME_PROFILE, DEFAULT_APPEARANCE, normalizeAppearance, validateAppearance, resolveTheme } from '../desktop/themes.mjs';
import { prepareAppOperation } from '../desktop/app-control-contract.mjs';
import { defaultSkynetUrls, skynetBackdropLayout, skynetGeometry, buildSkynetLattice, startSkynet } from '../src/skynet.js';
import {
  SKYNET_MERCURY_META,
  SKYNET_MERCURY_PRESETS,
  skynetMercuryAnchor,
  computeScreenToPlateUv,
  computePlateUvToGaze,
  startSkynetMercury25D,
} from '../src/skynet-mercury-25d.js';

test('Skynet resolves in the personal catalog with Abyssal Mercury preview and is accepted by app_control', () => {
  if (THEME_PROFILE !== 'personal') return;
  const theme = THEMES.find(item => item.id === 'skynet');
  assert.ok(theme, 'skynet should exist in the personal catalog');
  assert.equal(theme.name, 'Skynet');
  assert.equal(theme.scheme, 'dark');
  assert.equal(theme.effect, 'skynet');
  assert.equal(theme.preview, 'theme-art/skynet-thumb.webp');
  assert.equal(normalizeAppearance({ theme: 'skynet' }).theme, 'skynet');
  assert.equal(validateAppearance({ theme: 'skynet' }, {}).theme, 'skynet');
  assert.equal(resolveTheme({ theme: 'skynet' }, true).id, 'skynet');

  const op = prepareAppOperation('settings.patch', { appearance: { theme: 'skynet' } }, { settings: { appearance: DEFAULT_APPEARANCE } });
  assert.equal(op.after.appearance.theme, 'skynet');
});

test('Aerospace Spec offline fonts (Barlow + IBM Plex Mono) exist as valid WOFF2 binaries and are declared in fonts.css', () => {
  const fontsCss = readFileSync(new URL('../src/fonts.css', import.meta.url), 'utf8');
  for (const family of ['Barlow', 'IBM Plex Mono']) {
    assert.match(fontsCss, new RegExp(`font-family:'${family}'`), `${family} should be declared in fonts.css`);
  }
  const barlowRefs = [...fontsCss.matchAll(/url\(['"]?(\.\/assets\/fonts\/barlow-[^'")]+)['"]?\)/g)].map(m => m[1]);
  assert.equal(barlowRefs.length, 10, 'expected 10 latin/latin-ext WOFF2 subsets for Barlow (300/400/400i/500/600)');
  const monoRefs = [...fontsCss.matchAll(/url\(['"]?(\.\/assets\/fonts\/ibm-plex-mono-[^'")]+)['"]?\)/g)].map(m => m[1]);
  assert.equal(monoRefs.length, 4, 'expected 4 latin/latin-ext WOFF2 subsets for IBM Plex Mono');
  for (const rel of [...barlowRefs, ...monoRefs]) {
    const fileUrl = new URL(`../src/${rel.replace(/^\.\//, '')}`, import.meta.url);
    const info = statSync(fileUrl);
    assert.ok(info.isFile() && info.size > 4000, `${rel} should be a non-empty font file`);
    const magic = readFileSync(fileUrl).subarray(0, 4).toString('ascii');
    assert.equal(magic, 'wOF2', `${rel} should be a valid WOFF2 binary`);
  }
});

test('Abyssal Mercury Pool 4K plates, tick-cleaned live plates, masks, and thumbnail exist as valid WebP binaries', () => {
  if (THEME_PROFILE !== 'personal') return;
  for (const asset of [
    'skynet-mercury-workspace.webp',
    'skynet-mercury-workspace-clean.webp',
    'skynet-mercury-workspace-mask.webp',
    'skynet-mercury-core.webp',
    'skynet-mercury-core-clean.webp',
    'skynet-mercury-core-mask.webp',
    'skynet-thumb.webp',
  ]) {
    const fileUrl = new URL(`../public/theme-art/${asset}`, import.meta.url);
    const info = statSync(fileUrl);
    assert.ok(info.isFile() && info.size > 10_000, `${asset} should be a non-empty image file`);
    const buf = readFileSync(fileUrl);
    assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF', `${asset} should start with RIFF`);
    assert.equal(buf.subarray(8, 12).toString('ascii'), 'WEBP', `${asset} should have WEBP header`);
  }
  const fileUrls = defaultSkynetUrls('file:///C:/Exomina/dist/index.html');
  assert.equal(fileUrls.workspace, 'file:///C:/Exomina/dist/theme-art/skynet-mercury-workspace.webp');
  assert.equal(fileUrls.core, 'file:///C:/Exomina/dist/theme-art/skynet-mercury-core.webp');
  assert.equal(fileUrls.workspaceClean, 'file:///C:/Exomina/dist/theme-art/skynet-mercury-workspace-clean.webp');
  assert.equal(fileUrls.workspaceMask, 'file:///C:/Exomina/dist/theme-art/skynet-mercury-workspace-mask.webp');
  assert.equal(fileUrls.coreClean, 'file:///C:/Exomina/dist/theme-art/skynet-mercury-core-clean.webp');
  assert.equal(fileUrls.coreMask, 'file:///C:/Exomina/dist/theme-art/skynet-mercury-core-mask.webp');
  const httpUrls = defaultSkynetUrls('http://127.0.0.1:4173/');
  assert.equal(httpUrls.workspace, 'http://127.0.0.1:4173/theme-art/skynet-mercury-workspace.webp');
  assert.equal(httpUrls.core, 'http://127.0.0.1:4173/theme-art/skynet-mercury-core.webp');
  assert.equal(httpUrls.workspaceClean, 'http://127.0.0.1:4173/theme-art/skynet-mercury-workspace-clean.webp');
  assert.equal(httpUrls.coreMask, 'http://127.0.0.1:4173/theme-art/skynet-mercury-core-mask.webp');
});

test('skynetBackdropLayout classifies narrow, standard, and ultrawide viewports cleanly', () => {
  assert.equal(skynetBackdropLayout(680, 820).tier, 'narrow');
  assert.equal(skynetBackdropLayout(1440, 900).tier, 'standard');
  assert.equal(skynetBackdropLayout(1920, 1080).tier, 'standard');
  assert.equal(skynetBackdropLayout(2560, 1080).tier, 'ultrawide');
  assert.equal(skynetBackdropLayout(5120, 1440).tier, 'ultrawide');
  const fallback = skynetBackdropLayout(0, NaN);
  assert.equal(fallback.width, 1280);
  assert.equal(fallback.height, 720);
  assert.equal(fallback.tier, 'standard');
});

test('skynetGeometry and buildSkynetLattice scale cleanly from narrow panes to 32:9 ultrawide', () => {
  const cases = [[680, 820, 1], [1280, 720, 1], [1920, 1080, 1], [3440, 1440, 1.5], [5120, 1440, 2]];
  for (const [w, h, dpr] of cases) {
    for (const quiet of [true, false]) {
      const g = skynetGeometry(w, h, dpr, quiet);
      assert.equal(g.width, w);
      assert.equal(g.height, h);
      assert.ok(w * h * g.dpr * g.dpr <= 2_400_000 * 1.02 || g.dpr === 0.65, `${w}x${h}: pixel budget stays capped`);
      assert.ok(g.coreX > 0 && g.coreX < w && g.coreY > 0 && g.coreY < h);
      const lattice = buildSkynetLattice(g);
      assert.ok(lattice.nodes.length >= 18 && lattice.edges.length >= 12);
      for (const node of lattice.nodes) {
        assert.ok(node.bx >= 0 && node.bx <= w && node.by >= 0 && node.by <= h);
      }
    }
  }
  assert.equal(skynetGeometry(5120, 1440, 2, true).tier, 'ultrawide');
  assert.equal(skynetGeometry(1920, 1080, 1, true).tier, 'standard');
  assert.equal(skynetGeometry(680, 820, 1, true).tier, 'narrow');

  const fallback = skynetGeometry(0, NaN, -1, true);
  assert.equal(fallback.width, 1280);
  assert.equal(fallback.height, 720);
});

test('skynet.css covers Aerospace Spec typography, Smoked Glass, Island sidebar, Capsule composer, WebGL2 canvas, and Core mode without context bar', () => {
  const css = readFileSync(new URL('../src/skynet.css', import.meta.url), 'utf8');
  const appJsx = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.match(css, /'Barlow'/);
  assert.match(css, /'IBM Plex Mono'/);
  assert.match(css, /--sky-glass-bg:/);
  assert.match(css, /html\[data-theme="skynet"\]\[data-chat-layout="margin-script"\]/);
  assert.match(css, /html\[data-theme="skynet"\]\[data-chat-layout="default"\]/);
  assert.match(css, /\.skynet-mercury-canvas/);
  assert.doesNotMatch(css, /\.composer-capillary/, 'yellow-red context bar must stay removed from skynet.css');
  assert.doesNotMatch(appJsx, /composer-capillary/, 'yellow-red context bar must stay removed from App.jsx');
  assert.doesNotMatch(appJsx, /data-context-warn/, 'composer context warning attribute must stay removed from App.jsx');
  assert.match(css, /border-radius:24px;/, 'Capsule composer should use pill-sculpted radius');
  assert.match(css, /margin:12px 0 12px 14px;/, 'Island sidebar should detach cleanly from the frame');
  assert.match(css, /data-skynet-view="grid"/);
  assert.match(css, /\.tp-skynet/);
  assert.match(css, /\.skynet\{\s*display:contents;/, '.skynet must not trap HUD controls in a z-index:0 stacking context');
  assert.match(css, /\.skynet-stage\{[^}]*z-index:0;/, 'backdrop stage stays behind chat-page');
  assert.match(css, /\.skynet-switch\{[^}]*z-index:5;/, 'no-HUD Core/Chat switch sits above chat-page');
  assert.doesNotMatch(css, /:has\(/, 'skynet.css must avoid :has() selectors that invalidate typing performance');
});

test('Skynet 2.5D optical metadata and coordinate transforms stay bounded across viewports', () => {
  assert.ok(SKYNET_MERCURY_PRESETS.living && SKYNET_MERCURY_PRESETS.subtle && SKYNET_MERCURY_PRESETS.fluid);
  for (const key of ['workspace', 'core']) {
    const m = SKYNET_MERCURY_META[key];
    assert.equal(m.orig_w, 3840);
    assert.equal(m.orig_h, 2160);
    assert.equal(m.rings.length, 2);
    for (const r of m.rings) {
      assert.equal(r.h1.length, 4);
      assert.equal(r.h2.length, 4);
      assert.ok(r.a > r.b && r.b > 0);
    }
  }
  assert.deepEqual(skynetMercuryAnchor(false, 760), [0.74, 0.46]);
  assert.deepEqual(skynetMercuryAnchor(false, 1600), [0.70, 0.50]);
  assert.deepEqual(skynetMercuryAnchor(true, 1600), [0.50, 0.48]);

  const [uCenter, vCenter] = computeScreenToPlateUv({ sx: 0.5, sy: 0.5, width: 2560, height: 720, isCore: true });
  assert.ok(Math.abs(uCenter - 0.5) < 0.01 && Math.abs(vCenter - 0.5) < 0.01);

  const gazeCenter = computePlateUvToGaze(SKYNET_MERCURY_META.core.orb_cx, SKYNET_MERCURY_META.core.orb_cy, SKYNET_MERCURY_META.core);
  assert.deepEqual(gazeCenter, [0, 0]);
  const gazeFar = computePlateUvToGaze(0.05, 0.95, SKYNET_MERCURY_META.core);
  assert.ok(Math.hypot(gazeFar[0], gazeFar[1]) <= 1.0 && gazeFar[0] < 0 && gazeFar[1] > 0);
});

test('startSkynetMercury25D handles reduced motion, WebGL fallback, host visibility pause, and GL cleanup', async () => {
  const keys = ['window', 'document', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame'];
  const original = Object.fromEntries(keys.map(k => [k, globalThis[k]]));
  try {
    let rafCalls = 0;
    let cancelCalls = 0;
    let disconnected = 0;
    let unsubscribed = 0;
    let deletedTextures = 0;
    let deletedVaos = 0;
    let deletedPrograms = 0;
    let draws = 0;
    let glRequested = 0;
    const canvasHandlers = {};
    const media = { matches: false, addEventListener() {}, removeEventListener() {} };

    globalThis.window = {
      innerWidth: 1600,
      innerHeight: 900,
      devicePixelRatio: 1,
      matchMedia: () => media,
      addEventListener() {},
      removeEventListener() {},
    };
    globalThis.document = {
      hidden: false,
      addEventListener() {},
      removeEventListener() {},
    };
    globalThis.ResizeObserver = class { observe() {} disconnect() { disconnected++; } };
    let rafCallback = null;
    globalThis.requestAnimationFrame = fn => { rafCallback = fn; return ++rafCalls; };
    globalThis.cancelAnimationFrame = () => { cancelCalls++; };

    const urls = defaultSkynetUrls('http://127.0.0.1:4173/');

    // 1. Reduced motion must fall back immediately with zero WebGL context creation and zero rAF.
    let fallbackCount = 0;
    const reducedCanvas = {
      width: 0,
      height: 0,
      getContext: () => { glRequested++; return null; },
    };
    const reduced = startSkynetMercury25D(reducedCanvas, {
      urls,
      motion: 'reduced',
      onFallback: () => { fallbackCount++; },
    });
    assert.equal(glRequested, 0, 'reduced motion must not initialize WebGL2');
    assert.equal(rafCalls, 0, 'reduced motion must not schedule rAF');
    assert.equal(fallbackCount, 1);
    reduced.stop();

    // 2. Missing WebGL2 falls back cleanly.
    fallbackCount = 0;
    const noGl = startSkynetMercury25D(reducedCanvas, {
      urls,
      motion: 'system',
      onFallback: () => { fallbackCount++; },
    });
    assert.equal(glRequested, 1);
    assert.equal(fallbackCount, 1);
    noGl.stop();

    // 3. Full WebGL2 lifecycle with mock GL context and instant image loader.
    const gl = new Proxy({}, {
      get: (target, key) => {
        if (key === 'COMPILE_STATUS' || key === 'LINK_STATUS') return 1;
        if (key === 'getShaderParameter' || key === 'getProgramParameter') return () => true;
        if (key === 'createShader' || key === 'createProgram' || key === 'createVertexArray' || key === 'createTexture') return () => ({});
        if (key === 'getUniformLocation') return (_prog, name) => name;
        if (key === 'drawArrays') return () => { draws++; };
        if (key === 'deleteTexture') return () => { deletedTextures++; };
        if (key === 'deleteVertexArray') return () => { deletedVaos++; };
        if (key === 'deleteProgram') return () => { deletedPrograms++; };
        return () => {};
      },
    });
    const canvas = {
      width: 0,
      height: 0,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1600, height: 900 }),
      getContext: kind => (kind === 'webgl2' ? gl : null),
      addEventListener: (k, fn) => { canvasHandlers[k] = fn; },
      removeEventListener: k => { delete canvasHandlers[k]; },
    };

    let readyCount = 0;
    let hostVisCb = null;
    const engine = startSkynetMercury25D(canvas, {
      urls,
      motion: 'system',
      initialView: 'workspace',
      initialMode: 'idle',
      onReady: () => { readyCount++; },
      onFallback: () => { fallbackCount++; },
      subscribeVisibility: cb => { hostVisCb = cb; return () => { unsubscribed++; }; },
      loadImageFn: async () => ({ naturalWidth: 3840, naturalHeight: 2160 }),
    });

    await new Promise(resolve => setImmediate(resolve));
    assert.equal(readyCount, 1, 'onReady should fire after 4 plates/masks upload');
    assert.ok(draws >= 1, 'initial live WebGL2 frame should render');
    assert.equal(rafCalls, 1, 'animation loop should start when visible');

    // Advance one frame and verify ring angles & elapsed progress.
    rafCallback?.(100);
    rafCallback?.(132);
    const snap = engine.getState();
    assert.equal(snap.ready, true);
    assert.equal(snap.webgl2, true);
    assert.ok(snap.elapsed > 0 && snap.ringAngles[0] > 0 && snap.ringAngles[1] > 0);

    // Host visibility pause & resume.
    hostVisCb(false);
    assert.equal(cancelCalls, 1, 'hiding Exomina window must cancel WebGL2 rAF');
    hostVisCb(true);
    assert.ok(rafCalls >= 3, 'showing Exomina window must resume WebGL2 rAF');

    // View, mode, pointer, and click ripples work cleanly.
    engine.setView('core');
    engine.setMode('working');
    engine.setPointer(0.3, -0.2, 0.65, 0.4);
    assert.equal(engine.spawnRippleAtScreen(800, 620), true);
    engine.triggerCorePulse(1.1);
    assert.equal(engine.getState().view, 'core');
    assert.equal(engine.getState().mode, 'working');

    // Cleanup frees all 4 textures, VAO, program, ResizeObserver, and host subscription.
    engine.stop();
    assert.equal(deletedTextures, 4, 'all 4 WebGL2 textures should be deleted on stop');
    assert.equal(deletedVaos, 1, 'VAO should be deleted on stop');
    assert.equal(deletedPrograms, 1, 'shader program should be deleted on stop');
    assert.equal(disconnected, 1, 'ResizeObserver should disconnect on stop');
    assert.equal(unsubscribed, 1, 'host visibility listener should unsubscribe on stop');
  } finally {
    for (const [k, v] of Object.entries(original)) {
      if (v === undefined) delete globalThis[k]; else globalThis[k] = v;
    }
  }
});

test('Context button omits the amber warning dot', () => {
  const jsx = readFileSync(new URL('../src/ComposerOptions.jsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/context-meter.css', import.meta.url), 'utf8');
  assert.doesNotMatch(jsx, /composer-options-warn-dot/);
  assert.doesNotMatch(css, /composer-options-warn-dot/);
});

test('startSkynet respects reduced motion, pauses on hide, and cleans up on stop', () => {
  const keys = ['window', 'document', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame'];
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
    const canvas = {
      width: 0,
      height: 0,
      parentElement: { getBoundingClientRect: () => ({ width: 1920, height: 1080 }) },
      getBoundingClientRect: () => ({ width: 1920, height: 1080 }),
      getContext: () => makeCtx(),
    };
    globalThis.window = {
      innerWidth: 1920, innerHeight: 1080, devicePixelRatio: 1, matchMedia: () => media,
      addEventListener: (k, fn) => { winHandlers[k] = fn; }, removeEventListener: k => { delete winHandlers[k]; },
    };
    globalThis.document = {
      hidden: false,
      addEventListener: (k, fn) => { docHandlers[k] = fn; }, removeEventListener: k => { delete docHandlers[k]; },
    };
    globalThis.ResizeObserver = class { observe() {} disconnect() { disconnected++; } };
    globalThis.requestAnimationFrame = () => ++rafCalls;
    globalThis.cancelAnimationFrame = () => { cancelCalls++; };

    let hostVisCallback = null;
    const engine = startSkynet(canvas, {
      motion: 'system',
      colors: { ground: '#030407', ink: '#f0f4fc', accent: '#ff516e', info: '#9ec2e2', leaf: '#7ad8b4', warn: '#f5a94c', lilac: '#a8b6cf' },
      subscribeVisibility: cb => { hostVisCallback = cb; return () => { unsubscribed++; }; },
    });
    assert.ok(clearCalls >= 1, 'initial frame should draw');
    assert.equal(rafCalls, 1, 'animation loop should schedule while visible');

    hostVisCallback(false);
    assert.equal(cancelCalls, 1, 'hiding window should cancel active animation frame');

    hostVisCallback(true);
    assert.equal(rafCalls, 2, 'showing window should resume animation loop');

    engine.setScene({ mode: 'working', quiet: false });
    engine.pulse(0.9);
    engine.setPointer(0.2, -0.1);
    engine.stop();
    assert.equal(disconnected, 1, 'ResizeObserver should disconnect on stop');
    assert.equal(unsubscribed, 1, 'host visibility listener should unsubscribe on stop');

    // Reduced motion draws a single static frame and schedules zero rAF loops.
    rafCalls = 0;
    const reduced = startSkynet(canvas, { motion: 'reduced' });
    assert.equal(rafCalls, 0, 'reduced motion must not schedule animation frames');
    reduced.stop();
  } finally {
    for (const [k, v] of Object.entries(original)) {
      if (v === undefined) delete globalThis[k]; else globalThis[k] = v;
    }
  }
});

test('Skynet reading axis respects the selected width and separates split panes and Core', () => {
  const css = readFileSync(new URL('../src/skynet.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /58cqi|margin-left:clamp\(22px/);
  assert.match(css, /--sky-measure:var\(--chat-width/);
  assert.match(css, /:not\(\[data-skynet-view="grid"\]\)[^{]*\.messages,\.composer-region,\.standard-home\)\{[^}]*margin-inline:auto/);
  assert.match(css, /\.workflow-workspace:not\(\.has-right\)[^{]*:not\(\.has-outline,\.has-feature-panel\)[^{]*\{[^}]*--sky-axis-offset/);
  assert.match(css, /prefers-reduced-motion:no-preference[^@]*:not\(\[data-motion="reduced"\]\)[^@]*transition:transform/);
});

test('Skynet floating popovers use an opaque smoked-obsidian surface so chat text cannot bleed through', () => {
  const css = readFileSync(new URL('../src/skynet.css', import.meta.url), 'utf8');
  const overlayToken = css.match(/--sky-surface-overlay:([^;]+);/)?.[1] || '';
  assert.ok(overlayToken, 'skynet.css should define --sky-surface-overlay');
  assert.doesNotMatch(overlayToken, /transparent/i, '--sky-surface-overlay must stay opaque so chat text behind popovers stays unreadable');
  assert.match(css, /html\[data-theme="skynet"\]\s*:is\([^)]*\.popover[^)]*\)\{[^}]*background:var\(--sky-surface-overlay\)/);
  assert.match(css, /html\[data-theme="skynet"\]\s*:is\([^)]*\.popover[^)]*\)\{[^}]*backdrop-filter:none/);
});
