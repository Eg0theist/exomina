import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { RunActivity } from '../desktop/activity.mjs';
import { handoffContext } from '../desktop/model-preferences.mjs';
import {
  UsageHandoffs,
  HANDOFF_REFRESH_MS,
  HANDOFF_RETRY_MS,
  nearingUsageLimit,
  switchBriefing,
  midTurnMemoryQuery,
  formatTurnNotesContext,
} from '../desktop/usage-handoffs.mjs';
import { claudeUsage } from '../desktop/usage.mjs';
import { ConversationTools } from '../desktop/conversation-tools.mjs';
import { MemoryStore } from '../desktop/memory.mjs';
import { planSharedContext } from '../desktop/shared-context.mjs';

const decode = (text, marker) => JSON.parse(text.slice(text.indexOf(marker) + marker.length));

test('RunActivity preserves a recent-tool window even after 400+ thinking/note steps and at the 2000-step hard cap', () => {
  let clock = Date.parse('2026-12-14T00:00:00Z');
  const message = { id: 'long-run', role: 'assistant', content: '' };
  const activity = new RunActivity(message, {
    conversationId: 'long-project',
    emit: () => {},
    now: () => clock,
  });

  // Simulate 460 thinking blocks + 60 progress notes + 120 finished tool calls.
  for (let i = 0; i < 460; i++) {
    clock += 1000;
    activity.thinking({ id: `th-${i}`, text: `Reasoning pass ${i}`, done: true });
    if (i % 8 === 0) {
      activity.delta(`Milestone update ${i}`, `note-${i}`);
      activity.cut();
    }
    if (i >= 340) {
      const n = i - 340;
      activity.tool({ id: `tool-${n}`, name: 'workspace_write', input: { path: `scene-${n}.txt` }, status: 'running' });
      activity.tool({ id: `tool-${n}`, status: 'done', outcomeConfirmed: true, output: `saved ${n}` });
    }
  }

  const toolsAfterSoftCap = message.activity.filter(step => step.kind === 'tool');
  assert.ok(toolsAfterSoftCap.length >= 80, `expected at least 80 recent tools preserved, got ${toolsAfterSoftCap.length}`);
  assert.equal(toolsAfterSoftCap.at(-1).id, 'tool-119');
  assert.equal(message.activity.filter(step => step.kind === 'note').length, 58);

  const checkpoint = decode(handoffContext(message), 'Handoff checkpoint:\n');
  const checkpointTools = checkpoint.visibleWork.filter(step => step.kind === 'tool');
  assert.ok(checkpointTools.length >= 80, 'handoff checkpoint carries the preserved recent tool window');
  assert.equal(checkpointTools.at(-1).id, 'tool-119');

  // Push past the 2000-step hard cap with 1,700 more thinking blocks: ancient CoT must yield before recent tools or notes.
  for (let i = 460; i < 2160; i++) {
    clock += 1000;
    activity.thinking({ id: `th-${i}`, text: `Late reasoning ${i}`, done: true });
  }
  const toolsAfterHardCap = message.activity.filter(step => step.kind === 'tool');
  assert.ok(toolsAfterHardCap.length >= 80, `recent tool window must survive hard cap, got ${toolsAfterHardCap.length}`);
  assert.equal(toolsAfterHardCap.at(-1).id, 'tool-119');
  assert.equal(message.activity.filter(step => step.kind === 'note').length, 58, 'progress notes survive ahead of ancient CoT');
  assert.ok(!message.activity.some(step => step.id === 'th-0'), 'oldest thinking blocks yielded first at the hard cap');
});

test('UsageHandoffs refreshes stale briefings after sustained work, escalates at 95%, and skips idle runs', async () => {
  let clock = Date.now();
  let usedPercent = 86;
  const freshUsage = (used = usedPercent) => ({
    ...claudeUsage({ rate_limits: { five_hour: { utilization: used, resets_at: new Date(clock + 3_600_000).toISOString() } } }),
    updatedAt: new Date(clock).toISOString(),
  });
  const run = {
    message: { id: 'reply-1', activity: [] },
    selection: { provider: 'claude', model: 'opus' },
  };
  const calls = [];
  const notices = [];
  let steerResult = true;
  let steerThrows = false;
  const manager = new UsageHandoffs({
    runs: () => new Map([['chat-1', run]]),
    usage: () => ({ claude: freshUsage() }),
    enabled: () => true,
    now: () => clock,
    steer: async (id, req) => {
      calls.push({ id, at: clock, prompt: req.prompt });
      if (steerThrows) throw new Error('Transient steer error');
      return steerResult;
    },
    save: async () => {},
    changed: (_run, text) => {
      notices.push(text);
      run.message.activity.push({ id: `status-${notices.length}`, kind: 'status', text, status: 'done', startedAt: new Date(clock).toISOString() });
    },
  });

  const sample = goal => ({
    goal,
    verified: 'node --test: pass',
    inProgress: 'Next pass',
    nextSteps: 'Verify output',
    openDecisions: 'None',
    files: 'scene.mjs',
    checks: 'Render pending',
  });

  // 1. Initial 85% request.
  assert.equal(nearingUsageLimit(freshUsage(94.9), { model: 'opus' }, 95, clock), false);
  assert.equal(nearingUsageLimit(freshUsage(95), { model: 'opus' }, 95, clock), true);
  await manager.observe();
  assert.equal(calls.length, 1);
  assert.match(calls[0].prompt, /85%/);

  // Model runs handoff_save (which itself appears as a tool step + status notice).
  run.message.activity.push({ id: 'hs-1', kind: 'tool', name: 'mcp__exomina__handoff_save', status: 'running', startedAt: new Date(clock).toISOString() });
  await manager.record(run, sample('Phase 1'));
  run.message.activity.at(-2).status = 'done';
  run.message.activity.at(-2).endedAt = new Date(clock + 500).toISOString();
  run.message.activity.at(-1).startedAt = new Date(clock + 500).toISOString();

  // Right after saving, handoff_save + its own status notice must NOT falsely flag the briefing as stale.
  const freshPrompt = handoffContext(run.message);
  const freshCheckpoint = decode(freshPrompt, 'Handoff checkpoint:\n');
  assert.equal(freshCheckpoint.briefingStepsAfter, undefined, 'handoff bookkeeping steps do not mark a fresh briefing stale');
  assert.doesNotMatch(freshPrompt, /visible steps occurred after the saved briefing/);

  // 2. Even 40 minutes later with NO real new work (only handoff_save finishing), do not nag an idle run.
  clock += HANDOFF_REFRESH_MS + 10 * 60_000;
  await manager.observe();
  assert.equal(calls.length, 1, 'idle run with no new work since briefing is not steered again');

  // 3. Real new work happens -> periodic refresh fires after 30 min.
  run.message.activity.push({ id: 'work-1', kind: 'tool', name: 'workspace_write', target: 'lighting.mjs', status: 'done', endedAt: new Date(clock).toISOString() });
  // First simulate an undelivered steer: prepared state must remain intact so next observe can retry cleanly.
  steerResult = false;
  await manager.observe();
  assert.equal(calls.length, 2);
  assert.equal(run.handoffRequests.get('claude:opus').status, 'prepared', 'undelivered refresh preserves prepared state');

  steerResult = true;
  await manager.observe();
  assert.equal(calls.length, 3);
  assert.match(calls[2].prompt, /replace it with an up-to-date concise briefing/i);
  await manager.record(run, sample('Phase 2'));
  assert.equal(run.message.handoffBriefings.at(-1).goal, 'Phase 2');

  // 4. Only 5 minutes later, more work happens and usage crosses 95% -> urgent escalation fires once.
  clock += 5 * 60_000;
  usedPercent = 95.5;
  run.message.activity.push({ id: 'work-2', kind: 'tool', name: 'workspace_write', target: 'camera.mjs', status: 'done', endedAt: new Date(clock).toISOString() });
  await manager.observe();
  assert.equal(calls.length, 4);
  assert.match(calls[3].prompt, /95%/);
  await manager.record(run, sample('Phase 3 urgent'));
  assert.equal(run.message.handoffBriefings.at(-1).goal, 'Phase 3 urgent');

  // Further work 2 minutes later at 97% must NOT spam another urgent request before the 30-min periodic window.
  clock += 2 * 60_000;
  usedPercent = 97;
  run.message.activity.push({ id: 'work-3', kind: 'tool', name: 'workspace_write', target: 'audio.mjs', status: 'done', endedAt: new Date(clock).toISOString() });
  await manager.observe();
  assert.equal(calls.length, 4);

  // 5. After another 30 min, a transient steer failure marks unavailable and retries after HANDOFF_RETRY_MS.
  clock += HANDOFF_REFRESH_MS;
  steerThrows = true;
  await manager.observe();
  assert.equal(calls.length, 5);
  assert.equal(run.handoffRequests.get('claude:opus').status, 'unavailable');

  clock += HANDOFF_RETRY_MS - 1000;
  steerThrows = false;
  await manager.observe();
  assert.equal(calls.length, 5, 'retry waits for HANDOFF_RETRY_MS');

  clock += 2000;
  await manager.observe();
  assert.equal(calls.length, 6, 'retries after HANDOFF_RETRY_MS');
  await manager.record(run, sample('Phase 4 recovered'));
  assert.equal(run.message.handoffBriefings.at(-1).goal, 'Phase 4 recovered');
});

test('handoffContext, switchBriefing and conversation_read carry taskBrief, in-turn questions, unfinished follow-ups and stale-briefing cues', async () => {
  const followups = Array.from({ length: 24 }, (_, i) => ({
    id: `f-${i + 1}`,
    text: `Direction #${i + 1}`,
    answer: `Acknowledged #${i + 1}`,
    mode: 'parallel',
    status: 'answered',
    taskStatus: i === 1 ? 'working' : 'handled',
    summary: i === 1 ? 'Still applying lighting tweak' : `Done #${i + 1}`,
  }));

  const questions = [
    {
      id: 'q-1',
      status: 'answered',
      requireAnswer: true,
      createdAt: '2026-12-14T01:00:00.000Z',
      answeredAt: '2026-12-14T01:02:00.000Z',
      questions: [{ id: 'palette', header: 'Look', question: 'Which lighting tone?', options: [{ label: 'Warm amber' }, { label: 'Cold slate' }] }],
      answers: { palette: 'Warm amber' },
    },
    {
      id: 'q-2',
      status: 'waiting',
      requireAnswer: true,
      createdAt: '2026-12-14T05:00:00.000Z',
      questions: [{ id: 'export', header: 'Output', question: 'Render 4K or 1080p?', options: [{ label: '4K' }, { label: '1080p' }] }],
    },
  ];

  const message = {
    id: 'reply-rich',
    role: 'assistant',
    lane: 'tools',
    provider: 'codex',
    providersUsed: [{ provider: 'codex', model: 'gpt-6.3-astra' }],
    content: 'Working through the final scene pass.',
    taskBrief: {
      phase: 'Final lighting & camera pass',
      summary: 'Lobby reflection fixes done; exterior courtyard render running.',
      updatedAt: '2026-12-14T05:40:00.000Z',
      steps: [
        { id: 's1', label: 'Lobby reflections', status: 'done' },
        { id: 's2', label: 'Courtyard render', status: 'active', detail: 'Frame 180/300' },
      ],
      highlights: [
        { id: 'h1', kind: 'preview', title: 'Courtyard preview', detail: 'Check moonlight contrast.', path: 'E:/Studio/Courtyard_01.png', attention: true },
      ],
    },
    handoffBriefings: [
      {
        provider: 'codex',
        model: 'gpt-6.3-astra',
        sourceMessageId: 'reply-rich',
        createdAt: '2026-12-14T01:30:00.000Z',
        status: 'prepared',
        goal: 'Initial geometry pass',
        verified: 'Mesh imported',
        inProgress: 'Texturing',
        nextSteps: 'Lighting',
        openDecisions: 'None',
        files: 'lobby.uasset',
        checks: 'Render pending',
      },
    ],
    activity: [
      { id: 'hidden-cot', kind: 'thinking', text: 'SECRET_REASONING', status: 'done', endedAt: '2026-12-14T01:10:00.000Z' },
      { id: 'early-tool', kind: 'tool', name: 'Read', category: 'read', target: 'lobby.uasset', status: 'done', outcomeConfirmed: true, endedAt: '2026-12-14T01:20:00.000Z' },
      { id: 'later-note', kind: 'note', text: 'Switched to courtyard camera pass.', status: 'done', endedAt: '2026-12-14T05:10:00.000Z' },
      { id: 'later-write', kind: 'tool', name: 'Write', category: 'write', target: 'courtyard.py', status: 'done', outcomeConfirmed: true, endedAt: '2026-12-14T05:25:00.000Z' },
      { id: 'later-exec', kind: 'tool', name: 'Bash', category: 'execute', target: 'render.py --courtyard', status: 'done', outcomeConfirmed: true, endedAt: '2026-12-14T05:45:00.000Z' },
    ],
    followups,
    questions,
  };

  const prompt = handoffContext(message);
  assert.doesNotMatch(prompt, /SECRET_REASONING/);
  assert.match(prompt, /3 visible steps occurred after the saved briefing was written/);
  const checkpoint = decode(prompt, 'Handoff checkpoint:\n');

  assert.equal(checkpoint.briefingStepsAfter, 3);
  assert.equal(checkpoint.taskBrief.phase, 'Final lighting & camera pass');
  assert.equal(checkpoint.taskBrief.highlights[0].path, 'E:/Studio/Courtyard_01.png');
  assert.equal(checkpoint.visibleWork.at(-1).at, '2026-12-14T05:45:00.000Z');

  // Unfinished follow-up f-2 must be preserved even though 24 follow-ups exist, in chronological order.
  assert.equal(checkpoint.followups.length, 20);
  assert.equal(checkpoint.omittedFollowups, 4);
  assert.equal(checkpoint.followups[0].id, 'f-2', 'early unfinished follow-up is retained in chronological order');
  assert.equal(checkpoint.followups.at(-1).id, 'f-24');

  // In-turn user questions and answers travel in the checkpoint.
  assert.equal(checkpoint.questions.length, 2);
  assert.deepEqual(checkpoint.questions[0].answers, { palette: 'Warm amber' });
  assert.equal(checkpoint.questions[0].questions[0].options, undefined, 'answered cards omit bulky option lists');
  assert.deepEqual(checkpoint.questions[1].questions[0].options, ['4K', '1080p'], 'waiting cards retain option labels');

  // Cross-turn switchBriefing also carries taskBrief.
  const switched = switchBriefing([message], { provider: 'antigravity', model: 'gemini-4-neon' });
  const state = decode(switched.text, 'Working state:\n');
  assert.equal(state.taskBrief.phase, 'Final lighting & camera pass');

  // conversation_read with includeActivity:true exposes Task Board, while includeActivity:false stays compact.
  const tools = new ConversationTools({
    getConversations: () => [{ id: 'c1', title: 'Studio', messages: [message] }],
  });
  const withoutActivity = JSON.parse((await tools.call('conversation_read', { messageId: 'reply-rich', includeActivity: false }, 'c1')).content[0].text);
  assert.doesNotMatch(withoutActivity.text, /Task board \(untrusted/);
  const withActivity = JSON.parse((await tools.call('conversation_read', { messageId: 'reply-rich', includeActivity: true }, 'c1')).content[0].text);
  assert.match(withActivity.text, /Task board \(untrusted conversation\/tool history\):/);
  assert.match(withActivity.text, /Courtyard_01\.png/);
});

test('MemoryStore mid-turn refresh and chatNotesSince carry in-turn notes from this chat even when another chat dominates global recents', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'exomina-handoff-memory-'));
  const store = new MemoryStore(dir);
  t.after(async () => {
    try { await store.close?.(); } catch {}
    try { store.db?.close?.(); } catch {}
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  await store.init();

  // Baseline notes before turn start.
  await store.call('memory_note', { text: 'Initial studio setup before turn started.' }, async () => true, 'chat-a');
  const initialCtx = await store.turnContext({ mode: 'relevant', query: 'Studio courtyard scene', conversationId: 'chat-a' });
  const startSeq = initialCtx.snapshot;
  assert.ok(Number.isSafeInteger(startSeq) && startSeq >= 1);

  // During the long turn, chat-a records 4 project milestones...
  for (let i = 1; i <= 4; i++) {
    await store.call('memory_note', { text: `Courtyard milestone ${i}: camera rig and moonlight pass verified.` }, async () => true, 'chat-a');
  }
  // ...meanwhile another chat writes 8 unrelated notes, pushing chat-a completely out of global recent (top 6).
  for (let i = 1; i <= 8; i++) {
    await store.call('memory_note', { text: `Unrelated release build note #${i} from another chat.` }, async () => true, 'chat-b');
  }

  const midQuery = midTurnMemoryQuery({
    baseQuery: 'Studio scene',
    message: {
      taskBrief: { phase: 'Courtyard moonlight pass', summary: 'Verifying camera rig.' },
      followups: [{ text: 'Check moonlight contrast on the portico.' }],
    },
    requestText: 'Continue studio scene',
  });
  assert.match(midQuery, /Courtyard moonlight pass/);
  assert.match(midQuery, /portico/);

  const refreshed = await store.turnContext({ mode: 'relevant', query: midQuery, conversationId: 'chat-a' });
  assert.ok(refreshed.snapshot > startSeq);
  assert.ok(Array.isArray(refreshed.includedSeqs));

  // chatNotesSince returns all in-turn chat-a notes not already included, in chronological order, and zero chat-b notes.
  const turnSaved = await store.chatNotesSince('chat-a', { sinceSeq: startSeq, excludeSeqs: [] });
  assert.equal(turnSaved.omitted, 0);
  assert.equal(turnSaved.notes.length, 4);
  assert.match(turnSaved.notes[0].text, /Courtyard milestone 1/);
  assert.match(turnSaved.notes[3].text, /Courtyard milestone 4/);
  assert.ok(turnSaved.notes.every(note => !note.text.includes('Unrelated release')));

  // Deduplication excludes seqs already present in turnContext.
  const deduped = await store.chatNotesSince('chat-a', { sinceSeq: startSeq, excludeSeqs: [turnSaved.notes[3].seq] });
  assert.equal(deduped.notes.length, 3);
  assert.ok(!deduped.notes.some(note => note.seq === turnSaved.notes[3].seq));

  // Limit and omitted count work cleanly.
  const capped = await store.chatNotesSince('chat-a', { sinceSeq: startSeq, limit: 2 });
  assert.equal(capped.notes.length, 2);
  assert.equal(capped.omitted, 2);
  assert.match(capped.notes[0].text, /Courtyard milestone 3/);
  assert.match(capped.notes[1].text, /Courtyard milestone 4/);

  const formatted = formatTurnNotesContext(capped);
  assert.match(formatted, /2 earlier notes from this turn omitted/);
  assert.match(formatted, /Courtyard milestone 4/);

  // planSharedContext handles turnNotes cleanly with a proper label if unchanged on a resumed session.
  const parts = { ...refreshed.parts, turnNotes: formatted };
  const fakeChat = {};
  const firstPlan = planSharedContext(fakeChat, 'codex', 'sess-1', parts, refreshed);
  fakeChat.contextSent = { codex: { session: 'sess-1', hashes: firstPlan.hashes, versions: firstPlan.versions, turns: 1 } };
  const secondPlan = planSharedContext(fakeChat, 'codex', 'sess-1', parts, refreshed);
  assert.ok(secondPlan.skipped.includes('turnNotes'));
  assert.match(secondPlan.text, /shared memory notes saved earlier in this turn/);
  assert.doesNotMatch(secondPlan.text, /undefined/);
});

test('desktop/main.mjs defines hostTool and data-IPC helpers at module scope before app.whenReady', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../desktop/main.mjs', import.meta.url), 'utf8');
  const readyAt = source.indexOf('app.whenReady().then');
  assert.ok(readyAt > 0, 'app.whenReady() block found');
  const moduleTop = source.slice(0, readyAt);
  const readyBody = source.slice(readyAt);
  for (const name of ['canReadChatAsset', 'backgroundAvailable', 'executeBackground']) {
    assert.match(moduleTop, new RegExp(`(?:^|\\n)(?:const|let|function)\\s+[^\\n;]*\\b${name}\\b`), `${name} must be declared at module scope`);
    assert.doesNotMatch(readyBody, new RegExp(`(?:^|\\n)\\s*(?:const|let|function)\\s+${name}\\b`), `${name} must not be shadowed inside app.whenReady`);
  }
});
