import test from 'node:test';
import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import { build } from 'vite';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RunActivity } from '../desktop/activity.mjs';
import { activityVisibility } from '../desktop/activity-visibility.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

test('activityVisibility skips compacted note and status rows that have no text', () => {
  const message = {
    id: 'reply-compacted',
    role: 'assistant',
    content: 'Final summary.',
    activity: [
      { id: 'n-empty-1', kind: 'note', status: 'done' },
      { id: 'n-empty-2', kind: 'note', text: '   ', status: 'done' },
      { id: 's-empty', kind: 'status', status: 'done' },
      { id: 'n-kept', kind: 'note', text: 'Progress update still intact.', status: 'done' },
      { id: 's-kept', kind: 'status', text: 'Model changed since the last reply.', status: 'done' },
    ],
  };

  const advanced = activityVisibility(message, { standard: false, running: false });
  assert.deepEqual(advanced.updates.map(step => step.id), ['n-kept', 's-kept']);

  const standard = activityVisibility(message, { standard: true, running: false });
  assert.deepEqual(standard.updates.map(step => step.id), []);
  assert.deepEqual(standard.details.map(step => step.id), ['n-kept', 's-kept']);
});

test('compactSavedActivity clears old thinking text before dropping progress note text', () => {
  const message = { id: 'reply-long', role: 'assistant', content: '' };
  let clock = Date.UTC(2026, 11, 14, 10, 0, 0);
  const activity = new RunActivity(message, {
    conversationId: 'toll',
    emit: () => {},
    now: () => clock,
  });

  // 20 progress notes + 1250 thinking blocks => exceeds MAX_SAVED even after the 256-char pass.
  const filler = 'Repeated reasoning observation with coordinates and shader checks. '.repeat(20);
  for (let i = 0; i < 20; i++) {
    activity.delta(`Progress note #${i + 1}: verified lighting and reflections on pass ${i + 1}.`);
    activity.cut();
    clock += 1000;
  }
  for (let i = 0; i < 1250; i++) {
    activity.lateThinking(`th-${i}`, `Thought ${i}: ${filler}`, { seconds: 1 });
    clock += 1000;
  }
  activity.finish('All passes completed.');

  assert.ok(JSON.stringify(message.activity).length <= 400_000, 'saved activity must fit within MAX_SAVED');
  const notes = message.activity.filter(step => step.kind === 'note');
  assert.equal(notes.length, 20);
  assert.ok(
    notes.every(step => typeof step.text === 'string' && step.text.trim().length > 0),
    'progress notes should keep their preview text while thinking blocks absorb the limit=0 compaction pass',
  );
  const prunedThoughts = message.activity.filter(step => step.kind === 'thinking' && step.text === undefined);
  assert.ok(prunedThoughts.length > 0, 'older thinking text should be pruned first');
});

test('opening a chat with compacted textless note steps renders cleanly in Advanced and Standard views without blanking the UI', { timeout: 90000 }, async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'compacted-note-ui-'));
  let app;
  try {
    const renderer = path.join(temp, 'renderer');
    await build({ root, logLevel: 'error', build: { outDir: renderer, emptyOutDir: false } });

    const preload = path.join(temp, 'preload.cjs');
    await writeFile(
      preload,
      `const{contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('studio',{invoke:(m,p)=>ipcRenderer.invoke('qa',m,p),onEvent:cb=>{const fn=(_,e)=>cb(e);ipcRenderer.on('studio:event',fn);return()=>ipcRenderer.removeListener('studio:event',fn)}});`,
    );

    const launcher = path.join(temp, 'launcher.cjs');
    await writeFile(
      launcher,
      `const{app,BrowserWindow,ipcMain,session}=require('electron');
app.setPath('userData',${JSON.stringify(path.join(temp, 'browser'))});
(async()=>{
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:/^https?:/.test(d.url)}));
  const { conversationSummary } = await import(${JSON.stringify(pathToFileURL(path.join(root, 'desktop/library-view.mjs')).href)});
  const chatNormal = {
    id: 'chat-normal',
    title: 'Exomina Setup',
    provider: 'antigravity',
    updatedAt: '2026-12-14T18:10:00Z',
    messages: [
      { id: 'u0', role: 'user', content: 'Hello.' },
      { id: 'a0', role: 'assistant', provider: 'antigravity', content: 'Ready.' },
    ],
  };
  const chatCompacted = {
    id: 'chat-toll',
    title: 'Unreal stealth demo · The Ninth Toll',
    provider: 'codex',
    updatedAt: '2026-12-14T18:05:00Z',
    messages: [
      { id: 'u1', role: 'user', content: 'Keep refining the scene.' },
      {
        id: 'a1',
        role: 'assistant',
        provider: 'codex',
        content: 'Latest Windows build is ready for review.',
        startedAt: '2026-12-14T14:00:00Z',
        finishedAt: '2026-12-14T18:00:00Z',
        activity: [
          { id: 's-1', kind: 'status', status: 'done', text: 'Model changed since the last reply. Passing its working state to ChatGPT.' },
          { id: 'n-pruned-1', kind: 'note', status: 'done' },
          { id: 'n-pruned-2', kind: 'note', status: 'done' },
          { id: 'n-pruned-3', kind: 'note', text: null, status: 'done' },
          { id: 's-pruned', kind: 'status', status: 'done' },
          { id: 'n-kept', kind: 'note', text: 'Verified final gameplay recording at 69 FPS.', status: 'done' },
        ],
      },
    ],
  };
  const chatBroken = {
    id: 'chat-broken',
    title: 'Corrupt Chat Fixture',
    provider: 'codex',
    updatedAt: '2026-12-14T18:01:00Z',
    messages: [
      { id: 'u-bad', role: 'user', content: 'Test fault isolation.' },
      { id: 'a-bad', role: 'assistant', provider: 'codex', content: 'Broken payload.', helpers: [null] },
    ],
  };
  let savedSettings = {
    workspace: ${JSON.stringify(temp)},
    provider: 'codex',
    permissionMode: 'full',
    appearance: { theme: 'skynet', chatLayout: 'margin-script', motion: 'reduced', companionEnabled: false },
    sounds: { enabled: false },
  };
  ipcMain.handle('qa', async (_e, method, payload = {}) => {
    if (method === 'security.status') return { ready: true, mode: 'standard', supported: true, protected: false, needsRecovery: false };
    if (method === 'bootstrap') {
      return {
        version: '0.8.0',
        libraryCompact: true,
        settings: savedSettings,
        providers: [
          { id: 'codex', name: 'ChatGPT', mode: 'subscription' },
          { id: 'antigravity', name: 'Antigravity', mode: 'subscription' },
        ],
        connections: [
          { id: 'codex', connected: true, available: true },
          { id: 'antigravity', connected: true, available: true },
        ],
        providerModels: { codex: [{ id: 'auto', label: 'Auto' }], antigravity: [{ id: 'auto', label: 'Auto' }] },
        permissionModes: [{ id: 'full', label: 'Full access', short: 'Full access' }],
        conversations: [conversationSummary(chatNormal), conversationSummary(chatCompacted), conversationSummary({ ...chatBroken, messages: [] })],
        activeRuns: [],
        memories: [], memoryReview: { unreviewedCount: 0 }, archive: { documents: 0 }, approvals: [], tools: [], usage: {}, queues: {},
        workbench: { projects: [], prompts: [], schedules: [], workflowRuns: [] },
        runtime: { capabilities: { localFiles: true, nativeBrowser: false, desktopControl: false } },
        security: { ready: true, mode: 'standard', supported: true, protected: false },
      };
    }
    if (method === 'update.status') return { supported: false };
    if (method === 'window.state') return { maximized: false, frameless: false, borderless: true };
    if (method === 'conversations.get') {
      if (payload?.id === 'chat-toll') return chatCompacted;
      if (payload?.id === 'chat-broken') return chatBroken;
      return chatNormal;
    }
    if (method === 'settings.save') {
      savedSettings = { ...savedSettings, ...(payload || {}), appearance: { ...savedSettings.appearance, ...(payload?.appearance || {}) } };
      return savedSettings;
    }
    if (method === 'themes.list' || method === 'themes.live' || method === 'features.hosts' || method === 'workspace.window.list' || method === 'memory.list' || method === 'scratchpad.list') return [];
    if (method === 'features.view') return { packages: [], previews: [], warning: '' };
    if (method === 'notes.view' || method === 'scratchpad.status') return { notes: [], total: 0 };
    return {};
  });
  const win = new BrowserWindow({
    show: false, width: 1280, height: 820,
    webPreferences: { preload: ${JSON.stringify(preload)}, contextIsolation: true },
  });
  await win.loadFile(${JSON.stringify(path.join(renderer, 'index.html'))});
})();`,
    );

    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await electron.launch({ args: [launcher], cwd: root, env, timeout: 25000 });
    const page = await app.firstWindow();
    page.setDefaultTimeout(12000);
    const pageErrors = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    await page.getByRole('button', { name: 'Exomina home', exact: true }).waitFor().catch(async err => {
      const body = await page.evaluate(() => document.body.innerText.slice(0, 400)).catch(() => '');
      throw new Error(`${err.message} | pageErrors=${JSON.stringify(pageErrors)} | body=${JSON.stringify(body)}`);
    });
    await page.getByRole('combobox', { name: 'Interface view', exact: true }).first().selectOption('advanced');

    // Click the chat with compacted textless note steps (reproducing the Ninth Toll crash).
    await page.locator('.chat-open').filter({ hasText: 'The Ninth Toll' }).click();

    await page.waitForTimeout(500);
    assert.deepEqual(pageErrors, [], 'no uncaught page errors in Advanced view');
    await page.locator('.message.assistant .message-content').getByText('Latest Windows build is ready for review.').waitFor();
    await page.locator('.activity-updates').getByText('Verified final gameplay recording at 69 FPS.').waitFor();
    assert.equal(await page.locator('.activity-updates .activity-step.note').count(), 1, 'empty compacted notes must not render blank rows');

    // Switch to Standard view and expand Work details to confirm that path stays clean too.
    await page.getByRole('combobox', { name: 'Interface view', exact: true }).first().selectOption('standard');
    await page.locator('.activity-head').click();
    await page.locator('.activity-work-details').getByText('Verified final gameplay recording at 69 FPS.').waitFor();
    assert.equal(await page.locator('.activity-work-details .activity-step.note').count(), 1);
    assert.deepEqual(pageErrors, [], 'no uncaught page errors in Standard view');

    // Open a corrupt chat to confirm ChatErrorBoundary isolates the fault and keeps the sidebar usable.
    await page.locator('.chat-open').filter({ hasText: 'Corrupt Chat Fixture' }).click();
    await page.locator('.chat-error-boundary').getByText('This chat ran into a display error').waitFor();
    await page.getByRole('button', { name: 'Exomina home', exact: true }).waitFor();
    // Clicking a healthy chat resets the boundary automatically.
    await page.locator('.chat-open').filter({ hasText: 'Exomina Setup' }).click();
    await page.locator('.message.assistant .message-content').getByText('Ready.').waitFor();
  } finally {
    if (app) await app.close().catch(() => {});
    await rm(temp, { recursive: true, force: true }).catch(() => {});
  }
});
