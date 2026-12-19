import test from 'node:test';
import assert from 'node:assert/strict';
import { ModelAssist, CONSULT_MAX_PER_REPLY } from '../desktop/model-assist.mjs';
import { DELEGATE_TOOLS, DELEGATE_MAX_PER_REPLY, DELEGATE_MAX_CONCURRENT, delegateToolDefinitions, delegatePrompt, delegationEnabled, orchestratorModel, orchestrationInstructions } from '../desktop/delegation.mjs';

const ready = provider => ({ provider, fetchStatus: 'ready', updatedAt: new Date().toISOString(), windows: [{ id: 'primary', usedPercent: 30 }] });
function fixture({ auto = true, enabled = true } = {}) {
  const run = { message: {} }, usage = { codex: ready('codex'), claude: ready('claude') }, events = [], requests = [], approvals = [], ended = [];
  let finish;
  const assist = new ModelAssist({
    getConnections: () => [{ id: 'claude', connected: true }, { id: 'codex', connected: true }], getUsage: () => usage, refreshUsage: async () => {}, getPreferences: () => ({}),
    getModels: () => ({ claude: [{ id: 'opus' }, { id: 'sonnet' }, { id: 'haiku' }], codex: [{ id: 'gpt-6.1-sol', efforts: [{ id: 'low' }, { id: 'medium' }] }, { id: 'gpt-6-luna' }] }),
    getRun: () => run, approve: async request => { approvals.push(request); return true; }, save: async () => {}, emit: event => events.push(event),
    delegation: () => ({ enabled, auto }), ended: child => ended.push(child),
    execute: async request => { requests.push(request); return finish ? await finish(request) : { text: 'STATUS: done' }; },
  });
  return { assist, run, usage, events, requests, approvals, ended, hold: fn => { finish = fn; } };
}

test('lead flagship models across providers lead delegated work while balanced and light models do not', () => {
  for (const model of [undefined, 'default', 'opus', 'claude-opus-5-5', 'claude-fable-5-2']) assert.equal(orchestratorModel('claude', model), true, 'claude:' + String(model));
  for (const model of ['sonnet', 'claude-sonnet-5-5', 'haiku', 'claude-haiku-5-5']) assert.equal(orchestratorModel('claude', model), false, 'claude:' + model);
  for (const model of [undefined, 'default', 'gemini-4-neon', 'gemini-3.5-pro']) assert.equal(orchestratorModel('antigravity', model), true, 'antigravity:' + String(model));
  for (const model of ['gemini-4-argon', 'gemini-2.5-flash', 'gemini-flash-lite']) assert.equal(orchestratorModel('antigravity', model), false, 'antigravity:' + model);
  for (const model of ['gpt-6-astra', 'gpt-5-pro', 'o3-pro']) assert.equal(orchestratorModel('codex', model), true, 'codex:' + model);
  for (const model of [undefined, 'default', 'gpt-6.1-sol', 'gpt-6-luna', 'gpt-5-mini']) assert.equal(orchestratorModel('codex', model), false, 'codex:' + String(model));
  assert.equal(delegationEnabled({}), true);
  assert.equal(delegationEnabled({ delegateRoutineWork: false }), false);
  assert.match(orchestrationInstructions, /model_delegate/);
  assert.match(orchestrationInstructions, /Take the work over yourself/);
});

test('workers get file, command and read-only research tools and nothing that asks, remembers, configures or delegates', () => {
  const names = ['workspace_read', 'workspace_write', 'workspace_shell', 'research_search', 'browser_open', 'browser_click', 'browser_type', 'memory_note', 'memory_recall', 'notes_read', 'conversation_read', 'model_consult', 'model_delegate', 'ask_user_question', 'app_control', 'app_restart_to_update', 'personalization_update', 'desktop_click', 'terminal_open', 'request_permission', 'extension_add', 'codex_cloud_submit'];
  const allowed = delegateToolDefinitions(names.map(name => ({ name }))).map(tool => tool.name);
  assert.deepEqual(allowed, ['workspace_read', 'workspace_write', 'workspace_shell', 'research_search', 'browser_open']);
  for (const name of DELEGATE_TOOLS) assert.doesNotMatch(name, /^(memory_|notes_|conversation_|archive_|model_|app_|desktop_|terminal_|ask_|personalization)/);
  const prompt = delegatePrompt({ task: 'Rename x', context: 'In src', doneWhen: 'Tests pass' });
  assert.ok(prompt.indexOf('In src') < prompt.indexOf('Rename x') && prompt.endsWith('Done when:\nTests pass'));
});

test('a delegated task starts without a prompt, prefers the generous subscription and runs with tools', async () => {
  const f = fixture();
  assert.ok(f.assist.definitions.some(tool => tool.name === 'model_delegate'));
  const result = JSON.parse((await f.assist.call('model_delegate', { task: 'Run the tests', done_when: 'Exit code 0', difficulty: 'standard' }, 'parent')).content[0].text);
  assert.equal(f.approvals.length, 0);
  const request = f.requests[0];
  assert.equal(request.provider, 'codex');
  assert.equal(request.model, 'gpt-6.1-sol');
  assert.equal(request.tools, true);
  assert.equal(request.noTools, false);
  assert.equal(request.doneWhen, 'Exit code 0');
  assert.match(result.notice, /worker's own report/);
  assert.equal(f.run.message.helpers[0].kind, 'delegate');
  assert.equal(f.run.message.helpers[0].status, 'complete');
  assert.equal(f.assist.routes.size, 0);
  // Prompts the worker left waiting are withdrawn once it has ended.
  assert.deepEqual(f.ended, [f.requests[0].conversationId]);
});

test('an explicit lighter Claude worker is honoured; unsupported providers and images are refused', async () => {
  const f = fixture();
  await f.assist.call('model_delegate', { task: 'Find usages', provider: 'claude', model: 'haiku' }, 'parent');
  assert.equal(f.requests[0].provider, 'claude');
  assert.equal(f.requests[0].model, 'haiku');
  await assert.rejects(f.assist.call('model_delegate', { task: 'x', provider: 'gemini' }, 'parent'), /codex, claude or antigravity/);
  await assert.rejects(f.assist.call('model_delegate', { task: 'x', image_paths: ['a.png'] }, 'parent'), /brief/);
  assert.equal(f.requests.length, 1);
});

test('with the generous subscription exhausted the worker falls back to another available one', async () => {
  const f = fixture();
  f.usage.codex.windows[0].usedPercent = 100;
  await f.assist.call('model_delegate', { task: 'Run the tests' }, 'parent');
  assert.equal(f.requests[0].provider, 'claude');
  assert.equal(f.requests[0].model, 'sonnet');
});

test('ask-first mode prompts, a refusal starts nothing, and the switch removes the tool', async () => {
  const asking = fixture({ auto: false });
  await asking.assist.call('model_delegate', { task: 'Run the tests' }, 'parent');
  assert.equal(asking.approvals.length, 1);
  assert.match(asking.approvals[0].title, /with tools/);
  asking.assist.approve = async () => false;
  await assert.rejects(asking.assist.call('model_delegate', { task: 'Again' }, 'parent'), /declined/);
  assert.equal(asking.requests.length, 1);
  const off = fixture({ enabled: false });
  assert.ok(!off.assist.definitions.some(tool => tool.name === 'model_delegate'));
  await assert.rejects(off.assist.call('model_delegate', { task: 'x' }, 'parent'), /turned off/);
  // Ordinary consultations keep their per-request prompt.
  const consult = fixture();
  await consult.assist.call('model_consult', { provider: 'codex', task: 'Review' }, 'parent');
  assert.equal(consult.approvals.length, 1);
  assert.equal(consult.requests[0].noTools, true);
});

test('a worker has a tool scope only while its task and parent reply are live, and its steps are counted once', async () => {
  const f = fixture();
  let child, release;
  f.hold(request => { child = request.conversationId; return new Promise(resolve => { release = () => resolve({ text: 'STATUS: done' }); }); });
  const pending = f.assist.call('model_delegate', { task: 'Edit files' }, 'parent');
  while (!child) await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.assist.parent(child), 'parent');
  assert.equal(f.assist.delegateScope(child).parentId, 'parent');
  assert.equal(f.assist.delegateScope(child).run, f.run);
  for (const event of [{ id: 'call:1', name: 'mcp__exomina__workspace_read', status: 'running' }, { id: 'call:1', name: 'mcp__exomina__workspace_read', status: 'done' }, { id: 'call:2', name: 'workspace_shell', status: 'running' }])
    assert.equal(f.assist.observe({ type: 'chat.tool', conversationId: child, ...event }), true);
  assert.equal(f.run.message.helpers[0].steps, 2);
  assert.match(f.run.message.helpers[0].statusDetail, /2 tool steps, latest: workspace_shell/);
  // Stopping the parent reply revokes the scope before the provider process has gone.
  const stopped = [];
  f.assist.cancel('parent', id => stopped.push(id));
  assert.deepEqual(stopped, [child]);
  assert.deepEqual(f.ended, [child]);
  assert.equal(f.assist.delegateScope(child), null);
  assert.equal(f.assist.parent(child), 'parent');
  release();
  await assert.rejects(pending, /stopped/);
  assert.equal(f.assist.delegateScope(child), null);
  assert.equal(f.assist.parent(child), undefined);
});

test('a tool-free consultation never gains a tool scope', async () => {
  const f = fixture();
  let child, release;
  f.hold(request => { child = request.conversationId; return new Promise(resolve => { release = () => resolve({ text: 'ok' }); }); });
  const pending = f.assist.call('model_consult', { provider: 'codex', task: 'Review' }, 'parent');
  while (!child) await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.assist.delegateScope(child), null);
  release(); await pending;
  assert.deepEqual(f.ended, []);
});

test('workers are limited in number at once without touching the consultation limit', async () => {
  const f = fixture();
  const releases = [];
  f.hold(() => new Promise(resolve => releases.push(() => resolve({ text: 'STATUS: done' }))));
  const running = Array.from({ length: DELEGATE_MAX_CONCURRENT }, (_, index) => f.assist.call('model_delegate', { task: 'Task ' + index }, 'parent'));
  while (releases.length < DELEGATE_MAX_CONCURRENT) await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(f.assist.call('model_delegate', { task: 'One too many' }, 'parent'), /can run at once/);
  releases.forEach(release => release());
  await Promise.all(running);
  f.hold(null);
  await f.assist.call('model_delegate', { task: 'After the others' }, 'parent');
  assert.equal(f.requests.length, DELEGATE_MAX_CONCURRENT + 1);
});

test('per-reply worker cap is raised to 32 and concurrency to 12 while refreshLimits resets worker and consult budgets without weakening concurrency', async () => {
  assert.equal(DELEGATE_MAX_PER_REPLY, 32);
  assert.equal(DELEGATE_MAX_CONCURRENT, 12);
  assert.equal(CONSULT_MAX_PER_REPLY, 4);

  const f = fixture();
  for (let i = 0; i < DELEGATE_MAX_PER_REPLY; i++) {
    await f.assist.call('model_delegate', { task: 'Worker ' + i }, 'parent');
  }
  await assert.rejects(
    f.assist.call('model_delegate', { task: 'Worker over cap' }, 'parent'),
    /Up to 32 delegated tasks are allowed per reply/,
  );

  for (let i = 0; i < CONSULT_MAX_PER_REPLY; i++) {
    await f.assist.call('model_consult', { provider: 'codex', task: 'Consult ' + i }, 'parent');
  }
  await assert.rejects(
    f.assist.call('model_consult', { provider: 'codex', task: 'Consult over cap' }, 'parent'),
    /Up to four helper requests are allowed per reply/,
  );

  // Refresh resets both per-reply budgets for the active run.
  assert.equal(f.assist.refreshLimits('parent'), true);
  await f.assist.call('model_delegate', { task: 'Worker after refresh' }, 'parent');
  await f.assist.call('model_consult', { provider: 'codex', task: 'Consult after refresh' }, 'parent');

  // Concurrency cap remains enforced even if refreshLimits runs while workers are active.
  const releases = [];
  f.hold(() => new Promise(resolve => releases.push(() => resolve({ text: 'STATUS: done' }))));
  const active = Array.from({ length: DELEGATE_MAX_CONCURRENT }, (_, index) => f.assist.call('model_delegate', { task: 'Live ' + index }, 'parent'));
  while (releases.length < DELEGATE_MAX_CONCURRENT) await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.assist.refreshLimits(f.run), true);
  await assert.rejects(f.assist.call('model_delegate', { task: 'Still over concurrency' }, 'parent'), /can run at once/);
  releases.forEach(release => release());
  await Promise.all(active);

  // Missing or cancelled runs are ignored cleanly.
  f.run.cancelled = true;
  assert.equal(f.assist.refreshLimits(f.run), false);
  f.assist.getRun = () => null;
  assert.equal(f.assist.refreshLimits('parent'), false);
});
