import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { guardBlocks, guardVerdict, checkQuote, addGuard, removeGuard, observeMainTool, ownedByMain, liveStatus, unacknowledged, steeringState } from '../desktop/task-steering.mjs';
import { PermissionPolicy, hostAction, claudeAction, acpAction } from '../desktop/permissions.mjs';
import { LiveFollowups } from '../desktop/live-followups.mjs';
import { followupDefinitions, followupReadDefinitions } from '../desktop/followup-tools.mjs';

const push = { id: 'g1', kind: 'no_push', quote: 'do not push any updates to github yet' };

test('no_push blocks pushes however they are phrased and leaves ordinary git alone', () => {
  for (const command of ['git push', 'git push origin main', 'git -C "C:/repo" push --force', 'bash -c "git push"', 'git.exe push', 'gh pr create --draft', 'gh release create v1', 'gh api repos/x/y/pulls -X POST'])
    assert.ok(guardBlocks(push, claudeAction('Bash', { command })), command);
  assert.ok(guardBlocks(push, hostAction('github_write', { repo: 'a/b' })));
  assert.ok(guardBlocks(push, acpAction('gemini', { kind: 'execute', rawInput: { command: 'git push' } })));
  for (const command of ['git status', 'git log --oneline', 'git commit -m "x"', 'gh pr view 12', 'npm test'])
    assert.equal(guardBlocks(push, claudeAction('Bash', { command })), false, command);
  assert.equal(guardBlocks(push, hostAction('github_search', { query: 'x' })), false);
});

test('no_install, read_only and deny_command narrow exactly their own scope', () => {
  const install = { kind: 'no_install' }, readOnly = { kind: 'read_only' }, deny = { kind: 'deny_command', command: 'npm run package' };
  assert.ok(guardBlocks(install, hostAction('app_restart_to_update', {})));
  assert.ok(guardBlocks(install, claudeAction('PowerShell', { command: '& .\\scripts\\install-windows.ps1 -Silent' })));
  assert.equal(guardBlocks(install, hostAction('app_update_status', {})), false);
  for (const action of [claudeAction('Edit', { file_path: 'a' }), claudeAction('Bash', { command: 'ls' }), hostAction('browser_click', {}), hostAction('discord_message', { action: 'send' })]) assert.ok(guardBlocks(readOnly, action), action.tool);
  for (const action of [claudeAction('Read', { file_path: 'a' }), hostAction('workspace_read', {}), hostAction('browser_snapshot', {}), hostAction('memory_note', {})]) assert.equal(guardBlocks(readOnly, action), false, action.tool);
  assert.ok(guardBlocks(deny, claudeAction('Bash', { command: 'cd x &&  NPM RUN package' })));
  assert.equal(guardBlocks(deny, claudeAction('Bash', { command: 'npm run build' })), false);
});

test('a chat guard outranks Full access, allow rules and chat grants, and stays in its chat', () => {
  const chats = { a: [push], b: [] };
  const settings = { permissionMode: 'full', permissionRules: [{ effect: 'allow', tool: 'claude.Bash', match: 'git push' }] };
  const policy = new PermissionPolicy({ getSettings: () => settings, guardFor: (action, id) => guardVerdict(chats[id], action) });
  policy.grant('a', { tool: 'claude.Bash', match: 'git push' });
  const action = claudeAction('Bash', { command: 'git push origin main' });
  const verdict = policy.evaluate(action, 'a');
  assert.equal(verdict.decision, 'deny'); assert.match(verdict.reason, /Only you can lift it/); assert.equal(verdict.guard.id, 'g1');
  assert.equal(policy.evaluate(action, 'a', { requireConfirmation: true }).decision, 'deny');
  assert.equal(policy.evaluate(action, 'b').decision, 'allow');
  assert.equal(policy.evaluate(claudeAction('Bash', { command: 'git status' }), 'a').decision, 'allow');
  // Replay: "don't push" arrives while a push approval is waiting. The host
  // re-evaluates every pending approval when it is answered.
  chats.b.push({ ...push, id: 'g2' });
  assert.equal(policy.evaluate(action, 'b').decision, 'deny');
});

test('steering acts only on the user\'s own words that ask for it', () => {
  const said = 'Do not push any updates to github yet';
  assert.equal(checkQuote(said, 'push any updates to GitHub', 'no_push'), 'push any updates to github');
  assert.throws(() => checkQuote(said, 'do not push anything ever', 'no_push'), /exact words/);
  assert.throws(() => checkQuote('Looks good, carry on with the theme', 'carry on with the theme', 'no_push'), /do not ask for this/);
  assert.throws(() => checkQuote(said, 'push any updates', 'stop'), /do not ask for this/);
  assert.ok(checkQuote('Okay stop the current R&D run please', 'stop the current R&D run', 'stop'));
  assert.ok(checkQuote('Please don’t run npm run package again', "don't run npm run package", 'deny_command', 'npm run package'));
  assert.throws(() => checkQuote('Please don’t run npm run package again', 'please don’t run', 'deny_command', 'npm run package'), /contain the command/);
  assert.throws(() => checkQuote(said, 'do', 'no_push'), /exact words/);
});

test('guards collapse duplicates and only the remove call lifts them', () => {
  const chat = {};
  const first = addGuard(chat, { kind: 'no_push', quote: 'no push', followupId: 'f1' });
  assert.equal(first.added, true);
  assert.equal(addGuard(chat, { kind: 'no_push', quote: 'still no push' }).added, false);
  addGuard(chat, { kind: 'deny_command', command: 'npm test', quote: 'no npm test' });
  assert.equal(chat.guards.length, 2);
  assert.throws(() => addGuard(chat, { kind: 'allow_everything', quote: 'x' }), /Choose/);
  assert.equal(removeGuard(chat, first.guard.id), true); assert.equal(removeGuard(chat, 'missing'), false);
  assert.deepEqual(chat.guards.map(item => item.kind), ['deny_command']);
});

test('ownership follows Claude edits, Codex file changes and files named in commands', () => {
  const root = path.resolve(os.tmpdir(), 'steer-root'), run = { message: { activity: [] } };
  const resolve = file => path.isAbsolute(file) ? path.resolve(file) : path.resolve(root, file);
  observeMainTool(run, { name: 'Edit', input: { file_path: path.join(root, 'src', 'App.jsx') }, status: 'running' }, { resolve });
  observeMainTool(run, { name: 'fileChange', input: { changes: [{ path: 'desktop/main.mjs' }] }, status: 'done' }, { resolve });
  observeMainTool(run, { name: 'Bash', input: { command: "sed -i 's/a/b/' scripts/check-changes.mjs" }, status: 'running' }, { resolve });
  assert.equal(ownedByMain(run, path.join(root, 'src', 'APP.jsx')).owned, process.platform === 'win32');
  assert.equal(ownedByMain(run, path.join(root, 'desktop', 'main.mjs')).owned, true);
  assert.match(ownedByMain(run, path.join(root, 'scripts', 'check-changes.mjs')).reason, /command/);
  assert.equal(ownedByMain(run, path.join(root, 'notes', 'free.md')).owned, false);
});

test('a guarded Codex command that started without asking is reported as a violation', () => {
  const run = { message: { activity: [] } };
  const violation = observeMainTool(run, { name: 'commandExecution', input: { command: ['git', 'push', 'origin'] }, status: 'running' }, { resolve: () => null, guards: [push] });
  assert.match(violation.reason, /Blocked by your instruction/);
  assert.equal(observeMainTool(run, { name: 'commandExecution', input: { command: 'git status' }, status: 'running' }, { resolve: () => null, guards: [push] }), null);
  assert.equal(steeringState(run).violations.length, 1);
});

test('live status reads running output and background files now, and refuses files outside the runtime folder', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'exomina-status-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const runtime = path.join(dir, 'runtime-tmp'), tasks = path.join(runtime, 'claude', 'tasks'), outside = path.join(dir, 'secret.output');
  await mkdir(tasks, { recursive: true });
  const bg = path.join(tasks, 'b8he557jg.output');
  await writeFile(bg, 'frame 1/1440\n'.repeat(400) + 'frame 1043/1440\n'); await writeFile(outside, 'private');
  const now = Date.now(), iso = offset => new Date(now - offset * 1000).toISOString();
  const run = { message: { provider: 'claude', startedAt: iso(600), content: 'Rendering the film now.', activity: [
    { kind: 'tool', name: 'Bash', title: 'Render', target: 'UnrealEditor-Cmd', status: 'done', startedAt: iso(500), endedAt: iso(499), output: `Command running in background with ID: b8he557jg. Output is being written to: ${bg}` },
    { kind: 'tool', name: 'Bash', title: 'Leak', status: 'done', startedAt: iso(400), endedAt: iso(399), output: `Output is being written to: ${outside}` },
    { kind: 'tool', name: 'Bash', title: 'Run suite', target: 'npm test', status: 'running', startedAt: iso(30), output: 'x'.repeat(5000) + 'ℹ pass 6000' },
  ], followups: [{ id: 'f1', text: 'Do not push', status: 'answered', taskStatus: 'pending', deliveredToMain: true, deliveredAt: iso(100) }] } };
  const status = await liveStatus({ run, chat: { guards: [push] }, now, backgroundRoot: runtime });
  assert.equal(status.now.length, 1); assert.equal(status.now[0].runningForSec, 30); assert.match(status.now[0].outputTail, /pass 6000$/);
  assert.equal(status.background.length, 1); assert.match(status.background[0].outputTail, /frame 1043\/1440/);
  assert.ok(!JSON.stringify(status).includes('private'));
  assert.equal(status.followups[0].acknowledged, false); assert.equal(status.followups[0].mainStepsSinceDelivery, 1);
  assert.equal(status.guards[0].kind, 'no_push');
  // Replay: the status changes as the task moves on; nothing is a stale snapshot.
  run.message.activity[2].status = 'done'; run.message.activity[2].endedAt = new Date(now).toISOString();
  assert.equal((await liveStatus({ run, chat: {}, now: now + 5000, backgroundRoot: runtime })).now.length, 0);
});

test('an ignored redirect is detected after three main-task steps, once', () => {
  const at = new Date(Date.now() - 60000).toISOString(), later = new Date().toISOString();
  const item = { id: 'f1', taskStatus: 'pending', deliveredToMain: true, deliveredAt: at };
  const run = { message: { followups: [item], activity: [{ kind: 'tool', startedAt: later }, { kind: 'tool', startedAt: later }] } };
  assert.deepEqual(unacknowledged(run), []);
  run.message.activity.push({ kind: 'tool', startedAt: later });
  assert.deepEqual(unacknowledged(run), [item]);
  item.remindedAt = later; assert.deepEqual(unacknowledged(run), []);
  item.remindedAt = undefined; item.taskStatus = 'working'; assert.deepEqual(unacknowledged(run), []);
});

test('follow-up tool list adds steering always and writes only when enabled', () => {
  const tools = ['workspace_read', 'workspace_write', 'workspace_shell'].map(name => ({ name }));
  assert.deepEqual(followupReadDefinitions(tools).map(tool => tool.name), ['workspace_read']);
  assert.deepEqual(followupDefinitions(tools).map(tool => tool.name), ['workspace_read', 'task_status', 'task_steer']);
  assert.deepEqual(followupDefinitions(tools, { writes: true }).map(tool => tool.name), ['workspace_read', 'workspace_write', 'task_status', 'task_steer']);
});

function harness({ text, writes = false, owned = [] } = {}) {
  const run = { message: { id: 'reply', followups: [] } }, calls = { guards: [], stops: 0, wrote: [], dispatched: [] };
  let tool, sent;
  // Like a real provider, stopping a side answer ends its pending inference.
  const agent = new LiveFollowups({ getRun: id => id === 'main' ? run : undefined, getChat: () => ({ messages: [] }), save: async () => {}, emit: () => {}, stop: () => calls.finish?.({ text: '' }),
    prepare: async () => ({ selection: { provider: 'claude' }, readOnlyTools: true, prompt: text }), steer: async () => true,
    execute: async request => { tool = (name, args) => agent.read(request.conversationId, name, args, async (n, a, parent) => { calls.dispatched.push([n, a, parent]); return { content: [] }; }); return new Promise(resolve => { calls.finish = resolve; }); },
    steering: { status: async parent => ({ parent, running: true }), guard: async (parent, input) => { calls.guards.push([parent, input]); return { guard: { id: 'g', ...input }, added: true }; },
      stopMain: () => { calls.stops++; run.cancelled = true; agent.cancel('main'); }, writes: () => writes,
      checkWrite: async (_parent, file) => { if (owned.includes(file)) throw Error('Leave this file to the main task'); return '/ws/' + file; }, wrote: async (...args) => { calls.wrote.push(args); } } });
  return { agent, run, calls, call: async (name, args) => { sent ??= agent.send({ conversationId: 'main', text }); await sent; while (!tool) await new Promise(resolve => setImmediate(resolve)); return name ? tool(name, args) : tool; } };
}

test('a follow-up reads live status and guards the main task only with the user\'s words', async () => {
  const h = harness({ text: 'Status? And do not push any updates to github yet' });
  const status = await h.call('task_status', {});
  assert.deepEqual(JSON.parse(status.content[0].text), { parent: 'main', running: true });
  const tool = await h.call();
  await assert.rejects(tool('task_steer', { action: 'guard', guard: 'no_push', quote: 'never push to any remote' }), /exact words/);
  await assert.rejects(tool('task_steer', { action: 'guard', guard: 'read_only', quote: 'push any updates to github' }), /do not ask for this/);
  assert.equal(h.calls.guards.length, 0);
  const result = JSON.parse((await tool('task_steer', { action: 'guard', guard: 'no_push', quote: 'do not push any updates to github yet' })).content[0].text);
  assert.equal(result.enforced, true); assert.equal(h.calls.guards[0][0], 'main'); assert.equal(h.calls.guards[0][1].kind, 'no_push');
  assert.equal(h.run.message.followups[0].steered.guard, 'no_push');
  h.calls.finish({ text: 'Done' }); await h.agent.settle('main');
});

test('stopping on the user\'s word ends the main task and reports success, not failure', async () => {
  const h = harness({ text: 'stop the current R&D run' });
  await assert.rejects(h.call('task_steer', { action: 'stop', quote: 'the current R&D run' }), /do not ask for this/);
  const tool = await h.call();
  await tool('task_steer', { action: 'stop', quote: 'stop the current R&D run' });
  await new Promise(resolve => setImmediate(resolve)); await h.agent.settle('main');
  assert.equal(h.calls.stops, 1);
  const item = h.run.message.followups.find(entry => entry.steered);
  assert.equal(item.taskStatus, 'handled'); assert.equal(item.status, 'answered'); assert.match(item.answer, /Stopped/);
});

test('writes stay off by default and, when enabled, never touch a file the main task owns', async () => {
  const off = harness({ text: 'Fix the typo in notes.md' });
  await assert.rejects(off.call('workspace_write', { path: 'notes.md', text: 'x' }), /only use their read-only/);
  assert.equal(off.calls.dispatched.length, 0); off.calls.finish({ text: '' }); await off.agent.settle('main');
  const on = harness({ text: 'Fix the typo in notes.md', writes: true, owned: ['desktop/main.mjs'] });
  const tool = await on.call();
  await assert.rejects(tool('workspace_write', { path: 'desktop/main.mjs', text: 'x' }), /Leave this file/);
  await tool('workspace_write', { path: 'notes.md', text: 'fixed' });
  assert.deepEqual(on.calls.dispatched.map(([name, args, parent]) => [name, args.path, parent]), [['workspace_write', 'notes.md', 'main']]);
  assert.deepEqual(on.calls.wrote[0].slice(0, 2), ['main', '/ws/notes.md']);
  assert.equal(on.run.message.followups[0].writes[0].status, 'done');
  on.calls.finish({ text: '' }); await on.agent.settle('main');
});

test('the main task\'s first update on a follow-up is recorded as its acknowledgement', async () => {
  const h = harness({ text: 'Switch the audit to local Source' });
  await h.call();
  const item = h.run.message.followups[0];
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(item.deliveredAt); assert.equal(item.acknowledgedAt, undefined);
  h.run.activity = null;
  await h.agent.update('main', { id: item.id, status: 'working' });
  const first = item.acknowledgedAt; assert.ok(first);
  await h.agent.update('main', { id: item.id, status: 'handled', summary: 'Re-based on local Source.' });
  assert.equal(item.acknowledgedAt, first);
  h.calls.finish({ text: '' }); await h.agent.settle('main');
});
