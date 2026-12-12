// Rapture Derelict: a flooded, abandoned Art Deco picture-house lobby.
// One wide hall plate (3:1) fills any window from 4:3 to 32:9 with real scene, never a wall.
// This module owns geometry, the living details drawn over the plate (a failing sconce, the
// work lamp on the stage, seawater sheeting down the wall, ceiling drips and their ripples,
// fish behind the leaking windows, a shorting sconce), the dust drawn in front of the interface, and the foreground rail.

const PLATE_ASPECT = 3;
const OVERSCAN = 1.035;
const MAX_FX_PIXELS = 2_600_000;

// Foreground rail plate (4344 x 1448): left cap carries the gauge and the knotted rope, right
// cap the intercom. Between them the plate is laid from the right: one stretch as photographed
// (it carries the handprint), then a plain stretch mirror-tiled for as far as the window needs.
export const RAIL = {
  width: 4344, height: 1448, band: 547,
  leftCap: 1568, rightCap: 3175,
  once: [[2774, 3175], [1970, 2774]],
  plain: [1607, 1970],
  gauge: { x: 330, y: 347, r: 150 },
  bulbs: [{ x: 3942, y: 662 }, { x: 4012, y: 662 }, { x: 4079, y: 662 }],
  intercom: { x: 3860, y: 304, w: 441, h: 505 },
};

// Where things are in the hall plate, as fractions of its width and height.
export const HALL = {
  // The title card is thrown on the bare stage wall, beside the work lamp.
  arch: { x: 0.4, y: 0.3, w: 0.117, h: 0.296 },
  lamps: [
    { x: 0.2725, y: 0.24, r: 0.11, dying: true },
    { x: 0.886, y: 0.142, r: 0.08 },
    { x: 0.554, y: 0.472, r: 0.14, rgb: '255, 226, 170' },
  ],
  // The bare work lamp on the stage: it burns hard and steady while an answer is wanted.
  work: { x: 0.554, y: 0.472 },
  fall: { x: 0.203, w: 0.016, top: 0.05, bottom: 0.62 },
  windows: [
    { x: 0, y: 0, w: 0.05, h: 0.62 },
    { x: 0.056, y: 0, w: 0.044, h: 0.62 },
    { x: 0.117, y: 0, w: 0.047, h: 0.62 },
  ],
  floor: 0.745,
  // The sconce beside the hanged pair shorts now and then.
  spark: { x: 0.886, y: 0.15 },
};

export function defaultRaptureUrls(baseUri) {
  const base = baseUri || (typeof document !== 'undefined' && document.baseURI) || 'http://localhost/';
  return {
    hall: new URL('theme-art/rapture-hall.webp', base).href,
    rail: new URL('theme-art/rapture-rail.webp', base).href,
    screen: new URL('theme-art/rapture-screen.jpg', base).href,
    steel: new URL('theme-art/rapture-steel.jpg', base).href,
    sheet: new URL('theme-art/rapture-sheet.webp', base).href,
    console: new URL('theme-art/rapture-console.webp', base).href,
  };
}

/**
 * The hall always covers the window. Its height matches the window until the window is wider
 * than the plate (beyond 3:1), then it grows and trims a little ceiling and floor instead of
 * showing anything that is not the room.
 */
export function raptureGeometry(width, height, devicePixelRatio = 1) {
  const w = Number.isFinite(width) && width > 0 ? Math.round(width) : 1280;
  const h = Number.isFinite(height) && height > 0 ? Math.round(height) : 720;
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const sceneH = Math.ceil(Math.max(h, w / PLATE_ASPECT) * OVERSCAN);
  const sceneW = Math.ceil(sceneH * PLATE_ASPECT);
  const sceneX = Math.round((w - sceneW) / 2);
  const sceneY = Math.round((h - sceneH) * 0.45);
  const aspect = w / h;
  const tier = w < 960 ? 'narrow' : aspect > 2.1 ? 'ultrawide' : 'standard';
  let fxDpr = Math.min(dpr, 1.5);
  if (w * h * fxDpr * fxDpr > MAX_FX_PIXELS) fxDpr = Math.max(0.6, Math.sqrt(MAX_FX_PIXELS / (w * h)));
  const railBand = Math.round(Math.min(190, Math.max(64, h * 0.125)));
  const railK = railBand / RAIL.band;
  const railH = Math.round(RAIL.height * railK);
  const caps = w >= 1100;
  return { width: w, height: h, sceneW, sceneH, sceneX, sceneY, tier, fxDpr, railBand, railK, railH, caps, visible: Math.min(1, w / sceneW) };
}

function mulberry(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createPools() {
  const rand = mulberry(0x52415054);
  const between = (a, b) => a + rand() * (b - a);
  const drips = Array.from({ length: 14 }, (_, i) => ({
    x: between(0.04, 0.96), top: between(0.02, 0.16), land: between(HALL.floor + 0.03, 0.985),
    wait: between(0.5, 9), period: between(3.5, 11), y: -1, v: 0, front: i % 5 === 0,
  }));
  const streaks = Array.from({ length: 46 }, () => ({ o: rand(), p: rand(), s: between(0.55, 1.1), l: between(0.03, 0.08) }));
  const fish = Array.from({ length: 4 }, (_, i) => ({
    x: between(-0.05, 0.3), y: between(0.12, 0.46), v: between(0.004, 0.011) * (i % 2 ? -1 : 1), phase: between(0, 6),
    members: Array.from({ length: 7 + Math.floor(rand() * 7) }, () => ({ ox: between(-0.016, 0.016), oy: between(-0.03, 0.03), l: between(1.6, 3.4), p: between(0, 6) })),
  }));
  const motes = Array.from({ length: 70 }, () => ({ x: rand(), y: rand(), r: between(0.5, 1.7), vx: between(-0.004, 0.006), vy: between(-0.005, 0.003), p: between(0, 6), a: between(0.08, 0.34) }));
  const lampPhase = HALL.lamps.map(() => between(0, 20));
  return { rand, between, drips, streaks, fish, motes, lampPhase, ripples: [], sparks: [], big: { x: -0.3, v: 0.0045 } };
}

const INERT = { moving: () => false, refresh() {}, setScene() {}, pulse() {}, stop() {} };

export function startRapture(elements, options = {}) {
  const fx = elements?.fx?.getContext?.('2d');
  const over = elements?.over?.getContext?.('2d');
  const rail = elements?.rail?.getContext?.('2d');
  if (!fx || !over || !rail) return INERT;

  const pools = createPools();
  const urls = options.urls || defaultRaptureUrls();
  const motionPref = options.motion || 'system';
  const scene = { mode: options.mode || 'idle', quiet: Boolean(options.quiet) };
  const mediaQuery = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const isReduced = () => motionPref === 'reduced' || Boolean(mediaQuery?.matches);

  let g = raptureGeometry(1280, 720, 1);
  let stopped = false, hostVisible = true, rafId = 0, lastTs = 0, lastDraw = 0, time = 0;
  let surge = 0, sparkAt = 5, flash = 0;
  let px = 0, py = 0, sx = 0, sy = 0;
  let railImage = null;

  const canAnimate = () => !stopped && !isReduced() && hostVisible && !(typeof document !== 'undefined' && document.hidden);
  const X = fxX => g.sceneX + sx * 9 + fxX * g.sceneW;
  const Y = fyY => g.sceneY + sy * 5 + fyY * g.sceneH;
  const U = n => (n * g.sceneH) / 1000;

  function lampLevel(i, lamp) {
    const p = pools.lampPhase[i];
    const hum = 0.9 + 0.06 * Math.sin(time * 7.3 + p) + 0.04 * Math.sin(time * 23.1 + p * 3);
    if (!lamp.dying) return hum;
    // The failing sconce: mostly lit, drops out in stutters.
    const gate = Math.sin(time * 0.9 + p) + Math.sin(time * 2.3 + p * 2) * 0.6;
    if (scene.mode !== 'working' && gate > 1.05) return Math.sin(time * 41) > 0.2 ? 0.12 : 0.75;
    return hum * 0.92;
  }

  function drawGlow(ctx, x, y, r, rgb, alpha) {
    if (alpha <= 0.003) return;
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(${rgb}, ${alpha})`);
    grad.addColorStop(0.4, `rgba(${rgb}, ${alpha * 0.35})`);
    grad.addColorStop(1, `rgba(${rgb}, 0)`);
    ctx.fillStyle = grad;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  function renderFx(dt) {
    const ctx = fx;
    ctx.clearRect(0, 0, g.width, g.height);
    const busy = scene.mode === 'working';
    const calm = scene.quiet ? 0.7 : 1;

    // Fish and one large slow shape pass behind the leaking windows.
    ctx.save();
    ctx.beginPath();
    for (const win of HALL.windows) ctx.rect(X(win.x), Y(win.y), win.w * g.sceneW, win.h * g.sceneH);
    ctx.clip();
    pools.big.x += pools.big.v * dt;
    if (pools.big.x > 0.5) pools.big.x = -0.6;
    ctx.fillStyle = `rgba(2, 16, 18, ${0.42 * calm})`;
    ctx.beginPath();
    ctx.ellipse(X(pools.big.x), Y(0.2 + Math.sin(time * 0.13) * 0.03), U(190), U(52), -0.05, 0, Math.PI * 2);
    ctx.fill();
    for (const school of pools.fish) {
      school.x += school.v * dt;
      if (school.v > 0 && school.x > 0.33) school.x = -0.06;
      if (school.v < 0 && school.x < -0.06) school.x = 0.33;
      ctx.fillStyle = 'rgba(3, 20, 22, 0.55)';
      for (const m of school.members) {
        const fxp = X(school.x + m.ox + Math.sin(time * 0.9 + m.p) * 0.0015);
        const fyp = Y(school.y + m.oy + Math.sin(time * 0.5 + school.phase) * 0.01);
        ctx.beginPath();
        ctx.ellipse(fxp, fyp, U(m.l * 2.4), U(m.l * 0.8), 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 3; i++) {
      const cx = X(0.03 + i * 0.09 + Math.sin(time * 0.17 + i * 2) * 0.03);
      drawGlow(ctx, cx, Y(0.16 + Math.sin(time * 0.11 + i) * 0.05), U(150), '70, 190, 180', 0.05 * calm);
    }
    ctx.restore();

    // Sconces hum; one is failing. Work steadies and brightens them.
    ctx.save();
    HALL.lamps.forEach((lamp, i) => {
      const level = lampLevel(i, lamp);
      const x = X(lamp.x), y = Y(lamp.y), r = lamp.r * g.sceneH;
      if (level < 0.6) {
        ctx.globalCompositeOperation = 'source-over';
        drawGlow(ctx, x, y, r * 1.5, '2, 6, 7', (0.75 - level) * 0.9);
        drawGlow(ctx, x, Y(Math.min(0.97, HALL.floor + 0.1 + (lamp.y - 0.2) * 0.3)), r * 1.2, '2, 6, 7', (0.75 - level) * 0.5);
      } else {
        ctx.globalCompositeOperation = 'lighter';
        const boost = (busy ? 0.1 : 0.045) + surge * 0.16;
        drawGlow(ctx, x, y, r * (1.6 + surge), lamp.rgb || '255, 176, 84', boost * level * calm);
      }
    });
    ctx.restore();

    // The work lamp on the stage swells slowly while an answer is wanted.
    if (scene.mode === 'waiting') {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const swell = 0.7 + 0.3 * Math.sin(time * 2.6);
      drawGlow(ctx, X(HALL.work.x), Y(HALL.work.y), U(300), '255, 232, 180', 0.2 * swell);
      drawGlow(ctx, X(HALL.work.x), Y(HALL.floor + 0.09), U(220), '255, 220, 160', 0.07 * swell);
      ctx.restore();
    }

    // Seawater sheeting down the wall beside the windows.
    const f = HALL.fall;
    ctx.save();
    ctx.lineCap = 'round';
    for (const s of pools.streaks) {
      s.p += dt * s.s * (busy ? 1.25 : 1);
      if (s.p > 1) s.p -= 1;
      const yy = f.top + (f.bottom - f.top) * s.p * s.p;
      const xx = f.x + (s.o - 0.5) * f.w * (1 + s.p * 1.6);
      ctx.strokeStyle = `rgba(205, 236, 232, ${0.07 + 0.16 * (1 - s.p)})`;
      ctx.lineWidth = Math.max(0.8, U(1.5));
      ctx.beginPath(); ctx.moveTo(X(xx), Y(yy)); ctx.lineTo(X(xx), Y(Math.min(f.bottom, yy + s.l * (0.3 + s.p)))); ctx.stroke();
    }
    ctx.globalCompositeOperation = 'lighter';
    drawGlow(ctx, X(f.x + 0.003), Y(f.bottom), U(70 + 8 * Math.sin(time * 3)), '170, 215, 210', 0.1);
    ctx.restore();

    // Ceiling drips fall into the flood and leave rings.
    ctx.save();
    for (const d of pools.drips) {
      if (d.front) continue;
      stepDrip(d, dt);
      if (d.y >= 0) {
        ctx.strokeStyle = 'rgba(200, 232, 228, 0.5)';
        ctx.lineWidth = Math.max(0.8, U(1.3));
        ctx.beginPath(); ctx.moveTo(X(d.x), Y(d.y)); ctx.lineTo(X(d.x), Y(d.y - Math.min(0.03, d.v * 0.035))); ctx.stroke();
      }
    }
    for (let i = pools.ripples.length - 1; i >= 0; i--) {
      const r = pools.ripples[i];
      r.age += dt;
      if (r.age > r.life) { pools.ripples.splice(i, 1); continue; }
      const k = r.age / r.life;
      const depth = 0.35 + (r.y - HALL.floor) / (1 - HALL.floor) * 1.4;
      ctx.strokeStyle = `rgba(190, 226, 220, ${0.34 * (1 - k)})`;
      ctx.lineWidth = Math.max(0.7, U(1.2));
      for (const ring of [1, 0.55]) {
        ctx.beginPath();
        ctx.ellipse(X(r.x), Y(r.y), U(6 + 46 * k * ring) * depth, U(2 + 11 * k * ring) * depth, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    // Lamp light trembling on the water.
    ctx.globalCompositeOperation = 'lighter';
    HALL.lamps.forEach((lamp, i) => {
      const level = lampLevel(i, lamp);
      if (level < 0.6) return;
      for (let j = 0; j < 5; j++) {
        const yy = HALL.floor + 0.035 + j * 0.042 + (lamp.y - 0.2) * 0.12;
        const wob = Math.sin(time * (1.1 + j * 0.37) + i * 1.9 + j) * 0.004;
        ctx.fillStyle = `rgba(255, 186, 96, ${(0.05 + 0.03 * Math.sin(time * 2.1 + j + i)) * calm})`;
        ctx.fillRect(X(lamp.x + wob) - U(14 + j * 3), Y(yy), U(28 + j * 6), Math.max(1, U(1.6)));
      }
    });
    ctx.restore();

    // The far sconce shorts now and then and throws a cold flash across the balcony.
    sparkAt -= dt;
    if (sparkAt <= 0) {
      sparkAt = pools.between(busy ? 3 : 6, busy ? 9 : 19);
      flash = 1;
      for (let i = 0; i < 12; i++) pools.sparks.push({ x: HALL.spark.x, y: HALL.spark.y, vx: pools.between(-0.03, 0.03), vy: pools.between(-0.05, 0.01), life: pools.between(0.35, 0.9), age: 0 });
    }
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    if (flash > 0.01) {
      drawGlow(ctx, X(HALL.spark.x), Y(HALL.spark.y), U(260), '170, 215, 255', 0.3 * flash * (Math.sin(time * 70) > -0.3 ? 1 : 0.2));
      flash = Math.max(0, flash - dt * 3.2);
    }
    for (let i = pools.sparks.length - 1; i >= 0; i--) {
      const s = pools.sparks[i];
      s.age += dt;
      if (s.age > s.life) { pools.sparks.splice(i, 1); continue; }
      s.vy += 0.16 * dt; s.x += s.vx * dt; s.y += s.vy * dt;
      ctx.fillStyle = `rgba(255, 226, 170, ${1 - s.age / s.life})`;
      ctx.fillRect(X(s.x), Y(s.y), Math.max(1, U(2)), Math.max(1, U(2)));
    }
    ctx.restore();
    surge = Math.max(0, surge - dt * 0.5);
  }

  function stepDrip(d, dt) {
    if (d.y < 0) {
      d.wait -= dt;
      if (d.wait <= 0) { d.y = d.top; d.v = 0.05; }
      return;
    }
    d.v += 1.5 * dt;
    d.y += d.v * dt;
    if (d.y >= d.land) {
      if (!d.front) pools.ripples.push({ x: d.x, y: d.land, age: 0, life: 1.7 });
      d.y = -1;
      d.wait = d.period * pools.between(0.6, 1.4);
    }
  }

  // Dust and the nearest drips pass in front of the interface, so it sits inside the room's air.
  function renderOver(dt) {
    const ctx = over;
    ctx.clearRect(0, 0, g.width, g.height);
    const calm = scene.quiet ? 0.55 : 1;
    for (const m of pools.motes) {
      m.x += (m.vx + Math.sin(time * 0.3 + m.p) * 0.003) * dt;
      m.y += (m.vy + Math.cos(time * 0.27 + m.p) * 0.002) * dt;
      if (m.x < -0.02) m.x = 1.02; else if (m.x > 1.02) m.x = -0.02;
      if (m.y < -0.02) m.y = 1.02; else if (m.y > 1.02) m.y = -0.02;
      const tw = 0.55 + 0.45 * Math.sin(time * 1.3 + m.p);
      ctx.fillStyle = `rgba(226, 214, 180, ${m.a * tw * calm})`;
      ctx.beginPath();
      ctx.arc(m.x * g.width, m.y * g.height, m.r * Math.max(1, g.height / 1080), 0, Math.PI * 2);
      ctx.fill();
    }
    for (const d of pools.drips) {
      if (!d.front) continue;
      stepDrip(d, dt * 1.6);
      if (d.y < 0) continue;
      ctx.strokeStyle = `rgba(206, 234, 230, ${0.34 * calm})`;
      ctx.lineWidth = Math.max(1, g.height / 620);
      ctx.beginPath();
      ctx.moveTo(d.x * g.width, d.y * g.height);
      ctx.lineTo(d.x * g.width, (d.y - Math.min(0.06, d.v * 0.05)) * g.height);
      ctx.stroke();
    }
  }

  // Caps stay whole at the two ends; the plate between them is laid from the right, so any width joins cleanly.
  function renderRail() {
    const ctx = rail;
    ctx.clearRect(0, 0, g.width, g.railH);
    if (!railImage) {
      const top = g.railH - g.railBand;
      ctx.fillStyle = 'rgba(18, 20, 18, 0.96)';
      ctx.fillRect(0, top, g.width, g.railBand);
      ctx.fillStyle = 'rgba(150, 112, 56, 0.8)';
      ctx.fillRect(0, top, g.width, Math.max(3, g.railBand * 0.06));
      return;
    }
    const k = g.railK;
    const slice = (sxp, sw, dx, flip) => {
      const dw = sw * k;
      if (flip) {
        ctx.save(); ctx.translate(dx + dw, 0); ctx.scale(-1, 1);
        ctx.drawImage(railImage, sxp, 0, sw, RAIL.height, 0, 0, dw + 0.6, g.railH);
        ctx.restore();
      } else ctx.drawImage(railImage, sxp, 0, sw, RAIL.height, dx, 0, dw + 0.6, g.railH);
    };
    const leftW = g.caps ? RAIL.leftCap * k : 0;
    const rightW = g.caps ? (RAIL.width - RAIL.rightCap) * k : 0;
    ctx.save();
    ctx.beginPath(); ctx.rect(leftW, 0, Math.max(0, g.width - leftW - rightW), g.railH); ctx.clip();
    // Start from the right cap and walk left, so the join beside the intercom is always the natural one.
    let edge = g.width - rightW, flip = false;
    for (const [from, to] of RAIL.once) {
      if (edge <= leftW - 1) break;
      edge -= (to - from) * k;
      slice(from, to - from, edge, false);
    }
    const [plainFrom, plainTo] = RAIL.plain;
    while (edge > leftW - 1) {
      edge -= (plainTo - plainFrom) * k;
      slice(plainFrom, plainTo - plainFrom, edge, flip);
      flip = !flip;
    }
    ctx.restore();
    if (g.caps) {
      slice(0, RAIL.leftCap, 0, false);
      slice(RAIL.rightCap, RAIL.width - RAIL.rightCap, g.width - rightW, false);
    }
  }

  function applyParallax(dt) {
    const still = isReduced();
    const ease = Math.min(1, dt * 4.5);
    const reach = scene.quiet ? 0.4 : 1;
    sx += ((still ? 0 : px * reach) - sx) * (still ? 1 : ease);
    sy += ((still ? 0 : py * reach) - sy) * (still ? 1 : ease);
    if (elements.scene?.style) elements.scene.style.transform = `translate3d(${(sx * 9).toFixed(2)}px, ${(sy * 5).toFixed(2)}px, 0)`;
    const near = `translate3d(${(sx * -16).toFixed(2)}px, ${(sy * -6).toFixed(2)}px, 0)`;
    if (elements.railLayer?.style) elements.railLayer.style.transform = near;
    if (elements.fittings?.style) elements.fittings.style.transform = near;
  }

  function size(canvas, ctx, w, h, dpr) {
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function applyGeometry() {
    const rect = elements.container?.getBoundingClientRect?.() || { width: 1280, height: 720 };
    g = raptureGeometry(rect.width, rect.height, typeof window !== 'undefined' ? window.devicePixelRatio : 1);
    if (elements.scene?.style) Object.assign(elements.scene.style, { left: `${g.sceneX}px`, top: `${g.sceneY}px`, width: `${g.sceneW}px`, height: `${g.sceneH}px` });
    if (elements.railLayer?.style) elements.railLayer.style.height = `${g.railH}px`;
    size(elements.fx, fx, g.width, g.height, g.fxDpr);
    size(elements.over, over, g.width, g.height, Math.min(g.fxDpr, 1));
    size(elements.rail, rail, g.width, g.railH, Math.min(1.5, g.fxDpr * 1.2));
    renderRail();
    renderFx(0);
    renderOver(0);
    applyParallax(0);
    options.onGeometry?.(g);
  }

  function schedule() {
    if (rafId || !canAnimate() || typeof requestAnimationFrame !== 'function') return;
    lastTs = 0; lastDraw = 0;
    rafId = requestAnimationFrame(tick);
  }
  function cancelLoop() {
    if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
    rafId = 0;
  }
  function tick(now) {
    rafId = 0;
    if (!canAnimate()) return;
    // Behind an open interface the room moves at film speed; with the HUD hidden it runs freely.
    const gap = scene.quiet ? 40 : 15;
    if (lastDraw && now - lastDraw < gap) { rafId = requestAnimationFrame(tick); return; }
    const dt = lastTs ? Math.min(0.06, Math.max(0.001, (now - lastTs) / 1000)) : 0.016;
    lastTs = now; lastDraw = now; time += dt;
    applyParallax(dt);
    renderFx(dt);
    renderOver(dt);
    rafId = requestAnimationFrame(tick);
  }
  const reconsider = () => { if (canAnimate()) schedule(); else { cancelLoop(); applyParallax(0); } };

  let image = null;
  if (typeof Image === 'function' && urls.rail) {
    image = new Image();
    image.onload = () => { if (stopped) return; railImage = image; renderRail(); options.onRailReady?.(); };
    image.src = urls.rail;
  }

  const onPointerMove = event => {
    if (stopped || isReduced()) return;
    px = (event.clientX / ((typeof window !== 'undefined' && window.innerWidth) || g.width) - 0.5) * 2;
    py = (event.clientY / ((typeof window !== 'undefined' && window.innerHeight) || g.height) - 0.5) * 2;
  };
  const onPointerLeave = () => { px = 0; py = 0; };
  if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('pointermove', onPointerMove, { passive: true });
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('pointerleave', onPointerLeave);
    document.addEventListener('visibilitychange', reconsider);
  }
  mediaQuery?.addEventListener?.('change', reconsider);

  let resizeObserver = null;
  if (typeof ResizeObserver === 'function' && elements.container) {
    resizeObserver = new ResizeObserver(() => { if (!stopped) applyGeometry(); });
    resizeObserver.observe(elements.container);
  }
  const unsubscribe = options.subscribeVisibility?.(visible => { hostVisible = visible !== false; reconsider(); });

  applyGeometry();
  if (canAnimate()) schedule();

  return {
    moving: () => canAnimate(),
    geometry: () => g,
    setScene(next = {}) {
      if (next.mode !== undefined) {
        if (next.mode === 'working' && scene.mode !== 'working') surge = Math.max(surge, 0.8);
        scene.mode = next.mode;
      }
      if (next.quiet !== undefined) scene.quiet = Boolean(next.quiet);
      if (canAnimate()) schedule(); else { renderFx(0); renderOver(0); }
    },
    pulse(amount = 0.9) {
      surge = Math.max(surge, Math.min(1, Number(amount) || 0.9));
      if (!canAnimate()) renderFx(0);
    },
    refresh() {
      if (stopped) return;
      if (canAnimate()) schedule(); else { cancelLoop(); renderRail(); renderFx(0); renderOver(0); applyParallax(0); }
    },
    stop() {
      stopped = true;
      cancelLoop();
      if (image) image.onload = null;
      resizeObserver?.disconnect?.();
      resizeObserver = null;
      unsubscribe?.();
      if (typeof window !== 'undefined' && window.removeEventListener) window.removeEventListener('pointermove', onPointerMove);
      if (typeof document !== 'undefined' && document.removeEventListener) {
        document.removeEventListener('pointerleave', onPointerLeave);
        document.removeEventListener('visibilitychange', reconsider);
      }
      mediaQuery?.removeEventListener?.('change', reconsider);
    },
  };
}
