import path from 'node:path';
import { fileURLToPath } from 'node:url';

const preloadPath = fileURLToPath(new URL('./live-desktop-overlay-preload.cjs', import.meta.url))
  .replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');

const MAX_SHAPES = 40;
const MAX_LABEL_LENGTH = 240;
const SAFE_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const COLOR_PRESETS = Object.freeze({
  teal: '#38d9c0',
  cyan: '#38bdf8',
  amber: '#f59e0b',
  red: '#f87171',
  green: '#4ade80',
  white: '#f8fafc',
});

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function normalizeOverlayColor(color, fallback = '#38d9c0') {
  if (typeof color !== 'string') return fallback;
  const trimmed = color.trim();
  if (COLOR_PRESETS[trimmed.toLowerCase()]) return COLOR_PRESETS[trimmed.toLowerCase()];
  return SAFE_COLOR.test(trimmed) ? trimmed : fallback;
}

export function normalizeOverlayShapes(shapes, bounds = { x: 0, y: 0, width: 1920, height: 1080 }) {
  if (!Array.isArray(shapes)) throw new Error('shapes must be an array.');
  if (shapes.length > MAX_SHAPES) throw new Error(`At most ${MAX_SHAPES} overlay shapes are allowed at once.`);

  const width = Math.max(1, Number(bounds?.width) || 1920);
  const height = Math.max(1, Number(bounds?.height) || 1080);
  const ox = Number(bounds?.x) || 0;
  const oy = Number(bounds?.y) || 0;
  const toLocalX = v => Math.round(clamp(Number(v) - ox, 0, width));
  const toLocalY = v => Math.round(clamp(Number(v) - oy, 0, height));
  const toRelX = (v, coordinateSpace) => coordinateSpace === 'screen' ? toLocalX(v) : Math.round(clamp(Number(v), 0, width));
  const toRelY = (v, coordinateSpace) => coordinateSpace === 'screen' ? toLocalY(v) : Math.round(clamp(Number(v), 0, height));

  const out = [];
  for (let i = 0; i < shapes.length; i++) {
    const raw = shapes[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(`Overlay shape at index ${i} must be an object.`);
    }
    const type = String(raw.type || '').toLowerCase();
    const space = raw.coordinateSpace === 'screen' ? 'screen' : 'display';
    const color = normalizeOverlayColor(raw.color, type === 'halo' ? '#38bdf8' : '#38d9c0');
    const strokeWidth = clamp(Number(raw.strokeWidth) || 3, 1, 12);
    const label = typeof raw.label === 'string' ? raw.label.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, MAX_LABEL_LENGTH) : '';
    const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 64) : `shape-${i + 1}`;
    const ttlMs = raw.ttlMs === undefined ? 0 : Math.round(clamp(Number(raw.ttlMs) || 0, 0, 60000));

    if (type === 'circle' || type === 'halo') {
      if (!Number.isFinite(raw.x) || !Number.isFinite(raw.y)) {
        throw new Error(`${type} shape requires finite x and y coordinates.`);
      }
      const r = Math.round(clamp(Number(raw.r ?? raw.radius) || (type === 'halo' ? 24 : 36), 6, 400));
      out.push({ id, type, x: toRelX(raw.x, space), y: toRelY(raw.y, space), r, color, strokeWidth, label, ttlMs });
    } else if (type === 'box') {
      if (!Number.isFinite(raw.x) || !Number.isFinite(raw.y) || !Number.isFinite(raw.width) || !Number.isFinite(raw.height)) {
        throw new Error('box shape requires finite x, y, width, and height.');
      }
      const x = toRelX(raw.x, space);
      const y = toRelY(raw.y, space);
      const w = Math.round(clamp(Number(raw.width), 4, width));
      const h = Math.round(clamp(Number(raw.height), 4, height));
      out.push({ id, type, x, y, width: w, height: h, color, strokeWidth, label, ttlMs });
    } else if (type === 'arrow') {
      if (!Number.isFinite(raw.fromX) || !Number.isFinite(raw.fromY) || !Number.isFinite(raw.toX) || !Number.isFinite(raw.toY)) {
        throw new Error('arrow shape requires finite fromX, fromY, toX, and toY.');
      }
      out.push({
        id, type,
        fromX: toRelX(raw.fromX, space),
        fromY: toRelY(raw.fromY, space),
        toX: toRelX(raw.toX, space),
        toY: toRelY(raw.toY, space),
        color, strokeWidth, label, ttlMs,
      });
    } else if (type === 'label') {
      if (!Number.isFinite(raw.x) || !Number.isFinite(raw.y) || !label) {
        throw new Error('label shape requires finite x, y, and non-empty label text.');
      }
      out.push({ id, type, x: toRelX(raw.x, space), y: toRelY(raw.y, space), color, label, ttlMs });
    } else {
      throw new Error(`Unsupported overlay shape type: ${type || '(missing)'}. Use circle, box, arrow, label, or halo.`);
    }
  }
  return out;
}

export function buildOverlayHtml() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
<style>
  html, body {
    margin: 0; padding: 0; width: 100%; height: 100%;
    overflow: hidden; background: transparent;
    font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
    user-select: none;
  }
  #layer {
    position: fixed; inset: 0; width: 100vw; height: 100vh;
    pointer-events: none;
  }
  #labels {
    position: fixed; inset: 0; pointer-events: none;
  }
  .callout {
    position: absolute; max-width: 320px; padding: 6px 10px;
    border-radius: 8px; background: rgba(12, 16, 22, 0.88);
    color: #f8fafc; font-size: 13px; line-height: 1.35; font-weight: 500;
    border: 1.5px solid var(--accent, #38d9c0);
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
    transform: translate(-50%, calc(-100% - 10px));
    white-space: pre-wrap; word-break: break-word;
  }
  #pill {
    position: fixed; top: 14px; left: 50%; transform: translateX(-50%);
    display: inline-flex; align-items: center; gap: 10px;
    padding: 7px 12px; border-radius: 999px;
    background: rgba(14, 18, 24, 0.90);
    color: #f1f5f9; font-size: 12.5px; line-height: 1;
    border: 1px solid rgba(148, 163, 184, 0.32);
    box-shadow: 0 8px 28px rgba(0, 0, 0, 0.42);
    pointer-events: auto;
  }
  .dot {
    width: 9px; height: 9px; border-radius: 50%; background: #38d9c0;
    box-shadow: 0 0 10px currentColor; flex: none;
  }
  .dot.acting { background: #38bdf8; }
  .dot.paused { background: #f59e0b; }
  .dot.review { background: #f87171; }
  .status { font-weight: 600; letter-spacing: 0.01em; }
  .detail { color: #cbd5e1; max-width: 280px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .hint { color: #94a3b8; font-size: 11px; }
  button {
    appearance: none; border: 1px solid rgba(148, 163, 184, 0.32);
    background: rgba(30, 41, 59, 0.9); color: #f8fafc;
    border-radius: 999px; padding: 4px 10px; font-size: 11.5px; font-weight: 600;
    cursor: pointer;
  }
  button:hover { background: rgba(51, 65, 85, 0.98); }
  button.stop { border-color: rgba(248, 113, 113, 0.55); color: #fecaca; }
  button.stop:hover { background: rgba(153, 27, 27, 0.9); color: #fff; }
  @keyframes pulseRing {
    0% { opacity: 0.95; stroke-width: 4; }
    70% { opacity: 0.35; stroke-width: 2; }
    100% { opacity: 0.95; stroke-width: 4; }
  }
  .halo-ring { animation: pulseRing 1.3s ease-in-out infinite; }
</style>
</head>
<body>
  <svg id="layer" xmlns="http://www.w3.org/2000/svg"></svg>
  <div id="labels"></div>
  <div id="pill" role="region" aria-label="Exomina Live Desktop controls">
    <span id="dot" class="dot"></span>
    <span id="status" class="status">Live Desktop</span>
    <span id="detail" class="detail"></span>
    <span id="hint" class="hint">Double-Esc to stop</span>
    <button id="toggleBtn" type="button">Pause</button>
    <button id="stopBtn" class="stop" type="button">Stop</button>
  </div>
<script>
(() => {
  const svgNS = 'http://www.w3.org/2000/svg';
  const layer = document.getElementById('layer');
  const labels = document.getElementById('labels');
  const pill = document.getElementById('pill');
  const dot = document.getElementById('dot');
  const statusEl = document.getElementById('status');
  const detailEl = document.getElementById('detail');
  const hintEl = document.getElementById('hint');
  const toggleBtn = document.getElementById('toggleBtn');
  const stopBtn = document.getElementById('stopBtn');
  let currentPaused = false;

  const setInteractive = on => window.liveOverlay?.setInteractive?.(on);
  pill.addEventListener('mouseenter', () => setInteractive(true));
  pill.addEventListener('mouseleave', () => setInteractive(false));
  toggleBtn.addEventListener('click', () => window.liveOverlay?.sendControl?.(currentPaused ? 'resume' : 'pause'));
  stopBtn.addEventListener('click', () => window.liveOverlay?.sendControl?.('stop'));

  function el(tag, attrs = {}) {
    const node = document.createElementNS(svgNS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    return node;
  }

  function addCallout(x, y, text, color) {
    if (!text) return;
    const div = document.createElement('div');
    div.className = 'callout';
    div.style.left = x + 'px';
    div.style.top = y + 'px';
    div.style.setProperty('--accent', color || '#38d9c0');
    div.textContent = text;
    labels.appendChild(div);
  }

  function render(state) {
    const mode = state?.mode || 'teach';
    const status = state?.status || 'watching';
    currentPaused = status === 'paused';
    dot.className = 'dot ' + (status === 'acting' ? 'acting' : status === 'paused' ? 'paused' : status === 'review' ? 'review' : '');
    const statusLabel = status === 'paused' ? 'Live Desktop · Paused'
      : status === 'acting' ? 'Live Desktop · Acting'
      : status === 'review' ? 'Live Desktop · Review needed'
      : mode === 'teach' ? 'Live Desktop · Guide' : 'Live Desktop · Watching';
    statusEl.textContent = statusLabel;
    detailEl.textContent = state?.detail || '';
    detailEl.style.display = state?.detail ? 'inline' : 'none';
    hintEl.textContent = state?.shortcutHint || 'Double-Esc to stop';
    toggleBtn.textContent = currentPaused ? 'Resume' : 'Pause';

    layer.replaceChildren();
    labels.replaceChildren();

    const defs = el('defs');
    const shapes = Array.isArray(state?.shapes) ? state.shapes : [];
    shapes.forEach((s, idx) => {
      if (s.type === 'arrow') {
        const mid = 'arrow-' + idx;
        const marker = el('marker', {
          id: mid, viewBox: '0 0 10 10', refX: '8', refY: '5',
          markerWidth: '6', markerHeight: '6', orient: 'auto-start-reverse',
        });
        marker.appendChild(el('path', { d: 'M 0 1 L 10 5 L 0 9 z', fill: s.color || '#38d9c0' }));
        defs.appendChild(marker);
      }
    });
    layer.appendChild(defs);

    shapes.forEach((s, idx) => {
      const color = s.color || '#38d9c0';
      const sw = s.strokeWidth || 3;
      if (s.type === 'circle') {
        layer.appendChild(el('circle', {
          cx: s.x, cy: s.y, r: s.r, fill: 'none', stroke: color, 'stroke-width': sw,
        }));
        addCallout(s.x, Math.max(48, s.y - s.r), s.label, color);
      } else if (s.type === 'halo') {
        layer.appendChild(el('circle', {
          cx: s.x, cy: s.y, r: s.r, fill: 'none', stroke: color,
          'stroke-width': sw, class: 'halo-ring',
        }));
        layer.appendChild(el('circle', { cx: s.x, cy: s.y, r: 4, fill: color }));
        addCallout(s.x, Math.max(48, s.y - s.r), s.label, color);
      } else if (s.type === 'box') {
        layer.appendChild(el('rect', {
          x: s.x, y: s.y, width: s.width, height: s.height, rx: 6,
          fill: 'none', stroke: color, 'stroke-width': sw,
        }));
        addCallout(s.x + s.width / 2, Math.max(48, s.y), s.label, color);
      } else if (s.type === 'arrow') {
        layer.appendChild(el('line', {
          x1: s.fromX, y1: s.fromY, x2: s.toX, y2: s.toY,
          stroke: color, 'stroke-width': sw, 'stroke-linecap': 'round',
          'marker-end': 'url(#arrow-' + idx + ')',
        }));
        addCallout(s.fromX, Math.max(48, s.fromY), s.label, color);
      } else if (s.type === 'label') {
        addCallout(s.x, Math.max(48, s.y), s.label, color);
      }
    });
  }

  window.liveOverlay?.onUpdate?.(render);
})();
</script>
</body>
</html>`;
}

/**
 * Transparent click-through Electron annotation overlay for Live Desktop.
 * Supports dependency injection of BrowserWindow, screen, and ipcMain for tests.
 */
export class LiveDesktopOverlay {
  constructor({ BrowserWindow, screen, ipcMain, onControl, excludeFromCapture = true } = {}) {
    this.BrowserWindow = BrowserWindow || null;
    this.screen = screen || null;
    this.ipcMain = ipcMain || null;
    this.onControl = onControl || (() => {});
    this.excludeFromCapture = excludeFromCapture;
    this.window = null;
    this.bounds = { x: 0, y: 0, width: 1920, height: 1080 };
    this.state = { mode: 'teach', status: 'watching', detail: '', shortcutHint: 'Double-Esc to stop', shapes: [] };
    this.timers = new Set();
    this.ipcBound = false;
    this.handleInteractive = (event, interactive) => {
      if (!this.window || this.window.isDestroyed?.() || event?.sender !== this.window.webContents) return;
      if (interactive) this.window.setIgnoreMouseEvents?.(false);
      else this.window.setIgnoreMouseEvents?.(true, { forward: true });
    };
    this.handleControl = (event, action) => {
      if (!this.window || this.window.isDestroyed?.() || event?.sender !== this.window.webContents) return;
      this.onControl(action);
    };
  }

  resolveBounds(displayIndex) {
    if (!this.screen) return this.bounds;
    const displays = typeof this.screen.getAllDisplays === 'function' ? this.screen.getAllDisplays() : [];
    const picked = Number.isInteger(displayIndex) && displays[displayIndex]
      ? displays[displayIndex]
      : (typeof this.screen.getPrimaryDisplay === 'function' ? this.screen.getPrimaryDisplay() : displays[0]);
    if (picked?.bounds) {
      this.bounds = { ...picked.bounds };
    }
    return this.bounds;
  }

  bindIpc() {
    if (this.ipcBound || !this.ipcMain) return;
    this.ipcMain.on('live-desktop-overlay:interactive', this.handleInteractive);
    this.ipcMain.on('live-desktop-overlay:control', this.handleControl);
    this.ipcBound = true;
  }

  unbindIpc() {
    if (!this.ipcBound || !this.ipcMain) return;
    this.ipcMain.removeListener?.('live-desktop-overlay:interactive', this.handleInteractive);
    this.ipcMain.removeListener?.('live-desktop-overlay:control', this.handleControl);
    this.ipcBound = false;
  }

  clearShapeTimers() {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }

  async open({ displayIndex, mode = 'teach', status = 'watching', detail = '', shortcutHint = 'Double-Esc to stop' } = {}) {
    this.resolveBounds(displayIndex);
    this.state = { ...this.state, mode, status, detail, shortcutHint };
    if (!this.BrowserWindow) return { open: false, bounds: this.bounds, headless: true };
    this.bindIpc();

    if (!this.window || this.window.isDestroyed?.()) {
      const win = new this.BrowserWindow({
        x: this.bounds.x,
        y: this.bounds.y,
        width: this.bounds.width,
        height: this.bounds.height,
        frame: false,
        transparent: true,
        backgroundColor: '#00000000',
        hasShadow: false,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        closable: true,
        focusable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        show: false,
        webPreferences: {
          preload: preloadPath,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      this.window = win;
      win.setAlwaysOnTop?.(true, 'screen-saver');
      win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
      win.setIgnoreMouseEvents?.(true, { forward: true });
      if (this.excludeFromCapture) win.setContentProtection?.(true);
      win.on?.('closed', () => {
        if (this.window === win) this.window = null;
      });
      const url = 'data:text/html;charset=utf-8,' + encodeURIComponent(buildOverlayHtml());
      await win.loadURL(url);
      win.showInactive?.();
    } else {
      this.window.setBounds?.(this.bounds);
      this.window.showInactive?.();
    }
    this.pushState();
    return { open: true, bounds: this.bounds, headless: false };
  }

  setStatus({ status, mode, detail, shortcutHint } = {}) {
    this.state = {
      ...this.state,
      ...(status !== undefined ? { status } : {}),
      ...(mode !== undefined ? { mode } : {}),
      ...(detail !== undefined ? { detail } : {}),
      ...(shortcutHint !== undefined ? { shortcutHint } : {}),
    };
    this.pushState();
    return this.state;
  }

  setShapes(shapes, { replace = true } = {}) {
    const normalized = normalizeOverlayShapes(shapes, this.bounds);
    if (replace) this.clearShapeTimers();
    const next = replace ? normalized : [...this.state.shapes, ...normalized].slice(-MAX_SHAPES);
    this.state = { ...this.state, shapes: next };
    for (const shape of normalized) {
      if (shape.ttlMs > 0) {
        const timer = setTimeout(() => {
          this.timers.delete(timer);
          this.state = { ...this.state, shapes: this.state.shapes.filter(item => item !== shape) };
          this.pushState();
        }, shape.ttlMs);
        timer.unref?.();
        this.timers.add(timer);
      }
    }
    this.pushState();
    return normalized;
  }

  clearShapes() {
    this.clearShapeTimers();
    this.state = { ...this.state, shapes: [] };
    this.pushState();
  }

  pushState() {
    if (this.window && !this.window.isDestroyed?.()) {
      this.window.webContents?.send?.('live-desktop-overlay:state', this.state);
    }
  }

  close() {
    this.clearShapeTimers();
    this.state = { ...this.state, shapes: [], status: 'stopped', detail: '' };
    if (this.window && !this.window.isDestroyed?.()) {
      try { this.window.close(); } catch { /* ignore */ }
    }
    this.window = null;
    this.unbindIpc();
  }
}
