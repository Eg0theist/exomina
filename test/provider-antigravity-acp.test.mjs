import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtemp, mkdir, readFile, rm, writeFile, symlink, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { AntigravityProvider, resolveAcpModelSelection } from '../desktop/provider-antigravity.mjs';
import { ANTIGRAVITY_ACP_SETTINGS } from '../desktop/antigravity-profile.mjs';
import { ProviderManager } from '../desktop/providers.mjs';
import { createPrivatePathGuard } from '../desktop/private-path-guard.mjs';

const DEFAULT_CONFIG_OPTIONS = [
  {
    id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'gemini-4-neon',
    options: [
      { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
      { value: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
      { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
    ],
  },
  {
    id: 'thought_level', name: 'Thinking Level', category: 'thought_level', type: 'select', currentValue: 'high',
    options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }, { value: 'xhigh', name: 'Extra' }],
  },
];

function fakeAcpChild(handler, { exitCode = 0 } = {}) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.received = [];
  child.responses = new Map();
  let nextServerId = 1000;
  let buf = '';

  const send = obj => child.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n');
  const askClient = (method, params) => new Promise(resolve => {
    const id = nextServerId++;
    child.responses.set(id, resolve);
    send({ id, method, params });
  });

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
      if (msg.id !== undefined && !msg.method && child.responses.has(msg.id)) {
        const resolve = child.responses.get(msg.id);
        child.responses.delete(msg.id);
        resolve(msg);
        continue;
      }
      if (msg.method) {
        Promise.resolve(handler(msg, { send, askClient, child })).catch(err => {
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
    setImmediate(() => { child.emit('exit', exitCode, null); child.emit('close', exitCode, null); });
  };
  return child;
}

async function acpFixture(t, { handler, approveDetailed, browserEnabled = true, additionalWorkspaces = [], platform = 'linux' } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'exomina-agy-acp-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'Private', 'data');
  const accountsDir = path.join(root, 'Private', 'accounts');
  const workspace = path.join(root, 'Workspace');
  const extra = path.join(root, 'Extra');
  for (const dir of [dataDir, accountsDir, workspace, extra]) await mkdir(dir, { recursive: true });

  const guard = createPrivatePathGuard({ dataDir, privateDirs: [accountsDir] });
  const calls = { spawn: [], approvals: [], steps: [], thoughts: [], deltas: [], notices: [], media: [] };
  const child = fakeAcpChild(handler);
  const manager = {
    dataDir: accountsDir,
    workspace,
    platform,
    gateway: { script: path.resolve('desktop', 'mcp-stdio.mjs') },
    prepare: async () => {},
    environment: () => ({}),
    modelCache: new Map(),
    checkPrivatePath: req => guard.check(req),
    isBrowserEnabled: () => browserEnabled,
    getAdditionalWorkspaces: () => additionalWorkspaces,
    approveDetailed: async req => {
      calls.approvals.push(req);
      return approveDetailed ? approveDetailed(req) : { approved: true, scope: 'once' };
    },
    emit: event => {
      if (event.type === 'chat.notice') calls.notices.push(event.text);
      if (event.type === 'chat.media.generated' || event.type === 'chat.image.generated') calls.media.push(event);
    },
    spawn: (exe, args, provider, cwd, env) => { calls.spawn.push({ exe, args, provider, cwd, env }); return child; },
    stopChild: proc => proc.kill(),
    delta: (state, text, block) => { calls.deltas.push({ text, block }); state.text = (state.text || '') + text; },
    thinking: (state, id, text) => { calls.thoughts.push({ id, text }); },
    toolStep: (state, step) => { calls.steps.push(step); },
    callTool: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
  };
  const provider = new AntigravityProvider(manager, { executablePath: process.execPath, transport: 'acp' });
  return { root, dataDir, accountsDir, workspace, extra, guard, calls, child, manager, provider };
}

test('resolveAcpModelSelection maps model, effort and legacy slugs cleanly', () => {
  assert.deepEqual(
    resolveAcpModelSelection(DEFAULT_CONFIG_OPTIONS, 'gemini-4-neon', 'xhigh'),
    { model: null, thoughtLevel: 'xhigh' }
  );
  assert.deepEqual(
    resolveAcpModelSelection(DEFAULT_CONFIG_OPTIONS, 'gemini-3.8-flash-low', undefined),
    { model: 'gemini-3.8-flash', thoughtLevel: 'low' }
  );
  assert.deepEqual(
    resolveAcpModelSelection(DEFAULT_CONFIG_OPTIONS, 'gemini-pro-orchestrator-neon', 'xhigh'),
    { model: 'gemini-pro-orchestrator-neon', thoughtLevel: 'xhigh' }
  );
});

test('ACP turn configures ANTIGRAVITY_ACP_SETTINGS, passes --add-dir, RPC mcpServers, inline images, and enforces permission bridge + Private guard', async t => {
  const permResults = {};
  let observedSettings = null;
  let observedMcpFile = null;
  let observedSessionMcp = null;
  let observedPrompt = null;
  let f;
  f = await acpFixture(t, {
    additionalWorkspaces: ['D:\\voice-lab'],
    browserEnabled: false,
    approveDetailed: async req => ({ approved: req.action.kind !== 'execute', scope: 'once' }),
    handler: async (msg, { send, askClient }) => {
      if (msg.method === 'initialize') {
        const home = f.calls.spawn[0].env.HOME;
        observedSettings = JSON.parse(await readFile(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8'));
        observedMcpFile = JSON.parse(await readFile(path.join(home, '.gemini', 'config', 'mcp_config.json'), 'utf8'));
        send({
          id: msg.id,
          result: {
            protocolVersion: 1,
            agentCapabilities: { loadSession: true, promptCapabilities: { image: true } },
            agentInfo: { name: 'Antigravity ACP Server', version: '1.5.19' },
          },
        });
      } else if (msg.method === 'session/new') {
        observedSessionMcp = msg.params.mcpServers;
        send({ id: msg.id, result: { sessionId: 'acp-sess-1', configOptions: DEFAULT_CONFIG_OPTIONS } });
      } else if (msg.method === 'session/set_config_option') {
        send({ id: msg.id, result: { configOptions: DEFAULT_CONFIG_OPTIONS } });
      } else if (msg.method === 'session/prompt') {
        observedPrompt = msg.params.prompt;
        send({ method: 'session/update', params: { sessionId: 'acp-sess-1', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Checking tools.' } } } });
        send({ method: 'session/update', params: { sessionId: 'acp-sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Intermediate note.' } } } });

        // 1a. Exomina MCP call (lazy call_mcp_tool) -> auto-allowed without double-prompting approveDetailed
        permResults.exominaMcp = await askClient('session/request_permission', {
          sessionId: 'acp-sess-1',
          toolCall: { toolCallId: 'c1', name: 'call_mcp_tool', kind: 'execute', rawInput: { ServerName: 'exomina', ToolName: 'memory_note', Arguments: {} } },
          options: [{ kind: 'allow_once', optionId: 'allow' }, { kind: 'reject_once', optionId: 'reject' }],
        });

        // 1b. Exomina MCP call (direct RPC mcp_exomina_<name>) -> auto-allowed without double-prompting approveDetailed
        permResults.exominaDirectMcp = await askClient('session/request_permission', {
          sessionId: 'acp-sess-1',
          toolCall: { toolCallId: 'c1b', name: 'mcp_exomina_memory_note', kind: 'execute', rawInput: { text: 'saved' } },
          options: [{ kind: 'allow_once', optionId: 'allow' }, { kind: 'reject_once', optionId: 'reject' }],
        });

        // 2. Private/accounts read -> hard-blocked BEFORE approveDetailed
        permResults.privateRead = await askClient('session/request_permission', {
          sessionId: 'acp-sess-1',
          toolCall: { toolCallId: 'c2', name: 'read_file', kind: 'read', title: 'File tokens.json', rawInput: { Path: path.join(f.accountsDir, 'tokens.json') }, locations: [{ path: path.join(f.accountsDir, 'tokens.json') }] },
          options: [{ kind: 'allow_once', optionId: 'allow' }, { kind: 'reject_once', optionId: 'reject' }],
        });

        // 3. Ordinary edit inside workspace -> routes to approveDetailed and allowed once
        permResults.workspaceEdit = await askClient('session/request_permission', {
          sessionId: 'acp-sess-1',
          toolCall: { toolCallId: 'c3', name: 'edit_file', kind: 'edit', title: 'File app.js', rawInput: { Path: path.join(f.workspace, 'app.js') }, content: [{ type: 'diff', oldText: 'a', newText: 'b' }] },
          options: [{ kind: 'allow_once', optionId: 'allow' }, { kind: 'allow_always', optionId: 'always' }, { kind: 'reject_once', optionId: 'reject' }],
        });

        // 4. Native fetch while browserEnabled is false -> rejected without calling approveDetailed
        permResults.browserOffFetch = await askClient('session/request_permission', {
          sessionId: 'acp-sess-1',
          toolCall: { toolCallId: 'c4', name: 'search_web', kind: 'fetch', title: 'Search web', rawInput: { query: 'test' } },
          options: [{ kind: 'allow_once', optionId: 'allow' }, { kind: 'reject_once', optionId: 'reject' }],
        });

        // 5. Native ask_question -> rejected so Exomina question card is used
        permResults.nativeQuestion = await askClient('session/request_permission', {
          sessionId: 'acp-sess-1',
          toolCall: { toolCallId: 'c5', name: 'ask_question', kind: 'other', title: 'Ask question', rawInput: {} },
          options: [{ kind: 'allow_once', optionId: 'allow' }, { kind: 'reject_once', optionId: 'reject' }],
        });

        // 6. Native command on non-Windows declined by approveDetailed -> reject_once
        permResults.deniedCmd = await askClient('session/request_permission', {
          sessionId: 'acp-sess-1',
          toolCall: { toolCallId: 'c6', name: 'run_command', kind: 'execute', title: 'Run cmd', rawInput: { CommandLine: 'rm -rf foo' } },
          options: [{ kind: 'allow_once', optionId: 'allow' }, { kind: 'reject_once', optionId: 'reject' }],
        });

        send({ method: 'session/update', params: { sessionId: 'acp-sess-1', update: { sessionUpdate: 'tool_call', toolCallId: 'c1b', name: 'mcp_exomina_memory_note', kind: 'execute', status: 'in_progress', rawInput: { text: 'saved' } } } });
        send({ method: 'session/update', params: { sessionId: 'acp-sess-1', update: { sessionUpdate: 'tool_call', toolCallId: 'c3', name: 'edit_file', kind: 'edit', status: 'in_progress', rawInput: { Path: path.join(f.workspace, 'app.js') } } } });
        send({ method: 'session/update', params: { sessionId: 'acp-sess-1', update: { sessionUpdate: 'tool_call_update', toolCallId: 'c3', name: 'edit_file', kind: 'edit', status: 'completed', rawOutput: 'Edited ok' } } });
        send({ method: 'session/update', params: { sessionId: 'acp-sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Final answer.' } } } });
        send({ id: msg.id, result: { stopReason: 'end_turn' } });
      }
    },
  });

  const state = { conversationId: 'chat-acp-1', toolDefinitions: [{ name: 'memory_note', inputSchema: { type: 'object' } }] };
  const res = await f.provider.run({
    prompt: 'Edit app.js',
    model: 'gemini-3.8-flash',
    effort: 'xhigh',
    images: [{ mimeType: 'image/png', dataBase64: 'cGl4ZWxz' }],
  }, state);

  assert.equal(res.text, 'Final answer.');
  assert.match(res.sessionId, /^[a-f0-9]{24}~acp-sess-1$/);

  // Spawned agy acp --stdio with --add-dir
  const spawnArgs = f.calls.spawn[0].args;
  assert.equal(spawnArgs[0], 'acp');
  assert.ok(spawnArgs.includes('--stdio'));
  assert.equal(spawnArgs[spawnArgs.indexOf('--add-dir') + 1], 'D:\\voice-lab');

  // Settings leave read_file/write_file enabled under ask; MCP is passed via ACP RPC mcpServers (empty mcp_config.json prevents duplicate spawns)
  assert.deepEqual(observedSettings, ANTIGRAVITY_ACP_SETTINGS);
  assert.ok(!observedSettings.permissions.deny.includes('read_file(*)'));
  assert.ok(!observedSettings.permissions.deny.includes('write_file(*)'));
  assert.deepEqual(observedMcpFile, { mcpServers: {} });
  assert.equal(observedSessionMcp.length, 1);
  assert.equal(observedSessionMcp[0].name, 'exomina');
  assert.equal(observedSessionMcp[0].command, process.execPath);
  assert.ok(observedSessionMcp[0].env.some(entry => entry.name === 'ELECTRON_RUN_AS_NODE' && entry.value === '1'));

  // Native inline image sent on session/prompt
  assert.equal(observedPrompt.length, 2);
  assert.deepEqual(observedPrompt[1], { type: 'image', data: 'cGl4ZWxz', mimeType: 'image/png' });

  // Permission bridge verdicts
  assert.equal(permResults.exominaMcp.result.outcome.optionId, 'allow');
  assert.equal(permResults.exominaDirectMcp.result.outcome.optionId, 'allow');
  assert.equal(permResults.privateRead.result.outcome.optionId, 'reject');
  assert.equal(permResults.workspaceEdit.result.outcome.optionId, 'allow');
  assert.equal(permResults.browserOffFetch.result.outcome.optionId, 'reject');
  assert.equal(permResults.nativeQuestion.result.outcome.optionId, 'reject');
  assert.equal(permResults.deniedCmd.result.outcome.optionId, 'reject');

  // Only workspaceEdit and deniedCmd reached approveDetailed (not exomina MCP, Private read, browserOff, or ask_question!)
  assert.equal(f.calls.approvals.length, 2);
  assert.equal(f.calls.approvals[0].action.kind, 'write');
  assert.equal(f.calls.approvals[1].action.kind, 'execute');

  // Direct mcp_exomina_* step names normalize cleanly to the Exomina tool name
  assert.equal(f.calls.steps[0].name, 'memory_note');

  // Thoughts streamed natively and intermediate pre-tool text separated from final reply
  assert.equal(f.calls.thoughts.length, 1);
  assert.equal(f.calls.thoughts[0].text, 'Checking tools.');
  assert.deepEqual(state.cutNotes, ['Intermediate note.']);
});

test('ACP session/resume falls back cleanly to session/new if old session fails to resume', async t => {
  const methods = [];
  const f = await acpFixture(t, {
    handler: async (msg, { send }) => {
      methods.push(msg.method);
      if (msg.method === 'initialize') send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      else if (msg.method === 'session/resume') send({ id: msg.id, error: { code: -32001, message: 'Session not found' } });
      else if (msg.method === 'session/new') send({ id: msg.id, result: { sessionId: 'fresh-acp-2', configOptions: DEFAULT_CONFIG_OPTIONS } });
      else if (msg.method === 'session/prompt') {
        send({ method: 'session/update', params: { sessionId: 'fresh-acp-2', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Recovered.' } } } });
        send({ id: msg.id, result: { stopReason: 'end_turn' } });
      }
    },
  });
  const lane = '0123456789abcdef01234567';
  await mkdir(path.join(f.accountsDir, 'antigravity-lanes', lane), { recursive: true });
  const res = await f.provider.run({ prompt: 'Continue', sessionId: `${lane}~old-headless-id` }, { conversationId: 'chat-resume' });
  assert.equal(res.text, 'Recovered.');
  assert.equal(res.sessionId, `${lane}~fresh-acp-2`);
  assert.ok(methods.includes('session/resume') && methods.includes('session/new'));
});

test('ProviderManager defaults interactive Antigravity adapter to ACP transport', t => {
  const dataDir = path.join(tmpdir(), `exomina-pm-acp-${randomUUID()}`);
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const pm = new ProviderManager({ dataDir, workspace: path.join(dataDir, 'workspace') });
  t.after(() => pm.close());
  assert.equal(pm.adapters.get('antigravity').transport, 'acp');
});
test('ACP call_mcp_tool shortcut applies only to tools in this run allowlist and session/resume propagates auth errors', async t => {
  let unknownPerm = null;
  const f1 = await acpFixture(t, {
    approveDetailed: async () => ({ approved: false, scope: 'deny' }),
    handler: async (msg, { send, askClient }) => {
      if (msg.method === 'initialize') send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      else if (msg.method === 'session/new') send({ id: msg.id, result: { sessionId: 's-acl', configOptions: DEFAULT_CONFIG_OPTIONS } });
      else if (msg.method === 'session/prompt') {
        unknownPerm = await askClient('session/request_permission', {
          sessionId: 's-acl',
          toolCall: { toolCallId: 'u1', name: 'call_mcp_tool', kind: 'execute', rawInput: { ServerName: 'exomina', ToolName: 'unlisted_tool', Arguments: {} } },
          options: [{ kind: 'allow_once', optionId: 'allow' }, { kind: 'reject_once', optionId: 'reject' }],
        });
        send({ id: msg.id, result: { stopReason: 'end_turn' } });
      }
    },
  });
  await f1.provider.run({ prompt: 'test' }, { conversationId: 'chat-acl', toolDefinitions: [{ name: 'memory_note', inputSchema: { type: 'object' } }] });
  assert.equal(unknownPerm.result.outcome.optionId, 'reject');
  assert.equal(f1.calls.approvals.length, 1, 'non-allowlisted tool fell through to approveDetailed instead of bypassing');

  const f2 = await acpFixture(t, {
    handler: async (msg, { send }) => {
      if (msg.method === 'initialize') send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      else if (msg.method === 'session/resume') send({ id: msg.id, error: { code: -32000, message: 'Authentication required' } });
    },
  });
  const lane = 'fedcba9876543210fedcba98';
  await mkdir(path.join(f2.accountsDir, 'antigravity-lanes', lane), { recursive: true });
  await assert.rejects(
    f2.provider.run({ prompt: 'hi', sessionId: `${lane}~auth-sess` }, { conversationId: 'chat-auth' }),
    /not signed in/i
  );
});

test('ACP passes Exomina mcpServers on session/resume and blocks native run_command on Windows while allowing mcp_exomina_workspace_shell', async t => {
  let resumeMcpServers = null;
  let promptText = '';
  const perms = {};
  const f = await acpFixture(t, {
    platform: 'win32',
    approveDetailed: async () => ({ approved: true, scope: 'once' }),
    handler: async (msg, { send, askClient }) => {
      if (msg.method === 'initialize') send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      else if (msg.method === 'session/resume') {
        resumeMcpServers = msg.params.mcpServers;
        send({ id: msg.id, result: { sessionId: msg.params.sessionId, configOptions: DEFAULT_CONFIG_OPTIONS } });
      } else if (msg.method === 'session/prompt') {
        promptText = msg.params.prompt?.[0]?.text || '';
        perms.nativeShell = await askClient('session/request_permission', {
          sessionId: msg.params.sessionId,
          toolCall: { toolCallId: 'w1', name: 'run_command', kind: 'execute', title: 'Run cmd', rawInput: { CommandLine: 'echo hi' } },
          options: [{ kind: 'allow_once', optionId: 'allow' }, { kind: 'reject_once', optionId: 'reject' }],
        });
        perms.unlistedDirect = await askClient('session/request_permission', {
          sessionId: msg.params.sessionId,
          toolCall: { toolCallId: 'w2', name: 'mcp_exomina_not_allowed', kind: 'execute', rawInput: {} },
          options: [{ kind: 'allow_once', optionId: 'allow' }, { kind: 'reject_once', optionId: 'reject' }],
        });
        perms.managedShell = await askClient('session/request_permission', {
          sessionId: msg.params.sessionId,
          toolCall: { toolCallId: 'w3', name: 'mcp_exomina_workspace_shell', kind: 'execute', rawInput: { command: 'echo hi' } },
          options: [{ kind: 'allow_once', optionId: 'allow' }, { kind: 'reject_once', optionId: 'reject' }],
        });
        perms.nativeRead = await askClient('session/request_permission', {
          sessionId: msg.params.sessionId,
          toolCall: { toolCallId: 'w4', name: 'read_file', kind: 'read', rawInput: { Path: path.join(f.workspace, 'note.txt') } },
          options: [{ kind: 'allow_once', optionId: 'allow' }, { kind: 'reject_once', optionId: 'reject' }],
        });
        send({ method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } } } });
        send({ id: msg.id, result: { stopReason: 'end_turn' } });
      }
    },
  });
  const lane = '11223344556677889900aabb';
  await mkdir(path.join(f.accountsDir, 'antigravity-lanes', lane), { recursive: true });
  const res = await f.provider.run(
    { prompt: 'Check files', sessionId: `${lane}~resumed-win-1` },
    { conversationId: 'chat-win-resume', toolDefinitions: [{ name: 'workspace_shell', inputSchema: { type: 'object' } }, { name: 'followup_update', inputSchema: { type: 'object' } }] }
  );
  assert.equal(res.text, 'Done.');
  assert.equal(resumeMcpServers.length, 1);
  assert.equal(resumeMcpServers[0].name, 'exomina');
  assert.match(promptText, /Do not call native run_command on Windows/i);
  assert.equal(perms.nativeShell.result.outcome.optionId, 'reject', 'native run_command must be rejected on Windows to prevent popup console windows');
  assert.equal(perms.managedShell.result.outcome.optionId, 'allow', 'Exomina MCP workspace_shell is allowed');
  assert.equal(perms.nativeRead.result.outcome.optionId, 'allow', 'native read_file stays enabled on Windows');
  assert.equal(f.calls.approvals.length, 2, 'only unlisted direct MCP tool and native read_file reached approveDetailed (not blocked run_command or allowlisted workspace_shell)');
  assert.ok(f.calls.notices.some(n => /workspace_shell/i.test(n)));
});

const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jS1cAAAAASUVORK5CYII=', 'base64');
const TINY_PNG_ALT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('ACP captures images generated in the lane brain folder, skips stale/private/redirected files, and deduplicates inline media', async t => {
  let promptText = '';
  let f;
  const stateRef = { conversationId: 'chat-acp-img', toolDefinitions: [{ name: 'memory_note', inputSchema: { type: 'object' } }] };
  f = await acpFixture(t, {
    platform: 'win32',
    handler: async (msg, { send }) => {
      if (msg.method === 'initialize') {
        send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
      } else if (msg.method === 'session/resume') {
        send({ id: msg.id, error: { code: -32001, message: 'Session not found' } });
      } else if (msg.method === 'session/new') {
        send({ id: msg.id, result: { sessionId: 'acp-img-1', configOptions: DEFAULT_CONFIG_OPTIONS } });
      } else if (msg.method === 'session/set_config_option') {
        send({ id: msg.id, result: { configOptions: DEFAULT_CONFIG_OPTIONS } });
      } else if (msg.method === 'session/prompt') {
        promptText = msg.params.prompt?.[0]?.text || '';
        const home = f.calls.spawn[0].env.HOME;
        const brain = path.join(home, '.gemini', 'antigravity-cli', 'brain');
        const subDir = path.join(brain, '049e572d-6bd4-4229-9951-bf2c3a4aa33a');
        const sysDir = path.join(brain, '049e572d-6bd4-4229-9951-bf2c3a4aa33a', '.system_generated');
        const scratchDir = path.join(brain, '049e572d-6bd4-4229-9951-bf2c3a4aa33a', 'scratch');
        await mkdir(sysDir, { recursive: true });
        await mkdir(scratchDir, { recursive: true });

        // Generated image created by the image-generator subagent during this turn
        const generated = path.join(subDir, 'nb3_transparency_test_icon.png');
        await writeFile(generated, TINY_PNG);

        // Files that MUST NOT be published: internal .system_generated, scratch, non-image, symlink, hardlink
        await writeFile(path.join(sysDir, 'internal.png'), TINY_PNG_ALT);
        await writeFile(path.join(scratchDir, 'temp.png'), TINY_PNG_ALT);
        await writeFile(path.join(subDir, 'notes.txt'), 'not an image');
        const outside = path.join(f.accountsDir, 'secret-token.png');
        await writeFile(outside, TINY_PNG_ALT);
        await link(outside, path.join(subDir, 'hardlink.png'));
        await symlink(f.accountsDir, path.join(subDir, 'escape-link'), process.platform === 'win32' ? 'junction' : 'dir');

        send({
          method: 'session/update',
          params: {
            sessionId: 'acp-img-1',
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: 'img-1',
              name: 'invoke_subagent',
              kind: 'other',
              status: 'in_progress',
              rawInput: { TypeName: 'image-generator', Role: 'Icon Tester', Prompt: 'Generate icon' },
            },
          },
        });
        // Also send the exact same image inline to verify SHA-256 deduplication across inline + disk
        send({
          method: 'session/update',
          params: {
            sessionId: 'acp-img-1',
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'img-1',
              name: 'invoke_subagent',
              kind: 'other',
              status: 'completed',
              content: [{ type: 'image', mimeType: 'image/png', data: TINY_PNG.toString('base64') }],
              rawOutput: generated,
            },
          },
        });
        // Plus a second distinct generated image written only to disk (no inline payload)
        await writeFile(path.join(subDir, 'nb3_second_variant.png'), TINY_PNG_ALT);
        // Simulate mid-turn image_inspect calling flushGeneratedMedia before session/prompt ends
        await stateRef.flushGeneratedMedia({ force: true });
        assert.equal(f.calls.media.length, 2, 'mid-turn flush must publish newly generated disk image immediately');
        send({ method: 'session/update', params: { sessionId: 'acp-img-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Generated two test icons.' } } } });
        send({ id: msg.id, result: { stopReason: 'end_turn' } });
      }
    },
  });

  // Seed a pre-existing image in the lane brain folder before the turn starts; it must NOT be re-published.
  const lane = 'aabbccddeeff001122334455';
  const staleDir = path.join(f.accountsDir, 'antigravity-lanes', lane, '.gemini', 'antigravity-cli', 'brain', 'old-conv');
  await mkdir(staleDir, { recursive: true });
  await writeFile(path.join(staleDir, 'stale.png'), TINY_PNG_ALT);

  // Use a fresh run on that existing lane (via sessionId pointing at the lane)
  const res = await f.provider.run(
    { prompt: 'Generate an icon', sessionId: `${lane}~missing-old-session` },
    stateRef
  );

  assert.equal(res.text, 'Generated two test icons.');
  assert.match(promptText, /image-generator/i);
  assert.match(promptText, /do not link/i);

  // Wait: stale.png was ignored, internal/scratch/hardlink/symlink were ignored, and the inline + disk duplicate was emitted once.
  assert.equal(f.calls.media.length, 2, 'should emit exactly the two distinct generated images');
  assert.equal(f.calls.media[0].type, 'chat.media.generated');
  assert.equal(f.calls.media[0].provider, 'antigravity');
  assert.equal(f.calls.media[0].conversationId, 'chat-acp-img');
  assert.equal(f.calls.media[0].mimeType, 'image/png');
  const emittedSet = new Set(f.calls.media.map(item => item.dataBase64));
  assert.ok(emittedSet.has(TINY_PNG.toString('base64')));
  assert.ok(emittedSet.has(TINY_PNG_ALT.toString('base64')));
});

test('ACP does not publish brain images when no image-generation tool ran or in hostToolsOnly mode', async t => {
  let f;
  f = await acpFixture(t, {
    handler: async (msg, { send }) => {
      if (msg.method === 'initialize') send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      else if (msg.method === 'session/new') send({ id: msg.id, result: { sessionId: 'acp-noimg-1', configOptions: DEFAULT_CONFIG_OPTIONS } });
      else if (msg.method === 'session/set_config_option') send({ id: msg.id, result: { configOptions: DEFAULT_CONFIG_OPTIONS } });
      else if (msg.method === 'session/prompt') {
        const home = f.calls.spawn[0].env.HOME;
        const dir = path.join(home, '.gemini', 'antigravity-cli', 'brain', 'conv-1');
        await mkdir(dir, { recursive: true });
        await writeFile(path.join(dir, 'unrelated.png'), TINY_PNG);
        send({ method: 'session/update', params: { sessionId: 'acp-noimg-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Plain reply.' } } } });
        send({ id: msg.id, result: { stopReason: 'end_turn' } });
      }
    },
  });

  await f.provider.run({ prompt: 'Hello' }, { conversationId: 'chat-plain' });
  assert.equal(f.calls.media.length, 0);

  // hostToolsOnly turns must never publish inline or disk media even if the runtime emits them
  let f2;
  f2 = await acpFixture(t, {
    handler: async (msg, { send }) => {
      if (msg.method === 'initialize') send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      else if (msg.method === 'session/new') send({ id: msg.id, result: { sessionId: 'acp-hostonly-1', configOptions: DEFAULT_CONFIG_OPTIONS } });
      else if (msg.method === 'session/set_config_option') send({ id: msg.id, result: { configOptions: DEFAULT_CONFIG_OPTIONS } });
      else if (msg.method === 'session/prompt') {
        const home = f2.calls.spawn[0].env.HOME;
        const dir = path.join(home, '.gemini', 'antigravity-cli', 'brain', 'conv-hostonly');
        await mkdir(dir, { recursive: true });
        await writeFile(path.join(dir, 'blocked.png'), TINY_PNG);
        send({
          method: 'session/update',
          params: {
            sessionId: 'acp-hostonly-1',
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: 'ho-1',
              name: 'generate_image',
              status: 'completed',
              content: [{ type: 'image', mimeType: 'image/png', data: TINY_PNG.toString('base64') }],
            },
          },
        });
        send({ method: 'session/update', params: { sessionId: 'acp-hostonly-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Restricted.' } } } });
        send({ id: msg.id, result: { stopReason: 'end_turn' } });
      }
    },
  });
  await f2.provider.run({ prompt: 'Audit', hostToolsOnly: true }, { conversationId: 'chat-hostonly' });
  assert.equal(f2.calls.media.length, 0);
});

test('a delegated worker on host tools hands generated images back only when capture is requested, never for a Council seat', async t => {
  const run = async (options, tag) => {
    let f;
    f = await acpFixture(t, {
      handler: async (msg, { send }) => {
        if (msg.method === 'initialize') send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
        else if (msg.method === 'session/new') send({ id: msg.id, result: { sessionId: 'acp-' + tag, configOptions: DEFAULT_CONFIG_OPTIONS } });
        else if (msg.method === 'session/set_config_option') send({ id: msg.id, result: { configOptions: DEFAULT_CONFIG_OPTIONS } });
        else if (msg.method === 'session/prompt') {
          const dir = path.join(f.calls.spawn[0].env.HOME, '.gemini', 'antigravity-cli', 'brain', 'conv-' + tag);
          await mkdir(dir, { recursive: true });
          await writeFile(path.join(dir, 'plate.png'), TINY_PNG);
          send({ method: 'session/update', params: { sessionId: 'acp-' + tag, update: { sessionUpdate: 'tool_call', toolCallId: 'd-1', name: 'generate_image', status: 'completed' } } });
          send({ id: msg.id, result: { stopReason: 'end_turn' } });
        }
      },
    });
    await f.provider.run({ prompt: 'Make a plate', hostToolsOnly: true, ...options }, { conversationId: 'helper-' + tag });
    return f.calls.media;
  };
  const handed = await run({ captureGeneratedMedia: true }, 'delegate');
  assert.equal(handed.length, 1);
  assert.equal(handed[0].conversationId, 'helper-delegate');
  assert.equal((await run({}, 'plain')).length, 0);
  assert.equal((await run({ captureGeneratedMedia: true, councilSeat: true }, 'seat')).length, 0);
});

test('ACP allows read_file only for this lane’s allowlisted Exomina MCP schema files and blocks every Private escape', async t => {
  const perms = {};
  let f;
  const runCase = async ({ hostToolsOnly = false } = {}) => {
    const out = {};
    f = await acpFixture(t, {
      platform: 'win32',
      approveDetailed: async () => ({ approved: true, scope: 'once' }),
      handler: async (msg, { send, askClient }) => {
        if (msg.method === 'initialize') send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
        else if (msg.method === 'session/new') send({ id: msg.id, result: { sessionId: 'acp-schema-1', configOptions: DEFAULT_CONFIG_OPTIONS } });
        else if (msg.method === 'session/set_config_option') send({ id: msg.id, result: { configOptions: DEFAULT_CONFIG_OPTIONS } });
        else if (msg.method === 'session/prompt') {
          const home = f.calls.spawn[0].env.HOME;
          const schemaDir = path.join(home, '.gemini', 'antigravity-cli', 'mcp', 'exomina');
          const otherMcpDir = path.join(home, '.gemini', 'antigravity-cli', 'mcp', 'other');
          const nestedDir = path.join(schemaDir, 'sub');
          const otherLaneDir = path.join(f.accountsDir, 'antigravity-lanes', '000000000000000000000001', '.gemini', 'antigravity-cli', 'mcp', 'exomina');
          for (const dir of [schemaDir, otherMcpDir, nestedDir, otherLaneDir]) await mkdir(dir, { recursive: true });

          const shellSchema = path.join(schemaDir, 'workspace_shell.json');
          const instructions = path.join(schemaDir, 'instructions.md');
          const unlistedSchema = path.join(schemaDir, 'unlisted_tool.json');
          const otherServerSchema = path.join(otherMcpDir, 'workspace_shell.json');
          const nestedSchema = path.join(nestedDir, 'workspace_shell.json');
          const otherLaneSchema = path.join(otherLaneDir, 'workspace_shell.json');
          const secretFile = path.join(f.accountsDir, 'secret-token.json');
          await writeFile(shellSchema, '{"name":"workspace_shell"}', 'utf8');
          await writeFile(instructions, '# Exomina MCP', 'utf8');
          await writeFile(unlistedSchema, '{"name":"unlisted_tool"}', 'utf8');
          await writeFile(otherServerSchema, '{}', 'utf8');
          await writeFile(nestedSchema, '{}', 'utf8');
          await writeFile(otherLaneSchema, '{}', 'utf8');
          await writeFile(secretFile, '{"token":"secret"}', 'utf8');

          const hardlinkedSchema = path.join(schemaDir, 'app_inspect.json');
          await link(secretFile, hardlinkedSchema);
          const symlinkedSchema = path.join(schemaDir, 'outcome_verify.json');
          try { await symlink(secretFile, symlinkedSchema); } catch { /* symlink privilege may be absent */ }

          const slashSchema = process.platform === 'win32' ? '/' + shellSchema.replace(/\\/g, '/') : shellSchema;
          const options = [{ kind: 'allow_once', optionId: 'allow' }, { kind: 'reject_once', optionId: 'reject' }];
          const ask = (id, toolCall) => askClient('session/request_permission', { sessionId: 'acp-schema-1', toolCall: { toolCallId: id, ...toolCall }, options });

          out.allowedSchema = await ask('s1', { name: 'read_file', kind: 'read', rawInput: { Path: shellSchema, StartLine: 1, EndLine: 100 }, locations: [{ path: slashSchema }] });
          out.allowedInstructions = await ask('s2', { name: 'read_file', kind: 'read', rawInput: { Path: instructions }, locations: [{ path: instructions }] });
          out.missingAllowed = await ask('s3', { name: 'read_file', kind: 'read', rawInput: { Path: path.join(schemaDir, 'memory_note.json') } });
          out.unlisted = await ask('s4', { name: 'read_file', kind: 'read', rawInput: { Path: unlistedSchema } });
          out.otherServer = await ask('s5', { name: 'read_file', kind: 'read', rawInput: { Path: otherServerSchema } });
          out.settingsFile = await ask('s6', { name: 'read_file', kind: 'read', rawInput: { Path: path.join(home, '.gemini', 'antigravity-cli', 'settings.json') } });
          out.traversal = await ask('s7', { name: 'read_file', kind: 'read', rawInput: { Path: path.join(schemaDir, '..', '..', 'settings.json') } });
          out.nested = await ask('s8', { name: 'read_file', kind: 'read', rawInput: { Path: nestedSchema } });
          out.otherLane = await ask('s9', { name: 'read_file', kind: 'read', rawInput: { Path: otherLaneSchema } });
          out.editSchema = await ask('s10', { name: 'edit_file', kind: 'edit', rawInput: { Path: shellSchema, Target: 'a', Replacement: 'b' } });
          out.hardlink = await ask('s11', { name: 'read_file', kind: 'read', rawInput: { Path: hardlinkedSchema } });
          out.mismatchLoc = await ask('s12', { name: 'read_file', kind: 'read', rawInput: { Path: shellSchema }, locations: [{ path: secretFile }] });
          out.extraKey = await ask('s13', { name: 'read_file', kind: 'read', rawInput: { Path: shellSchema, OtherPath: secretFile } });
          if (await readFile(symlinkedSchema, 'utf8').then(() => true, () => false)) {
            out.symlink = await ask('s14', { name: 'read_file', kind: 'read', rawInput: { Path: symlinkedSchema } });
          }

          send({ method: 'session/update', params: { sessionId: 'acp-schema-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Checked.' } } } });
          send({ id: msg.id, result: { stopReason: 'end_turn' } });
        }
      },
    });
    const res = await f.provider.run(
      { prompt: 'Read tool schemas', hostToolsOnly },
      {
        conversationId: hostToolsOnly ? 'chat-schema-hostonly' : 'chat-schema-normal',
        toolDefinitions: [
          { name: 'workspace_shell', inputSchema: { type: 'object' } },
          { name: 'memory_note', inputSchema: { type: 'object' } },
          { name: 'app_inspect', inputSchema: { type: 'object' } },
          { name: 'outcome_verify', inputSchema: { type: 'object' } },
        ],
      }
    );
    assert.equal(res.text, 'Checked.');
    return { out, approvals: f.calls.approvals };
  };

  for (const hostToolsOnly of [false, true]) {
    const { out, approvals } = await runCase({ hostToolsOnly });
    perms[hostToolsOnly ? 'hostOnly' : 'normal'] = out;
    assert.equal(out.allowedSchema.result.outcome.optionId, 'allow', `allowlisted schema must be allowed (hostToolsOnly=${hostToolsOnly})`);
    assert.equal(out.allowedInstructions.result.outcome.optionId, 'allow', `instructions.md must be allowed (hostToolsOnly=${hostToolsOnly})`);
    assert.equal(out.missingAllowed.result.outcome.optionId, 'allow', `nonexistent allowlisted schema in verified dir avoids batch cancellation (hostToolsOnly=${hostToolsOnly})`);
    for (const deniedKey of ['unlisted', 'otherServer', 'settingsFile', 'traversal', 'nested', 'otherLane', 'editSchema', 'hardlink', 'mismatchLoc', 'extraKey']) {
      assert.equal(out[deniedKey].result.outcome.optionId, 'reject', `${deniedKey} must be rejected (hostToolsOnly=${hostToolsOnly})`);
    }
    if (out.symlink) {
      assert.equal(out.symlink.result.outcome.optionId, 'reject', `symlink must be rejected (hostToolsOnly=${hostToolsOnly})`);
    }
    assert.equal(approvals.length, 0, `no schema read or blocked Private read should reach approveDetailed (hostToolsOnly=${hostToolsOnly})`);
  }
});
