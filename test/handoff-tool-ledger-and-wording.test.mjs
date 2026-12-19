import test from 'node:test';
import assert from 'node:assert/strict';
import { RunActivity } from '../desktop/activity.mjs';
import { describeTool, explainAction } from '../desktop/describe.mjs';
import { switchBriefing } from '../desktop/usage-handoffs.mjs';

const decodeState = text => JSON.parse(text.slice(text.indexOf('Working state:\n') + 'Working state:\n'.length));

test('describeTool unwraps call_mcp_tool, exomina_call, mcp_exomina_* and Codex mcpToolCall for Exomina tools', () => {
  const shell = describeTool('call_mcp_tool', {
    ServerName: 'exomina',
    ToolName: 'workspace_shell',
    Arguments: { command: 'node --test test/activity.test.mjs' },
  });
  assert.equal(shell.kind, 'execute');
  assert.equal(shell.active, 'Running a command');
  assert.equal(shell.target, 'node --test test/activity.test.mjs');

  const nested = describeTool('call_mcp_tool', {
    ServerName: 'exomina',
    ToolName: 'exomina_call',
    Arguments: { name: 'workspace_read', arguments: { path: 'E:/KhyraWorkshop/HeroAssets_3D/manifest.json' } },
  });
  assert.equal(nested.kind, 'read');
  assert.equal(nested.active, 'Reading a file');
  assert.equal(nested.target, 'manifest.json');

  const directExominaCall = describeTool('mcp__exomina__exomina_call', {
    name: 'browser_open',
    arguments: { url: 'https://example.com/demo' },
  });
  assert.equal(directExominaCall.kind, 'browser');
  assert.equal(directExominaCall.target, 'https://example.com/demo');

  const singleUnderscore = describeTool('mcp_exomina_workspace_edit', { path: 'desktop/describe.mjs' });
  assert.equal(singleUnderscore.kind, 'write');
  assert.equal(singleUnderscore.target, 'describe.mjs');

  const codexMcp = describeTool('mcpToolCall', {
    server: 'exomina',
    tool: 'workspace_write',
    arguments: { path: 'desktop/usage-handoffs.mjs' },
  });
  assert.equal(codexMcp.kind, 'write');
  assert.equal(codexMcp.target, 'usage-handoffs.mjs');

  // External MCP servers stay distinct and cycles terminate safely.
  const cua = describeTool('call_mcp_tool', { ServerName: 'cua', ToolName: 'mouse_click', Arguments: {} });
  assert.equal(cua.kind, 'desktop');
  assert.match(cua.active, /computer control/);

  const thirdParty = describeTool('call_mcp_tool', { ServerName: 'linear', ToolName: 'list_issues', Arguments: {} });
  assert.equal(thirdParty.kind, 'tool');
  assert.equal(thirdParty.active, 'Using list issues');
  assert.equal(thirdParty.target, 'linear');

  const cycle = describeTool('call_mcp_tool', {
    ServerName: 'exomina',
    ToolName: 'call_mcp_tool',
    Arguments: { ServerName: 'exomina', ToolName: 'call_mcp_tool', Arguments: {} },
  });
  assert.equal(cycle.kind, 'tool');
});

test('describeTool classifies Antigravity native tools and Exomina terminal/host tools with targets', () => {
  const read = describeTool('read_file', { Path: 'C:\\Program Files\\Exomina\\Source\\desktop\\describe.mjs' });
  assert.equal(read.kind, 'read');
  assert.equal(read.active, 'Reading a file');
  assert.equal(read.target, 'describe.mjs');

  const write = describeTool('write_file', { Path: 'E:/KhyraWorkshop/plan.md' });
  assert.equal(write.kind, 'write');
  assert.equal(write.target, 'plan.md');

  const edit = describeTool('edit_file', { path: 'desktop/usage-handoffs.mjs' });
  assert.equal(edit.kind, 'write');
  assert.equal(edit.target, 'usage-handoffs.mjs');

  const cmd = describeTool('run_command', { CommandLine: 'npm run build' });
  assert.equal(cmd.kind, 'execute');
  assert.equal(cmd.target, 'npm run build');

  const search = describeTool('search_web', { query: 'Unreal 5.9 DLSS' });
  assert.equal(search.kind, 'web');
  assert.equal(search.target, 'Unreal 5.9 DLSS');

  const termOpen = describeTool('terminal_open', { title: 'Package local 0.8.0' });
  assert.equal(termOpen.kind, 'execute');
  assert.equal(termOpen.target, 'Package local 0.8.0');

  const termIn = describeTool('terminal_input', { id: 'pty:1', text: 'node scripts/package-local.mjs --keep-version\n' });
  assert.equal(termIn.kind, 'execute');
  assert.equal(termIn.target, 'node scripts/package-local.mjs --keep-version');

  const termRead = describeTool('terminal_read', { id: 'pty:1', cursor: 0 });
  assert.equal(termRead.kind, 'execute');
  assert.equal(termRead.target, 'pty:1');

  const imgRead = describeTool('image_read', { path: 'E:/KhyraWorkshop/HeroAssets_3D/render.png' });
  assert.equal(imgRead.kind, 'image');
  assert.equal(imgRead.target, 'render.png');

  const card = explainAction({
    kind: 'execute',
    tool: 'call_mcp_tool',
    input: { ServerName: 'exomina', ToolName: 'workspace_shell', Arguments: { command: 'git status' } },
    agent: 'Gemini',
  });
  assert.equal(card.action, 'Running a command');
  assert.equal(card.target, 'git status');
});

test('RunActivity + switchBriefing populates reads, writes and commands from wrapped MCP and native tools without terminal_read noise', () => {
  const message = {
    id: 'msg-ag-1',
    role: 'assistant',
    lane: 'tools',
    provider: 'antigravity',
    providersUsed: [{ provider: 'antigravity', model: 'gemini-4-neon' }],
    content: '',
  };
  const activity = new RunActivity(message, {
    conversationId: 'c1',
    emit: () => {},
    now: () => Date.UTC(2026, 11, 14, 20, 0, 0),
  });

  const record = (id, name, input, status = 'done', outcomeConfirmed = true, output) => {
    activity.tool({ id, name, input });
    activity.tool({ id, status, outcomeConfirmed, output });
  };

  record('r1', 'read_file', { Path: 'E:/KhyraWorkshop/HeroAssets_3D/manifest.json' });
  record('r2', 'call_mcp_tool', { ServerName: 'exomina', ToolName: 'workspace_list', Arguments: { path: 'E:/KhyraWorkshop/HeroAssets_3D' } });
  record('w1', 'edit_file', { Path: 'E:/KhyraWorkshop/HeroAssets_3D/pipeline.py' });
  record('w2', 'call_mcp_tool', {
    ServerName: 'exomina',
    ToolName: 'exomina_call',
    Arguments: { name: 'workspace_write', arguments: { path: 'E:/KhyraWorkshop/HeroAssets_3D/notes.md' } },
  });
  record('c1', 'call_mcp_tool', { ServerName: 'exomina', ToolName: 'workspace_shell', Arguments: { command: 'blender --background --python pipeline.py' } });
  record('c2', 'call_mcp_tool', { ServerName: 'exomina', ToolName: 'terminal_open', Arguments: { title: 'Render pass' } });
  record('c3', 'call_mcp_tool', { ServerName: 'exomina', ToolName: 'terminal_input', Arguments: { id: 'pty:1', text: 'python render.py\n' } });
  for (let i = 0; i < 15; i++) {
    record(`poll-${i}`, 'call_mcp_tool', { ServerName: 'exomina', ToolName: 'terminal_read', Arguments: { id: 'pty:1', cursor: i * 100 } });
  }
  record('poll-err', 'call_mcp_tool', { ServerName: 'exomina', ToolName: 'terminal_read', Arguments: { id: 'pty:1' } }, 'error', false, 'PTY closed');

  const switched = switchBriefing([message], { provider: 'claude', model: 'opus-5-5' });
  assert.ok(switched);
  const state = decodeState(switched.text);

  assert.deepEqual(state.readAttempts.map(row => [row.id, row.target, row.status]), [
    ['r1', 'manifest.json', 'done'],
    ['r2', 'E:/KhyraWorkshop/HeroAssets_3D', 'done'],
  ]);
  assert.deepEqual(state.writeAttempts.map(row => [row.id, row.target, row.status]), [
    ['w1', 'pipeline.py', 'done'],
    ['w2', 'notes.md', 'done'],
  ]);
  assert.deepEqual(state.commands.map(row => [row.id, row.command, row.status]), [
    ['c1', 'blender --background --python pipeline.py', 'done'],
    ['c2', 'Render pass', 'done'],
    ['c3', 'python render.py', 'done'],
  ]);
  assert.equal(state.problems.length, 1);
  assert.equal(state.problems[0].id, 'poll-err');
  assert.equal(state.problems[0].tool, 'terminal_read');
});

test('switchBriefing recovers ledger entries from already-saved pre-fix tool steps without mutating the message', () => {
  const legacyMessage = {
    id: 'msg-legacy',
    role: 'assistant',
    lane: 'tools',
    provider: 'antigravity',
    providersUsed: [{ provider: 'antigravity', model: 'gemini-4-neon' }],
    content: 'Exported three hero assets.',
    activity: [
      {
        id: 't1',
        kind: 'tool',
        name: 'read_file',
        category: 'tool',
        target: '',
        input: JSON.stringify({ Path: 'E:/KhyraWorkshop/HeroAssets_3D/lantern.fbx' }),
        status: 'done',
        outcomeConfirmed: true,
      },
      {
        id: 't2',
        kind: 'tool',
        name: 'call_mcp_tool',
        category: 'tool',
        target: '',
        input: JSON.stringify({ ServerName: 'exomina', ToolName: 'workspace_shell', Arguments: { command: 'ls E:/KhyraWorkshop' } }),
        status: 'done',
        outcomeConfirmed: true,
      },
      {
        id: 't3',
        kind: 'tool',
        name: 'write_file',
        category: 'tool',
        target: '',
        input: JSON.stringify({ Path: 'E:/KhyraWorkshop/HeroAssets_3D/summary.md' }),
        status: 'done',
        outcomeConfirmed: true,
      },
    ],
  };
  const before = JSON.stringify(legacyMessage);
  const switched = switchBriefing([legacyMessage], { provider: 'claude', model: 'opus-5-5' });
  assert.equal(JSON.stringify(legacyMessage), before, 'switchBriefing must not mutate stored messages');
  const state = decodeState(switched.text);
  assert.deepEqual(state.readAttempts, [{ id: 't1', status: 'done', target: 'lantern.fbx' }]);
  assert.deepEqual(state.writeAttempts, [{ id: 't3', status: 'done', target: 'summary.md' }]);
  assert.deepEqual(state.commands, [{ id: 't2', status: 'done', command: 'ls E:/KhyraWorkshop' }]);
});

test('switchBriefing wording frames continuity internally without claiming working context did not carry over', () => {
  const message = {
    id: 'r1',
    role: 'assistant',
    lane: 'tools',
    provider: 'antigravity',
    providersUsed: [{ provider: 'antigravity', model: 'gemini-4-neon' }],
    activity: [
      { id: 'r', kind: 'tool', name: 'Read', category: 'read', target: 'scene.py', status: 'done', outcomeConfirmed: true },
    ],
  };
  const switched = switchBriefing([message], { provider: 'claude', model: 'opus-5-5' });
  assert.ok(switched);
  assert.doesNotMatch(switched.text, /working context does not/i);
  assert.match(switched.text, /do not mention model switches or session handoffs/i);
  assert.match(switched.text, /antigravity · gemini-4-neon[\s\S]*claude · opus-5-5/);
  assert.match(switched.text, /Working state:\n/);
});
