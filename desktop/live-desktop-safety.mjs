import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const escapeScriptPath = fileURLToPath(new URL('./live-desktop-escape.ps1', import.meta.url))
  .replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');

/**
 * Detects a deliberate double-Escape within `windowMs` while ignoring
 * key-repeat bounce shorter than `minGapMs`.
 */
export class DoubleEscapeDetector {
  constructor({ windowMs = 450, minGapMs = 20 } = {}) {
    this.windowMs = windowMs;
    this.minGapMs = minGapMs;
    this.lastPressAt = null;
  }

  recordPress(nowMs = Date.now()) {
    const t = Number(nowMs);
    if (!Number.isFinite(t)) return { triggered: false, elapsedMs: null };
    if (this.lastPressAt !== null) {
      const elapsedMs = t - this.lastPressAt;
      if (elapsedMs >= this.minGapMs && elapsedMs <= this.windowMs) {
        this.lastPressAt = null;
        return { triggered: true, elapsedMs };
      }
      if (elapsedMs < this.minGapMs) {
        return { triggered: false, elapsedMs };
      }
    }
    this.lastPressAt = t;
    return { triggered: false, elapsedMs: null };
  }

  reset() {
    this.lastPressAt = null;
  }
}

/**
 * Detects when the human physically moves the mouse so the agent immediately
 * yields control, while ignoring cursor motion caused by the agent's own
 * declared clicks within a short grace window.
 */
export class MouseTakeoverGuard {
  constructor({ thresholdPx = 28, agentGraceMs = 400, agentTargetRadiusPx = 36 } = {}) {
    this.thresholdPx = thresholdPx;
    this.agentGraceMs = agentGraceMs;
    this.agentTargetRadiusPx = agentTargetRadiusPx;
    this.lastPoint = null;
    this.agentUntilMs = 0;
    this.agentTarget = null;
  }

  seed(point) {
    if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) {
      this.lastPoint = { x: point.x, y: point.y };
    }
  }

  beginAgentAction(target = null, nowMs = Date.now()) {
    const t = Number(nowMs);
    this.agentUntilMs = t + this.agentGraceMs;
    this.agentTarget = target && Number.isFinite(target.x) && Number.isFinite(target.y)
      ? { x: target.x, y: target.y }
      : null;
  }

  endAgentAction(point = null, nowMs = Date.now()) {
    if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) {
      this.lastPoint = { x: point.x, y: point.y };
    }
    this.agentUntilMs = Number(nowMs) + Math.min(120, this.agentGraceMs);
  }

  observePoint(point, nowMs = Date.now()) {
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      return { takeover: false, distancePx: 0 };
    }
    if (!this.lastPoint) {
      this.lastPoint = { x: point.x, y: point.y };
      return { takeover: false, distancePx: 0 };
    }
    const dx = point.x - this.lastPoint.x;
    const dy = point.y - this.lastPoint.y;
    const distancePx = Math.hypot(dx, dy);
    const prev = this.lastPoint;
    this.lastPoint = { x: point.x, y: point.y };

    if (distancePx < this.thresholdPx) {
      return { takeover: false, distancePx: Math.round(distancePx) };
    }

    const t = Number(nowMs);
    if (t <= this.agentUntilMs) {
      // If we know where the agent intended to move, still allow takeover if
      // the user yanked the cursor noticeably away from both previous and target.
      if (!this.agentTarget) {
        return { takeover: false, distancePx: Math.round(distancePx), suppressedByAgent: true };
      }
      const distToTarget = Math.hypot(point.x - this.agentTarget.x, point.y - this.agentTarget.y);
      const prevDistToTarget = Math.hypot(prev.x - this.agentTarget.x, prev.y - this.agentTarget.y);
      if (distToTarget <= this.agentTargetRadiusPx || distToTarget < prevDistToTarget) {
        return { takeover: false, distancePx: Math.round(distancePx), suppressedByAgent: true };
      }
    }

    return {
      takeover: true,
      distancePx: Math.round(distancePx),
      point: { x: point.x, y: point.y },
    };
  }

  reset() {
    this.lastPoint = null;
    this.agentUntilMs = 0;
    this.agentTarget = null;
  }
}

/**
 * Fast fingerprint for change-triggered screen observation.
 */
export function computeFrameFingerprint(input) {
  if (!input) return '';
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return createHash('sha256').update(buf).digest('hex').slice(0, 24);
}

const RISKY_HOTKEY_PATTERNS = [
  /^(?:shift\+delete|ctrl\+shift\+delete|control\+shift\+delete)$/i,
  /^alt\+f4$/i,
  /^(?:ctrl|control)\+(?:w|q)$/i,
  /^(?:win|meta|super)\+/i,
];

const RISKY_LABEL_PATTERN = /\b(send|delete|remove permanently|empty trash|erase|format|wipe|purchase|buy now|place order|checkout|pay now|transfer|wire funds|confirm payment|publish|submit|post reply|sign out|deactivate|revoke|uninstall|destroy)\b/i;

/**
 * Flags actions that remain behind an explicit per-step confirmation gate even
 * inside an approved Live Desktop session.
 */
export function isRiskyLiveAction(step) {
  if (!step || typeof step !== 'object') return { risky: false, reason: '' };
  if (step.confirm === true) return { risky: true, reason: 'Step explicitly requested user confirmation.' };

  const label = String(step.label || step.targetLabel || step.description || '').trim();
  if (label && RISKY_LABEL_PATTERN.test(label)) {
    return { risky: true, reason: `Action target "${label.slice(0, 80)}" matches a destructive or external-commit action.` };
  }

  if (step.action === 'hotkey') {
    const combo = Array.isArray(step.keys) ? step.keys.join('+') : String(step.key || '');
    if (RISKY_HOTKEY_PATTERNS.some(re => re.test(combo.trim()))) {
      return { risky: true, reason: `Shortcut "${combo.trim()}" can close windows or delete data.` };
    }
  }

  if (step.action === 'type_text') {
    const text = String(step.text || '');
    if (/\b(?:rm\s+-rf|del\s+\/[sfq]|format\s+[a-z]:|remove-item\s+.*-recurse|drop\s+table)\b/i.test(text)) {
      return { risky: true, reason: 'Typed text looks like a destructive shell or database command.' };
    }
  }

  return { risky: false, reason: '' };
}

/**
 * Arms OS-level Live Desktop safety sensors while a session is active:
 * - Cursor polling via Electron `screen.getCursorScreenPoint()` for physical-mouse takeover
 * - Session-scoped Electron emergency-stop shortcut (`Alt+Shift+Escape` / `Control+Shift+Backspace`)
 * - Non-swallowing Windows Escape key-down watcher for Double-Escape kill switch
 */
export function createWindowsSafetySensors({
  screen,
  globalShortcut,
  onTakeover,
  onKill,
  mouseGuard = new MouseTakeoverGuard(),
  escapeDetector = new DoubleEscapeDetector(),
  pollMs = 50,
  platform = process.platform,
  spawnImpl = spawn,
  now = Date.now,
} = {}) {
  let active = false;
  let pollTimer = null;
  let escapeChild = null;
  let registeredShortcut = null;
  let escapeBuffer = '';

  const start = () => {
    if (active) return { shortcut: registeredShortcut, escapeWatcher: Boolean(escapeChild) };
    active = true;
    mouseGuard.reset();
    escapeDetector.reset();

    if (screen && typeof screen.getCursorScreenPoint === 'function') {
      try { mouseGuard.seed(screen.getCursorScreenPoint()); } catch { /* ignore */ }
      pollTimer = setInterval(() => {
        if (!active) return;
        try {
          const point = screen.getCursorScreenPoint();
          const result = mouseGuard.observePoint(point, now());
          if (result.takeover) {
            onTakeover?.({ reason: 'user-mouse-takeover', ...result });
          }
        } catch {
          /* ignore transient display reads */
        }
      }, pollMs);
      pollTimer.unref?.();
    }

    if (globalShortcut && typeof globalShortcut.register === 'function') {
      for (const accel of ['Alt+Shift+Escape', 'Control+Shift+Backspace']) {
        try {
          if (globalShortcut.register(accel, () => {
            if (!active) return;
            onKill?.({ reason: 'emergency-shortcut', shortcut: accel });
          })) {
            registeredShortcut = accel;
            break;
          }
        } catch { /* try fallback shortcut */ }
      }
    }

    if (platform === 'win32' && typeof spawnImpl === 'function') {
      try {
        escapeChild = spawnImpl('powershell.exe', [
          '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
          '-File', escapeScriptPath, '-PollMs', '25',
        ], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
        escapeChild.stdout?.setEncoding('utf8');
        escapeChild.stdout?.on('data', chunk => {
          if (!active) return;
          escapeBuffer += chunk;
          let idx;
          while ((idx = escapeBuffer.indexOf('\n')) !== -1) {
            const line = escapeBuffer.slice(0, idx).trim();
            escapeBuffer = escapeBuffer.slice(idx + 1);
            if (!line) continue;
            try {
              const msg = JSON.parse(line);
              if (msg?.event === 'escape') {
                const check = escapeDetector.recordPress(msg.at ?? now());
                if (check.triggered) {
                  onKill?.({ reason: 'double-escape', elapsedMs: check.elapsedMs });
                }
              }
            } catch { /* ignore malformed lines */ }
          }
          if (escapeBuffer.length > 8192) escapeBuffer = '';
        });
        escapeChild.on('error', () => { escapeChild = null; });
        escapeChild.on('exit', () => { escapeChild = null; });
      } catch {
        escapeChild = null;
      }
    }

    return { shortcut: registeredShortcut, escapeWatcher: Boolean(escapeChild) };
  };

  const stop = () => {
    active = false;
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    if (registeredShortcut && globalShortcut && typeof globalShortcut.unregister === 'function') {
      try { globalShortcut.unregister(registeredShortcut); } catch { /* ignore */ }
      registeredShortcut = null;
    }
    if (escapeChild) {
      try { escapeChild.kill(); } catch { /* ignore */ }
      escapeChild = null;
    }
    escapeBuffer = '';
    mouseGuard.reset();
    escapeDetector.reset();
  };

  return {
    start,
    stop,
    mouseGuard,
    escapeDetector,
    get active() { return active; },
    get shortcut() { return registeredShortcut; },
  };
}
