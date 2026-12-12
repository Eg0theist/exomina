// Skynet: procedural Neural Defense Grid and precision optical aperture engine.
// Pure 2D canvas, resolution-independent from narrow split panes to 32:9 ultrawide.
// Respects reduced motion, pauses when hidden, and caps pixel work for low overhead.

const TAU = Math.PI * 2;
const MAX_PIXELS = 2_400_000;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

/** Resolves the 4K Abyssal Mercury Pool backdrop plates and 2.5D optical mask textures beside the document. */
export function defaultSkynetUrls(baseUri) {
  const base = baseUri || (typeof document !== 'undefined' && document.baseURI) || 'http://localhost/';
  return {
    workspace: new URL('theme-art/skynet-mercury-workspace.webp', base).href,
    core: new URL('theme-art/skynet-mercury-core.webp', base).href,
    workspaceClean: new URL('theme-art/skynet-mercury-workspace-clean.webp', base).href,
    workspaceMask: new URL('theme-art/skynet-mercury-workspace-mask.webp', base).href,
    coreClean: new URL('theme-art/skynet-mercury-core-clean.webp', base).href,
    coreMask: new URL('theme-art/skynet-mercury-core-mask.webp', base).href,
  };
}

/** Computes responsive backdrop framing tier so the orb stays sharp and uncropped from narrow to 32:9. */
export function skynetBackdropLayout(rawWidth, rawHeight) {
  const width = Number.isFinite(rawWidth) && rawWidth > 0 ? Math.round(rawWidth) : 1280;
  const height = Number.isFinite(rawHeight) && rawHeight > 0 ? Math.round(rawHeight) : 720;
  const aspect = width / height;
  const tier = aspect >= 2.0 ? 'ultrawide' : width < 920 ? 'narrow' : 'standard';
  return { width, height, aspect, tier };
}

function hexToRgb(hex, fallback = [242, 88, 94]) {
  const match = /^#([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!match) return fallback;
  const num = parseInt(match[1], 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function rgba(rgb, alpha) {
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${clamp(alpha, 0, 1).toFixed(3)})`;
}

// Deterministic PRNG so lattice topology never flickers across resizes.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Computes responsive geometry for any window aspect ratio (narrow -> 16:9 -> 32:9). */
export function skynetGeometry(rawWidth, rawHeight, rawDpr = 1, quiet = true) {
  const width = Number.isFinite(rawWidth) && rawWidth > 0 ? Math.round(rawWidth) : 1280;
  const height = Number.isFinite(rawHeight) && rawHeight > 0 ? Math.round(rawHeight) : 720;
  const aspect = width / height;
  const tier = aspect >= 2.25 ? 'ultrawide' : width < 920 ? 'narrow' : 'standard';
  const baseDpr = clamp(Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1, 0.75, 2);
  const maxDpr = Math.sqrt(MAX_PIXELS / Math.max(1, width * height));
  const dpr = Math.max(0.65, Math.min(baseDpr, maxDpr));

  const cell = clamp(Math.round(Math.min(width, height) / 14), 46, 74);
  const coreX = quiet
    ? (tier === 'ultrawide' ? width * 0.835 : tier === 'narrow' ? width * 0.86 : width * 0.815)
    : width * 0.5;
  const coreY = quiet
    ? (tier === 'narrow' ? height * 0.25 : height * 0.44)
    : height * 0.43;
  const coreR = quiet
    ? clamp(Math.min(width * 0.145, height * 0.23), 72, 196)
    : clamp(Math.min(width * 0.175, height * 0.265), 96, 236);

  return { width, height, aspect, tier, dpr, cell, coreX, coreY, coreR };
}

/** Builds a clean, balanced strategic defense lattice tailored to the viewport width. */
export function buildSkynetLattice(geo) {
  const rand = mulberry32(0x5c7a3e19 ^ (geo.tier === 'ultrawide' ? 31 : geo.tier === 'narrow' ? 7 : 13));
  const count = geo.tier === 'ultrawide' ? 42 : geo.tier === 'narrow' ? 18 : 28;
  const nodes = [];
  const marginX = Math.max(40, geo.width * 0.045);
  const marginY = Math.max(44, geo.height * 0.075);

  // Place perimeter & orbital relay nodes around the core first so the optical aperture anchors the graph.
  const orbitalCount = geo.tier === 'narrow' ? 6 : 9;
  for (let i = 0; i < orbitalCount; i++) {
    const angle = (i / orbitalCount) * TAU + (rand() - 0.5) * 0.28;
    const dist = geo.coreR * (1.26 + rand() * 0.62);
    const x = clamp(geo.coreX + Math.cos(angle) * dist, marginX, geo.width - marginX);
    const y = clamp(geo.coreY + Math.sin(angle) * dist, marginY, geo.height - marginY);
    nodes.push({
      x,
      y,
      bx: x,
      by: y,
      phase: rand() * TAU,
      drift: 4 + rand() * 8,
      orbital: true,
      priority: i % 3 === 0,
      label: `N-${String(10 + i).padStart(2, '0')}`,
    });
  }

  for (let i = nodes.length; i < count; i++) {
    // On wide screens, enrich both outer wings while keeping the center column breathable.
    let nx = rand();
    if (geo.tier === 'ultrawide') {
      nx = i % 2 === 0 ? 0.03 + rand() * 0.3 : 0.66 + rand() * 0.31;
    } else if (geo.tier === 'standard') {
      nx = i % 3 === 0 ? 0.04 + rand() * 0.24 : 0.62 + rand() * 0.34;
    }
    const x = clamp(marginX + nx * (geo.width - marginX * 2), marginX, geo.width - marginX);
    const y = clamp(marginY + rand() * (geo.height - marginY * 2), marginY, geo.height - marginY);
    nodes.push({
      x,
      y,
      bx: x,
      by: y,
      phase: rand() * TAU,
      drift: 5 + rand() * 11,
      orbital: false,
      priority: rand() < 0.24,
      label: `S-${String(i + 1).padStart(2, '0')}`,
    });
  }

  // Sparse nearest-neighbor edges (max 2-3 per node, bounded distance) so lines stay razor-clean.
  const maxDist = Math.min(geo.width, geo.height) * (geo.tier === 'ultrawide' ? 0.42 : 0.36);
  const edgeSet = new Set();
  const edges = [];
  for (let i = 0; i < nodes.length; i++) {
    const dists = [];
    for (let j = 0; j < nodes.length; j++) {
      if (i === j) continue;
      const d = Math.hypot(nodes[i].bx - nodes[j].bx, nodes[i].by - nodes[j].by);
      if (d > 44 && d <= maxDist) dists.push([d, j]);
    }
    dists.sort((a, b) => a[0] - b[0]);
    const limit = nodes[i].orbital ? 3 : 2;
    for (let k = 0; k < Math.min(limit, dists.length); k++) {
      const j = dists[k][1];
      const a = Math.min(i, j);
      const b = Math.max(i, j);
      const key = `${a}:${b}`;
      if (!edgeSet.has(key)) {
        edgeSet.add(key);
        edges.push({ a, b, len: dists[k][0], phase: rand(), speed: 0.14 + rand() * 0.2 });
      }
    }
  }

  return { nodes, edges };
}

/** Starts the live Skynet canvas renderer. Returns { stop, refresh, setScene, pulse, setPointer }. */
export function startSkynet(
  canvas,
  {
    motion = 'system',
    colors = {},
    scene = () => ({}),
    onGeometry,
    subscribeVisibility,
    clock = () => Date.now(),
  } = {},
) {
  const ctx = canvas?.getContext?.('2d', { alpha: true });
  if (!ctx) return { stop() {}, refresh() {}, setScene() {}, pulse() {}, setPointer() {} };

  const reducedQuery = typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : { matches: false, addEventListener() {}, removeEventListener() {} };

  const palette = {
    ground: hexToRgb(colors.ground, [6, 8, 11]),
    ink: hexToRgb(colors.ink, [232, 237, 244]),
    accent: hexToRgb(colors.accent, [242, 88, 94]),
    info: hexToRgb(colors.info, [126, 200, 242]),
    leaf: hexToRgb(colors.leaf, [118, 214, 176]),
    warn: hexToRgb(colors.warn, [240, 188, 104]),
    lilac: hexToRgb(colors.lilac, [164, 178, 216]),
  };

  let state = { mode: 'idle', quiet: true, activeCount: 0, ...scene() };
  let geo = skynetGeometry(1280, 720, 1, state.quiet);
  let lattice = buildSkynetLattice(geo);
  let raf = 0;
  let dead = false;
  let hostVisible = true;
  let lastFrame = 0;
  let pulseUntil = 0;
  let pulseStart = 0;
  let pulseStrength = 0;
  let pointer = null;
  let smoothPointer = { x: 0, y: 0 };

  const isReduced = () => motion === 'reduced' || Boolean(reducedQuery.matches);
  const isVisible = () => !dead && hostVisible && (typeof document === 'undefined' || !document.hidden);

  function resize() {
    if (dead) return;
    const rect = canvas.parentElement?.getBoundingClientRect?.() || canvas.getBoundingClientRect?.() || { width: 1280, height: 720 };
    const next = skynetGeometry(rect.width, rect.height, typeof window !== 'undefined' ? window.devicePixelRatio : 1, state.quiet);
    const changed = next.width !== geo.width || next.height !== geo.height || next.tier !== geo.tier || Math.abs(next.coreX - geo.coreX) > 2;
    geo = next;
    const pw = Math.max(1, Math.round(geo.width * geo.dpr));
    const ph = Math.max(1, Math.round(geo.height * geo.dpr));
    if (canvas.width !== pw) canvas.width = pw;
    if (canvas.height !== ph) canvas.height = ph;
    if (changed) {
      lattice = buildSkynetLattice(geo);
      onGeometry?.(geo);
    }
    draw(clock(), !isReduced());
  }

  function drawGrid(t, active, quiet) {
    const { width, height, cell, coreX, coreY, coreR } = geo;
    const gridAlpha = quiet ? 0.042 : 0.072;
    const crossAlpha = quiet ? 0.095 : 0.16;

    // Deep atmospheric radial core chamber light
    const chamber = ctx.createRadialGradient(coreX, coreY, coreR * 0.15, coreX, coreY, Math.max(width, height) * 0.72);
    const primaryRgb = active === 'waiting' ? palette.warn : palette.accent;
    chamber.addColorStop(0, rgba(primaryRgb, quiet ? (active === 'working' ? 0.085 : 0.045) : (active === 'working' ? 0.14 : 0.08)));
    chamber.addColorStop(0.28, rgba(palette.info, quiet ? 0.025 : 0.048));
    chamber.addColorStop(0.7, rgba(palette.ground, 0));
    ctx.fillStyle = chamber;
    ctx.fillRect(0, 0, width, height);

    // Architectural square micro-grid aligned symmetrically around the optical core
    const ox = ((coreX % cell) + cell) % cell;
    const oy = ((coreY % cell) + cell) % cell;
    ctx.beginPath();
    ctx.lineWidth = 1;
    ctx.strokeStyle = rgba(palette.lilac, gridAlpha);
    for (let x = ox; x <= width; x += cell) {
      const px = Math.round(x) + 0.5;
      ctx.moveTo(px, 0);
      ctx.lineTo(px, height);
    }
    for (let y = oy; y <= height; y += cell) {
      const py = Math.round(y) + 0.5;
      ctx.moveTo(0, py);
      ctx.lineTo(width, py);
    }
    ctx.stroke();

    // Precision crosshair ticks at every second grid intersection
    ctx.beginPath();
    ctx.strokeStyle = rgba(palette.info, crossAlpha);
    const step = cell * 2;
    const cx0 = ((coreX % step) + step) % step;
    const cy0 = ((coreY % step) + step) % step;
    for (let x = cx0; x <= width; x += step) {
      const px = Math.round(x) + 0.5;
      for (let y = cy0; y <= height; y += step) {
        const py = Math.round(y) + 0.5;
        ctx.moveTo(px - 3, py);
        ctx.lineTo(px + 3, py);
        ctx.moveTo(px, py - 3);
        ctx.lineTo(px, py + 3);
      }
    }
    ctx.stroke();

    // Large sweeping geodesic meridian arcs framing the chamber
    ctx.save();
    ctx.strokeStyle = rgba(palette.info, quiet ? 0.055 : 0.095);
    ctx.lineWidth = 1;
    for (const mult of [2.15, 3.35, 4.8]) {
      ctx.beginPath();
      ctx.arc(coreX, coreY, coreR * mult, 0, TAU);
      ctx.stroke();
    }
    ctx.restore();

    // Subtle edge calibration millimeter ticks along viewport borders
    const tickAlpha = quiet ? 0.14 : 0.24;
    ctx.beginPath();
    ctx.strokeStyle = rgba(palette.lilac, tickAlpha);
    ctx.lineWidth = 1;
    for (let y = 24; y < height - 24; y += 16) {
      const major = (y - 24) % 80 === 0;
      const len = major ? 9 : 4;
      const py = Math.round(y) + 0.5;
      ctx.moveTo(width - 2, py);
      ctx.lineTo(width - 2 - len, py);
      if (!quiet) {
        ctx.moveTo(2, py);
        ctx.lineTo(2 + len, py);
      }
    }
    ctx.stroke();

    // Whisper-soft optical sweep beam (only while working or in full Grid view)
    if (t > 0 && (!quiet || active === 'working')) {
      const sweepPeriod = active === 'working' ? 5400 : 12000;
      const u = (t % sweepPeriod) / sweepPeriod;
      const sy = u * height;
      const beam = ctx.createLinearGradient(0, sy - 42, 0, sy + 12);
      beam.addColorStop(0, rgba(primaryRgb, 0));
      beam.addColorStop(0.78, rgba(primaryRgb, quiet ? 0.025 : 0.05));
      beam.addColorStop(0.95, rgba(primaryRgb, quiet ? 0.06 : 0.11));
      beam.addColorStop(1, rgba(primaryRgb, 0));
      ctx.fillStyle = beam;
      ctx.fillRect(0, sy - 42, width, 54);
    }
  }

  function drawLattice(t, active, quiet) {
    const { nodes, edges } = lattice;
    const speed = active === 'working' ? 1.8 : 0.65;
    const edgeAlpha = quiet ? 0.12 : 0.22;
    const primaryRgb = active === 'waiting' ? palette.warn : palette.accent;

    // Gentle orbital breathing on each node
    for (const node of nodes) {
      if (t > 0) {
        node.x = node.bx + Math.cos(t * 0.00028 * speed + node.phase) * node.drift;
        node.y = node.by + Math.sin(t * 0.00023 * speed + node.phase * 1.3) * node.drift * 0.72;
      } else {
        node.x = node.bx;
        node.y = node.by;
      }
    }

    // Vector routing conduits
    ctx.lineWidth = 1;
    for (const edge of edges) {
      const a = nodes[edge.a];
      const b = nodes[edge.b];
      const isHot = a.orbital || b.orbital;
      ctx.strokeStyle = rgba(isHot ? primaryRgb : palette.info, isHot ? edgeAlpha * 1.15 : edgeAlpha * 0.78);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();

      // Travelling telemetry packet along conduit
      if (t > 0) {
        const u = ((t * 0.00018 * edge.speed * (active === 'working' ? 3.2 : 1.0)) + edge.phase) % 1;
        const px = a.x + (b.x - a.x) * u;
        const py = a.y + (b.y - a.y) * u;
        const pktRgb = isHot || active === 'working' ? primaryRgb : palette.info;
        ctx.fillStyle = rgba(pktRgb, quiet ? 0.52 : 0.84);
        ctx.beginPath();
        ctx.arc(px, py, isHot ? 1.7 : 1.25, 0, TAU);
        ctx.fill();
      }
    }

    // Node markers
    for (const node of nodes) {
      const rgb = node.priority ? primaryRgb : palette.info;
      const alpha = quiet ? (node.priority ? 0.5 : 0.34) : (node.priority ? 0.82 : 0.56);
      ctx.fillStyle = rgba(rgb, alpha);
      ctx.beginPath();
      if (node.priority) {
        ctx.rect(node.x - 2, node.y - 2, 4, 4);
      } else {
        ctx.arc(node.x, node.y, 1.8, 0, TAU);
      }
      ctx.fill();

      if (node.orbital && !quiet) {
        ctx.strokeStyle = rgba(rgb, 0.28);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(node.x, node.y, 6, 0, TAU);
        ctx.stroke();
      }
    }
  }

  function drawOpticalCore(t, active, quiet) {
    const px = !quiet && pointer ? smoothPointer.x * 12 : 0;
    const py = !quiet && pointer ? smoothPointer.y * 10 : 0;
    const cx = geo.coreX + px;
    const cy = geo.coreY + py;
    const r = geo.coreR;
    const primaryRgb = active === 'waiting' ? palette.warn : palette.accent;
    const alphaScale = quiet ? 0.52 : 0.96;
    const rot = t > 0 ? t * (active === 'working' ? 0.00028 : 0.00009) : 0;
    const breathe = t > 0 ? 0.5 + 0.5 * Math.sin(t * (active === 'working' ? 0.0036 : 0.0014)) : 0.5;

    ctx.save();
    ctx.translate(cx, cy);

    // 1. Subtle recessed optical aperture disc
    const lensBg = ctx.createRadialGradient(0, 0, r * 0.05, 0, 0, r * 1.18);
    lensBg.addColorStop(0, rgba(primaryRgb, (0.15 + 0.07 * breathe) * alphaScale));
    lensBg.addColorStop(0.36, rgba(palette.ground, 0.55 * alphaScale));
    lensBg.addColorStop(1, rgba(palette.ground, 0));
    ctx.fillStyle = lensBg;
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.18, 0, TAU);
    ctx.fill();

    // 2. Outer graduated degree ring (72 machined ticks)
    ctx.save();
    ctx.rotate(rot * 0.55);
    ctx.beginPath();
    ctx.strokeStyle = rgba(palette.lilac, 0.24 * alphaScale);
    ctx.lineWidth = 1;
    ctx.arc(0, 0, r, 0, TAU);
    ctx.stroke();

    ctx.beginPath();
    for (let i = 0; i < 72; i++) {
      const a = (i / 72) * TAU;
      const major = i % 6 === 0;
      const inner = r - (major ? 9 : 4);
      ctx.moveTo(Math.cos(a) * inner, Math.sin(a) * inner);
      ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    ctx.strokeStyle = rgba(palette.ink, 0.24 * alphaScale);
    ctx.stroke();
    ctx.restore();

    // 3. Counter-rotating vernier optical arcs
    ctx.save();
    ctx.rotate(-rot * 1.15);
    ctx.lineWidth = 1.6;
    for (let k = 0; k < 3; k++) {
      const start = k * (TAU / 3) + 0.16;
      const end = start + 1.12;
      ctx.strokeStyle = rgba(k === 0 ? primaryRgb : palette.info, (k === 0 ? 0.66 : 0.34) * alphaScale);
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.78, start, end);
      ctx.stroke();
    }
    ctx.restore();

    // 4. Inner segmented targeting calipers (tighten slightly while working)
    const lockScale = active === 'working' ? 0.54 - 0.025 * breathe : 0.58;
    const ir = r * lockScale;
    ctx.save();
    ctx.rotate(rot * 0.35);
    ctx.strokeStyle = rgba(primaryRgb, 0.52 * alphaScale);
    ctx.lineWidth = 1.3;
    for (let q = 0; q < 4; q++) {
      const a = q * (Math.PI / 2) + Math.PI / 4;
      ctx.beginPath();
      ctx.arc(0, 0, ir, a - 0.24, a + 0.24);
      ctx.stroke();
    }
    // Crosshair sightlines
    ctx.strokeStyle = rgba(palette.lilac, 0.22 * alphaScale);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-r * 1.16, 0); ctx.lineTo(-ir * 1.12, 0);
    ctx.moveTo(ir * 1.12, 0); ctx.lineTo(r * 1.16, 0);
    ctx.moveTo(0, -r * 1.16); ctx.lineTo(0, -ir * 1.12);
    ctx.moveTo(0, ir * 1.12); ctx.lineTo(0, r * 1.16);
    ctx.stroke();
    ctx.restore();

    // 5. Skynet crimson optical iris core
    const irisR = r * 0.24;
    const irisGlow = ctx.createRadialGradient(0, 0, 0, 0, 0, irisR * 1.9);
    irisGlow.addColorStop(0, rgba(primaryRgb, (0.85 + 0.12 * breathe) * alphaScale));
    irisGlow.addColorStop(0.28, rgba(primaryRgb, (0.36 + 0.12 * breathe) * alphaScale));
    irisGlow.addColorStop(0.7, rgba(primaryRgb, 0.06 * alphaScale));
    irisGlow.addColorStop(1, rgba(primaryRgb, 0));
    ctx.fillStyle = irisGlow;
    ctx.beginPath();
    ctx.arc(0, 0, irisR * 1.9, 0, TAU);
    ctx.fill();

    // Crisp aperture ring + hot pinpoint sensor
    ctx.strokeStyle = rgba(primaryRgb, 0.76 * alphaScale);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(0, 0, irisR * 0.72, 0, TAU);
    ctx.stroke();

    ctx.fillStyle = rgba(palette.ink, 0.88 * alphaScale);
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(2.2, irisR * 0.16), 0, TAU);
    ctx.fill();

    // 6. Expanding completion shockwave ring when pulse() fires
    if (t > 0 && t < pulseUntil) {
      const progress = clamp((t - pulseStart) / Math.max(1, pulseUntil - pulseStart), 0, 1);
      const waveR = r * (0.35 + progress * 3.2);
      const waveAlpha = (1 - progress) * (1 - progress) * 0.62 * pulseStrength * alphaScale;
      ctx.strokeStyle = rgba(primaryRgb, waveAlpha);
      ctx.lineWidth = 1.8 * (1 - progress * 0.5);
      ctx.beginPath();
      ctx.arc(0, 0, waveR, 0, TAU);
      ctx.stroke();
    }

    ctx.restore();
  }

  function drawReadingVeil() {
    if (!state.quiet) return;
    const { width, height } = geo;
    // Softly quiet the central reading channel so conversation text keeps maximum contrast.
    const veil = ctx.createLinearGradient(0, 0, width, 0);
    veil.addColorStop(0, rgba(palette.ground, 0.18));
    veil.addColorStop(0.22, rgba(palette.ground, 0.52));
    veil.addColorStop(0.5, rgba(palette.ground, 0.66));
    veil.addColorStop(0.74, rgba(palette.ground, 0.4));
    veil.addColorStop(1, rgba(palette.ground, 0.08));
    ctx.fillStyle = veil;
    ctx.fillRect(0, 0, width, height);
  }

  function draw(now, moving) {
    if (dead) return;
    const t = moving ? now : 0;
    ctx.save();
    ctx.setTransform(geo.dpr, 0, 0, geo.dpr, 0, 0);
    ctx.clearRect(0, 0, geo.width, geo.height);

    if (pointer && moving) {
      smoothPointer.x += (pointer.x - smoothPointer.x) * 0.08;
      smoothPointer.y += (pointer.y - smoothPointer.y) * 0.08;
    }

    drawGrid(t, state.mode, state.quiet);
    drawLattice(t, state.mode, state.quiet);
    drawOpticalCore(t, state.mode, state.quiet);
    drawReadingVeil();

    ctx.restore();
  }

  function schedule() {
    if (dead || raf || isReduced() || !isVisible()) return;
    raf = requestAnimationFrame(tick);
  }

  function stopLoop() {
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  }

  function tick(ts) {
    raf = 0;
    if (dead || isReduced() || !isVisible()) return;
    const minInterval = state.quiet && state.mode !== 'working' ? 42 : 28;
    if (!lastFrame || ts - lastFrame >= minInterval) {
      lastFrame = ts;
      draw(clock(), true);
    }
    raf = requestAnimationFrame(tick);
  }

  const onVisibility = () => {
    if (isVisible()) {
      draw(clock(), !isReduced());
      schedule();
    } else {
      stopLoop();
    }
  };
  const onReducedChange = () => {
    if (isReduced()) {
      stopLoop();
      draw(clock(), false);
    } else {
      schedule();
    }
  };

  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => resize()) : null;
  if (ro && canvas.parentElement) ro.observe(canvas.parentElement);
  if (typeof window !== 'undefined') window.addEventListener('resize', resize);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
  reducedQuery.addEventListener?.('change', onReducedChange);
  const unsubHost = subscribeVisibility?.(vis => {
    hostVisible = vis !== false;
    onVisibility();
  });

  resize();
  schedule();

  return {
    setScene(next = {}) {
      const prevQuiet = state.quiet;
      state = { ...state, ...next };
      if (state.quiet !== prevQuiet) resize();
      else draw(clock(), !isReduced());
      schedule();
    },
    pulse(strength = 0.85) {
      if (isReduced()) return;
      const now = clock();
      pulseStart = now;
      pulseUntil = now + 1500;
      pulseStrength = clamp(strength, 0.2, 1.2);
      schedule();
    },
    setPointer(nx, ny) {
      pointer = nx == null || ny == null ? null : { x: clamp(nx, -1, 1), y: clamp(ny, -1, 1) };
    },
    refresh() {
      state = { ...state, ...scene() };
      draw(clock(), !isReduced());
    },
    stop() {
      dead = true;
      stopLoop();
      ro?.disconnect();
      if (typeof window !== 'undefined') window.removeEventListener('resize', resize);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
      reducedQuery.removeEventListener?.('change', onReducedChange);
      unsubHost?.();
    },
  };
}
