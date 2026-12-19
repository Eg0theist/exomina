import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import {
  DoubleEscapeDetector,
  MouseTakeoverGuard,
  computeFrameFingerprint,
  createWindowsSafetySensors,
  isRiskyLiveAction,
} from '../desktop/live-desktop-safety.mjs';
import {
  LiveDesktopOverlay,
  buildOverlayHtml,
  normalizeOverlayColor,
  normalizeOverlayShapes,
} from '../desktop/live-desktop-overlay.mjs';
import { LiveDesktopController, LIVE_DESKTOP_TOOLS } from '../desktop/live-desktop.mjs';
import { ExternalMcpTools } from '../desktop/external-mcp.mjs';
import { describeTool } from '../desktop/describe.mjs';
import { featureFor } from '../desktop/features.mjs';
import { hostAction } from '../desktop/permissions.mjs';
import { packForTool } from '../desktop/tool-context-selection.mjs';
import { fitAntigravityResult } from '../desktop/antigravity-results.mjs';

function makeMockElectron() {
  const ipcMain = new EventEmitter();
  const createdWindows = [];
  const registeredShortcuts = new Map();
  let cursorPoint = { x: 400, y: 400 };

  class MockBrowserWindow extends EventEmitter {
    constructor(opts) {
      super();
      this.opts = opts;
      this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height };
      this.ignoreMouse = null;
      this.alwaysOnTop = null;
      this.contentProtected = false;
      this.shown = false;
      this.destroyed = false;
      this.loadedUrl = null;
      this.sent = [];
      this.webContents = {
        send: (channel, payload) => { this.sent.push({ channel, payload: structuredClone(payload) }); },
      };
      createdWindows.push(this);
    }
    setAlwaysOnTop(flag, level) { this.alwaysOnTop = { flag, level }; }
    setVisibleOnAllWorkspaces() {}
    setIgnoreMouseEvents(ignore, options) { this.ignoreMouse = { ignore, options }; }
    setContentProtection(flag) { this.contentProtected = flag; }
    setBounds(b) { this.bounds = { ...b }; }
    async loadURL(url) { this.loadedUrl = url; }
    showInactive() { this.shown = true; }
    isDestroyed() { return this.destroyed; }
    close() { this.destroyed = true; this.emit('closed'); }
  }

  const screen = {
    getPrimaryDisplay: () => ({ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }),
    getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }],
    getCursorScreenPoint: () => ({ ...cursorPoint }),
  };

  const globalShortcut = {
    register: (accel, fn) => { registeredShortcuts.set(accel, fn); return true; },
    unregister: (accel) => { registeredShortcuts.delete(accel); },
  };

  return {
    BrowserWindow: MockBrowserWindow,
    ipcMain,
    screen,
    globalShortcut,
    createdWindows,
    registeredShortcuts,
    setCursor: (x, y) => { cursorPoint = { x, y }; },
  };
}

function makeMockCua({ connected = true, handler = null } = {}) {
  const calls = [];
  let isConn = connected;
  return {
    calls,
    setConnected: v => { isConn = v; },
    isConnected: id => id === 'cua' && isConn,
    async callApprovedSession(serverId, toolName, args, opts) {
      calls.push({ serverId, toolName, args: structuredClone(args), aborted: Boolean(opts?.signal?.aborted) });
      if (handler) return handler(toolName, args, opts);
      return { content: [{ type: 'text', text: JSON.stringify({ ok: true, toolName }) }] };
    },
  };
}

test('DoubleEscapeDetector triggers only on deliberate double press within window', () => {
  const det = new DoubleEscapeDetector({ windowMs: 450, minGapMs: 25 });
  assert.equal(det.recordPress(1000).triggered, false);
  // Bounce faster than minGapMs is ignored
  assert.equal(det.recordPress(1010).triggered, false);
  // Second deliberate press within 450ms triggers
  const hit = det.recordPress(1250);
  assert.equal(hit.triggered, true);
  assert.equal(hit.elapsedMs, 250);
  // Reset after trigger so a third press alone does not re-trigger
  assert.equal(det.recordPress(1400).triggered, false);
  // Expired window does not trigger
  assert.equal(det.recordPress(2000).triggered, false);
});

test('MouseTakeoverGuard detects human mouse movement and suppresses expected agent moves', () => {
  const guard = new MouseTakeoverGuard({ thresholdPx: 28, agentGraceMs: 400, agentTargetRadiusPx: 36 });
  guard.seed({ x: 100, y: 100 });
  // Small jitter below threshold
  assert.equal(guard.observePoint({ x: 110, y: 112 }, 1000).takeover, false);
  // Agent declares move to (500, 300)
  guard.beginAgentAction({ x: 500, y: 300 }, 1100);
  const agentMove = guard.observePoint({ x: 502, y: 298 }, 1200);
  assert.equal(agentMove.takeover, false);
  assert.equal(agentMove.suppressedByAgent, true);
  // Even during grace window, human yanking far AWAY from target triggers takeover
  const yankAway = guard.observePoint({ x: 100, y: 900 }, 1250);
  assert.equal(yankAway.takeover, true);
  // Normal user move outside agent window triggers takeover
  guard.endAgentAction({ x: 200, y: 200 }, 2000);
  const humanMove = guard.observePoint({ x: 260, y: 200 }, 2500);
  assert.equal(humanMove.takeover, true);
  assert.equal(humanMove.distancePx, 60);
});

test('isRiskyLiveAction flags destructive hotkeys, risky labels, and explicit confirm steps', () => {
  assert.equal(isRiskyLiveAction({ action: 'hotkey', keys: ['Alt', 'F4'] }).risky, true);
  assert.equal(isRiskyLiveAction({ action: 'hotkey', keys: ['Shift', 'Delete'] }).risky, true);
  assert.equal(isRiskyLiveAction({ action: 'click', x: 10, y: 20, label: 'Send Email' }).risky, true);
  assert.equal(isRiskyLiveAction({ action: 'click', x: 10, y: 20, label: 'Place Order' }).risky, true);
  assert.equal(isRiskyLiveAction({ action: 'type_text', text: 'rm -rf /tmp/foo' }).risky, true);
  assert.equal(isRiskyLiveAction({ action: 'click', x: 10, y: 20, confirm: true }).risky, true);
  assert.equal(isRiskyLiveAction({ action: 'click', x: 10, y: 20, label: 'Open Layers panel' }).risky, false);
  assert.equal(isRiskyLiveAction({ action: 'type_text', text: 'Hotel entrance mesh' }).risky, false);
});

test('overlay shapes normalize, clamp, validate colors, and render interactive pill safely', async () => {
  assert.equal(normalizeOverlayColor('teal'), '#38d9c0');
  assert.equal(normalizeOverlayColor('javascript:alert(1)'), '#38d9c0');
  const normalized = normalizeOverlayShapes([
    { type: 'circle', x: 2500, y: -20, r: 40, color: 'amber', label: 'Click <here>' },
    { type: 'arrow', fromX: 100, fromY: 100, toX: 300, toY: 220, color: '#38bdf8' },
    { type: 'box', x: 50, y: 60, width: 120, height: 80 },
    { type: 'label', x: 400, y: 200, label: 'Watch this menu' },
  ], { x: 0, y: 0, width: 1920, height: 1080 });
  assert.equal(normalized[0].x, 1920);
  assert.equal(normalized[0].y, 0);
  assert.equal(normalized[0].color, '#f59e0b');
  assert.throws(() => normalizeOverlayShapes([{ type: 'triangle', x: 10, y: 10 }]), /Unsupported overlay shape/);

  const html = buildOverlayHtml();
  assert.match(html, /default-src 'none'/);
  assert.match(html, /liveOverlay\?\.setInteractive/);

  const controls = [];
  const electron = makeMockElectron();
  const overlay = new LiveDesktopOverlay({
    BrowserWindow: electron.BrowserWindow,
    screen: electron.screen,
    ipcMain: electron.ipcMain,
    onControl: action => controls.push(action),
  });
  await overlay.open({ mode: 'teach', detail: 'Guide' });
  const win = electron.createdWindows[0];
  assert.equal(win.ignoreMouse.ignore, true);
  assert.equal(win.ignoreMouse.options.forward, true);
  assert.equal(win.contentProtected, true);
  assert.equal(win.shown, true);

  // Hovering the pill enables interaction; leaving restores click-through
  electron.ipcMain.emit('live-desktop-overlay:interactive', { sender: win.webContents }, true);
  assert.equal(win.ignoreMouse.ignore, false);
  electron.ipcMain.emit('live-desktop-overlay:interactive', { sender: win.webContents }, false);
  assert.equal(win.ignoreMouse.ignore, true);

  electron.ipcMain.emit('live-desktop-overlay:control', { sender: win.webContents }, 'pause');
  electron.ipcMain.emit('live-desktop-overlay:control', { sender: win.webContents }, 'stop');
  assert.deepEqual(controls, ['pause', 'stop']);
  overlay.close();
  assert.equal(win.isDestroyed(), true);
});

test('LiveDesktopController enforces desktopEnabled, explicit session approval, teach vs act, change-triggered observe, and risky step gates', async () => {
  const electron = makeMockElectron();
  const approvals = [];
  let desktopEnabled = false;
  let nextApprove = true;
  let fakeFrame = Buffer.from('frame-alpha').toString('base64');

  const external = makeMockCua({
    connected: true,
    handler: (toolName) => {
      if (toolName === 'get_desktop_state') {
        return {
          content: [
            { type: 'text', text: JSON.stringify({ activeWindow: 'Blender' }) },
            { type: 'image', data: fakeFrame, mimeType: 'image/png' },
          ],
        };
      }
      return { content: [{ type: 'text', text: JSON.stringify({ ok: true, toolName }) }] };
    },
  });

  const controller = new LiveDesktopController({
    approve: async req => { approvals.push(req); return nextApprove; },
    getSettings: async () => ({ desktopEnabled }),
    external,
    BrowserWindow: electron.BrowserWindow,
    screen: electron.screen,
    ipcMain: electron.ipcMain,
    globalShortcut: electron.globalShortcut,
    createSensors: opts => createWindowsSafetySensors({ ...opts, spawnImpl: null, pollMs: 5000 }),
    platform: 'win32',
  });

  // 1. Blocked when desktopEnabled is false
  const blocked = await controller.call('desktop_live_start', { mode: 'teach', goal: 'Show toolbar' }, 'chat-1');
  assert.equal(blocked.isError, true);
  assert.match(blocked.content[0].text, /Desktop tools are disabled/);

  // 2. Teach mode starts with requireConfirmation=true, allows annotate & change-triggered observe, blocks batch
  desktopEnabled = true;
  const started = await controller.call('desktop_live_start', { mode: 'teach', goal: 'Guide Blender UV unwrap' }, 'chat-1');
  assert.equal(started.isError, undefined);
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].requireConfirmation, true);
  assert.equal(electron.createdWindows.length, 1);

  const ann = await controller.call('desktop_live_annotate', {
    shapes: [{ type: 'circle', x: 320, y: 180, r: 35, label: 'UV Editing tab' }],
    statusDetail: 'Click UV Editing',
  }, 'chat-1');
  assert.equal(ann.isError, undefined);
  assert.equal(JSON.parse(ann.content[0].text).count, 1);

  // First observe returns image
  const obs1 = await controller.call('desktop_live_observe', { onlyIfChanged: true }, 'chat-1');
  assert.equal(obs1.content.length, 2);
  assert.equal(JSON.parse(obs1.content[0].text).changed, true);
  // Second observe with identical pixels omits image payload
  const obs2 = await controller.call('desktop_live_observe', { onlyIfChanged: true }, 'chat-1');
  assert.equal(obs2.content.length, 1);
  const obs2Meta = JSON.parse(obs2.content[0].text);
  assert.equal(obs2Meta.changed, false);
  assert.equal(obs2Meta.imageOmittedBecauseUnchanged, true);
  assert.equal(obs2Meta.frameHash, computeFrameFingerprint(fakeFrame));
  // Changed pixels return image again
  fakeFrame = Buffer.from('frame-beta').toString('base64');
  const obs3 = await controller.call('desktop_live_observe', { onlyIfChanged: true }, 'chat-1');
  assert.equal(obs3.content.length, 2);
  assert.equal(JSON.parse(obs3.content[0].text).changed, true);

  // Teach mode refuses desktop_live_batch
  const teachBatch = await controller.call('desktop_live_batch', { steps: [{ action: 'click', x: 10, y: 10 }] }, 'chat-1');
  assert.equal(teachBatch.isError, true);
  assert.match(teachBatch.content[0].text, /mode="act"/);

  // 3. Switch to Act mode, execute safe batch + confirm gate on risky step
  await controller.call('desktop_live_start', { mode: 'act', goal: 'Rename and save layer', pid: 4242 }, 'chat-1');
  assert.equal(approvals.length, 2);

  nextApprove = false; // Decline risky Alt+F4 step
  const batchRes = await controller.call('desktop_live_batch', {
    steps: [
      { action: 'click', x: 250, y: 300, label: 'Layer name' },
      { action: 'type_text', text: 'Facade_Stone' },
      { action: 'hotkey', keys: ['Alt', 'F4'] },
    ],
  }, 'chat-1');
  assert.equal(batchRes.isError, undefined);
  const batchData = JSON.parse(batchRes.content[0].text);
  assert.equal(batchData.status, 'declined');
  assert.equal(batchData.declinedStep, 3);
  assert.equal(batchData.completedSteps.length, 2);
  assert.equal(batchData.remainingSteps, 1);
  // Only click & type_text reached Cua; Alt+F4 was blocked after user declined!
  assert.deepEqual(
    external.calls.filter(c => c.toolName !== 'get_desktop_state').map(c => c.toolName),
    ['click', 'type_text'],
  );

  // 4. Physical mouse takeover pauses session immediately and blocks further batches
  controller.handleTakeover({ distancePx: 95 });
  assert.equal(controller.statusSnapshot().status, 'paused');
  const pausedBatch = await controller.call('desktop_live_batch', { steps: [{ action: 'press_key', key: 'Enter' }] }, 'chat-1');
  assert.equal(pausedBatch.isError, true);
  assert.match(pausedBatch.content[0].text, /paused/i);

  // Overlay Resume restores watching state
  controller.handleOverlayControl('resume');
  assert.equal(controller.statusSnapshot().status, 'watching');

  // 5. Double-Escape / emergency shortcut terminates session and closes overlay
  const shortcutFn = electron.registeredShortcuts.get('Alt+Shift+Escape');
  assert.equal(typeof shortcutFn, 'function');
  shortcutFn();
  assert.equal(controller.active, false);
  assert.equal(controller.statusSnapshot().stopReason, 'emergency-shortcut');
  assert.equal(electron.registeredShortcuts.size, 0);
  controller.close();
});

test('desktop_live_* tools integrate with computer pack, desktop feature, permissions, describe, and Antigravity staging', () => {
  for (const def of LIVE_DESKTOP_TOOLS) {
    assert.equal(packForTool(def.name), 'computer');
    assert.equal(featureFor(def.name)?.id, 'desktop');
    assert.equal(hostAction(def.name, {}).kind, 'desktop');
    const described = describeTool(def.name, { mode: 'teach', steps: [{ action: 'click' }] });
    assert.equal(described.kind, 'desktop');
    assert.ok(described.active.length > 0);
  }

  const staged = fitAntigravityResult('desktop_live_observe', {
    content: [
      { type: 'text', text: JSON.stringify({ changed: true, frameHash: 'abc123' }) },
      { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
    ],
  }, { visualFilePath: 'C:\\tmp\\live-frame.png' });
  const parsed = JSON.parse(staged.content[0].text);
  assert.equal(parsed.visualFilePath, 'C:\\tmp\\live-frame.png');
  assert.equal(parsed.frameHash, 'abc123');
});

test('ExternalMcpTools.callApprovedSession enforces enabled config, local-only transport, and live connection', async () => {
  const localConfig = { id: 'cua', name: 'Cua Driver', enabled: true, command: 'cua-driver.exe', args: [] };
  const httpConfig = { id: 'remote', name: 'Remote', enabled: true, transport: 'http', url: 'https://example.com/mcp' };
  let servers = [localConfig, httpConfig];
  const ext = new ExternalMcpTools({
    approve: async () => false, // must NOT prompt again in session-approved path
    getSettings: async () => ({ externalMcpServers: servers }),
    emit: () => {},
  });
  const calls = [];
  const fakeLocalClient = {
    dead: false,
    async request(method, params) {
      calls.push({ method, params });
      return { content: [{ type: 'text', text: '{"ok":true}' }] };
    },
    async close() {},
  };
  const fakeHttpClient = { dead: false, async request() { return { content: [] }; }, async close() {} };
  ext.clients.set('cua', { client: fakeLocalClient, signature: JSON.stringify(localConfig), config: localConfig });
  ext.clients.set('remote', { client: fakeHttpClient, signature: JSON.stringify(httpConfig), config: httpConfig });

  assert.equal(ext.isConnected('cua'), true);
  const ok = await ext.callApprovedSession('cua', 'click', { pid: 100, x: 10, y: 20 });
  assert.equal(ok.isError, undefined);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].params.name, 'click');

  // Remote HTTP servers are refused for session-scoped local execution
  const remoteRefused = await ext.callApprovedSession('remote', 'anything', {});
  assert.equal(remoteRefused.isError, true);
  assert.match(remoteRefused.content[0].text, /local drivers/);

  // Disabling the server immediately blocks further session calls
  servers = [{ ...localConfig, enabled: false }];
  const disabledRefused = await ext.callApprovedSession('cua', 'click', { pid: 100 });
  assert.equal(disabledRefused.isError, true);
  assert.match(disabledRefused.content[0].text, /disabled or its configuration changed/);
  await ext.close();
});

