import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { AntigravityProvider } from '../desktop/provider-antigravity.mjs';
import {
  isAntigravityInlineMediaBudgetReply,
  isAntigravityInlineMediaBudgetText,
} from '../desktop/antigravity-acp.mjs';
import {
  handoffContext,
  usageExhausted,
  runWithFreshSessionRecovery,
  formatInlineMediaLimit,
} from '../desktop/model-preferences.mjs';
import { RunActivity } from '../desktop/activity.mjs';
import { createPrivatePathGuard } from '../desktop/private-path-guard.mjs';

const KHYRA_ERROR_333 = '\n⚠ agent executor error: generating and executing: resolving message[333] media: mediaresolve: request inline media budget exceeded: request media exceeds limit 25165824\n';
const KHYRA_ERROR_205 = '⚠ agent executor error: generating and executing: resolving message[205] media: mediaresolve: request inline media budget exceeded: request media exceeds limit 25165824';

const DEFAULT_CONFIG_OPTIONS = [
  {
    id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'gemini-4-neon',
    options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }],
  },
  {
    id: 'thought_level', name: 'Thinking Level', category: 'thought_level', type: 'select', currentValue: 'high',
    options: [{ value: 'high', name: 'High' }],
  },
];

function fakeAcpChild(handler) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.received = [];
  let buf = '';
  const send = obj => child.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n');
  child.stdin.setEncoding('utf8');
  child.stdin.on('data', chunk => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      child.received.push(msg);
      if (msg.method) {
        Promise.resolve(handler(msg, { send, child })).catch(err => {
          if (msg.id !== undefined) send({ id: msg.id, error: { code: -32603, message: String(err?.message || err) } });
        });
      }
    }
  });
  child.kill = () => {
    if (child.killed) return;
    child.killed = true;
    child.stdout.end();
    child.stderr.end();
    setImmediate(() => { child.emit('exit', 0, null); child.emit('close', 0, null); });
  };
  return child;
}

async function acpFixture(t, handlers) {
  const root = await mkdtemp(path.join(tmpdir(), 'exomina-media-budget-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'Private', 'data');
  const accountsDir = path.join(root, 'Private', 'accounts');
  const workspace = path.join(root, 'Workspace');
  for (const dir of [dataDir, accountsDir, workspace]) await mkdir(dir, { recursive: true });

  const guard = createPrivatePathGuard({ dataDir, privateDirs: [accountsDir] });
  const calls = { spawn: [], deltas: [], steps: [], notices: [] };
  let spawnIndex = 0;
  const manager = {
    dataDir: accountsDir,
    workspace,
    platform: 'win32',
    gateway: { script: path.resolve('desktop', 'mcp-stdio.mjs') },
    prepare: async () => {},
    environment: () => ({}),
    modelCache: new Map(),
    checkPrivatePath: req => guard.check(req),
    isBrowserEnabled: () => true,
    getAdditionalWorkspaces: () => [],
    approveDetailed: async () => ({ approved: true, scope: 'once' }),
    emit: event => {
      if (event.type === 'chat.notice') calls.notices.push(event.text);
    },
    spawn: (exe, args, provider, cwd, env) => {
      const handler = Array.isArray(handlers) ? handlers[spawnIndex++] : handlers;
      calls.spawn.push({ exe, args, provider, cwd, env });
      return fakeAcpChild(handler);
    },
    stopChild: proc => proc.kill(),
    delta: (state, text, block) => {
      calls.deltas.push({ text, block });
      state.text = (state.text || '') + text;
    },
    thinking: () => {},
    toolStep: (state, step) => { calls.steps.push(step); },
    callTool: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
  };
  const provider = new AntigravityProvider(manager, { executablePath: process.execPath, transport: 'acp' });
  return { root, accountsDir, workspace, calls, manager, provider };
}

test('inline media budget detection matches runtime errors and never false-positives on prose quoting them', () => {
  assert.equal(isAntigravityInlineMediaBudgetReply(KHYRA_ERROR_333), true);
  assert.equal(isAntigravityInlineMediaBudgetReply(KHYRA_ERROR_205), true);
  assert.equal(isAntigravityInlineMediaBudgetText(KHYRA_ERROR_333), true);
  assert.equal(formatInlineMediaLimit(25165824), '24 MiB');

  // Normal assistant explanations quoting the error string must never trigger recovery.
  const explanation = `That error means the session hit a 24 MiB cap:\n${KHYRA_ERROR_205}\nOpening eight PNGs pushed it past 24 MiB.`;
  assert.equal(isAntigravityInlineMediaBudgetReply(explanation), false);
  assert.equal(isAntigravityInlineMediaBudgetReply(`> ${KHYRA_ERROR_205}`), false);
  assert.equal(isAntigravityInlineMediaBudgetReply('Normal answer without errors.'), false);
});

test('ACP detects 24 MiB inline media errors across single-chunk, split-chunk, and RPC errors without false positives on prose', async t => {
  const lane = '0123456789abcdef01234567';

  // 1. Single-chunk error on a resumed session suppresses raw error delta and sets hadSession=true.
  const f1 = await acpFixture(t, async (msg, { send }) => {
    if (msg.method === 'initialize') send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
    else if (msg.method === 'session/resume') send({ id: msg.id, result: { sessionId: 'old-overbudget', configOptions: DEFAULT_CONFIG_OPTIONS } });
    else if (msg.method === 'session/set_config_option') send({ id: msg.id, result: { configOptions: DEFAULT_CONFIG_OPTIONS } });
    else if (msg.method === 'session/prompt') {
      send({ method: 'session/update', params: { sessionId: 'old-overbudget', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: KHYRA_ERROR_333 } } } });
      send({ id: msg.id, result: { stopReason: 'end_turn' } });
    }
  });
  await mkdir(path.join(f1.accountsDir, 'antigravity-lanes', lane), { recursive: true });
  let err1;
  await assert.rejects(
    f1.provider.run({ prompt: 'Continue render pass', sessionId: `${lane}~old-overbudget` }, { conversationId: 'chat-mb-1' }),
    error => { err1 = error; return true; }
  );
  assert.equal(err1.code, 'INLINE_MEDIA_BUDGET_EXCEEDED');
  assert.equal(err1.freshSessionRecovery, true);
  assert.equal(err1.dropSession, true);
  assert.equal(err1.hadSession, true);
  assert.equal(err1.hadTool, false);
  assert.equal(err1.limitBytes, 25165824);
  assert.equal(usageExhausted(err1), false, 'inline media budget limit must never be misclassified as subscription quota exhaustion');
  assert.equal(f1.calls.deltas.length, 0, 'single-chunk raw executor error should not leak into chat.delta');

  // 2. Multi-chunk split error after a tool call sets hadTool=true and carries streamedErrorText for tail cleanup.
  const f2 = await acpFixture(t, async (msg, { send }) => {
    if (msg.method === 'initialize') send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
    else if (msg.method === 'session/new') send({ id: msg.id, result: { sessionId: 'fresh-midturn', configOptions: DEFAULT_CONFIG_OPTIONS } });
    else if (msg.method === 'session/set_config_option') send({ id: msg.id, result: { configOptions: DEFAULT_CONFIG_OPTIONS } });
    else if (msg.method === 'session/prompt') {
      send({ method: 'session/update', params: { sessionId: 'fresh-midturn', update: { sessionUpdate: 'tool_call', toolCallId: 't1', name: 'read_file', kind: 'read', status: 'completed', rawOutput: 'Showing binary file of type image/png' } } });
      send({ method: 'session/update', params: { sessionId: 'fresh-midturn', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\n⚠ agent executor error: generating and executing: ' } } } });
      send({ method: 'session/update', params: { sessionId: 'fresh-midturn', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'resolving message[333] media: mediaresolve: request inline media budget exceeded: request media exceeds limit 25165824\n' } } } });
      send({ id: msg.id, result: { stopReason: 'end_turn' } });
    }
  });
  let err2;
  await assert.rejects(
    f2.provider.run({ prompt: 'Inspect renders' }, { conversationId: 'chat-mb-2' }),
    error => { err2 = error; return true; }
  );
  assert.equal(err2.code, 'INLINE_MEDIA_BUDGET_EXCEEDED');
  assert.equal(err2.hadSession, false);
  assert.equal(err2.hadTool, true);
  assert.match(err2.streamedErrorText, /request inline media budget exceeded/);

  // 3. RPC error from session/prompt also maps to INLINE_MEDIA_BUDGET_EXCEEDED.
  const f3 = await acpFixture(t, async (msg, { send }) => {
    if (msg.method === 'initialize') send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
    else if (msg.method === 'session/new') send({ id: msg.id, result: { sessionId: 'fresh-rpc', configOptions: DEFAULT_CONFIG_OPTIONS } });
    else if (msg.method === 'session/set_config_option') send({ id: msg.id, result: { configOptions: DEFAULT_CONFIG_OPTIONS } });
    else if (msg.method === 'session/prompt') {
      send({ id: msg.id, error: { code: -32000, message: 'mediaresolve: request inline media budget exceeded: request media exceeds limit 25165824' } });
    }
  });
  let err3;
  await assert.rejects(
    f3.provider.run({ prompt: 'Inspect' }, { conversationId: 'chat-mb-3' }),
    error => { err3 = error; return true; }
  );
  assert.equal(err3.code, 'INLINE_MEDIA_BUDGET_EXCEEDED');
  assert.equal(err3.freshSessionRecovery, true);

  // 4. Normal multi-chunk prose that starts with or quotes the error text still delivers intact without false recovery.
  const f4 = await acpFixture(t, async (msg, { send }) => {
    if (msg.method === 'initialize') send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
    else if (msg.method === 'session/new') send({ id: msg.id, result: { sessionId: 'fresh-prose', configOptions: DEFAULT_CONFIG_OPTIONS } });
    else if (msg.method === 'session/set_config_option') send({ id: msg.id, result: { configOptions: DEFAULT_CONFIG_OPTIONS } });
    else if (msg.method === 'session/prompt') {
      send({ method: 'session/update', params: { sessionId: 'fresh-prose', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: KHYRA_ERROR_205 } } } });
      send({ method: 'session/update', params: { sessionId: 'fresh-prose', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\n\nThat error means the session exceeded 24 MiB of inline images.' } } } });
      send({ id: msg.id, result: { stopReason: 'end_turn' } });
    }
  });
  const proseRes = await f4.provider.run({ prompt: 'Explain the error' }, { conversationId: 'chat-mb-4' });
  assert.match(proseRes.text, /That error means the session exceeded 24 MiB/);
  assert.ok(f4.calls.deltas.some(d => d.text.includes('agent executor error')), 'suppressed first chunk is flushed intact if normal prose follows');
});

test('RunActivity.handoff discardTail clears streamed error text while preserving sealed replies', () => {
  const events = [];
  const message = { id: 'm1', role: 'assistant', content: 'Sealed first part.' };
  const activity = new RunActivity(message, { conversationId: 'c1', emit: e => events.push(e) });
  activity.seal();
  activity.delta(KHYRA_ERROR_333, 'b1');
  assert.match(message.content, /agent executor error/);

  activity.handoff('Reached the 24 MiB inline image limit. Continuing in a fresh session.', { discardTail: true });
  assert.equal(message.content, 'Sealed first part.');
  assert.equal(message.activity.length, 1);
  assert.equal(message.activity[0].kind, 'status');
  assert.equal(message.activity[0].notice, 'handoff');
  assert.ok(!message.activity.some(s => s.kind === 'note'), 'discarded runtime error must not be filed as an assistant note');
  const seg = events.findLast(e => e.type === 'chat.segment');
  assert.ok(seg);
  assert.equal(seg.content, 'Sealed first part.');
  assert.equal(seg.step.kind, 'status');
});

test('runWithFreshSessionRecovery handles resumed immediate fail, multi-rollover overnight loops, zero-progress stop, and cap', async () => {
  // 1. Multi-rollover: resumed session fails at step 0 -> fresh #1 makes progress & fails -> fresh #2 completes.
  let dropped = 0;
  const recoveredAttempts = [];
  let calls = 0;
  const res = await runWithFreshSessionRecovery({
    onDropSession: () => { dropped++; },
    onRecover: (_err, info) => { recoveredAttempts.push(info.nextRecoveryAttempt); },
    run: async state => {
      calls++;
      if (calls === 1) {
        state.hadSession = true;
        throw Object.assign(new Error('24 MiB'), { code: 'INLINE_MEDIA_BUDGET_EXCEEDED', freshSessionRecovery: true, dropSession: true, hadSession: true, hadTool: false });
      }
      if (calls === 2) {
        assert.equal(state.forceFreshSession, true);
        state.didProgress = true;
        throw Object.assign(new Error('24 MiB again'), { code: 'INLINE_MEDIA_BUDGET_EXCEEDED', freshSessionRecovery: true, dropSession: true, hadSession: false, hadTool: true });
      }
      return { sessionId: 'lane~clean-3', text: 'Overnight loop finished.' };
    },
  });
  assert.equal(res.text, 'Overnight loop finished.');
  assert.equal(dropped, 2);
  assert.deepEqual(recoveredAttempts, [1, 2]);

  // 2. Fresh session with 0 progress must NOT retry (e.g. user attached >24 MiB directly).
  let unrecoverableCalled = 0;
  let freshCalls = 0;
  await assert.rejects(
    runWithFreshSessionRecovery({
      onUnrecoverable: () => { unrecoverableCalled++; },
      run: async () => {
        freshCalls++;
        throw Object.assign(new Error('24 MiB'), { code: 'INLINE_MEDIA_BUDGET_EXCEEDED', freshSessionRecovery: true, dropSession: true, hadSession: false, hadTool: false });
      },
    }),
    /24 MiB/
  );
  assert.equal(freshCalls, 1, 'fresh session with zero progress must not loop');
  assert.equal(unrecoverableCalled, 1);

  // 3. Respects maxRecoveries cap and handoffUnsafe guard.
  let cappedCalls = 0;
  await assert.rejects(
    runWithFreshSessionRecovery({
      maxRecoveries: 2,
      run: async state => {
        cappedCalls++;
        state.didProgress = true;
        throw Object.assign(new Error('24 MiB cap'), { code: 'INLINE_MEDIA_BUDGET_EXCEEDED', freshSessionRecovery: true, dropSession: true, hadSession: false, hadTool: true });
      },
    }),
    /24 MiB cap/
  );
  assert.equal(cappedCalls, 3, '1 initial attempt + 2 recoveries');

  let unsafeCalls = 0;
  await assert.rejects(
    runWithFreshSessionRecovery({
      run: async state => {
        unsafeCalls++;
        state.hadSession = true;
        throw Object.assign(new Error('Process stuck'), { code: 'INLINE_MEDIA_BUDGET_EXCEEDED', freshSessionRecovery: true, handoffUnsafe: true, hadSession: true });
      },
    }),
    /Process stuck/
  );
  assert.equal(unsafeCalls, 1, 'handoffUnsafe must never recover');
});

test('end-to-end ACP media-budget recovery drops poisoned session, builds media-budget checkpoint, and completes in fresh session', async t => {
  const lane = 'fedcba9876543210fedcba98';
  const methodsByAttempt = [];
  const promptsByAttempt = [];
  const f = await acpFixture(t, [
    // Attempt 1: resumed session runs a tool, then hits the 24 MiB inline media budget limit.
    async (msg, { send }) => {
      (methodsByAttempt[0] ??= []).push(msg.method);
      if (msg.method === 'initialize') send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      else if (msg.method === 'session/resume') send({ id: msg.id, result: { sessionId: 'poisoned-sess', configOptions: DEFAULT_CONFIG_OPTIONS } });
      else if (msg.method === 'session/set_config_option') send({ id: msg.id, result: { configOptions: DEFAULT_CONFIG_OPTIONS } });
      else if (msg.method === 'session/prompt') {
        promptsByAttempt.push(msg.params.prompt?.[0]?.text || '');
        send({ method: 'session/update', params: { sessionId: 'poisoned-sess', update: { sessionUpdate: 'tool_call', toolCallId: 'r1', name: 'read_file', kind: 'read', status: 'in_progress', rawInput: { Path: 'E:/KhyraWorkshop/ArtNightOvernight6_510.png' } } } });
        send({ method: 'session/update', params: { sessionId: 'poisoned-sess', update: { sessionUpdate: 'tool_call_update', toolCallId: 'r1', name: 'read_file', kind: 'read', status: 'completed', rawOutput: 'Showing binary file of type image/png' } } });
        send({ method: 'session/update', params: { sessionId: 'poisoned-sess', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: KHYRA_ERROR_333 } } } });
        send({ id: msg.id, result: { stopReason: 'end_turn' } });
      }
    },
    // Attempt 2: brand-new session/new receives the media-budget handoff checkpoint and finishes cleanly.
    async (msg, { send }) => {
      (methodsByAttempt[1] ??= []).push(msg.method);
      if (msg.method === 'initialize') send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      else if (msg.method === 'session/new') send({ id: msg.id, result: { sessionId: 'fresh-sess-2', configOptions: DEFAULT_CONFIG_OPTIONS } });
      else if (msg.method === 'session/set_config_option') send({ id: msg.id, result: { configOptions: DEFAULT_CONFIG_OPTIONS } });
      else if (msg.method === 'session/prompt') {
        promptsByAttempt.push(msg.params.prompt?.[0]?.text || '');
        send({ method: 'session/update', params: { sessionId: 'fresh-sess-2', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Continued cleanly after fresh-session rollover.' } } } });
        send({ id: msg.id, result: { stopReason: 'end_turn' } });
      }
    },
  ]);
  await mkdir(path.join(f.accountsDir, 'antigravity-lanes', lane), { recursive: true });

  const message = {
    id: 'msg-e2e',
    role: 'assistant',
    content: '',
    taskBrief: { phase: 'Lighting pass', summary: 'Checked 8 renders; 2 remaining.' },
  };
  const activity = new RunActivity(message, { conversationId: 'chat-e2e', emit: () => {} });
  f.manager.toolStep = (_state, step) => activity.tool(step);
  f.manager.delta = (state, text, block) => { activity.delta(text, block); state.text = (state.text || '') + text; };

  let savedSession = `${lane}~poisoned-sess`;
  let continuation = '';

  const final = await runWithFreshSessionRecovery({
    onDropSession: () => { savedSession = undefined; },
    onRecover: () => {
      activity.handoff('Reached the 24 MiB inline image limit. Continuing in a fresh session from Exomina’s chat memory.', { discardTail: true });
      continuation = handoffContext(message, { reason: 'media-budget' });
    },
    run: async recoveryState => {
      const sid = recoveryState.forceFreshSession ? undefined : savedSession;
      recoveryState.hadSession = Boolean(sid);
      const r = await f.provider.run(
        { prompt: `Continue overnight render review.${continuation}`, sessionId: sid },
        { conversationId: 'chat-e2e' }
      );
      savedSession = r.sessionId;
      return r;
    },
  });

  assert.equal(final.text, 'Continued cleanly after fresh-session rollover.');
  assert.match(final.sessionId, /~fresh-sess-2$/);
  assert.equal(savedSession, final.sessionId);
  assert.ok(methodsByAttempt[0].includes('session/resume'), 'first attempt resumed the saved session');
  assert.ok(methodsByAttempt[1].includes('session/new') && !methodsByAttempt[1].includes('session/resume'), 'recovery started a fresh ACP session');
  assert.match(promptsByAttempt[1], /24 MiB inline image limit/i, 'recovery prompt explains the media-budget rollover');
  assert.match(promptsByAttempt[1], /Lighting pass/, 'recovery prompt carries the Task Board checkpoint');
  assert.match(promptsByAttempt[1], /ArtNightOvernight6_510\.png/, 'recovery prompt carries recent tool history');
  assert.ok(message.activity.some(step => step.kind === 'status' && step.notice === 'handoff' && /24 MiB/.test(step.text)));
  assert.doesNotMatch(message.content, /agent executor error/);
});
