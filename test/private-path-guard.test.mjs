import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createPrivatePathGuard } from '../desktop/private-path-guard.mjs';
import { acpAction } from '../desktop/permissions.mjs';
import { AcpProvider } from '../desktop/provider-acp.mjs';

async function setup(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'exomina-privguard-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'Private', 'data');
  const accountsDir = path.join(root, 'Private', 'accounts');
  const workspace = path.join(root, 'Workspace');
  const defaultWs = path.join(dataDir, 'workspace');
  const extraProj = path.join(root, 'Source');
  for (const dir of [dataDir, accountsDir, workspace, defaultWs, extraProj]) {
    await mkdir(dir, { recursive: true });
  }
  await writeFile(path.join(accountsDir, 'tokens.json'), '{"secret":true}', 'utf8');
  await writeFile(path.join(dataDir, 'state.json'), '{"ok":true}', 'utf8');
  await writeFile(path.join(defaultWs, 'ok.txt'), 'allowed', 'utf8');
  await writeFile(path.join(extraProj, 'app.mjs'), 'export const x = 1;', 'utf8');
  const guard = createPrivatePathGuard({ dataDir, privateDirs: [accountsDir] });
  return { root, dataDir, accountsDir, workspace, defaultWs, extraProj, guard };
}

test('blocks native Claude, Codex, Muse and Antigravity file reads/writes inside Private/accounts and Private/data', async t => {
  const { dataDir, accountsDir, workspace, extraProj, guard } = await setup(t);

  // Claude Read
  assert.equal(guard.check({
    action: { kind: 'read', tool: 'claude.Read', target: path.join(accountsDir, 'tokens.json') },
    input: { file_path: path.join(accountsDir, 'tokens.json') },
    cwd: workspace,
  }).blocked, true);

  // Antigravity ACP read with leading slash Windows path and Path key
  const slashPath = process.platform === 'win32'
    ? '/' + path.join(accountsDir, 'tokens.json').replace(/\\/g, '/')
    : path.join(accountsDir, 'tokens.json');
  assert.equal(guard.check({
    action: { kind: 'read', tool: 'antigravity.read', target: slashPath },
    input: { Path: path.join(accountsDir, 'tokens.json') },
    locations: [{ path: slashPath }],
    cwd: workspace,
  }).blocked, true);

  // Codex fileChange targeting Private/data/state.json
  assert.equal(guard.check({
    action: { kind: 'write', tool: 'codex.edit', target: path.join(dataDir, 'state.json') },
    input: { changes: [{ path: path.join(dataDir, 'state.json') }] },
    cwd: workspace,
  }).blocked, true);

  // Relative traversal from workspace into Private/accounts
  assert.equal(guard.check({
    action: { kind: 'read', tool: 'muse-code.read', target: '../Private/accounts/tokens.json' },
    input: { path: '../Private/accounts/tokens.json' },
    cwd: workspace,
  }).blocked, true);

  // Allowed ordinary workspace and extra project paths
  assert.equal(guard.check({
    action: { kind: 'read', tool: 'antigravity.read', target: path.join(extraProj, 'app.mjs') },
    input: { Path: path.join(extraProj, 'app.mjs') },
    cwd: workspace,
  }).blocked, false);
});

test('allows dataDir/workspace while blocking sibling files inside dataDir', async t => {
  const { dataDir, defaultWs, workspace, guard } = await setup(t);
  assert.equal(guard.check({
    action: { kind: 'read', tool: 'claude.Read', target: path.join(defaultWs, 'ok.txt') },
    input: { file_path: path.join(defaultWs, 'ok.txt') },
    cwd: workspace,
  }).blocked, false);

  assert.equal(guard.check({
    action: { kind: 'execute', tool: 'antigravity.execute', target: `type "${path.join(defaultWs, 'ok.txt')}"` },
    input: { CommandLine: `type "${path.join(defaultWs, 'ok.txt')}"` },
    cwd: workspace,
  }).blocked, false);

  assert.equal(guard.check({
    action: { kind: 'execute', tool: 'antigravity.execute', target: `type "${path.join(dataDir, 'state.json')}"` },
    input: { CommandLine: `type "${path.join(dataDir, 'state.json')}"` },
    cwd: workspace,
  }).blocked, true);
});

test('command text recognises a protected root before a closing delimiter', async t => {
  const { accountsDir, defaultWs, workspace, guard } = await setup(t);
  for (const end of [']', '}', ')']) {
    const check = dir => guard.check({
      action: { kind: 'execute', tool: 'codex.shell' },
      input: { command: `inspect [${dir}${end}` },
      cwd: workspace,
    }).blocked;
    assert.equal(check(accountsDir), true);
    assert.equal(check(defaultWs), false);
  }
});

test('blocks native shell commands referencing Private/accounts and host workspace_shell referencing Private/accounts', async t => {
  const { accountsDir, workspace, extraProj, guard } = await setup(t);
  assert.equal(guard.check({
    action: { kind: 'execute', tool: 'codex.shell', target: `Get-Content "${accountsDir}\\tokens.json"` },
    input: { command: `Get-Content "${accountsDir}\\tokens.json"` },
    cwd: workspace,
  }).blocked, true);

  assert.equal(guard.check({
    action: { kind: 'execute', tool: 'workspace_shell', target: `ls "${accountsDir}"` },
    input: { command: `ls "${accountsDir}"` },
    cwd: workspace,
  }).blocked, true);

  assert.equal(guard.check({
    action: { kind: 'execute', tool: 'workspace_shell', target: `ls "${extraProj}"` },
    input: { command: `ls "${extraProj}"` },
    cwd: workspace,
  }).blocked, false);
});

test('blocks symlink/junction escape into Private/accounts', async t => {
  const { accountsDir, workspace, guard } = await setup(t);
  const linkPath = path.join(workspace, 'sneaky-link');
  await symlink(accountsDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(guard.check({
    action: { kind: 'read', tool: 'antigravity.read', target: path.join(linkPath, 'tokens.json') },
    input: { Path: path.join(linkPath, 'tokens.json') },
    cwd: workspace,
  }).blocked, true);
});

test('AcpProvider.reverse rejects Private/ paths before calling approveDetailed', async t => {
  const { accountsDir, workspace, guard } = await setup(t);
  let approvedCalled = false;
  const provider = new AcpProvider({
    workspace,
    checkPrivatePath: req => guard.check(req),
    approveDetailed: async () => { approvedCalled = true; return { approved: true, scope: 'policy' }; },
  }, 'antigravity');
  const outcome = await provider.reverse('session/request_permission', {
    sessionId: 's1',
    toolCall: {
      toolCallId: 'tc1',
      name: 'read_file',
      kind: 'read',
      title: 'File tokens.json',
      rawInput: { Path: path.join(accountsDir, 'tokens.json') },
      locations: [{ path: path.join(accountsDir, 'tokens.json') }],
    },
    options: [{ kind: 'allow_once', optionId: 'allow' }, { kind: 'reject_once', optionId: 'reject' }],
  }, { sessionId: 's1', conversationId: 'c1', workspace });
  assert.equal(approvedCalled, false);
  assert.deepEqual(outcome, { outcome: { outcome: 'selected', optionId: 'reject' } });
});

test('acpAction recognizes Antigravity capitalized Path and CommandLine fields', () => {
  const a1 = acpAction('antigravity', { kind: 'read', rawInput: { Path: 'D:/voice-lab/README.md' } });
  assert.equal(a1.kind, 'read');
  assert.equal(a1.target, 'D:/voice-lab/README.md');
  const a2 = acpAction('antigravity', { kind: 'execute', rawInput: { CommandLine: 'npm test' } });
  assert.equal(a2.kind, 'execute');
  assert.equal(a2.target, 'npm test');
});
test('blocks Windows extended paths (\\\\?\\) and fails closed on overly nested inputs', async t => {
  const { accountsDir, workspace, guard } = await setup(t);
  if (process.platform === 'win32') {
    const extPath = '\\\\?\\' + path.join(accountsDir, 'tokens.json');
    assert.equal(guard.check({
      action: { kind: 'read', tool: 'antigravity.read', target: extPath },
      input: { customField: extPath },
      cwd: workspace,
    }).blocked, true);
  }
  const deep = { a: { b: { c: { d: { e: { f: { g: 'too-deep' } } } } } } };
  assert.equal(guard.check({
    action: { kind: 'read', tool: 'antigravity.read', target: '' },
    input: deep,
    cwd: workspace,
  }).blocked, true);
});