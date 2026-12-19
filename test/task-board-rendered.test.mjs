import test from 'node:test';
import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import { build } from 'vite';
import { mkdtemp, writeFile, rm, copyFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
// Valid 2x2 warm teal/amber PNG so thumbnail + lightbox render visibly.
const SAMPLE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAADklEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

test('rendered Task Board, sticky strip, inline follow-ups and lossless chat-switch CoT', { timeout: 90000 }, async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'task-board-ui-'));
  let app;
  try {
    const renderer = path.join(temp, 'renderer');
    const previewFile = path.join(temp, 'preview-shot.png');
    await writeFile(previewFile, SAMPLE_PNG);
    await build({ root, logLevel: 'error', build: { outDir: renderer, emptyOutDir: false } });

    const preload = path.join(temp, 'preload.cjs');
    await writeFile(
      preload,
      `const{contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('studio',{invoke:(m,p)=>ipcRenderer.invoke('qa',m,p),onEvent:cb=>{const fn=(_,e)=>cb(e);ipcRenderer.on('studio:event',fn);return()=>ipcRenderer.removeListener('studio:event',fn)}});`,
    );

    const launcher = path.join(temp, 'launcher.cjs');
    await writeFile(
      launcher,
      `const{app,BrowserWindow,ipcMain,session,nativeImage}=require('electron');
app.setPath('userData',${JSON.stringify(path.join(temp, 'browser'))});
(async()=>{
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:/^https?:/.test(d.url)}));
  const { readPreviewImage } = await import(${JSON.stringify(pathToFileURL(path.join(root, 'desktop/task-brief.mjs')).href)});
  const { conversationSummary } = await import(${JSON.stringify(pathToFileURL(path.join(root, 'desktop/library-view.mjs')).href)});
  let win;
  let seq = 10;
  let delayGet = false;
  let releaseDelayedGet = null;
  const previewPath = ${JSON.stringify(previewFile)};
  const chatA = {
    id: 'chat-a',
    title: 'Long Build Project',
    provider: 'codex',
    updatedAt: '2026-12-13T18:40:00Z',
    messages: [
      { id: 'u1', role: 'user', content: 'Build and iterate on the scene.', createdAt: '2026-12-13T18:00:00Z' },
      {
        id: 'a1',
        role: 'assistant',
        provider: 'codex',
        content: '',
        startedAt: '2026-12-13T18:00:01Z',
        activity: [
          { id: 'th-1', kind: 'thinking', text: '**Evaluating lighting pass**\\n\\nChecking reflection sharpness across marble floors.', status: 'done', startedAt: '2026-12-13T18:00:02Z', endedAt: '2026-12-13T18:00:08Z' },
          { id: 'n-1', kind: 'note', text: 'First preview ready: ' + previewPath, status: 'done', startedAt: '2026-12-13T18:01:00Z', endedAt: '2026-12-13T18:01:00Z' },
          ...Array.from({ length: 14 }, (_, idx) => ({
            id: 'n-pad-' + idx,
            kind: 'note',
            text: 'Checkpoint pass ' + (idx + 1) + ': verified geometry alignment, shadow cascades, foliage roughness, reflection captures, and shader compilation across the main courtyard and portico corridors.',
            status: 'done',
            startedAt: '2026-12-13T18:01:' + String(10 + idx).padStart(2, '0') + 'Z',
            endedAt: '2026-12-13T18:01:' + String(10 + idx).padStart(2, '0') + 'Z',
          })),
          { id: 'followup:f1', kind: 'followup', followupId: 'f1', status: 'running', startedAt: '2026-12-13T18:02:00Z' },
          { id: 'n-2', kind: 'note', text: 'Refining lighting contrast after your follow-up.', status: 'done', startedAt: '2026-12-13T18:03:00Z', endedAt: '2026-12-13T18:03:00Z' },
          { id: 'brief:h1', kind: 'brief', highlightId: 'h1', title: 'Updated opening shot', status: 'done', startedAt: '2026-12-13T18:04:00Z', endedAt: '2026-12-13T18:04:00Z' },
        ],
        followups: [
          { id: 'f1', text: 'Soften the rim lighting slightly.', provider: 'codex', model: 'gpt-6.3-astra', status: 'answered', taskStatus: 'working', answer: 'Noted, adjusting rim intensity.', createdAt: '2026-12-13T18:02:00Z' },
          { id: 'f2', text: 'Keep the gold trim subtle.', provider: 'codex', model: 'gpt-6.3-astra', status: 'answered', taskStatus: 'pending', answer: 'Queued for the active pass.', createdAt: '2026-12-13T18:03:30Z' },
        ],
        taskBrief: {
          phase: 'Refining opening shot lighting',
          summary: 'Adjusting rim light intensity and verifying reflections.',
          updatedAt: '2026-12-13T18:04:00Z',
          steps: [
            { id: 's1', label: 'Import geometry and materials', status: 'done' },
            { id: 's2', label: 'Lighting and camera pass', status: 'active', detail: 'Tuning rim contrast' },
            { id: 's3', label: 'Package playable build', status: 'pending' },
          ],
          highlights: [
            { id: 'h1', kind: 'preview', title: 'Updated opening shot', detail: 'Compare cheek shadow and satin sheen.', path: previewPath, attention: true, createdAt: '2026-12-13T18:04:00Z', updatedAt: '2026-12-13T18:04:00Z' },
          ],
        },
      },
    ],
  };
  const chatB = {
    id: 'chat-b',
    title: 'Second Chat',
    provider: 'codex',
    updatedAt: '2026-12-13T18:41:00Z',
    messages: [
      { id: 'u2', role: 'user', content: 'Quick check.' },
      { id: 'a2', role: 'assistant', provider: 'codex', content: 'All clear here.' },
    ],
  };
  globalThis.emitEvent = event => {
    const stamped = event?.type?.startsWith('chat.') ? { ...event, _seq: ++seq } : event;
    win?.webContents.send('studio:event', stamped);
    return stamped._seq;
  };
  globalThis.armDelayedGet = () => { delayGet = true; };
  globalThis.releaseGet = () => { if (releaseDelayedGet) { const fn = releaseDelayedGet; releaseDelayedGet = null; fn(); } };
  let savedSettings = {
    workspace: ${JSON.stringify(temp)},
    provider: 'codex',
    permissionMode: 'full',
    appearance: { theme: 'skynet', chatLayout: 'margin-script', motion: 'reduced', companionEnabled: false, hudShowUpdates: false, hudShowCot: false },
    sounds: { enabled: false },
  };
  ipcMain.handle('qa', async (_e, method, payload = {}) => {
    if (method === 'security.status') {
      return { ready: true, mode: 'standard', protected: false, supported: true, needsRecovery: false };
    }
    if (method === 'bootstrap') {
      return {
        version: '0.8.0',
        libraryCompact: true,
        settings: structuredClone(savedSettings),
        providers: [{ id: 'codex', name: 'ChatGPT / Codex', mode: 'subscription' }],
        connections: [{ id: 'codex', connected: true, available: true }],
        providerModels: { codex: [{ id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', isDefault: true }] },
        permissionModes: [{ id: 'full', label: 'Full access', short: 'Full access' }],
        conversations: [conversationSummary(chatA), conversationSummary(chatB)],
        activeRuns: [{ conversationId: 'chat-a', startedAt: '2026-12-13T18:00:01Z' }],
        queues: {},
        approvals: [],
        tools: [],
        usage: {},
        memories: [],
        memoryReview: { unreviewedCount: 0 },
        archive: { documents: 0 },
        runtime: { capabilities: { localFiles: true, nativeBrowser: false, desktopControl: false } },
        security: { ready: true, protected: false, supported: true, needsRecovery: false },
        workbench: { projects: [], prompts: [], schedules: [], workflowRuns: [] },
      };
    }
    if (method === 'conversations.get') {
      const chat = payload.id === 'chat-a' ? chatA : chatB;
      const snapSeq = seq;
      if (payload.id === 'chat-a' && delayGet) {
        delayGet = false;
        await new Promise(resolve => { releaseDelayedGet = resolve; });
      }
      return { ...structuredClone(chat), _seq: snapSeq };
    }
    if (method === 'chat.previewImage') {
      return readPreviewImage(payload.path, { workspace: ${JSON.stringify(temp)}, excludePrivate: async () => {}, nativeImage, full: payload.full === true, maxDimension: payload.maxDimension || 480 });
    }
    if (method === 'features.view') return { packages: [], previews: [], warning: '' };
    if (method === 'update.status') return { supported: false };
    if (['themes.live', 'themes.list', 'memory.list', 'memory.search'].includes(method)) return [];
    if (method === 'scratchpad.status') return { notes: [], total: 0 };
    if (method === 'settings.save') {
      if (payload?.appearance) savedSettings = { ...savedSettings, appearance: { ...savedSettings.appearance, ...payload.appearance } };
      return structuredClone(savedSettings);
    }
    if (method === 'window.state') return { maximized: false, frameless: false, borderless: true };
    return {};
  });
  win = new BrowserWindow({ show: false, width: 1440, height: 960, webPreferences: { preload: ${JSON.stringify(preload)}, contextIsolation: true } });
  await win.loadFile(${JSON.stringify(path.join(renderer, 'index.html'))});
})();`,
    );

    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    for (const key of Object.keys(env)) {
      if (/token|secret|password|api_?key|credential|authorization/i.test(key)) delete env[key];
    }

    app = await electron.launch({ args: [launcher], cwd: root, env });
    const page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));

    await page.getByRole('button', { name: 'Exomina home', exact: true }).waitFor();
    await page.getByRole('combobox', { name: 'Interface view', exact: true }).first().selectOption('advanced');

    // Open Chat A (running task).
    await page.locator('.chat-open').filter({ hasText: 'Long Build Project' }).click();
    await page.locator('.task-brief-strip').waitFor();
    await page.locator('.task-brief-strip').getByText('Refining opening shot lighting').waitFor();
    await page.locator('.task-brief-strip').getByText('1/3 steps').waitFor();
    await page.locator('.task-brief-strip').getByText('2 active follow-ups').waitFor();

    // Verify BOTH follow-ups (including unanchored f2) render inline inside .activity-updates, with ZERO stranded in .live-followups!
    assert.equal(await page.locator('.activity-updates .live-followup').count(), 2, 'both follow-ups appear inline inside timeline');
    assert.equal(await page.locator('.live-followups .live-followup').count(), 0, 'zero follow-ups stranded at the bottom');

    // Verify CoT is visible.
    await page.locator('.cot-panel').getByText('Evaluating lighting pass').waitFor();

    // Open the side Task Board and verify Overview, preview thumbnail, Updates, and Reasoning tabs.
    await page.locator('.tb-strip-toggle').click();
    await page.locator('.task-board').waitFor();
    await page.locator('.task-board').getByText('Updated opening shot').waitFor();
    await page.locator('.task-board .tb-thumb-trigger img').waitFor();
    await page.locator('.task-board').getByText('Import geometry and materials').waitFor();
    await page.locator('.task-board').getByText('Soften the rim lighting slightly.').waitFor();

    // Capture screenshot for visual verification if requested.
    const shotOut = process.env.EXOMINA_TASK_BOARD_SHOT;
    if (shotOut) await page.screenshot({ path: shotOut });

    // Click thumbnail -> lightbox opens -> close lightbox.
    await page.locator('.task-board .tb-thumb-trigger').click();
    await page.locator('dialog.tb-lightbox img').waitFor();
    await page.locator('dialog.tb-lightbox').getByRole('button', { name: 'Close preview' }).click();
    await page.locator('dialog.tb-lightbox').waitFor({ state: 'detached' });

    // Click "Reply on this" -> composer gets quoted reference.
    await page.locator('.task-board').getByRole('button', { name: 'Reply on this' }).first().click();
    const draftVal = await page.locator('textarea[aria-label="Message"]').inputValue();
    assert.match(draftVal, /Updated opening shot/);

    // Switch tabs in the Task Board: Updates and Reasoning.
    await page.locator('.tb-tabs').getByRole('tab', { name: /Updates/ }).click();
    await page.locator('.task-board').getByText('Refining lighting contrast after your follow-up.').waitFor();

    // Verify "Jump in chat" actually scrolls UP from the pinned bottom to n-1 and does not snap back!
    const beforeJump = await page.evaluate(() => {
      const scroller = document.querySelector('.chat-scroll');
      return { scrollTop: scroller.scrollTop, scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight };
    });
    assert.ok(beforeJump.scrollHeight > beforeJump.clientHeight + 200, 'chat must overflow so Jump scrolling is genuinely tested');
    assert.ok(beforeJump.scrollTop > 100, 'chat starts pinned near bottom before Jump');

    await page.locator('.tb-update-card').first().getByRole('button', { name: 'Jump in chat' }).click();
    await page.waitForTimeout(320);
    const afterJump = await page.evaluate(() => {
      const scroller = document.querySelector('.chat-scroll');
      const node = scroller.querySelector('[data-step-id="n-1"]');
      const sRect = scroller.getBoundingClientRect();
      const nRect = node?.getBoundingClientRect();
      return {
        scrollTop: scroller.scrollTop,
        found: !!node,
        landed: node?.hasAttribute('data-board-landed') || false,
        inView: Boolean(nRect && nRect.bottom > sRect.top && nRect.top < sRect.bottom),
      };
    });
    assert.equal(afterJump.found, true, 'n-1 node found in chat');
    assert.ok(afterJump.scrollTop < beforeJump.scrollTop - 80, `Jump in chat must move scrollTop up (was ${beforeJump.scrollTop}, now ${afterJump.scrollTop})`);
    assert.equal(afterJump.inView, true, 'n-1 must be visible inside .chat-scroll after Jump');
    assert.equal(afterJump.landed, true, 'n-1 must show data-board-landed highlight');

    // Verify Jump also works in Standard view (where older notes are hidden during running tasks).
    await page.getByRole('combobox', { name: 'Interface view', exact: true }).first().selectOption('standard');
    await page.waitForTimeout(60);
    await page.locator('.tb-update-card').first().getByRole('button', { name: 'Jump in chat' }).click();
    await page.waitForTimeout(200);
    const stdJump = await page.evaluate(() => {
      const scroller = document.querySelector('.chat-scroll');
      const node = scroller.querySelector('[data-step-id="n-1"]');
      const sRect = scroller.getBoundingClientRect();
      const nRect = node?.getBoundingClientRect();
      return { found: !!node, inView: Boolean(nRect && nRect.bottom > sRect.top && nRect.top < sRect.bottom) };
    });
    assert.equal(stdJump.found, true, 'Standard view Jump reveals the target note in DOM');
    assert.equal(stdJump.inView, true, 'Standard view Jump scrolls the revealed note into view');
    await page.getByRole('combobox', { name: 'Interface view', exact: true }).first().selectOption('advanced');

    // Verify Overview tab highlight "Jump" and follow-up jump.
    await page.locator('.tb-tabs').getByRole('tab', { name: /Overview/ }).click();
    await page.locator('.task-board .tb-followup-jump').first().click();
    await page.waitForTimeout(220);
    const followupInView = await page.evaluate(() => {
      const scroller = document.querySelector('.chat-scroll');
      const node = scroller.querySelector('[data-followup-step-id="f1"]');
      const sRect = scroller.getBoundingClientRect();
      const nRect = node?.getBoundingClientRect();
      return Boolean(nRect && nRect.bottom > sRect.top && nRect.top < sRect.bottom);
    });
    assert.equal(followupInView, true, 'Follow-up jump scrolls f1 into view');

    await page.locator('.tb-tabs').getByRole('tab', { name: /Reasoning/ }).click();
    await page.locator('.task-board').getByText('Evaluating lighting pass').waitFor();

    // Verify Hide HUD (non-HUD) options for showing progress updates and CoT.
    await page.locator('button[aria-label="Hide HUD"]').click();
    await page.locator('.app-frame[data-hud="hidden"]').waitFor();
    // In Skynet theme, switch Hide HUD view from Core to Chat so messages render.
    const chatBtn = page.locator('.skynet-switch button', { hasText: 'Chat' });
    if (await chatBtn.isVisible()) await chatBtn.click();
    assert.equal(await page.locator('.hud-updates').count(), 0, 'Hide HUD hides updates by default');
    assert.equal(await page.locator('.hud-cot').count(), 0, 'Hide HUD hides CoT by default');

    // Hover top edge to peek header, then enable Updates & Reasoning in Hide HUD.
    await page.mouse.move(400, 10);
    await page.locator('.hud-activity-toggles button', { hasText: 'Updates' }).click();
    await page.locator('.hud-updates').getByText('Refining lighting contrast after your follow-up.').waitFor();
    assert.equal(await page.locator('.hud-updates .live-followup').count(), 2, 'follow-ups render inline in Hide HUD updates without duplication');
    assert.equal(await page.locator('.live-followups .live-followup').count(), 0, 'no duplicate follow-ups outside hud-updates');

    await page.locator('.hud-activity-toggles button', { hasText: 'Reasoning' }).click();
    await page.locator('.hud-cot').getByText('Evaluating lighting pass').waitFor();

    // Turning Updates off leaves CoT visible and restores standalone FollowupReplies cleanly.
    await page.locator('.hud-activity-toggles button', { hasText: 'Updates' }).click();
    await page.waitForTimeout(80);
    assert.equal(await page.locator('.hud-updates').count(), 0, 'turning Updates off hides hud-updates');
    assert.equal(await page.locator('.hud-cot').count(), 1, 'CoT remains visible when only Reasoning is on');
    assert.equal(await page.locator('.live-followups .live-followup').count(), 2, 'follow-ups remain available when hud-updates is off');

    // Return to normal HUD before chat-switch CoT check.
    await page.locator('button[aria-label="Show HUD"]').click();
    await page.locator('.app-frame:not([data-hud="hidden"])').waitFor();

    // Swap away to Chat B (compacts Chat A via libraryCompact), then swap BACK to Chat A
    // WHILE conversations.get is delayed and a live thinking event arrives mid-flight!
    await page.locator('.chat-open').filter({ hasText: 'Second Chat' }).click();
    await page.getByText('All clear here.').waitFor();

    await app.evaluate(() => armDelayedGet());
    await page.locator('.chat-open').filter({ hasText: 'Long Build Project' }).click();
    // Emit a live thinking beat AFTER conversations.get started (higher _seq), while it's still in flight!
    await app.evaluate(() => {
      emitEvent({
        type: 'chat.activity',
        conversationId: 'chat-a',
        step: { id: 'th-live-2', kind: 'thinking', text: '**Post-switch live thought**\n\nStill streaming seamlessly.', status: 'running', startedAt: '2026-12-13T18:05:00Z' },
      });
      releaseGet();
    });

    // Both the original CoT beat AND the post-switch live thought MUST be visible!
    await page.locator('.cot-panel').getByText('Evaluating lighting pass').waitFor();
    await page.locator('.cot-panel').getByText('Post-switch live thought').waitFor();
    await page.locator('.activity-updates').getByText('Refining lighting contrast after your follow-up.').waitFor();
    assert.equal(await page.locator('.activity-updates .live-followup').count(), 2);

    assert.deepEqual(errors, []);
  } finally {
    if (app) await app.close();
    await rm(temp, { recursive: true, force: true });
  }
});
