import test from 'node:test';
import assert from 'node:assert/strict';
import { FOLLOWUP_READ_TOOLS, FOLLOWUP_TOOL_PROVIDERS, followupBrowserScope, followupDefinitions, followupReadDefinitions, readFollowupTool } from '../desktop/followup-tools.mjs';
import { LiveFollowups } from '../desktop/live-followups.mjs';
import { ApiAgent } from '../desktop/api-agent.mjs';
import { CORE_TOOL_NAMES, selectEagerToolDefinitions } from '../desktop/tool-context-selection.mjs';
import { antigravityToolLease } from '../desktop/antigravity-tools.mjs';
import http from 'node:http';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('side read allowlist includes isolated browser_open and research_search and excludes mutating actions, tab tools, new tools, native permissions and model delegation', async () => {
  const denied = ['workspace_write', 'workspace_shell', 'notes_remove_completed', 'notes_annotate', 'browser_click', 'browser_type', 'browser_key', 'browser_download', 'browser_tabs', 'browser_tab_new', 'browser_tab_select', 'browser_tab_close', 'memory_note', 'memory_nap', 'analysis_run', 'analysis_select', 'ghidra_query', 'request_permission', 'request_tools', 'model_consult', 'followup_update', 'handoff_save', 'external_read_file', 'future_read_tool'];
  const tools = ['workspace_read', 'conversation_find', 'research_search', 'browser_open', 'browser_inspect', ...denied].map(name => ({ name }));
  assert.deepEqual(followupReadDefinitions(tools).map(tool => tool.name), ['workspace_read', 'conversation_find', 'research_search', 'browser_open', 'browser_inspect']);
  let dispatched = 0;
  for (const name of denied) await assert.rejects(readFollowupTool({ item: {} }, name, {}, { live: () => true, dispatch: async () => { dispatched++; } }), /only use their read-only/);
  assert.equal(dispatched, 0); assert.ok(FOLLOWUP_READ_TOOLS.has('memory_recall')); assert.ok(FOLLOWUP_READ_TOOLS.has('browser_open')); assert.ok(FOLLOWUP_READ_TOOLS.has('research_search'));
});
test('side reads are not cut off at 12 calls and cancellation still discards a late read', async () => {
  const work = { item: {} }; let live = true;
  const dispatch = async () => ({ content: [] });
  for (let index = 0; index < 25; index++) await readFollowupTool(work, 'workspace_read', {}, { live: () => live, dispatch });
  assert.equal(work.readCalls, 25);
  assert.equal(work.item.reads.length, 25);
  const late = { item: {} };
  await assert.rejects(readFollowupTool(late, 'workspace_read', {}, { live: () => live, dispatch: async () => { live = false; return { content: [] }; } }), /stopped/);
  assert.equal(late.item.reads[0].status, 'error');
});
test('side-answer browser_open uses an isolated scope while earlier snapshot/inspect reads the parent page and ended() cleans up', async () => {
  const opened = new Set();
  const hasScope = id => opened.has(id);
  assert.equal(followupBrowserScope('browser_snapshot', 'side-1', hasScope), null);
  assert.equal(followupBrowserScope('browser_inspect', 'side-1', hasScope), null);
  assert.equal(followupBrowserScope('browser_open', 'side-1', hasScope), 'side-1');
  opened.add('side-1');
  assert.equal(followupBrowserScope('browser_snapshot', 'side-1', hasScope), 'side-1');
  assert.equal(followupBrowserScope('browser_inspect', 'side-1', hasScope), 'side-1');
  assert.equal(followupBrowserScope('browser_snapshot', 'side-2', hasScope), null);
  assert.equal(followupBrowserScope('workspace_read', 'side-1', hasScope), null);
  assert.equal(followupBrowserScope('browser_open', null, hasScope), null);

  const run = { message: { id: 'reply' } };
  const ended = [];
  let writes = false;
  const agent = new LiveFollowups({
    getRun: id => id === 'parent' ? run : undefined,
    getChat: () => ({ messages: [] }),
    prepare: async () => ({ selection: { provider: 'codex' }, prompt: 'Check the link.' }),
    steer: async () => false,
    execute: async () => ({ text: 'Checked link.' }),
    save: async () => {},
    emit: () => {},
    stop: () => {},
    ended: id => ended.push(id),
    steering: { writes: () => writes },
  });
  assert.match(agent.toolInstructions(), /isolated browser tab/);
  assert.match(agent.toolInstructions(), /click or type in the browser, write, run commands/);
  writes = true;
  assert.match(agent.toolInstructions(), /click or type in the browser, run commands/);
  assert.doesNotMatch(agent.toolInstructions(), /click or type in the browser, write, run commands/);

  const { followup } = await agent.send({ conversationId: 'parent', text: 'Check the link.' });
  await agent.settle('parent');
  assert.deepEqual(ended, [followup]);
});
test('follow-up reads use the owning active parent and stop with the side answer', async () => {
  const run = { message: { id: 'reply' } }; let finish;
  const agent = new LiveFollowups({ getRun: id => id === 'parent' ? run : undefined, getChat: () => ({ messages: [] }), prepare: async () => ({ selection: { provider: 'codex' }, prompt: 'Read the file.' }), steer: async () => false,
    execute: async request => { await agent.read(request.conversationId, 'workspace_read', { path: 'file.txt' }, async (_tool, _args, parent) => { assert.equal(parent, 'parent'); return { content: [] }; }); return new Promise(resolve => { finish = resolve; }); }, save: async () => {}, emit: () => {}, stop: () => {} });
  const { followup } = await agent.send({ conversationId: 'parent', text: 'Read the file.' });
  while (!finish) await new Promise(resolve => setImmediate(resolve));
  assert.equal(run.message.followups[0].reads[0].status, 'done');
  agent.cancelOne('parent', followup);
  await assert.rejects(agent.read(followup, 'workspace_read', {}, async () => { throw Error('Must not dispatch'); }), /stopped/);
  finish({ text: 'Late result' }); await agent.settle('parent');
  assert.equal(agent.readScope(followup), null);
});

test('a real streaming API side answer reads through the same bounded tool scope while the main task stays active', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'exomina-side-api-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'fixture.txt'), 'Actual API-side read evidence.', 'utf8');
  const run = { message: { id: 'main-reply' }, cancelled: false }; let requests = 0, reads = 0;
  const schema = { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false };
  const definitions = followupReadDefinitions([{ name: 'workspace_read', description: 'Read a fixture.', inputSchema: schema }, { name: 'workspace_write', inputSchema: schema }]);
  const server = http.createServer(async (request, response) => {
    const chunks = []; for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')); requests++;
    assert.deepEqual(body.tools.map(tool => tool.function.name), ['workspace_read']);
    const last = body.messages.at(-1);
    const delta = last.role === 'tool' ? { content: 'Checked: ' + last.content } : { tool_calls: [{ index: 0, id: 'read-once', type: 'function', function: { name: 'workspace_read', arguments: JSON.stringify({ path: 'fixture.txt' }) } }] };
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: last.role === 'tool' ? 'stop' : 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => new Promise(resolve => server.close(resolve)));
  const api = new ApiAgent({ getConnection: () => ({ protocol: 'openai', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', model: 'synthetic-side' }),
    callTool: (name, args, id) => followups.read(id, name, args, async (_name, input, parent) => { assert.equal(parent, 'main'); assert.equal(input.path, 'fixture.txt'); reads++; return { content: [{ type: 'text', text: await readFile(path.join(dir, input.path), 'utf8') }] }; }) });
  const followups = new LiveFollowups({ getRun: id => id === 'main' ? run : undefined, getChat: () => ({ messages: [] }), prepare: async () => ({ selection: { provider: 'openai-api' }, readOnlyTools: true, prompt: 'Check the fixture.' }),
    steer: async () => false, execute: input => api.run({ provider: input.selection.provider, conversationId: input.conversationId, prompt: input.prompt, toolDefinitions: definitions, ephemeral: true, noPersistence: true }), save: async () => {}, emit: () => {}, stop: id => api.cancel(id) });
  await followups.send({ conversationId: 'main', text: 'Check the fixture.' }); await followups.settle('main');
  const item = run.message.followups[0];
  assert.equal(item.status, 'answered'); assert.match(item.answer, /Actual API-side read evidence/); assert.equal(item.taskStatus, 'pending');
  assert.equal(reads, 1); assert.equal(requests, 2); assert.equal(run.cancelled, false);
});

test('all tool-capable native providers including antigravity get side-answer read and steering tools, kept eager in ACP', async () => {
  for (const provider of ['codex', 'claude', 'antigravity', 'grok', 'muse-code']) {
    assert.equal(FOLLOWUP_TOOL_PROVIDERS.has(provider), true, `expected ${provider} in FOLLOWUP_TOOL_PROVIDERS`);
  }
  const mainSource = readFileSync(new URL('../desktop/main.mjs', import.meta.url), 'utf8');
  assert.match(mainSource, /FOLLOWUP_TOOL_PROVIDERS\.has\(selection\.provider\)/);

  // task_status and task_steer stay eager even if a catalog exceeds the 30-tool threshold.
  assert.equal(CORE_TOOL_NAMES.has('task_status'), true);
  assert.equal(CORE_TOOL_NAMES.has('task_steer'), true);
  const largeCatalog = followupDefinitions([
    ...[...FOLLOWUP_READ_TOOLS].map(name => ({ name, description: name, inputSchema: { type: 'object', properties: {} } })),
    ...Array.from({ length: 12 }, (_, i) => ({ name: `extra_tool_${i}`, description: 'extra', inputSchema: { type: 'object', properties: {} } })),
  ]);
  const { eager } = selectEagerToolDefinitions(largeCatalog, { threshold: 20 });
  assert.ok(eager.some(tool => tool.name === 'task_status'));
  assert.ok(eager.some(tool => tool.name === 'task_steer'));

  // Antigravity tool lease exposes follow-up read, task_status, and task_steer tools cleanly.
  const leaseTools = followupDefinitions([
    { name: 'workspace_read', description: 'Read file', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } },
    { name: 'browser_open', description: 'Navigate', inputSchema: { type: 'object', properties: { url: { type: 'string' } } } },
  ]);
  const lease = await antigravityToolLease(
    { gateway: { script: 'fake-gateway.mjs' }, callTool: async () => ({ content: [{ type: 'text', text: '{}' }] }) },
    { conversationId: 'side-1', cancelled: false, turnEnded: false, toolDefinitions: leaseTools },
    { noTools: false, hostToolsOnly: true, inlineImages: true, acpFallback: true },
  );
  try {
    assert.ok(lease.toolNames.includes('workspace_read'));
    assert.ok(lease.toolNames.includes('browser_open'));
    assert.ok(lease.toolNames.includes('task_status'));
    assert.ok(lease.toolNames.includes('task_steer'));
    assert.equal(lease.toolNames.includes('browser_click'), false);
  } finally {
    lease.close();
  }
  assert.match(mainSource, /followupBrowserScope/);
  assert.match(mainSource, /ended:\s*id\s*=>/);
});
