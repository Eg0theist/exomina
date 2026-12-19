import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { RunActivity } from '../desktop/activity.mjs';
import { LiveFollowups } from '../desktop/live-followups.mjs';
import { updateTaskBrief, readPreviewImage } from '../desktop/task-brief.mjs';
import { openChatLink } from '../desktop/chat-link-open.mjs';
import { activityVisibility } from '../desktop/activity-visibility.mjs';
import { hostAction } from '../desktop/permissions.mjs';
import { CORE_TOOL_NAMES } from '../desktop/tool-context-selection.mjs';
import { createChatReadUpdates, readChatDetail } from '../src/chat-read-updates.js';
import { createChatEventBuffer } from '../src/chat-event-buffer.js';
import { conversationSummary } from '../desktop/library-view.mjs';
import { timelineFlowMessage } from '../src/question-flow.js';
import { deriveTaskBoard, extractVisualReferences } from '../src/task-board.js';

// Minimal valid 1x1 PNG (67 bytes).
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
  'base64',
);

test('long runs evict routine tool steps first and never wipe notes, follow-ups, questions, briefs or CoT', () => {
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const message = { id: 'reply', role: 'assistant', content: '' };
  const activity = new RunActivity(message, { conversationId: 'long-chat', emit() {}, now: () => clock });

  activity.thinking({ id: 'th-early', text: '**Initial portrait plan**\n\nSet cheekbones and dark red hair.', done: true });
  activity.delta('First portrait preview ready: E:/AtlasWorkshop/Preview_00.png', 'n1');
  activity.cut();
  activity.add({ id: 'followup:f1', kind: 'followup', followupId: 'f1', status: 'running', startedAt: new Date(clock).toISOString() });
  activity.add({ id: 'question:q1', kind: 'question', questionId: 'q1', status: 'done', startedAt: new Date(clock).toISOString() });
  activity.add({ id: 'brief:b1', kind: 'brief', highlightId: 'b1', title: 'GoldIris portrait', status: 'done', startedAt: new Date(clock).toISOString() });

  // Flood 520 routine finished tool calls + 20 periodic progress notes + 20 thinking blocks.
  for (let i = 0; i < 520; i++) {
    clock += 1000;
    activity.tool({ id: `tool-${i}`, name: 'workspace_shell', input: { command: `step ${i}` }, status: 'running' });
    activity.tool({ id: `tool-${i}`, status: 'done', outcomeConfirmed: true });
    if (i % 25 === 0) {
      activity.thinking({ id: `th-${i}`, text: `**Pass ${i}**\n\nChecking silhouette.`, done: true });
      activity.delta(`Progress checkpoint ${i}`, `note-${i}`);
      activity.cut();
    }
  }

  assert.ok(message.activity.some(step => step.id === 'th-early'), 'early CoT survives 520 tool calls');
  assert.ok(message.activity.some(step => step.kind === 'note' && step.text.includes('GoldIris_00.png')), 'early progress note survives');
  assert.ok(message.activity.some(step => step.id === 'followup:f1'), 'follow-up anchor survives');
  assert.ok(message.activity.some(step => step.id === 'question:q1'), 'question anchor survives');
  assert.ok(message.activity.some(step => step.id === 'brief:b1'), 'brief highlight anchor survives');
  assert.ok(message.activity.filter(step => step.kind === 'tool').length < 400, 'routine tool steps were trimmed to keep history bounded');
});

test('LiveFollowups anchors every follow-up inline immediately on send without cutting reply prose', async () => {
  const message = { id: 'reply', role: 'assistant', content: 'Ongoing answer prose.', activity: [] };
  const events = [];
  const activity = new RunActivity(message, { conversationId: 'chat', emit: e => events.push(e) });
  const run = { message, activity, cancelled: false };
  const chat = { id: 'chat', messages: [{ role: 'user', content: 'Build the scene.' }, message] };
  const agent = new LiveFollowups({
    getRun: id => id === 'chat' ? run : null,
    getChat: () => chat,
    prepare: async p => ({ selection: { provider: 'codex', model: 'gpt-6.3-astra' }, prompt: p.text, attachments: [] }),
    steer: async () => true,
    execute: async () => ({ text: 'Parallel reply.' }),
    save: async () => {},
    emit: e => events.push(e),
    stop: () => {},
  });

  const sent = await agent.send({ conversationId: 'chat', text: 'Make the dress silk satin.', provider: 'codex' });
  const anchorIndex = message.activity.findIndex(step => step.kind === 'followup' && step.followupId === sent.followup);
  assert.ok(anchorIndex >= 0, 'follow-up is anchored in message.activity immediately on send');
  assert.equal(message.content, 'Ongoing answer prose.', 'sending a follow-up does not cut reply prose');

  // Subsequent work flows below the follow-up anchor.
  activity.tool({ id: 'after-1', name: 'workspace_write', input: { path: 'dress.mat' }, status: 'running' });
  activity.tool({ id: 'after-1', status: 'done', outcomeConfirmed: true });
  const toolIndex = message.activity.findIndex(step => step.id === 'after-1');
  assert.ok(toolIndex > anchorIndex, 'subsequent work pushes underneath the anchored follow-up');

  // Later followup_update keeps the same anchor position without duplicating it.
  await agent.update('chat', { id: sent.followup, status: 'working', summary: 'Updating dress shader.' });
  assert.equal(message.activity.filter(step => step.followupId === sent.followup).length, 1);
  assert.equal(message.activity.findIndex(step => step.followupId === sent.followup), anchorIndex);
  await Promise.all([...agent.pending.values()].map(w => w.promise));
});

test('timelineFlowMessage places legacy unanchored follow-ups chronologically inside the timeline', () => {
  const message = {
    id: 'reply',
    role: 'assistant',
    content: '',
    activity: [
      { id: 'n1', kind: 'note', text: 'Before follow-up', startedAt: '2026-12-13T18:00:00Z' },
      { id: 'n2', kind: 'note', text: 'After follow-up', startedAt: '2026-12-13T18:10:00Z' },
    ],
    followups: [
      { id: 'f-old', text: 'Change the lighting', createdAt: '2026-12-13T18:05:00Z', taskStatus: 'handled' },
    ],
  };
  const flowed = timelineFlowMessage(message);
  assert.deepEqual(flowed.activity.map(step => step.id), ['n1', 'followup:f-old', 'n2']);
});

test('switching back to an unloaded active chat hydrates full CoT even when a live event arrives during conversations.get', async () => {
  const chatUpdates = createChatReadUpdates();
  const fullChat = {
    id: 'active-chat',
    title: 'The Ninth Toll',
    provider: 'codex',
    messages: [
      { role: 'user', content: 'Build Atlas.' },
      {
        id: 'reply-5',
        role: 'assistant',
        content: '',
        activity: [
          { id: 'th-1', kind: 'thinking', text: '**Sculpting face**\n\nChecking Aloy/Ellie proportions.', status: 'done' },
          { id: 'n-1', kind: 'note', text: 'Portrait ready: E:/AtlasWorkshop/Preview_00.png', status: 'done' },
        ],
      },
    ],
  };

  let data = { libraryCompact: true, conversations: [conversationSummary(fullChat)] };
  const runsRef = { current: { 'active-chat': { startedAt: '2026-12-13T17:43:47Z' } } };
  const selectedRef = { current: 'active-chat' };
  let resolveGet;
  const api = {
    invoke: (method) => {
      assert.equal(method, 'conversations.get');
      return new Promise(resolve => { resolveGet = resolve; });
    },
  };
  const setData = updater => { data = updater(data); };

  const pending = readChatDetail({ api, payload: { id: 'active-chat', window: true }, chatUpdates, runsRef, selectedRef, setData, insertMissing: true });
  // Simulate a live streaming event arriving while conversations.get is still in flight.
  chatUpdates.changed('active-chat');
  resolveGet({ ...fullChat, _seq: 42 });
  const returned = await pending;
  assert.equal(returned._seq, 42);

  const hydrated = data.conversations.find(c => c.id === 'active-chat');
  assert.equal(hydrated.messagesLoaded, true);
  assert.equal(hydrated._seq, undefined, '_seq metadata is stripped before storing in conversation state');
  assert.equal(hydrated.messages.length, 2);
  assert.ok(hydrated.messages[1].activity.some(step => step.kind === 'thinking' && step.text.includes('Sculpting face')));
  assert.ok(hydrated.messages[1].activity.some(step => step.kind === 'note' && step.text.includes('GoldIris_00.png')));
});

test('task_brief updates message state, enforces excludePrivate, mirrors attention highlights and validates preview images', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'exomina-task-brief-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const imgPath = path.join(dir, 'atlas.png');
  const txtPath = path.join(dir, 'notes.txt');
  const secretPath = path.join(dir, 'private.png');
  await writeFile(imgPath, PNG_1X1);
  await writeFile(txtPath, 'not an image');
  await writeFile(secretPath, PNG_1X1);

  assert.equal(CORE_TOOL_NAMES.has('task_brief'), true);
  assert.equal(hostAction('task_brief', { phase: 'Lighting' }).kind, 'read');

  const events = [];
  const message = { id: 'm1', role: 'assistant', content: '', activity: [] };
  const activity = new RunActivity(message, { conversationId: 'c1', emit: e => events.push(e) });
  const run = { message, activity, cancelled: false };
  const excludePrivate = async target => {
    if (path.resolve(target).toLowerCase() === path.resolve(secretPath).toLowerCase()) {
      throw new Error('Blocked private path.');
    }
  };

  await assert.rejects(
    () => updateTaskBrief(run, { highlights: [{ id: 'bad', title: 'Secret', path: secretPath }] }, { conversationId: 'c1', workspace: dir, excludePrivate }),
    /Blocked private path/,
  );

  const res = await updateTaskBrief(run, {
    phase: 'Atlas character pass',
    summary: 'Iterating on cheeks and evening dress fabric.',
    steps: [
      { id: 'weapon', label: 'Realistic sidearm', status: 'done' },
      { id: 'face', label: 'Face & hair sculpt', status: 'active', detail: 'Testing leaner cheeks' },
    ],
    highlights: [
      { id: 'atlas-v4', kind: 'preview', title: 'Atlas Preview render', detail: 'Check cheekbones and woven cloth.', path: imgPath, attention: true },
    ],
  }, { conversationId: 'c1', workspace: dir, excludePrivate, emit: e => events.push(e) });

  assert.equal(res.updated, true);
  assert.equal(res.attentionCount, 1);
  assert.equal(message.taskBrief.phase, 'Atlas character pass');
  assert.ok(message.activity.some(step => step.kind === 'brief' && step.highlightId === 'atlas-v4'));
  assert.ok(activityVisibility(message, { standard: false }).updates.some(step => step.kind === 'brief'));
  assert.ok(activityVisibility(message, { standard: true }).updates.some(step => step.kind === 'brief'));
  assert.ok(events.some(event => event.type === 'chat.brief'));

  // Preview image loader validates real image bytes and enforces excludePrivate.
  const preview = await readPreviewImage(imgPath, { workspace: dir, excludePrivate });
  assert.equal(preview.mimeType, 'image/png');
  assert.ok(preview.dataBase64.length > 20);
  await assert.rejects(() => readPreviewImage(txtPath, { workspace: dir, excludePrivate }), /PNG, JPEG, WebP, and GIF/);
  await assert.rejects(() => readPreviewImage(secretPath, { workspace: dir, excludePrivate }), /Blocked private path/);

  // deriveTaskBoard combines explicit highlights + auto-extracted references without duplicates.
  message.activity.push({
    id: 'n-auto',
    kind: 'note',
    text: `Comparing [same render](${imgPath}) against [new sheet](${path.join(dir, 'sheet.jpg')}).`,
    startedAt: '2026-12-13T18:30:00Z',
  });
  const board = deriveTaskBoard(message, { running: true });
  assert.equal(board.phase, 'Atlas character pass');
  assert.equal(board.stepCounts.done, 1);
  assert.equal(board.stepCounts.total, 2);
  assert.equal(board.highlights.length, 2, 'explicit highlight deduplicates same path while keeping new auto-extracted image');
  assert.equal(board.highlights[0].id, 'atlas-v4');
  assert.equal(board.highlights[1].auto, true);
  assert.equal(extractVisualReferences('Check E:/AtlasWorkshop/Preview_00.png now').length, 1);

  // Security hardening: UNC paths, reserved device names, ADS, decompression bombs, and unreferenced outside files are rejected.
  await assert.rejects(
    () => updateTaskBrief(run, { highlights: [{ id: 'unc', title: 'UNC', path: '\\\\attacker\\share\\leak.png' }] }, { conversationId: 'c1', workspace: dir, excludePrivate }),
    /Network and device paths/,
  );
  await assert.rejects(
    () => updateTaskBrief(run, { highlights: [{ id: 'ads', title: 'ADS', path: imgPath + ':hidden' }] }, { conversationId: 'c1', workspace: dir, excludePrivate }),
    /Alternate data stream/,
  );
  await assert.rejects(
    () => updateTaskBrief(run, { highlights: [{ id: 'dev', title: 'CON', path: path.join(dir, 'CON.png') }] }, { conversationId: 'c1', workspace: dir, excludePrivate }),
    /Reserved device paths/,
  );

  // Decompression bomb PNG header (20000 x 20000) rejected before nativeImage decode.
  const bombPng = Buffer.from(PNG_1X1);
  bombPng.writeUInt32BE(20000, 16);
  bombPng.writeUInt32BE(20000, 20);
  const bombPath = path.join(dir, 'bomb.png');
  await writeFile(bombPath, bombPng);
  await assert.rejects(
    () => readPreviewImage(bombPath, { workspace: dir, excludePrivate }),
    /exceeds safe inline preview dimensions/,
  );

  // Containment: outside-workspace image is rejected unless explicitly referenced by the chat.
  const outsideDir = await mkdtemp(path.join(tmpdir(), 'exomina-outside-'));
  t.after(() => rm(outsideDir, { recursive: true, force: true }));
  const outsideImg = path.join(outsideDir, 'unreferenced.png');
  await writeFile(outsideImg, PNG_1X1);
  const chatObj = { id: 'c1', messages: [message] };
  await assert.rejects(
    () => readPreviewImage(outsideImg, { workspace: dir, chat: chatObj, excludePrivate }),
    /limited to this chat's workspace or referenced files/,
  );
  message.taskBrief.highlights.push({ id: 'ext-ok', kind: 'preview', title: 'Allowed ref', path: outsideImg });
  const allowedOutside = await readPreviewImage(outsideImg, { workspace: dir, chat: chatObj, excludePrivate });
  assert.equal(allowedOutside.mimeType, 'image/png');
});

test('chat-event-buffer preserves per-chunk _seq when coalescing deltas so snapshot boundaries never duplicate text', () => {
  const delivered = [];
  const buffer = createChatEventBuffer(event => delivered.push(event), { delay: 1000, setTimer: () => 1, clearTimer: () => {} });
  buffer.accept({ type: 'chat.delta', conversationId: 'c1', text: 'already-', _seq: 10 });
  buffer.accept({ type: 'chat.delta', conversationId: 'c1', text: 'in-snap-', _seq: 11 });
  buffer.accept({ type: 'chat.delta', conversationId: 'c1', text: 'after!', _seq: 12 });
  buffer.flush();
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0]._seq, 12);
  assert.equal(delivered[0]._chunks.filter(c => c._seq > 11).map(c => c.text).join(''), 'after!');
});

test('task_brief bare workspace-relative highlight paths normalize for link opening, image previews and legacy chats', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'exomina-brief-relpath-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const subDir = path.join(dir, 'UEAtlas', 'ScenePass', 'ProductionPass');
  await mkdir(subDir, { recursive: true });
  const htmlFile = path.join(subDir, 'index.html');
  const pngFile = path.join(subDir, 'WindowProd.png');
  await writeFile(htmlFile, '<html><body>Wipe viewer</body></html>');
  await writeFile(pngFile, PNG_1X1);

  const revealed = [];
  const shell = {
    openPath: async () => '',
    showItemInFolder: file => revealed.push(file),
    openExternal: async () => {},
  };
  const excludePrivate = async target => {
    if (path.resolve(target).toLowerCase().includes('secret-block')) throw new Error('Blocked private path.');
  };

  // 1. New task_brief call with bare workspace-relative paths normalizes them to ./ paths.
  const message = { id: 'm-rel', role: 'assistant', content: '', activity: [] };
  const activity = new RunActivity(message, { conversationId: 'c-rel', emit() {} });
  const run = { message, activity, cancelled: false };

  await updateTaskBrief(run, {
    highlights: [
      { id: 'viewer', kind: 'artifact', title: 'Wipe Viewer', path: 'UEAtlas/ScenePass/ProductionPass/index.html', attention: true },
      { id: 'window', kind: 'preview', title: 'Window Render', path: 'UEAtlas/ScenePass/ProductionPass/WindowProd.png', attention: true },
    ],
  }, { conversationId: 'c-rel', workspace: dir, excludePrivate });

  assert.equal(message.taskBrief.highlights[0].path, './UEAtlas/ScenePass/ProductionPass/index.html');
  assert.equal(message.taskBrief.highlights[1].path, './UEAtlas/ScenePass/ProductionPass/WindowProd.png');

  // Normalized paths open cleanly via openChatLink instead of failing with "not a supported web address or file path".
  const opened = await openChatLink(message.taskBrief.highlights[0].path, { workspace: dir, shell, excludePrivate });
  assert.deepEqual(opened, { path: htmlFile, action: 'revealed-file' });
  assert.deepEqual(revealed, [htmlFile]);

  // Bare relative paths still enforce excludePrivate and reject non-file URLs.
  await assert.rejects(
    () => updateTaskBrief(run, { highlights: [{ id: 'priv', title: 'Private', path: 'secret-block/file.png' }] }, { conversationId: 'c-rel', workspace: dir, excludePrivate }),
    /Blocked private path/,
  );
  await assert.rejects(
    () => updateTaskBrief(run, { highlights: [{ id: 'web', title: 'Web', path: 'https://example.com/a.png' }] }, { conversationId: 'c-rel', workspace: dir, excludePrivate }),
    /local file or folder path/,
  );

  // 2. Legacy persisted highlights with bare relative paths still preview, open, and deduplicate against ./ links.
  const legacyMessage = {
    id: 'm-legacy',
    role: 'assistant',
    content: 'Open [index.html](./UEAtlas/ScenePass/ProductionPass/index.html) and [WindowProd.png](./UEAtlas/ScenePass/ProductionPass/WindowProd.png).',
    activity: [],
    taskBrief: {
      phase: 'Done',
      highlights: [
        { id: 'prod_viewer', kind: 'artifact', title: 'Wipe Viewer', path: 'UEAtlas/ScenePass/ProductionPass/index.html', attention: true },
        { id: 'prod_window', kind: 'preview', title: 'Window Render', path: 'UEAtlas/ScenePass/ProductionPass/WindowProd.png', attention: true },
      ],
    },
  };
  const board = deriveTaskBoard(legacyMessage, { running: false });
  assert.equal(board.highlights.length, 2, 'legacy bare relative highlight deduplicates against ./ markdown link');
  assert.equal(board.highlights.find(h => h.id === 'prod_viewer')?.path, './UEAtlas/ScenePass/ProductionPass/index.html');
  assert.equal(board.highlights.find(h => h.id === 'prod_window')?.path, './UEAtlas/ScenePass/ProductionPass/WindowProd.png');

  const openedLegacy = await openChatLink(board.highlights.find(h => h.id === 'prod_viewer').path, { workspace: dir, shell, excludePrivate });
  assert.deepEqual(openedLegacy, { path: htmlFile, action: 'revealed-file' });

  const legacyPreview = await readPreviewImage('UEAtlas/ScenePass/ProductionPass/WindowProd.png', {
    workspace: dir,
    chat: { id: 'c-legacy', messages: [legacyMessage] },
    excludePrivate,
  });
  assert.equal(legacyPreview.mimeType, 'image/png');
  assert.equal(legacyPreview.path, pngFile);
});
