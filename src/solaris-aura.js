// Lightweight live optical telemetry layered over Solaris's Cycles 3D Coastal Water Sanctuary.
// - In Mind / Chat / HUD-on: breathes softly on the Orrery crystal core during active work and
//   emits perspective-foreshortened water ripples on thought/tool/completion events; sleeps when idle.
// - In Sanctuary (pure visual mode): turns the bronze Orrery and reflecting pool into a wordless
//   optical instrument — Keplerian task satellites, oculus sun-motes, an R&D meridian arc, and a
//   1-hour optical cadence shimmer reflected on the dark water — with interactive satellite hit-testing.
// Sleeps completely (zero rAF) when hidden, minimized, or in reduced-motion mode.

const hexRgb = (hex, fallback) => {
  const clean = String(hex || '').replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(clean)) return fallback;
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
};

const rgba = ([r, g, b], a) => `rgba(${r},${g},${b},${Math.max(0, Math.min(1, a)).toFixed(4)})`;

// Pre-seeded deterministic sun-motes drifting inside the cathedral oculus beam.
const MOTES = Array.from({ length: 26 }, (_, i) => {
  const s1 = Math.sin(i * 12.9898 + 4.1414) * 43758.5453;
  const s2 = Math.sin(i * 78.233 + 1.618) * 24634.6345;
  const s3 = Math.sin(i * 39.425 + 2.718) * 19531.321;
  const frac = v => v - Math.floor(v);
  return {
    u: (frac(s1) - 0.5) * 2,         // horizontal offset inside beam cone (-1..1)
    phase: frac(s2),                  // vertical cycle phase (0..1)
    speed: 0.018 + frac(s3) * 0.026,  // gentle upward drift speed
    sway: 0.4 + frac(s1 * 3.1) * 0.9, // gentle lateral breeze frequency
    size: 0.85 + frac(s2 * 2.7) * 1.45,
    cool: i % 3 === 0,
  };
});

/** Compute exact screen-space Orrery crystal, oculus & waterline anchors inside SceneVideo.
 * In the 16:9 standard center crop (exact middle half of the 32:9 wide render):
 *   - Oculus opening:       (0.330, 0.085)
 *   - Orrery crystal core:  (0.330, 0.495)
 *   - Plinth waterline:     (0.330, 0.655)
 * SceneVideo reports `frame` in standard-16:9 coordinates even when the 32:9 wide film is active. */
export function resolveSolarisAnchor(width, height, geometry) {
  if (geometry?.frame && geometry?.viewport) {
    const f = geometry.frame;
    const v = geometry.viewport;
    const fx = f.left - v.left;
    const fy = f.top - v.top;
    return {
      cx: fx + f.width * 0.330,
      cy: fy + f.height * 0.495,
      ox: fx + f.width * 0.330,
      oy: fy + f.height * 0.085,
      wx: fx + f.width * 0.330,
      wy: fy + f.height * 0.655,
      unit: f.height,
    };
  }
  const aspect = width / Math.max(1, height);
  const wide = aspect >= 2.0;
  const nx = wide ? 0.415 : 0.330;
  return {
    cx: width * nx,
    cy: height * 0.495,
    ox: width * nx,
    oy: height * 0.085,
    wx: width * nx,
    wy: height * 0.655,
    unit: height,
  };
}

function projectOrbitPoint(cx, cy, rx, ry, tilt, angle) {
  const lx = Math.cos(angle) * rx;
  const ly = Math.sin(angle) * ry;
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  return {
    x: cx + lx * ct - ly * st,
    y: cy + lx * st + ly * ct,
    z: Math.sin(angle), // -1 = behind Orrery, +1 = in front
  };
}

export function startSolarisAura(canvas, { getScene }) {
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) {
    return {
      resize() {},
      pulse() {},
      refresh() {},
      hitTest() { return null; },
      stop() {},
      mode: 'cycles-cinema',
    };
  }

  const reducedQuery = typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;

  let width = 1;
  let height = 1;
  let raf = 0;
  let stopped = false;
  let lastDraw = 0;
  const ripples = [];
  const thoughtFlashes = new Map(); // taskId -> timestamp (s) of newest thought pulse
  let satellites = [];

  const drawFrame = now => {
    raf = 0;
    if (stopped) return;
    const scene = getScene();
    ctx.clearRect(0, 0, width, height);

    if (!scene.visible || scene.reduced || reducedQuery?.matches) {
      ripples.length = 0;
      satellites = [];
      return;
    }

    const t = now * 0.001;
    const sanctuary = scene.sanctuary === true;
    const active = scene.mode === 'working' || scene.waiting;
    const dim = scene.quiet ? 0.42 : 1.0;

    // Prune expired ripples
    for (let i = ripples.length - 1; i >= 0; i--) {
      if (t - ripples[i].born > ripples[i].life) ripples.splice(i, 1);
    }

    // Outside Sanctuary mode, sleep completely when idle and no ripples remain
    if (!sanctuary && !active && ripples.length === 0) {
      satellites = [];
      return;
    }

    const anchor = resolveSolarisAnchor(width, height, scene.geometry);
    const accent = hexRgb(scene.colors?.accent, [228, 185, 122]);
    const info = hexRgb(scene.colors?.info, [148, 212, 246]);
    const warn = hexRgb(scene.colors?.warn, [242, 197, 124]);
    const leaf = hexRgb(scene.colors?.leaf, [143, 220, 196]);
    const lilac = hexRgb(scene.colors?.lilac, [196, 178, 240]);
    const warm = hexRgb(scene.colors?.warm, [229, 168, 116]);
    const danger = hexRgb(scene.colors?.danger, [245, 148, 156]);
    const lanePalette = [info, accent, leaf, lilac, warm, warn];

    ctx.save();
    ctx.globalCompositeOperation = 'screen';

    // 1. Sanctuary Oculus Sun-Motes (gentle drifting golden/cyan motes inside the cathedral light shaft)
    if (sanctuary) {
      const moteCount = active ? MOTES.length : 15;
      const speedMul = active ? 1.55 : 0.72;
      const shaftTop = anchor.oy + anchor.unit * 0.02;
      const shaftBot = anchor.cy + anchor.unit * 0.05;
      const shaftSpan = Math.max(40, shaftBot - shaftTop);

      for (let i = 0; i < moteCount; i++) {
        const m = MOTES[i];
        const progress = (m.phase + t * m.speed * speedMul) % 1;
        const y = shaftBot - progress * shaftSpan;
        const coneHalf = anchor.unit * (0.055 + (1 - progress) * 0.075);
        const drift = Math.sin(t * m.sway + i * 2.1) * coneHalf * 0.24;
        const x = anchor.cx + m.u * coneHalf + drift;
        const edgeFade = Math.sin(progress * Math.PI) * (1 - Math.abs(m.u) * 0.55);
        const twinkle = 0.65 + 0.35 * Math.sin(t * (1.8 + m.sway) + i * 3.7);
        const alpha = edgeFade * twinkle * (active ? 0.42 : 0.24);
        if (alpha <= 0.01) continue;

        const col = (active && m.cool) ? info : accent;
        const r = m.size * (anchor.unit / 900);
        const g = ctx.createRadialGradient(x, y, 0, x, y, Math.max(2.2, r * 3.2));
        g.addColorStop(0, rgba(col, alpha));
        g.addColorStop(0.45, rgba(col, alpha * 0.38));
        g.addColorStop(1, rgba(col, 0));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, Math.max(2.2, r * 3.2), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 2. Sanctuary Celestial Astrolabe Meridian Ring & R&D Allowance Arc
    if (sanctuary) {
      const astRx = anchor.unit * 0.245;
      const astRy = anchor.unit * 0.072;
      const astY = anchor.cy + anchor.unit * 0.035;
      const ringAlpha = active ? 0.22 : 0.12;

      ctx.strokeStyle = rgba(accent, ringAlpha);
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.ellipse(anchor.cx, astY, astRx, astRy, 0, 0, Math.PI * 2);
      ctx.stroke();

      // 12 delicate cardinal graduation ticks along the astrolabe horizon
      ctx.lineWidth = 0.9;
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2 + t * 0.012;
        const major = i % 3 === 0;
        const inner = major ? 0.94 : 0.97;
        const outer = major ? 1.04 : 1.02;
        const x1 = anchor.cx + Math.cos(a) * astRx * inner;
        const y1 = astY + Math.sin(a) * astRy * inner;
        const x2 = anchor.cx + Math.cos(a) * astRx * outer;
        const y2 = astY + Math.sin(a) * astRy * outer;
        ctx.strokeStyle = rgba(accent, ringAlpha * (major ? 1.55 : 0.85));
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }

      // Optional R&D allowance luminous meridian arc along the front-bottom rim (PI*0.14 .. PI*0.86)
      if (scene.rdUsage && Number.isFinite(scene.rdUsage.remaining)) {
        const startA = Math.PI * 0.16;
        const endA = Math.PI * 0.84;
        const frac = Math.max(0, Math.min(1, scene.rdUsage.remaining / 100));
        const resFrac = Math.max(0, Math.min(1, (scene.rdUsage.reserve || 0) / 100));
        const arcRx = astRx * 1.07;
        const arcRy = astRy * 1.07;

        // Subtle track
        ctx.strokeStyle = rgba(leaf, 0.12);
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.ellipse(anchor.cx, astY, arcRx, arcRy, 0, startA, endA);
        ctx.stroke();

        // Filled remaining allowance arc
        if (frac > 0.01) {
          ctx.strokeStyle = rgba(leaf, 0.52);
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.ellipse(anchor.cx, astY, arcRx, arcRy, 0, startA, startA + (endA - startA) * frac);
          ctx.stroke();
        }

        // Reserve threshold tick
        if (resFrac > 0 && resFrac < 1) {
          const ra = startA + (endA - startA) * resFrac;
          const rx1 = anchor.cx + Math.cos(ra) * arcRx * 0.96;
          const ry1 = astY + Math.sin(ra) * arcRy * 0.96;
          const rx2 = anchor.cx + Math.cos(ra) * arcRx * 1.04;
          const ry2 = astY + Math.sin(ra) * arcRy * 1.04;
          ctx.strokeStyle = rgba(warn, 0.72);
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(rx1, ry1);
          ctx.lineTo(rx2, ry2);
          ctx.stroke();
        }
      }
    }

    // 3. Breathing optical resonance halo locked onto the Orrery crystal core
    if (active || sanctuary) {
      const freq = scene.waiting ? 2.5 : active ? 1.35 : 0.55;
      const breath = 0.5 + 0.5 * Math.sin(t * freq);
      const haloCol = scene.waiting ? warn : active ? info : accent;
      const strength = active ? 1.0 : 0.34;
      const coreR = anchor.unit * (0.088 + 0.028 * breath * strength);

      const grad = ctx.createRadialGradient(anchor.cx, anchor.cy, 0, anchor.cx, anchor.cy, coreR);
      grad.addColorStop(0.0, rgba(haloCol, (0.20 + 0.10 * breath) * dim * strength));
      grad.addColorStop(0.40, rgba(accent, (0.09 + 0.05 * breath) * dim * strength));
      grad.addColorStop(1.0, rgba(accent, 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(anchor.cx, anchor.cy, coreR, 0, Math.PI * 2);
      ctx.fill();

      // Double-pulse heartbeat ring when awaiting user input
      if (scene.waiting) {
        const beat = (t * 0.72) % 1;
        const beatR = anchor.unit * (0.055 + beat * 0.145);
        const beatAlpha = Math.sin(beat * Math.PI) * 0.42 * dim;
        ctx.strokeStyle = rgba(warn, beatAlpha);
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.arc(anchor.cx, anchor.cy, beatR, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Soft reflected shimmer on the mirror pool directly below the crystal
      const refRx = anchor.unit * (0.135 + 0.025 * breath * strength);
      const refRy = anchor.unit * 0.030;
      ctx.save();
      ctx.translate(anchor.wx, anchor.wy);
      ctx.scale(1, refRy / Math.max(1, refRx));
      const wgrad = ctx.createRadialGradient(0, 0, 0, 0, 0, refRx);
      wgrad.addColorStop(0.0, rgba(haloCol, (0.11 + 0.05 * breath) * dim * strength));
      wgrad.addColorStop(0.55, rgba(accent, 0.045 * dim * strength));
      wgrad.addColorStop(1.0, rgba(accent, 0));
      ctx.fillStyle = wgrad;
      ctx.beginPath();
      ctx.arc(0, 0, refRx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 4. Sanctuary Keplerian Task Satellites orbiting the Celestial Orrery
    const nextSatellites = [];
    if (sanctuary && Array.isArray(scene.orbits) && scene.orbits.length > 0) {
      scene.orbits.forEach((orbit, idx) => {
        const isFocused = scene.focusedId === orbit.id;
        const isHovered = scene.hoveredId === orbit.id;
        const isWaiting = orbit.status === 'waiting';
        const isActive = orbit.status === 'active';
        const isFailed = orbit.status === 'failed';
        const isDone = orbit.status === 'done';

        const col = isWaiting
          ? warn
          : isFailed
            ? danger
            : isDone
              ? leaf
              : lanePalette[idx % lanePalette.length];

        const rx = anchor.unit * orbit.radiusX;
        const ry = anchor.unit * orbit.radiusY;
        const angle = orbit.phase + t * orbit.speed;

        // Hairline orbital track
        const trackAlpha = isHovered ? 0.34 : isFocused ? 0.22 : isActive ? 0.12 : 0.07;
        ctx.save();
        ctx.translate(anchor.cx, anchor.cy);
        ctx.rotate(orbit.tilt);
        ctx.strokeStyle = rgba(col, trackAlpha);
        ctx.lineWidth = isHovered || isFocused ? 1.15 : 0.7;
        if (orbit.isResearch) ctx.setLineDash([4, 6]);
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke();

        // Luminous trailing comet wake behind active/waiting satellites
        if (isActive || isWaiting) {
          const wakeSteps = 10;
          const wakeSpan = 0.48;
          for (let s = 0; s < wakeSteps; s++) {
            const a0 = angle - (s / wakeSteps) * wakeSpan;
            const a1 = angle - ((s + 1) / wakeSteps) * wakeSpan;
            const fade = (1 - s / wakeSteps) * (isHovered ? 0.48 : 0.30);
            ctx.strokeStyle = rgba(col, fade);
            ctx.lineWidth = Math.max(0.7, 1.55 * (1 - s / wakeSteps));
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.ellipse(0, 0, rx, ry, 0, a1, a0);
            ctx.stroke();
          }
        }
        ctx.restore();

        const pt = projectOrbitPoint(anchor.cx, anchor.cy, rx, ry, orbit.tilt, angle);
        const depth = 0.62 + 0.38 * ((pt.z + 1) * 0.5); // subtle 3D depth foreshortening

        // Fine gossamer light filament to the crystal core on recent thought pulses or focus
        const flashAt = thoughtFlashes.get(orbit.id) || 0;
        const flashFresh = Math.max(0, 1 - (t - flashAt) / 2.8);
        if ((isActive && (flashFresh > 0.02 || isFocused || isHovered)) || isWaiting) {
          const beamAlpha = Math.max(flashFresh * 0.34, isHovered ? 0.24 : isFocused ? 0.14 : 0.08) * depth;
          const lineGrad = ctx.createLinearGradient(pt.x, pt.y, anchor.cx, anchor.cy);
          lineGrad.addColorStop(0, rgba(col, beamAlpha));
          lineGrad.addColorStop(1, rgba(accent, beamAlpha * 0.18));
          ctx.strokeStyle = lineGrad;
          ctx.lineWidth = 0.95;
          ctx.beginPath();
          ctx.moveTo(pt.x, pt.y);
          ctx.quadraticCurveTo(
            (pt.x + anchor.cx) * 0.5,
            (pt.y + anchor.cy) * 0.5 - anchor.unit * 0.032,
            anchor.cx,
            anchor.cy,
          );
          ctx.stroke();
        }

        // Satellite soft optical bloom
        const haloR = anchor.unit * (isHovered ? 0.030 : isFocused ? 0.024 : 0.017) * depth;
        const glow = ctx.createRadialGradient(pt.x, pt.y, 0, pt.x, pt.y, haloR);
        glow.addColorStop(0, rgba(col, (isActive || isWaiting ? 0.68 : 0.42) * depth));
        glow.addColorStop(0.45, rgba(col, 0.20 * depth));
        glow.addColorStop(1, rgba(col, 0));
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, haloR, 0, Math.PI * 2);
        ctx.fill();

        // Crisp star core (diamond glint for completed tasks, luminous sphere for live tasks)
        const coreSize = (isHovered ? 4.2 : isFocused ? 3.5 : 2.8) * depth;
        ctx.fillStyle = rgba(col, Math.min(1, 0.94 * depth));
        if (isDone) {
          ctx.save();
          ctx.translate(pt.x, pt.y);
          ctx.rotate(Math.PI / 4);
          ctx.fillRect(-coreSize * 0.78, -coreSize * 0.78, coreSize * 1.56, coreSize * 1.56);
          ctx.restore();
        } else {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, coreSize, 0, Math.PI * 2);
          ctx.fill();
        }

        // Subtle focus/hover reticle ring
        if (isFocused || isHovered) {
          ctx.strokeStyle = rgba(col, isHovered ? 0.75 : 0.48);
          ctx.lineWidth = 1.0;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, coreSize + 5.5, 0, Math.PI * 2);
          ctx.stroke();
        }

        nextSatellites.push({
          id: orbit.id,
          x: pt.x,
          y: pt.y,
          r: Math.max(18, coreSize + 16),
        });
      });
    }
    satellites = nextSatellites;

    // 5. Sanctuary 1-Hour Optical Cadence Reflection on the Dark Mirror Pool
    // Renders the past hour's work density as faint vertical twilight-gold & cyan light reflections
    // shimmering cleanly along the waterline below the plinth — zero boxes, frames, or text.
    if (sanctuary && scene.cadence?.total > 0 && Array.isArray(scene.cadence.bins)) {
      const bins = scene.cadence.bins;
      const n = bins.length;
      const spanW = anchor.unit * 0.38;
      const baseX = anchor.wx - spanW * 0.5;
      const baseY = anchor.wy + anchor.unit * 0.145;
      const maxH = anchor.unit * 0.048;

      for (let i = 0; i < n; i++) {
        const v = bins[i];
        const x = baseX + (i / Math.max(1, n - 1)) * spanW;
        const rippleWave = 0.80 + 0.20 * Math.sin(t * 1.45 + i * 0.55);
        const h = (0.12 + v * 0.88) * maxH * rippleWave;
        const alpha = (v > 0 ? (0.18 + v * 0.44) : 0.05) * rippleWave;
        const col = i >= n - 4 && active ? info : accent;

        const barGrad = ctx.createLinearGradient(x, baseY - h * 0.45, x, baseY + h * 0.55);
        barGrad.addColorStop(0, rgba(col, 0));
        barGrad.addColorStop(0.45, rgba(col, alpha));
        barGrad.addColorStop(1, rgba(col, 0));
        ctx.strokeStyle = barGrad;
        ctx.lineWidth = Math.max(1.4, spanW / (n * 2.2));
        ctx.beginPath();
        ctx.moveTo(x, baseY - h * 0.45);
        ctx.lineTo(x, baseY + h * 0.55);
        ctx.stroke();
      }
    }

    // 6. Perspective-foreshortened elliptical optical ripples across the reflecting pool
    for (const r of ripples) {
      const age = Math.max(0, (t - r.born) / r.life);
      const ease = 1 - Math.pow(1 - age, 2.4);
      const alpha = Math.sin(age * Math.PI) * (1 - age * 0.5) * r.alpha * dim * (sanctuary ? 1.25 : 1.0);
      if (alpha <= 0.004) continue;
      const col = r.kind === 'done' ? leaf : r.kind === 'problem' ? danger : r.kind === 'thought' ? info : accent;
      const rx = anchor.unit * (0.09 + ease * r.reach);
      const ry = rx * 0.21;
      ctx.strokeStyle = rgba(col, alpha);
      ctx.lineWidth = Math.max(1, (1.9 - age * 0.9));
      ctx.beginPath();
      ctx.ellipse(anchor.wx, anchor.wy, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.restore();

    // Throttle calmly to ~24 fps matching the 24 fps Cycles cinema loop
    lastDraw = now;
    if (sanctuary || active || ripples.length > 0) {
      raf = requestAnimationFrame(loop);
    }
  };

  const loop = now => {
    raf = 0;
    if (stopped) return;
    if (now - lastDraw < 38) {
      raf = requestAnimationFrame(loop);
      return;
    }
    drawFrame(now);
  };

  const wake = () => {
    if (stopped || raf) return;
    raf = requestAnimationFrame(drawFrame);
  };

  return {
    mode: 'cycles-cinema',
    resize(w, h) {
      width = Math.max(1, Math.round(w));
      height = Math.max(1, Math.round(h));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      wake();
    },
    pulse({ kind = 'tool', taskId = null } = {}) {
      const scene = getScene();
      if (stopped || scene.reduced || !scene.visible) return;
      if (ripples.length > 10) ripples.shift();
      const nowS = performance.now() * 0.001;
      if (taskId && (kind === 'thought' || kind === 'done')) {
        thoughtFlashes.set(taskId, nowS);
      }
      ripples.push({
        kind,
        born: nowS,
        life: kind === 'done' ? 3.4 : kind === 'thought' ? 2.7 : 1.9,
        reach: kind === 'done' ? 0.42 : kind === 'thought' ? 0.30 : 0.21,
        alpha: kind === 'done' ? 0.38 : kind === 'thought' ? 0.26 : 0.17,
      });
      wake();
    },
    hitTest(x, y) {
      let best = null;
      let bestDist = Infinity;
      for (const sat of satellites) {
        const dx = x - sat.x;
        const dy = y - sat.y;
        const d = Math.hypot(dx, dy);
        if (d <= sat.r && d < bestDist) {
          best = { id: sat.id, x: sat.x, y: sat.y };
          bestDist = d;
        }
      }
      return best;
    },
    refresh() {
      const scene = getScene();
      if (scene.reduced || reducedQuery?.matches || !scene.visible) {
        if (raf) { cancelAnimationFrame(raf); raf = 0; }
        ripples.length = 0;
        satellites = [];
        ctx.clearRect(0, 0, width, height);
        return;
      }
      wake();
    },
    stop() {
      stopped = true;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      ripples.length = 0;
      satellites = [];
    },
  };
}
