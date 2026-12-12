import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { PermissionPolicy, normalizeRule, hostAction, permissionRank } from '../desktop/permissions.mjs';
import { createPrivatePathGuard } from '../desktop/private-path-guard.mjs';
import { handleAntigravityAcpPermission, antigravityAcpMessageContent } from '../desktop/antigravity-acp.mjs';
import { BrowserRuntime } from '../desktop/browser-runtime.mjs';
import { projectAllowsProvider, projectProviderBlockReason, normalizeProjectProviders, readProjectContext } from '../desktop/project-context.mjs';
import { fallbackTargets } from '../desktop/model-preferences.mjs';
import { conveneCouncil } from '../desktop/council.mjs';
import { ModelAssist } from '../desktop/model-assist.mjs';

test('Read only mode is a hard ceiling over saved allow rules and per-chat grants', () => {
  const settings = {
    permissionMode: 'read-only',
    permissionRules: [
      normalizeRule({ effect: 'allow', tool: 'browser_open', match: 'https://example.com/*' }),
      normalizeRule({ effect: 'allow', tool: 'workspace_shell', match: 'npm test' }),
      normalizeRule({ effect: 'allow', tool: 'workspace_write', match: '' }),
      normalizeRule({ effect: 'allow', tool: 'image_export', match: '' }),
    ],
  };
  const policy = new PermissionPolicy({ getSettings: () => settings });
  policy.grant('chat-1', { tool: 'browser_open', match: '' });
  policy.grant('chat-1', { tool: 'workspace_shell', match: '' });
  policy.grant('chat-1', { tool: 'image_export', match: '' });
  policy.grant('chat-1', { tool: 'terminal_input', match: '' });

  assert.equal(policy.evaluate(hostAction('browser_open', { url: 'https://example.com/a' }), 'chat-1').decision, 'deny');
  assert.equal(policy.evaluate(hostAction('workspace_shell', { command: 'npm test' }), 'chat-1').decision, 'deny');
  assert.equal(policy.evaluate(hostAction('workspace_write', { path: 'a.txt' }), 'chat-1').decision, 'deny');
  assert.equal(policy.evaluate(hostAction('image_export', { path: 'a.png' }), 'chat-1').decision, 'deny');
  assert.equal(policy.evaluate(hostAction('terminal_input', { id: 't1', text: 'dir' }), 'chat-1').decision, 'deny');

  // Genuine reads and public research remain allowed in read-only (unless explicitly denied).
  assert.equal(policy.evaluate(hostAction('research_search', { source: 'arxiv', query: 'llm' }), 'chat-1').decision, 'allow');
  assert.equal(policy.evaluate(hostAction('terminal_read', { id: 't1' }), 'chat-1').decision, 'allow');
  assert.equal(policy.evaluate(hostAction('terminal_close', { id: 't1' }), 'chat-1').decision, 'allow');

  // Stepping back up to ask restores allow rules and grants.
  settings.permissionMode = 'ask';
  assert.equal(policy.evaluate(hostAction('browser_open', { url: 'https://example.com/a' }), 'chat-1').decision, 'allow');
  assert.ok(permissionRank('read-only') < permissionRank('ask'));
  assert.ok(permissionRank('ask') < permissionRank('auto-edit'));
  assert.ok(permissionRank('auto-edit') < permissionRank('full'));
});

test('hostAction classifies terminal_* tools explicitly', () => {
  assert.equal(hostAction('terminal_open', { title: 'shell' }).kind, 'execute');
  assert.equal(hostAction('terminal_input', { id: 't1', text: 'echo hi' }).kind, 'execute');
  assert.equal(hostAction('terminal_resize', { id: 't1' }).kind, 'execute');
  assert.equal(hostAction('terminal_read', { id: 't1' }).kind, 'read');
  assert.equal(hostAction('terminal_close', { id: 't1' }).kind, 'read');
  assert.equal(hostAction('research_search', { source: 'papers' }).kind, 'read');
  assert.equal(hostAction('image_export', { path: 'assets/frame.png' }).kind, 'write');
});

test('private-path-guard catches relative paths, env vars, and terminal_input targeting Private/accounts', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'exomina-w1-guard-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'Private', 'data');
  const accountsDir = path.join(root, 'Private', 'accounts');
  const workspace = path.join(root, 'Workspace');
  for (const dir of [dataDir, accountsDir, workspace]) await mkdir(dir, { recursive: true });
  await writeFile(path.join(accountsDir, 'secret.json'), '{}', 'utf8');

  const guard = createPrivatePathGuard({
    dataDir,
    privateDirs: [accountsDir],
    env: { EXOMINA_ACC: accountsDir, HOME: root },
  });

  // Relative traversal in workspace_shell
  const relCmd = process.platform === 'win32'
    ? 'Get-Content ..\\Private\\accounts\\secret.json'
    : 'cat ../Private/accounts/secret.json';
  assert.equal(guard.check({
    action: { kind: 'execute', tool: 'workspace_shell', target: relCmd },
    input: { command: relCmd },
    cwd: workspace,
  }).blocked, true);

  // Interactive terminal_input with relative traversal
  assert.equal(guard.check({
    action: { kind: 'execute', tool: 'terminal_input', target: relCmd },
    input: { text: relCmd + '\n' },
    cwd: workspace,
  }).blocked, true);

  // Environment variable reference in shell / terminal_input
  const envCmd = process.platform === 'win32'
    ? 'Get-Content "%EXOMINA_ACC%\\secret.json"'
    : 'cat "$HOME/Private/accounts/secret.json"';
  assert.equal(guard.check({
    action: { kind: 'execute', tool: 'terminal_input', target: envCmd },
    input: { text: envCmd + '\n' },
    cwd: workspace,
  }).blocked, true);

  // Safe workspace command passes
  assert.equal(guard.check({
    action: { kind: 'execute', tool: 'terminal_input', target: 'Get-ChildItem .\\src' },
    input: { text: 'Get-ChildItem .\\src\n' },
    cwd: workspace,
  }).blocked, false);
});

test('Antigravity ACP enforces hostToolsOnly directly and adjusts instructions', async () => {
  let approveCalled = false;
  const manager = {
    platform: 'win32',
    isBrowserEnabled: () => true,
    checkPrivatePath: () => ({ blocked: false }),
    approveDetailed: async () => { approveCalled = true; return { approved: true }; },
  };
  const state = {
    acpSessionId: 's-council',
    conversationId: 'helper-1',
    cancelled: false,
    loading: false,
    noTools: false,
    hostToolsOnly: true,
    acpAllowedMcpTools: new Set(['workspace_read']),
  };
  const options = [{ kind: 'allow_once', optionId: 'allow' }, { kind: 'reject_once', optionId: 'reject' }];

  // Allowed Exomina MCP tool still passes
  const mcpOutcome = await handleAntigravityAcpPermission(manager, 'session/request_permission', {
    sessionId: 's-council',
    toolCall: { name: 'mcp_exomina_workspace_read', kind: 'read', rawInput: { path: 'a.txt' } },
    options,
  }, state, 'C:\\Workspace');
  assert.deepEqual(mcpOutcome, { outcome: { outcome: 'selected', optionId: 'allow' } });

  // Native file read/edit/web tools are blocked directly without calling approveDetailed
  for (const call of [
    { name: 'read_file', kind: 'read', rawInput: { Path: 'C:\\Workspace\\a.txt' } },
    { name: 'edit_file', kind: 'edit', rawInput: { Path: 'C:\\Workspace\\a.txt' } },
    { name: 'search_web', kind: 'fetch', rawInput: { query: 'hello' } },
  ]) {
    const res = await handleAntigravityAcpPermission(manager, 'session/request_permission', {
      sessionId: 's-council', toolCall: call, options,
    }, state, 'C:\\Workspace');
    assert.deepEqual(res, { outcome: { outcome: 'selected', optionId: 'reject' } });
  }
  assert.equal(approveCalled, false);

  const promptText = antigravityAcpMessageContent({ prompt: 'Audit', hostToolsOnly: true }, { imageContext: '' }, { platform: 'win32' });
  assert.match(promptText, /Native file, edit, web and command tools are disabled/);
  assert.doesNotMatch(promptText, /read_file, edit_file, write_file/);
});

test('BrowserRuntime runs read-only snapshots in an isolated world once loaded', async () => {
  const wc = new EventEmitter();
  wc.url = 'https://example.com/';
  wc.loading = false;
  wc.isDestroyed = () => false;
  wc.getBackgroundThrottling = () => true;
  wc.setBackgroundThrottling = () => {};
  let isolatedWorldId = null, mainFrameCalls = 0;
  wc.executeJavaScriptInIsolatedWorld = async (worldId, scripts) => {
    isolatedWorldId = worldId;
    assert.ok(Array.isArray(scripts) && typeof scripts[0]?.code === 'string');
    return JSON.stringify({ url: wc.url, title: 'Isolated', text: 'Safe read', elements: [], readyState: 'complete' });
  };
  wc.mainFrame = {
    executeJavaScript: async () => {
      mainFrameCalls++;
      return JSON.stringify({ url: wc.url, title: 'Main', text: 'Main read', elements: [], readyState: 'interactive' });
    },
  };
  const runtime = new BrowserRuntime({
    wc,
    readState: () => ({ url: wc.url, title: 'Fixture', loading: wc.loading }),
    timeouts: { navigation: 50, read: 50, capture: 50, action: 50 },
  });

  const loadedSnap = await runtime.snapshot(undefined, { include_screenshot: false });
  assert.equal(isolatedWorldId, 1005);
  assert.equal(mainFrameCalls, 0);
  assert.equal(JSON.parse(loadedSnap.content[0].text).text, 'Safe read');

  // While still loading, fall back to non-blocking mainFrame read
  wc.loading = true;
  isolatedWorldId = null;
  const loadingSnap = await runtime.snapshot(undefined, { include_screenshot: false });
  assert.equal(isolatedWorldId, null);
  assert.equal(mainFrameCalls, 1);
  assert.equal(JSON.parse(loadingSnap.content[0].text).text, 'Main read');
  runtime.close();
});

test('per-project provider rules block disallowed providers across fallback, Council and ModelAssist', async () => {
  const project = {
    id: 'p-audit',
    name: 'Exomina Audit',
    instructions: 'Audit carefully.',
    blockedProviders: normalizeProjectProviders(['claude']),
    allowedProviders: [],
  };
  assert.equal(projectAllowsProvider(project, 'antigravity'), true);
  assert.equal(projectAllowsProvider(project, 'claude'), false);
  assert.match(projectProviderBlockReason(project, 'claude'), /Exomina Audit.*blocks Claude/);

  const ctx = await readProjectContext(project, { resolveTarget: async p => p });
  assert.match(ctx, /blocked AIs: Claude/);

  // Fallback skips blocked Claude even when explicitly ordered
  const connections = [
    { id: 'antigravity', connected: true, available: true, supportsTools: true, supportsToolFree: true },
    { id: 'claude', connected: true, available: true, supportsTools: true, supportsToolFree: true },
    { id: 'codex', connected: true, available: true, supportsTools: true, supportsToolFree: true },
  ];
  const models = {
    antigravity: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', isDefault: true }],
    claude: [{ id: 'claude-opus-5-5', label: 'Claude Opus', isDefault: true }],
    codex: [{ id: 'gpt-6-astra', label: 'GPT-6 Astra', isDefault: true }],
  };
  const targets = fallbackTargets({
    preferences: {
      fallback: {
        enabled: true,
        mode: 'ordered',
        targets: [
          { provider: 'claude', model: 'claude-opus-5-5', effort: '' },
          { provider: 'codex', model: 'gpt-6-astra', effort: '' },
        ],
      },
    },
    connections,
    models,
    usage: {},
    current: { provider: 'antigravity', model: 'gemini-4-neon' },
    allowProvider: id => projectAllowsProvider(project, id),
  });
  assert.deepEqual(targets.map(t => t.provider), ['codex']);

  // ModelAssist excludes blocked provider from available() and rejects direct call()
  const usage = {
    antigravity: { fetchStatus: 'ready', updatedAt: new Date().toISOString(), windows: [{ id: 'w', usedPercent: 10 }] },
    claude: { fetchStatus: 'ready', updatedAt: new Date().toISOString(), windows: [{ id: 'w', usedPercent: 10 }] },
    codex: { fetchStatus: 'ready', updatedAt: new Date().toISOString(), windows: [{ id: 'w', usedPercent: 10 }] },
  };
  const run = { message: { id: 'm1', provider: 'antigravity' }, selection: { provider: 'antigravity', model: 'gemini-4-neon' } };
  const called = [];
  const assist = new ModelAssist({
    getConnections: () => connections,
    getUsage: () => usage,
    refreshUsage: async () => {},
    getPreferences: () => ({}),
    getModels: () => models,
    getRun: () => run,
    getChat: () => ({ id: 'c1', projectId: 'p-audit', provider: 'antigravity' }),
    getProject: () => project,
    approve: async () => true,
    execute: async req => { called.push(req.provider); return { text: 'Answer from ' + req.provider }; },
  });
  const avail = assist.available({ conversationId: 'c1' });
  assert.ok(!avail.some(m => m.provider === 'claude'));
  assert.ok(avail.some(m => m.provider === 'codex'));

  await assert.rejects(
    assist.call('model_consult', { provider: 'claude', task: 'Review this' }, 'c1'),
    /Exomina Audit.*blocks Claude/
  );

  // Council skips blocked Claude seat even if explicitly configured
  const notes = [];
  const councilText = await conveneCouncil({
    assist,
    conversationId: 'c1',
    leadProvider: 'antigravity',
    leadModel: 'gemini-4-neon',
    seats: [
      { provider: 'claude', model: 'claude-opus-5-5', effort: '' },
      { provider: 'codex', model: 'gpt-6-astra', effort: '' },
    ],
    request: 'Check this design',
    previous: [],
    allowProvider: id => projectAllowsProvider(project, id),
    blockReason: id => projectProviderBlockReason(project, id),
    note: n => notes.push(n),
  });
  assert.deepEqual(called, ['codex']);
  assert.ok(notes.some(n => n.includes('skipping') && n.includes('blocks Claude')));
  assert.match(councilText, /Answer from codex/);
});
