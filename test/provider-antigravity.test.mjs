import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { rm, readFile, writeFile, mkdir, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AntigravityProvider, parseAntigravityModels, antigravityError, applyAntigravityEvent, antigravityLoginMenu, groupAntigravityModels, antigravityModelSlug } from '../desktop/provider-antigravity.mjs';
import * as antigravityModule from '../desktop/provider-antigravity.mjs';
import { subscriptionEnvironment, ProviderManager } from '../desktop/providers.mjs';
import { getProvider } from '../desktop/provider-catalog.mjs';
import { acquireAntigravityTurn, antigravityEnvironment, antigravityTlsSwitchRefused, ANTIGRAVITY_NO_BROWSER, ANTIGRAVITY_SETTINGS } from '../desktop/antigravity-profile.mjs';
import { loginOutput, officialLoginUrl } from '../desktop/provider-auth.mjs';
import { RunActivity } from '../desktop/activity.mjs';

function fakeChild(lines, { code = 0, stderr = '' } = {}) {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.written = '';
  child.stdin.on('data', chunk => { child.written += chunk; });
  child.stdin.on('finish', () => setImmediate(() => {
    for (const line of lines) child.stdout.write(typeof line === 'string' ? line + '\n' : JSON.stringify(line) + '\n');
    if (stderr) child.stderr.write(stderr);
    child.stdout.end(); child.stderr.end();
    setImmediate(() => child.emit('close', code));
  }));
  return child;
}
function manager(child, t) {
  const calls = { spawn: [], steps: [], stopped: 0 };
  const dataDir = path.join(tmpdir(), `exomina-antigravity-test-${randomUUID()}`);
  t?.after(() => rm(dataDir, { recursive: true, force: true }));
  return { calls, workspace: process.cwd(), dataDir, prepare: async () => {}, environment: () => ({}), modelCache: new Map(),
    spawn: (exe, args, provider, cwd, env) => { calls.spawn.push({ exe, args, provider, cwd, env }); return child; },
    stopChild: () => { calls.stopped++; },
    delta(state, text) { state.text = (state.text || '') + text; },
    toolStep(state, step) { calls.steps.push(step); } };
}

test('model list is parsed from agy models output', () => {
  assert.deepEqual(parseAntigravityModels('gemini-3.8-flash-high     Gemini 3.8 Flash (High)\r\ngemini-3.1-pro-high       Gemini 3.1 Pro (High)\n...\n'),
    [{ id: 'gemini-3.8-flash-high', label: 'Gemini 3.8 Flash (High)' }, { id: 'gemini-3.1-pro-high', label: 'Gemini 3.1 Pro (High)' }]);
});

// The documented `agy models` listing for a plan with Neon and Carbon (antigravity.google/docs/cli/headless).
const NEON_LISTING = parseAntigravityModels(`gemini-4-neon-xhigh            Gemini 4 Neon (XHigh)
gemini-4-neon-high             Gemini 4 Neon (High)
gemini-4-neon-medium           Gemini 4 Neon (Medium)
gemini-4-neon-low              Gemini 4 Neon (Low)
gemini-4-carbon-high           Gemini 4 Carbon (High)
gemini-4-carbon-medium         Gemini 4 Carbon (Medium)
gemini-4-carbon-low            Gemini 4 Carbon (Low)
gemini-pro-orchestrator-neon   Orchestrator (Neon)
gemini-pro-orchestrator        Orchestrator (Carbon)
`);

test('each Gemini model appears once with the thinking levels Google offers for it', () => {
  const levels = ids => ids.map(id => ({ id, label: { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high' }[id] }));
  assert.deepEqual(groupAntigravityModels(NEON_LISTING), [
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: levels(['low', 'medium', 'high', 'xhigh']), defaultEffort: 'high' },
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', efforts: levels(['low', 'medium', 'high']), defaultEffort: 'high' },
    { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', efforts: [], defaultEffort: '' },
    { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)', efforts: [], defaultEffort: '' },
  ]);
  // A suffix without the matching label is not treated as a level.
  assert.deepEqual(groupAntigravityModels([{ id: 'tool-high', label: 'Tool for heights' }]), [{ id: 'tool-high', label: 'Tool for heights', efforts: [], defaultEffort: '' }]);
});

// What `agy models` (CLI 1.5.12, signed in with Google AI Pro) actually writes to another program:
// one tab between slug and label, LF line ends, and its progress line on stderr.
const CLI_LISTING = ['gemini-4-neon-high\tGemini 4 Neon (High)', 'gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)', 'gemini-4-neon-medium\tGemini 4 Neon (Medium)',
  'gemini-4-neon-low\tGemini 4 Neon (Low)', 'gemini-4-argon-medium\tGemini 4 Argon (Medium)', 'gemini-4-argon-high\tGemini 4 Argon (High)', 'gemini-4-argon-low\tGemini 4 Argon (Low)',
  'gemini-pro-orchestrator-neon\tOrchestrator (Neon)', 'gemini-pro-orchestrator-g1-pro\tOrchestrator (Argon)', 'gemini-3.8-flash-high\tGemini 3.8 Flash (High)',
  'gpt-oss-120b-medium\tGPT-OSS 120B (Medium)', ''].join('\n');

test('the model list reads the tab-separated rows the CLI prints for another program', () => {
  const models = parseAntigravityModels(CLI_LISTING);
  assert.equal(models.length, 11);
  assert.deepEqual(models[0], { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' });
  assert.deepEqual(models.at(-1), { id: 'gpt-oss-120b-medium', label: 'GPT-OSS 120B (Medium)' });
  assert.deepEqual(parseAntigravityModels('Fetching available models...\n'), [], 'the progress line is not a model');
  const levels = ids => ids.map(id => ({ id, label: { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high' }[id] }));
  const grouped = groupAntigravityModels(models);
  assert.deepEqual(grouped[0], { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: levels(['low', 'medium', 'high', 'xhigh']), defaultEffort: 'high' });
  assert.deepEqual(grouped.find(model => model.id === 'gemini-pro-orchestrator-g1-pro'), { id: 'gemini-pro-orchestrator-g1-pro', label: 'Orchestrator (Argon)', efforts: [], defaultEffort: '' });
  assert.equal(antigravityModelSlug(models, 'gemini-4-neon', 'xhigh'), 'gemini-4-neon-xhigh');
});

test('Gemini shows as connected when the signed-in CLI lists models, and a signed-out profile says so plainly', async t => {
  const outputs = [{ code: 0, stdout: CLI_LISTING, stderr: 'Fetching available models...\n' },
    { code: 1, stdout: '', stderr: 'Fetching available models...\nError: Please sign in to view available models. Launch the CLI without arguments to sign in.\n' },
    { code: 0, stdout: '', stderr: 'Fetching available models...\n' }];
  const m = manager(null, t), spawned = [];
  const provider = new AntigravityProvider(m, { spawnImpl: (exe, args, options) => {
    const child = new EventEmitter(), output = outputs[spawned.length];
    spawned.push({ args, options }); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    setImmediate(() => { child.stdout.end(output.stdout); child.stderr.end(output.stderr); setImmediate(() => child.emit('close', output.code)); });
    return child;
  } });
  provider.executable = async () => 'C:\\agy\\agy.exe';
  const connected = await provider.status();
  assert.equal(connected.connected, true); assert.match(connected.detail, /Antigravity connected/);
  assert.deepEqual(spawned[0].args, ['--log-file', process.platform === 'win32' ? 'NUL' : '/dev/null', 'models']);
  const signedOut = await provider.status();
  assert.equal(signedOut.connected, false); assert.match(signedOut.detail, /Gemini is not signed in/);
  const empty = await provider.status();
  assert.equal(empty.connected, false); assert.match(empty.detail, /listed no models/); assert.doesNotMatch(empty.detail, /Fetching/);
});

test('a picker choice runs the exact Google slug for its thinking level', () => {
  assert.equal(antigravityModelSlug(NEON_LISTING, 'gemini-4-neon', 'xhigh'), 'gemini-4-neon-xhigh');
  assert.equal(antigravityModelSlug(NEON_LISTING, 'gemini-4-neon', undefined), 'gemini-4-neon-high');
  assert.equal(antigravityModelSlug(NEON_LISTING, 'gemini-4-carbon', 'max'), 'gemini-4-carbon-high', 'a level the model lacks falls back to its default');
  assert.equal(antigravityModelSlug(NEON_LISTING, 'gemini-pro-orchestrator-neon', 'high'), 'gemini-pro-orchestrator-neon');
  assert.equal(antigravityModelSlug(NEON_LISTING, 'gemini-4-neon-medium', 'low'), 'gemini-4-neon-medium', 'an exact saved slug keeps its level');
  assert.equal(antigravityModelSlug(null, 'gemini-4-neon', 'low'), 'gemini-4-neon-low');
  assert.equal(antigravityModelSlug(null, 'gemini-4-neon-high', 'low'), 'gemini-4-neon-high');
  assert.equal(antigravityModelSlug(NEON_LISTING, undefined, 'high'), undefined);
});

test('errors become plain next steps', () => {
  assert.match(antigravityError('Error: authentication required'), /not signed in.*Sign in/);
  assert.match(antigravityError('invalid model selection (--model "x")'), /does not offer the selected model/);
  assert.match(antigravityError(''), /stopped without an answer/);
  assert.match(antigravityError('daily usage quota exhausted'), /plan’s usage limit is reached/);
  assert.doesNotMatch(antigravityError('temporary rate limit, retry later'), /plan’s usage limit is reached/);
  assert.doesNotMatch(antigravityError('RESOURCE_EXHAUSTED: requests per minute exceeded'), /plan’s usage limit is reached/);
});

test('stream events update text, tool steps and the conversation id', () => {
  const m = manager(), state = {};
  applyAntigravityEvent({ event: 'init', conversation_id: 'c-1', init: {} }, state, m);
  applyAntigravityEvent({ event: 'step_update', step_update: { conversation_id: 'c-1', step_index: 2, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Hel' } }, state, m);
  applyAntigravityEvent({ event: 'step_update', step_update: { conversation_id: 'c-1', step_index: 2, state: 'DONE', step_type: 'agent_response', text_delta: 'lo' } }, state, m);
  applyAntigravityEvent({ event: 'step_update', step_update: { step_index: 4, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'echo hi' }, output: 'hi\r\n' } } }, state, m);
  applyAntigravityEvent({ event: 'step_update', step_update: { step_index: 5, state: 'DONE', step_type: 'tool', tool_name: 'write_to_file', tool_info: { error: { type: 'denied', message: 'Permission denied' } } } }, state, m);
  const result = applyAntigravityEvent({ event: 'result', result: { status: 'SUCCESS', response: 'Hello' } }, state, m);
  assert.equal(state.sessionId, 'c-1'); assert.equal(state.text, 'Hello'); assert.equal(result.status, 'SUCCESS');
  assert.deepEqual(m.calls.steps.map(step => [step.name, step.status, step.output]), [['run_command', 'done', 'hi\r\n'], ['write_to_file', 'error', 'Permission denied']]);
});

test('offloaded media paths are removed and do not confirm delivery of pixels',()=>{
  const m=manager(),state={};
  applyAntigravityEvent({event:'step_update',step_update:{step_index:1,state:'DONE',step_type:'tool',tool_name:'call_mcp_tool',
    tool_info:{output:'[image content omitted]\n[Resource offloaded to file:///synthetic/provider-runtime/media_0.png]'}}},state,m);
  const step=m.calls.steps[0];
  assert.equal(step.outcomeConfirmed,false);
  assert.match(step.detail,/could not be inspected/);
  assert.doesNotMatch(step.output,/file:\/\/|media_0\.png/);
});

test('a turn sends one prompt over stdin, continues the saved conversation and returns the streamed reply', async t => {
  const child = fakeChild([
    { event: 'init', conversation_id: 'conv-9', init: { tools: [] } },
    'not json is ignored',
    { event: 'step_update', step_update: { conversation_id: 'conv-9', step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'Answer.' } },
    { event: 'result', result: { conversation_id: 'conv-9', status: 'SUCCESS', response: 'Answer.' } },
  ]);
  const m = manager(child, t), provider = new AntigravityProvider(m, { executablePath: process.execPath }), state = {};
  const result = await provider.run({ prompt: 'Hi there', sessionId: 'conv-9', model: 'gemini-3.8-flash-high', effort: 'high' }, state);
  assert.deepEqual(result, { sessionId: 'conv-9', text: 'Answer.' });
  const { args, provider: id } = m.calls.spawn[0];
  assert.equal(id, 'antigravity');
  for (const pair of [['--input-format', 'stream-json'], ['--output-format', 'stream-json'], ['--conversation', 'conv-9'], ['--model', 'gemini-3.8-flash-high']]) assert.equal(args[args.indexOf(pair[0]) + 1], pair[1]);
  assert.ok(!args.includes('--effort'), 'the thinking level is carried by the model slug');
  assert.ok(args.includes('--sandbox')); assert.ok(!args.includes('--dangerously-skip-permissions'));
  assert.ok(args.includes('--disable-slash-commands'));
  assert.equal(m.calls.spawn[0].env.USERPROFILE, path.join(m.dataDir, 'antigravity-home'));
  assert.notEqual(m.calls.spawn[0].cwd, m.workspace);
  assert.deepEqual(JSON.parse(child.written), { event: 'user', message: { content: 'Hi there' } });
});

test('a transcript line yields its step’s thinking, preferring a raw record, and nothing else does', () => {
  const { antigravityStepThinking } = antigravityModule;
  assert.deepEqual(antigravityStepThinking({ step_index: 4, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content: 'Answer.', thinking: 'Weighing the two options.' }), { step: 4, text: 'Weighing the two options.' });
  assert.equal(antigravityStepThinking({ type: 'PLANNER_RESPONSE', thinking: 'Summary.', raw_thinking: 'Raw thoughts.' }).text, 'Raw thoughts.');
  assert.equal(antigravityStepThinking({ type: 'PLANNER_RESPONSE', thinking: 'Summary.', rawThinking: 'Raw thoughts.' }).text, 'Raw thoughts.');
  assert.deepEqual(antigravityStepThinking({ step_index: 2, type: 'PLANNER_RESPONSE', thinking: 'T', thinking_duration: '3.5s' }), { step: 2, text: 'T', seconds: 3.5 });
  for (const line of [{ type: 'PLANNER_RESPONSE', content: 'No thinking.' }, { type: 'PLANNER_RESPONSE', thinking: '  ' }, { type: 'USER_INPUT', thinking: 'x' }, { type: 'ERROR_MESSAGE', error: 'e' }, null, 'text'])
    assert.equal(antigravityStepThinking(line), null);
});

test('the thinking reader follows only this turn’s new transcript lines, across partial writes and split characters', async t => {
  const { AntigravityThinkingReader, antigravityTranscriptPath } = antigravityModule;
  const home = path.join(tmpdir(), `exomina-agy-thinking-${randomUUID()}`); t.after(() => rm(home, { recursive: true, force: true }));
  const file = antigravityTranscriptPath(home, 'conv-resumed-1');
  await mkdir(path.dirname(file), { recursive: true });
  const line = (step, thinking) => JSON.stringify({ step_index: step, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content: 'c', thinking }) + '\n';
  await writeFile(file, line(1, 'An earlier turn’s thought.'));
  const reader = new AntigravityThinkingReader(home);
  await reader.bind('conv-resumed-1');
  assert.deepEqual(await reader.read(), [], 'a resumed conversation starts at the end of its transcript');
  const next = Buffer.from(line(3, 'Gedanke über Zürich ☕ und mehr.'));
  const split = next.indexOf(Buffer.from('☕')) + 1;
  await appendFile(file, next.subarray(0, split));
  assert.deepEqual(await reader.read(), [], 'half a line is held back');
  await appendFile(file, next.subarray(split));
  assert.deepEqual((await reader.read()).map(item => [item.step, item.text]), [[3, 'Gedanke über Zürich ☕ und mehr.']]);
  await appendFile(file, line(3, 'Gedanke über Zürich ☕ und mehr.') + JSON.stringify({ step_index: 4, type: 'TOOL_RESULT', content: 'x' }) + '\n');
  assert.deepEqual(await reader.read(), [], 'a step is shown once, and other lines carry no thinking');
  await writeFile(file, line(9, 'From a rewritten file.'));
  assert.deepEqual(await reader.read(), [], 'a rewritten transcript is followed from its new end');
  const fresh = new AntigravityThinkingReader(home);
  await fresh.bind('conv-resumed-1', { fresh: true });
  assert.deepEqual((await fresh.read()).map(item => item.step), [9], 'a new conversation reads from the start');
  const missing = new AntigravityThinkingReader(home);
  await missing.bind('conv-not-written-yet');
  assert.deepEqual(await missing.read(), []);
  await missing.bind('../escape');
  assert.equal(missing.conversationId, 'conv-not-written-yet', 'only plain conversation ids name a transcript');
});

test('Neon’s thinking reaches the timeline from the transcript without moving its answer into the work notes', async t => {
  const message = { id: 'reply', content: '' }, events = [];
  const activity = new RunActivity(message, { conversationId: 'chat', emit: event => events.push(event) });
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  const m = manager(child, t);
  Object.assign(m, {
    delta(state, text, block) { state.text = (state.text || '') + text; activity.delta(text, block); },
    toolStep(state, step) { activity.tool(step); },
    thinking(...args) { ProviderManager.prototype.thinking.apply({ emit: event => activity.thinking(event) }, args); },
  });
  const step = (index, type, extra) => ({ event: 'step_update', step_update: { conversation_id: 'conv-neon-1', step_index: index, state: 'DONE', step_type: type, ...extra } });
  child.stdin.on('finish', () => setImmediate(async () => {
    const { antigravityTranscriptPath } = antigravityModule;
    const file = antigravityTranscriptPath(m.calls.spawn[0].cwd, 'conv-neon-1');
    await mkdir(path.dirname(file), { recursive: true });
    const planner = (index, content, thinking) => JSON.stringify({ step_index: index, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content, thinking }) + '\n';
    await writeFile(file, planner(1, 'Let me check.', 'I should read the file first.') + planner(3, 'Answer.', 'The file confirms it.'));
    for (const event of [{ event: 'init', conversation_id: 'conv-neon-1', init: {} }, step(1, 'agent_response', { text_delta: 'Let me check.' }),
      step(2, 'tool', { tool_name: 'view_file', tool_info: { name: 'view_file', output: 'ok' } }), step(3, 'agent_response', { text_delta: 'Answer.' }),
      { event: 'result', result: { conversation_id: 'conv-neon-1', status: 'SUCCESS', response: 'Answer.' } }]) child.stdout.write(JSON.stringify(event) + '\n');
    child.stdout.end(); child.stderr.end();
    setImmediate(() => child.emit('close', 0));
  }));
  const provider = new AntigravityProvider(m, { executablePath: process.execPath }), state = {};
  const result = await provider.run({ prompt: 'Is it there?', model: 'gemini-4-neon-high' }, state);
  activity.finish(result.text);
  assert.equal(result.text, 'Answer.');
  assert.equal(message.content, 'Answer.', 'the answer stays the reply');
  assert.deepEqual(message.activity.map(item => [item.kind, item.text ?? item.name]), [
    ['thinking', 'I should read the file first.'], ['note', 'Let me check.'], ['tool', 'view_file'], ['thinking', 'The file confirms it.']]);
  assert.ok(message.activity.filter(item => item.kind === 'thinking').every(item => item.status === 'done'));
  const placed = events.find(event => event.type === 'chat.activity' && event.step.text === 'I should read the file first.');
  assert.ok(placed.before, 'the window is told where the late block belongs');
});

test('a late thinking block keeps its reported duration and goes before the step it belongs to', () => {
  let clock = Date.parse('2026-11-24T02:00:10Z');
  const message = { id: 'reply', content: '' }, events = [];
  const activity = new RunActivity(message, { conversationId: 'chat', emit: event => events.push(event), now: () => clock });
  activity.delta('Narration.');
  activity.tool({ id: 'antigravity-5', name: 'run_command', status: 'done', output: 'ok' });
  activity.thinking({ id: 'antigravity-thinking-4', text: 'Plan.', done: true, late: { before: 'antigravity-5', seconds: 4 } });
  activity.thinking({ id: 'antigravity-thinking-4', text: 'Plan.', done: true, late: {} });
  assert.deepEqual(message.activity.map(item => item.kind), ['thinking', 'note', 'tool'], 'shown once, ahead of its narration');
  assert.equal(message.activity[0].startedAt, '2026-11-24T02:00:06.000Z');
  assert.equal(events.at(-1).before, message.activity[1].id);
});

test('a failed turn reports the provider error in plain language', async t => {
  const child = fakeChild([{ event: 'result', result: { status: 'ERROR', error: 'authentication required' } }], { code: 1 });
  const m = manager(child, t), provider = new AntigravityProvider(m, { executablePath: process.execPath });
  await assert.rejects(provider.run({ prompt: 'x' }, {}), /not signed in/);
});

test('stopping a reply stops the CLI process and reports Stopped', async t => {
  const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  const m = manager(child, t), provider = new AntigravityProvider(m, { executablePath: process.execPath }), state = {};
  const running = provider.run({ prompt: 'x' }, state);
  while (!m.calls.spawn.length) await new Promise(resolve => setImmediate(resolve));
  state.cancelled = true; state.adapterCancel(); child.stdout.end(); child.emit('close', null);
  await assert.rejects(running, /Stopped/); assert.equal(m.calls.stopped, 1);
});

test('a missing CLI is reported as not installed with the official install route', async () => {
  const m = manager(), provider = new AntigravityProvider(m);
  provider.executable = async () => null;
  const status = await provider.status();
  assert.equal(status.installed, false); assert.equal(status.connected, false); assert.match(status.detail, /antigravity\.google\/cli\/install\.ps1/);
  await assert.rejects(provider.connect(), /Install Antigravity CLI/);
});

test('Antigravity uses its protected Exomina profile and never receives Google API keys', () => {
  const env = subscriptionEnvironment('antigravity', 'C:\\data', { USERPROFILE: 'C:\\Users\\me', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local', GEMINI_API_KEY: 'secret', GOOGLE_API_KEY: 'secret', PATH: 'C:\\bin' });
  assert.equal(env.USERPROFILE, path.join('C:\\data', 'antigravity-home')); assert.equal(env.LOCALAPPDATA, path.join('C:\\data', 'antigravity-home', 'AppData', 'Local'));
  assert.equal(env.GEMINI_API_KEY, undefined); assert.equal(env.GOOGLE_API_KEY, undefined);
  assert.equal(getProvider('antigravity')?.mode, 'subscription');
});

test('a tool-enabled Antigravity turn receives isolated MCP settings and attached image/file references', async t => {
  const child = fakeChild([{ event: 'result', result: { status: 'SUCCESS', response: 'Done.' } }]);
  const m = manager(child, t);
  m.gateway = { script: path.join(process.cwd(), 'desktop', 'mcp-stdio.mjs') };
  m.callTool = async () => ({ content: [] });
  const state = { conversationId: 'attachment-run', toolDefinitions: [{ name: 'browser_snapshot', inputSchema: { type: 'object' } }] };
  const provider = new AntigravityProvider(m, { executablePath: process.execPath });
  let config;
  const spawn = m.spawn;
  m.spawn = (exe, args, id, cwd, env) => { config = readFile(path.join(cwd, '.gemini', 'config', 'mcp_config.json'), 'utf8'); return spawn(exe, args, id, cwd, env); };
  await provider.run({ prompt: 'Inspect these.', attachments: [{ name: 'notes.md', path: path.join(m.workspace, 'notes.md') }], images: [{ mimeType: 'image/png', dataBase64: 'cGl4ZWxz' }] }, state);
  assert.deepEqual(Object.keys(JSON.parse(await config).mcpServers), ['exomina']);
  const prompt = JSON.parse(child.written).message.content;
  assert.match(prompt, /notes.md/); assert.match(prompt, /antigravity_attachment_read/);
  // The turn runs in this chat's own profile folder, never the shared sign-in profile.
  const home = m.calls.spawn[0].cwd;
  assert.equal(path.dirname(home), path.join(m.dataDir, 'antigravity-lanes'));
  const settings = JSON.parse(await readFile(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8'));
  assert.equal(settings.useG1Credits, false); assert.deepEqual(settings.permissions.allow, ['mcp(exomina/*)']);
  assert.ok(settings.permissions.deny.includes('command(*)'));
  assert.deepEqual(JSON.parse(await readFile(path.join(home, '.gemini', 'config', 'mcp_config.json'), 'utf8')), { mcpServers: {} });
});

test('Antigravity contains failed input and output pipes and rejects the turn safely', async t => {
  for (const name of ['stdin', 'stdout', 'stderr']) {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    const m = manager(child, t), provider = new AntigravityProvider(m, { executablePath: process.execPath });
    m.stopChild = () => { m.calls.stopped++; child.emit('close', 1); };
    const running = provider.run({ prompt: 'x' }, {}), rejected = assert.rejects(running, error => error.handoffUnsafe && /Synthetic/.test(error.message));
    while (!m.calls.spawn.length) await new Promise(resolve => setImmediate(resolve));
    assert.doesNotThrow(() => child[name].emit('error', new Error('Synthetic pipe failure')));
    await rejected;
    assert.equal(m.calls.stopped, 1);
    assert.doesNotThrow(() => child[name].emit('error', new Error('Late pipe failure')));
  }
});

test('Antigravity preserves structured provider errors', () => {
  assert.match(antigravityError({ message: 'authentication required', code: 401 }), /not signed in/);
  assert.match(antigravityError({ code: 'usage_limit_exceeded', message: 'Allowance ended.' }), /plan’s usage limit/);
});

const GOOGLE_SIGN_IN = 'https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=1071006060591-example.apps.googleusercontent.com&code_challenge=abc&code_challenge_method=S256&prompt=consent&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&scope=openid&state=xyz';
const LOGIN_MENU = '\x1b[1m Welcome to the Antigravity CLI. You are currently not signed in.\r\n Select login method:\r\n\x1b[36m > 1. Google OAuth\x1b[0m\r\n   2. Use a Google Cloud project\r\n';
const BROWSER_PROMPT = url => `  Your browser should open automatically. If not: ${url} If you aren't automatically redirected, paste the authorization code below: authorization code...\r\n`;
/** The synthetic sign-in terminal records the keys typed by the provider. */
function loginTerminal() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.typed = [];
  child.stdin.on('data', chunk => child.typed.push(String(chunk)));
  return child;
}

function signInHarness(t, { signedIn = false, pollMs = 5, codeConfirmMs = 60000 } = {}) {
  const m = manager(null), lifecycle = new EventEmitter(), events = [], launches = [];
  const state = { signedIn };
  let closing = false, connecting;
  m.emit = event => {
    events.push(event);
    if (event.type === 'auth.completed' || event.type === 'auth.error') {
      lifecycle.emit('sign-in-finished', event);
    }
  };
  m.stopChild = target => {
    m.calls.stopped++;
    setImmediate(() => target.emit('close', null));
  };
  m.environment = () => ({
    HOME: 'unowned', USERPROFILE: 'unowned', APPDATA: 'unowned',
    SSH_CLIENT: 'unrelated', SSH_TTY: 'unrelated', SSH_CONNECTION: 'unrelated',
    Path: 'C:\\tools;C:\\Windows\\System32;C:\\Windows'
  });
  const provider = new AntigravityProvider(m, {
    signInPollMs: pollMs,
    signInStartMs: 200,
    signInCodeConfirmMs: codeConfirmMs,
    loginSpawnImpl(exe, args, options) {
      if (closing) {
        throw new Error('The sign-in fixture is closing.');
      }
      const child = loginTerminal();
      launches.push({ exe, args, options });
      // The provider has attached its stdout reader when this stream resumes.
      child.stdout.once('resume', () => lifecycle.emit('terminal-ready', child));
      return child;
    }
  });
  provider.executable = async () => 'C:\\agy\\agy.exe';
  provider.readModels = async () => ({
    installed: true,
    models: state.signedIn ? [{ id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' }] : [],
    // What readModels makes of the CLI's "Please sign in" answer.
    error: state.signedIn ? '' : antigravityError('Error: Please sign in to view available models.')
  });
  provider.command = async () => ({ code: 0, stdout: '', stderr: '' });
  const connect = () => {
    connecting = provider.connect();
    return connecting;
  };
  t.after(async () => {
    closing = true;
    try {
      if (provider.signIn) {
        await provider.cancelLogin(provider.signIn.id);
      }
    } finally {
      provider.close();
      // A failed readiness wait can end the test while profile setup is still running.
      await connecting?.catch(() => {});
      await rm(m.dataDir, { recursive: true, force: true });
    }
  });
  return { m, events, launches, state, provider, lifecycle, connect };
}

async function beginSignIn({ lifecycle, connect }) {
  const ready = once(lifecycle, 'terminal-ready', { signal: AbortSignal.timeout(5000) });
  const pending = connect();
  const [child] = await Promise.race([
    ready,
    pending.then(() => assert.fail('Sign-in returned before the terminal was ready.'))
  ]);
  return { child, pending };
}

async function openGooglePage(harness) {
  const { child, pending } = await beginSignIn(harness);
  child.stdout.write(LOGIN_MENU);
  child.stdout.write(BROWSER_PROMPT(GOOGLE_SIGN_IN));
  return { child, opened: await pending };
}

async function signInFinished({ lifecycle }) {
  const [event] = await once(lifecycle, 'sign-in-finished', { signal: AbortSignal.timeout(5000) });
  return event;
}

test('Gemini sign-in chooses Google OAuth, hands the official Google page to Exomina '
  + 'and finishes when the profile lists models', async t => {
  const harness = signInHarness(t);
  const { m, events, launches, state, provider } = harness;
  // Exercise a profile preparation that outlasts the old launch wait.
  m.prepare = () => new Promise(resolve => setTimeout(resolve, 80));

  const { child, pending } = await beginSignIn(harness);
  assert.equal(launches.length, 1);
  assert.deepEqual(launches[0].args, ['--log-file', process.platform === 'win32' ? 'NUL' : '/dev/null']);
  const env = launches[0].options.env;
  assert.equal(env.SSH_TTY, undefined);
  assert.equal(env.SSH_CLIENT, undefined);
  assert.equal(env.SSH_CONNECTION, undefined);
  assert.equal(env.USERPROFILE, path.join(m.dataDir, 'antigravity-home'));
  assert.equal(env.BROWSER, ANTIGRAVITY_NO_BROWSER);
  if (process.platform === 'win32') {
    assert.equal(env.Path, 'C:\\tools;C:\\Windows');
  }

  child.stdout.write(LOGIN_MENU);
  assert.deepEqual(child.typed, ['\r']);
  child.stdout.write(BROWSER_PROMPT(GOOGLE_SIGN_IN));
  child.stdout.write(LOGIN_MENU);
  const opened = await pending;
  assert.equal(opened.url, GOOGLE_SIGN_IN);
  assert.ok(opened.loginId);
  assert.match(opened.message, /browser.*automatically/);
  assert.deepEqual(child.typed, ['\r'], 'the login menu is answered once');
  assert.deepEqual(events.map(event => [event.type, event.provider, event.loginId]), [
    ['auth.url', 'antigravity', opened.loginId],
    ['auth.codeRequested', 'antigravity', opened.loginId]
  ]);
  assert.equal(events[0].url, GOOGLE_SIGN_IN);

  // The sign-in owns the profile until it finishes releasing the lease.
  await assert.rejects(async () => {
    const turn = await acquireAntigravityTurn(m.dataDir, {}, { idleOnly: true });
    await turn.close();
  }, /close its sign-in window/);
  const config = path.join(m.dataDir, 'antigravity-home', '.gemini', 'config', 'mcp_config.json');
  assert.deepEqual(JSON.parse(await readFile(config, 'utf8')), { mcpServers: {} });
  const completed = signInFinished(harness);
  state.signedIn = true;
  assert.deepEqual(await completed, {
    type: 'auth.completed', success: true, provider: 'antigravity', loginId: opened.loginId
  });
  assert.equal(m.calls.stopped, 1, 'the sign-in terminal is stopped once the account works');
  const next = await acquireAntigravityTurn(m.dataDir, {}, { idleOnly: true });
  await next.close();
  assert.equal(provider.signIn, null);
});

test('Gemini sign-in ignores unofficial addresses and other login options, '
  + 'then stops cleanly', async t => {
  const harness = signInHarness(t);
  const { m, events } = harness;
  const { child, pending } = await beginSignIn(harness);
  const otherMenu = LOGIN_MENU.replace(' > 1. Google OAuth', '   1. Google OAuth')
    .replace('   2. Use a Google Cloud project', ' > 2. Use a Google Cloud project');
  child.stdout.write(otherMenu);
  child.stdout.write(BROWSER_PROMPT(GOOGLE_SIGN_IN.replace(
    'accounts.google.com', 'accounts.google.com.evil.example'
  )));
  child.stdout.write(BROWSER_PROMPT(GOOGLE_SIGN_IN.replace(
    'antigravity.google%2Foauth-callback', 'example.com%2Fcallback'
  )));
  child.stdout.write(BROWSER_PROMPT(GOOGLE_SIGN_IN.replace('https:', 'http:')));
  await assert.rejects(pending, /did not appear in time/);
  assert.deepEqual(child.typed, [], 'no other login option is chosen');
  assert.deepEqual(events, [], 'nothing is offered as a link');
  assert.equal(m.calls.stopped, 1);
  const turn = await acquireAntigravityTurn(m.dataDir, {}, { idleOnly: true });
  await turn.close();
});

test('a Google code goes only to the waiting sign-in, '
  + 'and cancelling keeps the previous sign-in', async t => {
  const harness = signInHarness(t);
  const { m, events, provider } = harness;
  const { child, opened: { loginId } } = await openGooglePage(harness);
  const again = await provider.connect();
  assert.equal(again.loginId, loginId);
  assert.equal(again.codeRequested, true);
  assert.match(again.message, /already open/);
  await assert.rejects(provider.submitLoginCode('another-sign-in', '4/0Abc_def-123'),
    /no longer waiting/);
  await assert.rejects(provider.submitLoginCode(loginId, 'not a code!'),
    /Paste the authorization code/);
  const submitted = await provider.submitLoginCode(loginId, ' 4/0Abc_def-123 ');
  assert.match(submitted.message, /Waiting for confirmation/);
  assert.deepEqual(child.typed, ['\r', '4/0Abc_def-123', '\r']);
  await assert.rejects(provider.submitLoginCode(loginId, '4/0Abc_def-123'), /no longer waiting/);
  assert.deepEqual(await provider.cancelLogin('another-sign-in'), { cancelled: false });
  assert.deepEqual(await provider.cancelLogin(loginId), { cancelled: true });
  assert.equal(m.calls.stopped, 1);
  assert.equal(provider.signIn, null);
  assert.ok(!events.some(event => event.type === 'auth.completed'));
  const turn = await acquireAntigravityTurn(m.dataDir, {}, { idleOnly: true });
  await turn.close();
});

test('signing out during an open Gemini sign-in stops it and removes the protected profile',
  async t => {
    const harness = signInHarness(t);
    const { m, events, provider } = harness;
    await openGooglePage(harness);
    await provider.disconnect();
    assert.equal(m.calls.stopped, 1);
    assert.equal(provider.signIn, null);
    const config = path.join(m.dataDir, 'antigravity-home', '.gemini', 'config', 'mcp_config.json');
    await assert.rejects(readFile(config), { code: 'ENOENT' });
    assert.ok(!events.some(event => event.type === 'auth.completed'));
  });

test('an existing Gemini sign-in is confirmed without opening another one', async t => {
  const { events, launches, provider } = signInHarness(t, { signedIn: true });
  assert.match((await provider.connect()).message, /already signed in/);
  assert.equal(launches.length, 0);
  assert.deepEqual(events, [{ type: 'auth.completed', provider: 'antigravity', success: true }]);
});

test('the sign-in terminal closing early counts as success only when the profile works',
  async t => {
    for (const signedIn of [true, false]) {
      const harness = signInHarness(t, { pollMs: 60000 });
      const { child } = await openGooglePage(harness);
      const finished = signInFinished(harness);
      harness.state.signedIn = signedIn;
      child.emit('close', 0);
      const event = await finished;
      assert.equal(event.type, signedIn ? 'auth.completed' : 'auth.error');
      if (!signedIn) {
        assert.match(event.message, /closed before it finished.*previous sign-in was not removed/);
      }
    }
  });

async function codeSent(harness) {
  const { opened: { loginId } } = await openGooglePage(harness);
  await harness.provider.submitLoginCode(loginId, '4/0Abc_def-123');
  return loginId;
}

test('signing in again after a sent code starts over with a fresh Google page '
  + 'instead of the spent one', async t => {
  const harness = signInHarness(t, { pollMs: 60000 });
  const { m, events, launches, provider } = harness;
  const first = await codeSent(harness);
  const { opened: second } = await openGooglePage(harness);
  assert.equal(m.calls.stopped, 1, 'the spent sign-in is stopped');
  assert.equal(launches.length, 2, 'a new sign-in terminal starts');
  assert.notEqual(second.loginId, first);
  assert.equal(second.url, GOOGLE_SIGN_IN);
  const requested = events.filter(event => event.type === 'auth.codeRequested').at(-1);
  assert.equal(requested.loginId, second.loginId, 'the new sign-in offers its own code box');
  await provider.cancelLogin(second.loginId);
});

test('signing in again when the sent code did sign in confirms it without another Google page',
  async t => {
    const harness = signInHarness(t, { pollMs: 60000 });
    const { m, events, launches, state, provider } = harness;
    await codeSent(harness);
    state.signedIn = true;
    assert.match((await provider.connect()).message, /already signed in/);
    assert.equal(launches.length, 1);
    assert.equal(m.calls.stopped, 1);
    assert.equal(provider.signIn, null);
    assert.deepEqual(events.at(-1), { type: 'auth.completed', provider: 'antigravity', success: true });
  });

test('a sign-in whose profile turns out to be signed in already finishes '
  + 'instead of reporting a missing Google page', async t => {
  const harness = signInHarness(t);
  const { m, events, state, provider } = harness;
  const { pending } = await beginSignIn(harness);
  state.signedIn = true; // The CLI went straight to its normal screen.
  assert.match((await pending).message, /Gemini is signed in/);
  assert.equal(events.at(-1).type, 'auth.completed');
  assert.equal(m.calls.stopped, 1);
  assert.equal(provider.signIn, null);
});

test('a code Google never confirms ends the sign-in with a clear message, '
  + 'and the next sign-in starts fresh', async t => {
  const harness = signInHarness(t, { pollMs: 60000, codeConfirmMs: 30 });
  const { m, launches, provider } = harness;
  const finished = signInFinished(harness);
  const first = await codeSent(harness);
  assert.deepEqual(await finished, {
    type: 'auth.error',
    message: 'Google did not confirm that code. Sign in again for a new Google page and code. '
      + 'Your previous sign-in was not removed.',
    provider: 'antigravity',
    loginId: first
  });
  assert.equal(m.calls.stopped, 1);
  assert.equal(provider.signIn, null);
  const { pending } = await beginSignIn(harness);
  assert.equal(launches.length, 2);
  await assert.rejects(pending, /did not appear in time/);
});

test('a code Google confirms late still completes the sign-in when the confirmation window closes',
  async t => {
    const harness = signInHarness(t, { pollMs: 60000, codeConfirmMs: 30 });
    const completed = signInFinished(harness);
    const loginId = await codeSent(harness);
    harness.state.signedIn = true;
    assert.deepEqual(await completed, {
      type: 'auth.completed', success: true, provider: 'antigravity', loginId
    });
  });

test('sign-in settings keep SSH state and the CLI browser launcher out, without touching metadata or replies', async t => {
  const home = path.join(process.cwd(), '.verification', 'signin-profile');
  const original = { SSH_CLIENT: 'other', SSH_TTY: 'other', SSH_CONNECTION: 'other', ssh_tty: 'other', USERPROFILE: 'personal-profile', APPDATA: 'personal-appdata', PATH: 'C:\\bin;C:\\WINDOWS\\system32;C:\\WINDOWS\\System32\\Wbem' };
  const metadata = antigravityEnvironment(original, home);
  const signIn = antigravityEnvironment(original, home, { signIn: true });
  for (const env of [metadata, signIn]) {
    assert.equal(env.SSH_TTY, undefined); assert.equal(env.ssh_tty, undefined); assert.equal(env.SSH_CLIENT, undefined); assert.equal(env.SSH_CONNECTION, undefined);
    assert.equal(env.USERPROFILE, home); assert.equal(env.APPDATA, path.join(home, 'AppData', 'Roaming'));
  }
  assert.equal(metadata.BROWSER, undefined); assert.equal(metadata.PATH, original.PATH);
  assert.equal(signIn.BROWSER, ANTIGRAVITY_NO_BROWSER);
  assert.equal(signIn.PATH, process.platform === 'win32' ? 'C:\\bin;C:\\WINDOWS\\System32\\Wbem' : original.PATH);
  assert.equal(original.SSH_TTY, 'other');
  const child = fakeChild([{ event: 'result', result: { status: 'SUCCESS', response: 'Done.' } }]);
  const m = manager(child, t); m.environment = () => original;
  await new AntigravityProvider(m, { executablePath: process.execPath }).run({ prompt: 'x' }, {});
  assert.equal(m.calls.spawn[0].env.SSH_TTY, undefined); assert.equal(m.calls.spawn[0].env.SSH_CONNECTION, undefined);
  assert.equal(m.calls.spawn[0].env.BROWSER, undefined);
});

test('only Google sign-in requests that return to Antigravity become links', () => {
  const prompt = BROWSER_PROMPT(GOOGLE_SIGN_IN);
  assert.deepEqual(loginOutput(prompt, 'antigravity'), { url: GOOGLE_SIGN_IN, codeRequested: true });
  assert.deepEqual(loginOutput(LOGIN_MENU, 'antigravity'), { url: null, codeRequested: false });
  assert.equal(loginOutput(BROWSER_PROMPT(GOOGLE_SIGN_IN.replace('response_type=code', 'response_type=token')), 'antigravity').url, null);
  assert.equal(loginOutput(BROWSER_PROMPT(GOOGLE_SIGN_IN), 'claude').url, null);
  assert.equal(officialLoginUrl(GOOGLE_SIGN_IN, 'antigravity'), GOOGLE_SIGN_IN);
  assert.equal(officialLoginUrl(GOOGLE_SIGN_IN, 'codex'), null);
  assert.equal(antigravityLoginMenu(LOGIN_MENU), true);
  assert.equal(antigravityLoginMenu(LOGIN_MENU.replace('Google OAuth', 'Something else')), false);
});

test('metadata pipe failures settle only after the owned process closes and contain late errors', async t => {
  for (const name of ['stdout', 'stderr']) {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    const m = manager(child, t); let closed = false;
    m.stopChild = () => setImmediate(() => { closed = true; child.emit('close', 1); });
    const provider = new AntigravityProvider(m, { spawnImpl: (_exe, args) => {
      assert.deepEqual(args, ['--log-file', process.platform === 'win32' ? 'NUL' : '/dev/null', 'models']); return child;
    } });
    const command = provider.command(process.execPath, ['models']);
    while (!child[name].listenerCount('error')) await new Promise(resolve => setImmediate(resolve));
    assert.doesNotThrow(() => child[name].emit('error', new Error('Synthetic metadata pipe failure')));
    assert.match((await command).stderr, /Synthetic metadata/); assert.equal(closed, true);
    assert.doesNotThrow(() => child[name].emit('error', new Error('Late metadata failure')));
  }
});

test('a gateway token split across stderr chunks is redacted before a turn error is returned', async t => {
  const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  const m = manager(child, t);
  m.gateway = { script: path.join(process.cwd(), 'desktop', 'mcp-stdio.mjs') }; m.callTool = async () => ({ content: [] });
  const provider = new AntigravityProvider(m, { executablePath: process.execPath });
  let token;
  child.stdin.on('finish', async () => {
    const config = JSON.parse(await readFile(path.join(m.calls.spawn[0].cwd, '.gemini', 'config', 'mcp_config.json'), 'utf8'));
    token = config.mcpServers.exomina.env.EXOMINA_TOOL_TOKEN;
    child.stderr.write('Synthetic failure ' + token.slice(0, 31)); child.stderr.write(token.slice(31));
    child.stdout.end(); child.emit('close', 1);
  });
  const running = provider.run({ prompt: 'x' }, { conversationId: 'redaction', toolDefinitions: [{ name: 'memory_note', inputSchema: {} }] });
  await assert.rejects(running, error => !error.message.includes(token) && /\[redacted\]/.test(error.message));
});

/** A provider whose short CLI commands answer from `answer(args, env)` and whose private
 * terminal runs `terminal(args, options, child)` once started. Records each command, and
 * each terminal launch with the first-run state its profile had at that moment. */
function signOutHarness(t, { answer, terminal = () => {} }) {
  const m = manager(null, t), commands = [], launches = [];
  m.stopChild = child => { m.calls.stopped++; setImmediate(() => child.emit('close', null)); };
  const provider = new AntigravityProvider(m, { signOutPollMs: 5, signOutLimitMs: 400, signOutSettleMs: 5, signOutTypeByMs: 200, signOutEnterMs: 5,
    spawnImpl: (exe, args, options) => {
      const child = new EventEmitter(), output = answer(args.slice(2), options.env);
      commands.push(args.slice(2).join(' ')); child.stdout = new PassThrough(); child.stderr = new PassThrough();
      setImmediate(() => { child.stdout.end(output.stdout || ''); child.stderr.end(output.stderr || ''); setImmediate(() => child.emit('close', output.code)); });
      return child;
    },
    async loginSpawnImpl(exe, args, options) {
      const read = (...parts) => readFile(path.join(options.cwd, '.gemini', 'antigravity-cli', ...parts), 'utf8').then(JSON.parse, () => null);
      const child = loginTerminal();
      launches.push({ exe, args, options, child, setup: await read('cache', 'onboarding.json'), settings: await read('settings.json') });
      setImmediate(() => terminal(args, options, child));
      return child;
    } });
  provider.executable = async () => 'C:\\agy\\agy.exe';
  return { m, provider, commands, launches };
}
const SIGNED_OUT = { code: 1, stderr: 'Error: Please sign in to view available models. Launch the CLI without arguments to sign in.\n' };
const TLS_REFUSAL = 'fatal error: removed GODEBUG "tlsmlkem" set to old value "0" in environment\r\n\r\ngoroutine 1 [running, locked to thread]:\r\n';
/** The CLI 1.5.15 input box, as drawn once it takes typed input. */
const INPUT_BOX = '\x1b[94m\r\n> \x1b[90mAuto mode: edits & safe commands auto-approved (shift+tab to cycle)\x1b[K\r\n\x1b[m? for shortcuts\x1b[K\r\n';
/** A synthetic interactive CLI that draws its input box and signs out when /logout is typed and entered. */
const logsOutWhenTyped = signOut => (_args, _options, child) => {
  child.stdout.write(INPUT_BOX);
  child.stdin.on('data', () => { if (child.typed.join('') === '/logout\r') { signOut(); child.stdout.write('Signed out.\r\n'); } });
};

test('signing out of Gemini types /logout into the CLI’s own screen in the private terminal, then removes the profile', async t => {
  let signedIn = true;
  const { m, provider, commands, launches } = signOutHarness(t, {
    answer: () => signedIn ? { code: 0, stdout: CLI_LISTING } : SIGNED_OUT,
    terminal: logsOutWhenTyped(() => { signedIn = false; }),
  });
  assert.equal((await provider.status()).connected, true);
  const marker = path.join(m.dataDir, 'antigravity-home', 'marker.txt'); await writeFile(marker, 'profile');
  await provider.disconnect();
  assert.equal(launches.length, 1);
  assert.deepEqual(launches[0].args, ['--log-file', process.platform === 'win32' ? 'NUL' : '/dev/null'], 'no -i: the CLI would send that text to the model');
  assert.deepEqual(launches[0].child.typed, ['/logout', '\r']);
  assert.equal(launches[0].options.cwd, path.join(m.dataDir, 'antigravity-home'));
  assert.deepEqual(launches[0].setup, { consumerOnboardingComplete: true, enterpriseOnboardingComplete: false, onboardingComplete: true }, 'first-run setup is marked done before the CLI starts');
  assert.deepEqual(launches[0].settings.trustedWorkspaces, [path.join(m.dataDir, 'antigravity-home')], 'the folder is trusted, so the CLI does not ask first');
  assert.deepEqual(launches[0].settings.permissions, ANTIGRAVITY_SETTINGS.permissions);
  assert.equal(launches[0].options.env.BROWSER, ANTIGRAVITY_NO_BROWSER, 'the sign-in screen after a logout cannot open a page');
  assert.equal(launches[0].options.env.GODEBUG, 'tlsmlkem=0');
  assert.equal(m.calls.stopped, 1, 'the CLI is stopped once the sign-out is confirmed');
  assert.ok(!commands.some(command => command.includes('/logout')), 'print mode, which refuses /logout, is never used');
  await assert.rejects(readFile(marker), { code: 'ENOENT' });
  assert.equal((await provider.status()).connected, false);
});

test('a Gemini sign-out Google’s CLI never confirms is reported, with its CLI stopped and the profile free again', async t => {
  const { m, provider, launches } = signOutHarness(t, { answer: () => ({ code: 0, stdout: CLI_LISTING }), terminal: (_args, _options, child) => child.stdout.write(INPUT_BOX) });
  await assert.rejects(provider.disconnect(), /still signed in.*did not confirm the sign-out/);
  assert.equal(launches.length, 1);
  assert.deepEqual(launches[0].child.typed, ['/logout', '\r']);
  assert.equal(m.calls.stopped, 1);
  const turn = await acquireAntigravityTurn(m.dataDir, {}, { idleOnly: true });
  await turn.close();
});

test('nothing is typed into Gemini’s program before its input box is drawn', async t => {
  const { provider, launches } = signOutHarness(t, { answer: () => ({ code: 0, stdout: CLI_LISTING }),
    terminal: (_args, _options, child) => child.stdout.write('\x1b[1m Welcome to the Antigravity CLI. You are currently not signed in.\r\n ⣷  Signing in...\x1b[K\r\n') });
  await assert.rejects(provider.disconnect(), /still signed in/);
  assert.deepEqual(launches[0].child.typed, []);
});

test('signing out of Gemini while a reply holds its profile is refused before anything is signed out', async t => {
  const { m, provider, commands, launches } = signOutHarness(t, { answer: () => ({ code: 0, stdout: CLI_LISTING }) });
  const reply = await acquireAntigravityTurn(m.dataDir, {});
  try { await assert.rejects(provider.disconnect(), /Stop the Gemini reply or close its sign-in window before signing out/); }
  finally { await reply.close(); }
  assert.equal(launches.length, 0);
  assert.ok(!commands.some(command => /logout/.test(command)), 'no sign-out was attempted');
});

test('an already signed-out Gemini is not launched again to sign out', async t => {
  const { provider, commands, launches } = signOutHarness(t, { answer: () => SIGNED_OUT });
  await provider.disconnect();
  assert.equal(launches.length, 0);
  assert.deepEqual(commands, ['models', 'models'], 'one check before and one after, nothing else');
});

test('Gemini’s program gets Go’s classic-TLS switch beside the person’s own GODEBUG, never over their choice', () => {
  const home = path.join(process.cwd(), '.verification', 'tls-profile');
  assert.equal(antigravityEnvironment({}, home).GODEBUG, 'tlsmlkem=0');
  assert.equal(antigravityEnvironment({ GODEBUG: 'http2client=0' }, home).GODEBUG, 'http2client=0,tlsmlkem=0');
  const own = antigravityEnvironment({ GoDebug: 'tlsmlkem=1' }, home);
  assert.equal(own.GoDebug, 'tlsmlkem=1'); assert.equal(own.GODEBUG, undefined);
  assert.equal(antigravityEnvironment({ GODEBUG: 'x=1' }, home, { classicTls: false }).GODEBUG, 'x=1');
  assert.equal(antigravityTlsSwitchRefused(TLS_REFUSAL), true);
  assert.equal(antigravityTlsSwitchRefused('fatal error: removed GODEBUG "tlskyber" set to old value "0" in environment'), false);
});

test('a metadata command whose runtime refuses the TLS switch runs once more without it, and later ones leave it out', async t => {
  const switches = [];
  const { provider, commands } = signOutHarness(t, { answer: (_args, env) => {
    switches.push(env.GODEBUG);
    return /tlsmlkem/.test(env.GODEBUG || '') ? { code: 2, stderr: TLS_REFUSAL } : { code: 0, stdout: CLI_LISTING };
  } });
  assert.ok((await provider.readModels()).models.length);
  assert.deepEqual(commands, ['models', 'models']);
  await provider.readModels();
  assert.deepEqual(switches, ['tlsmlkem=0', undefined, undefined]);
});

test('a sign-out whose CLI refuses the TLS switch is run once more without it', async t => {
  let signedIn = true;
  const { provider, launches } = signOutHarness(t, {
    answer: () => signedIn ? { code: 0, stdout: CLI_LISTING } : SIGNED_OUT,
    terminal: (args, options, child) => {
      if (/tlsmlkem/.test(options.env.GODEBUG || '')) { child.stdout.write(TLS_REFUSAL); setImmediate(() => child.emit('close', 2)); return; }
      logsOutWhenTyped(() => { signedIn = false; })(args, options, child);
    } });
  await provider.disconnect();
  assert.deepEqual(launches.map(launch => launch.options.env.GODEBUG), ['tlsmlkem=0', undefined]);
});

test('a reply whose runtime refuses the TLS switch leaves it out of the next launch', async t => {
  const m = manager(fakeChild([], { code: 2, stderr: TLS_REFUSAL }), t);
  const provider = new AntigravityProvider(m, { executablePath: process.execPath });
  await assert.rejects(provider.run({ prompt: 'x' }, {}), /removed GODEBUG/);
  assert.equal(m.calls.spawn[0].env.GODEBUG, 'tlsmlkem=0');
  assert.equal((await provider.environment()).GODEBUG, undefined);
});

test('multi-tool turns keep pre-tool work notes in the timeline instead of dumping them into the final reply', async t => {
  const message = { id: 'ag-multi', role: 'assistant', content: '' };
  const activity = new RunActivity(message, { conversationId: 'conv-multi', emit: () => {} });
  const child = fakeChild([
    { event: 'init', conversation_id: 'conv-multi', init: {} },
    { event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'Checking files.' } },
    { event: 'step_update', step_update: { step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'workspace_read', tool_info: { parameters: { path: 'a.txt' } } } },
    { event: 'step_update', step_update: { step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'workspace_read', tool_info: { output: 'ok' } } },
    { event: 'step_update', step_update: { step_index: 3, state: 'DONE', step_type: 'agent_response', text_delta: 'Running check.' } },
    { event: 'step_update', step_update: { step_index: 4, state: 'DONE', step_type: 'tool', tool_name: 'workspace_read', tool_info: { output: 'ok2' } } },
    { event: 'step_update', step_update: { step_index: 5, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Final ' } },
    { event: 'step_update', step_update: { step_index: 5, state: 'DONE', step_type: 'agent_response', text_delta: 'answer.' } },
    { event: 'result', result: { conversation_id: 'conv-multi', status: 'SUCCESS', response: 'Checking files.Running check.Final answer.' } },
  ]);
  const m = manager(child, t);
  m.delta = (state, text, block) => { state.text = (state.text || '') + text; activity.delta(text, block); };
  m.toolStep = (state, step) => { m.calls.steps.push(step); activity.tool(step); };
  const provider = new AntigravityProvider(m, { executablePath: process.execPath });
  const result = await provider.run({ prompt: 'Fix it' }, { text: '' });
  activity.finish(result.text);
  assert.equal(result.text, 'Final answer.');
  assert.equal(message.content, 'Final answer.');
  assert.deepEqual(message.activity.filter(step => step.kind === 'note').map(step => step.text), ['Checking files.', 'Running check.']);
});

test('a turn ending after a tool call promotes only the last work note instead of concatenating earlier notes', async t => {
  const message = { id: 'ag-tail-note', role: 'assistant', content: '' };
  const activity = new RunActivity(message, { conversationId: 'conv-tail', emit: () => {} });
  const child = fakeChild([
    { event: 'init', conversation_id: 'conv-tail', init: {} },
    { event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'First progress note.' } },
    { event: 'step_update', step_update: { step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'workspace_read', tool_info: { output: 'ok' } } },
    { event: 'step_update', step_update: { step_index: 3, state: 'DONE', step_type: 'agent_response', text_delta: 'Latest status update.' } },
    { event: 'step_update', step_update: { step_index: 4, state: 'DONE', step_type: 'tool', tool_name: 'schedule', tool_info: { output: 'scheduled' } } },
    { event: 'result', result: { conversation_id: 'conv-tail', status: 'SUCCESS', response: 'First progress note.\nLatest status update.' } },
  ]);
  const m = manager(child, t);
  m.delta = (state, text, block) => { state.text = (state.text || '') + text; activity.delta(text, block); };
  m.toolStep = (state, step) => { m.calls.steps.push(step); activity.tool(step); };
  const provider = new AntigravityProvider(m, { executablePath: process.execPath });
  const result = await provider.run({ prompt: 'Run long job' }, { text: '' });
  activity.finish(result.text);
  assert.equal(result.text, '');
  assert.equal(message.content, 'Latest status update.');
  assert.deepEqual(message.activity.filter(step => step.kind === 'note').map(step => step.text), ['First progress note.']);
});

test('an unstreamed final response after a tool call is still delivered cleanly without earlier notes', async t => {
  const message = { id: 'ag-unstreamed', role: 'assistant', content: '' };
  const activity = new RunActivity(message, { conversationId: 'conv-unstreamed', emit: () => {} });
  const child = fakeChild([
    { event: 'init', conversation_id: 'conv-unstreamed', init: {} },
    { event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'OK' } },
    { event: 'step_update', step_update: { step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'workspace_read', tool_info: { output: 'ok' } } },
    { event: 'result', result: { conversation_id: 'conv-unstreamed', status: 'SUCCESS', response: 'OK, checked the file and all clear.' } },
  ]);
  const m = manager(child, t);
  m.delta = (state, text, block) => { state.text = (state.text || '') + text; activity.delta(text, block); };
  m.toolStep = (state, step) => { m.calls.steps.push(step); activity.tool(step); };
  const provider = new AntigravityProvider(m, { executablePath: process.execPath });
  const result = await provider.run({ prompt: 'Check it' }, { text: '' });
  activity.finish(result.text);
  assert.equal(result.text, 'OK, checked the file and all clear.');
  assert.equal(message.content, 'OK, checked the file and all clear.');
  assert.deepEqual(message.activity.filter(step => step.kind === 'note').map(step => step.text), ['OK']);
});

test('consecutive agent_response steps without an intervening tool keep paragraph separation', async t => {
  const message = { id: 'ag-blocks', role: 'assistant', content: '' };
  const activity = new RunActivity(message, { conversationId: 'conv-blocks', emit: () => {} });
  const child = fakeChild([
    { event: 'init', conversation_id: 'conv-blocks', init: {} },
    { event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'First paragraph.' } },
    { event: 'step_update', step_update: { step_index: 2, state: 'DONE', step_type: 'agent_response', text_delta: 'Second paragraph.' } },
    { event: 'result', result: { conversation_id: 'conv-blocks', status: 'SUCCESS', response: 'First paragraph.\n\nSecond paragraph.' } },
  ]);
  const m = manager(child, t);
  m.delta = (state, text, block) => { state.text = (state.text || '') + text; activity.delta(text, block); };
  const provider = new AntigravityProvider(m, { executablePath: process.execPath });
  const result = await provider.run({ prompt: 'Explain' }, { text: '' });
  activity.finish(result.text);
  assert.equal(result.text, 'First paragraph.\n\nSecond paragraph.');
  assert.equal(message.content, 'First paragraph.\n\nSecond paragraph.');
});

// Left on, the CLI's detached updater runs `agy --version` without a console,
// which opens a terminal window that takes the focus (seen live on Windows 11).
test('every Antigravity process starts with the CLI updater switched off, in the one form the CLI obeys', async t => {
  const original = { AGY_CLI_DISABLE_AUTO_UPDATE: '1', PATH: 'C:\\bin;C:\\WINDOWS\\system32' };
  for (const options of [undefined, { signIn: true }])
    assert.equal(antigravityEnvironment(original, path.join(process.cwd(), '.verification', 'agy-profile'), options).AGY_CLI_DISABLE_AUTO_UPDATE, 'true', "the CLI ignores '1'");
  const child = fakeChild([{ event: 'result', result: { status: 'SUCCESS', response: 'Done.' } }]);
  const m = manager(child, t); m.environment = () => original;
  await new AntigravityProvider(m, { executablePath: process.execPath }).run({ prompt: 'x' }, {});
  assert.equal(m.calls.spawn[0].env.AGY_CLI_DISABLE_AUTO_UPDATE, 'true', 'replies too');
});

test('Exomina keeps the CLI current itself: a hidden `agy update` after a usage read, at most once per interval and never beside another Antigravity process', async t => {
  let clock = 1_000_000, releaseUpdate;
  const m = manager(null, t), commands = [];
  const provider = new AntigravityProvider(m, { updateEveryMs: 60_000, now: () => clock, spawnImpl: (exe, args, options) => {
    const command = args.slice(2).join(' '), child = new EventEmitter();
    commands.push({ command, options }); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    const close = () => { child.stdout.end(command === 'update' ? 'Checking for updates... (current version 1.5.14)\nYou are already on the latest version.\n' : 'Gemini Models\tWeekly Limit\tRemaining 6%\n'); child.stderr.end(''); setImmediate(() => child.emit('close', 0)); };
    if (command === 'update') releaseUpdate = close; else setImmediate(close);
    return child;
  } });
  provider.executable = async () => 'C:\\agy\\agy.exe';
  t.after(() => provider.close());
  const names = () => commands.map(item => item.command);
  const updateStarted = async () => {
    for (const deadline = Date.now() + 2000; !releaseUpdate; await new Promise(resolve => setImmediate(resolve)))
      if (Date.now() > deadline) assert.fail(`agy update never started; commands: ${names().join(', ')}`);
  };

  assert.match((await provider.usage()).text, /Remaining 6%/, 'the usage read never waits for the update');
  await updateStarted();
  assert.deepEqual(names(), ['--print /usage', 'update']);
  const { options } = commands[1];
  assert.equal(options.windowsHide, true); assert.notEqual(options.detached, true, 'attached, so its version check shares the hidden console');
  assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe']); assert.equal(options.env.AGY_CLI_DISABLE_AUTO_UPDATE, 'true');
  assert.equal(provider.scheduleUpdate('C:\\agy\\agy.exe'), null, 'one update at a time');
  releaseUpdate(); assert.equal((await provider.updating).code, 0);
  assert.match(provider.lastUpdate.text, /latest version/); assert.equal(provider.updating, null);

  clock += 59_000; await provider.usage();
  assert.deepEqual(names().slice(2), ['--print /usage'], 'not again within the interval');
  clock += 2_000; const reply = new EventEmitter(); provider.children.add(reply);
  await provider.usage();
  assert.deepEqual(names().slice(3), ['--print /usage'], 'skipped while a reply runs');
  provider.children.delete(reply); releaseUpdate = null;
  await provider.usage(); await updateStarted(); releaseUpdate(); await provider.updating;
  assert.deepEqual(names().slice(4), ['--print /usage', 'update'], 'retried at the next read once nothing else runs');
});

/* A launch that dies before it reads its message (Nov 23: "write EOF").
 * The real CLI takes the message as one NDJSON line from stdin. A child that
 * never reads leaves Exomina's write pending: no 'finish', and for a message
 * larger than the pipe buffer Windows fails the write with "write EOF" when the
 * process exits (reproduced with a 160 KB message on Windows). */
const writeEof = () => Object.assign(new Error('write EOF'), { code: 'EOF', errno: -4095, syscall: 'write' });
function unreadChild({ stderr = '', code = 1, dieAfterMs = 10, stdout = [], lateStdout = [], spawnError = null } = {}) {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  // The CLI never reads: the write never completes, so stdin never finishes. The
  // process dies a moment after Exomina starts writing, so Exomina is listening by then.
  child.stdin = new Writable({ write() { if (dieAfterMs != null && !child.dying) { child.dying = true; setTimeout(() => child.die(), dieAfterMs); } } });
  child.kill = () => {};
  child.die = () => {
    for (const line of stdout) child.stdout.write((typeof line === 'string' ? line : JSON.stringify(line)) + '\n');
    if (stderr) child.stderr.write(stderr);
    if (spawnError) { child.emit('error', spawnError); child.stdin.destroy(); }
    else child.stdin.destroy(writeEof());
    // Output can still be in the pipe after Exomina's write has failed.
    setImmediate(() => {
      for (const line of lateStdout) child.stdout.write((typeof line === 'string' ? line : JSON.stringify(line)) + '\n');
      child.stdout.end(); child.stderr.end();
      setImmediate(() => { child.exitCode = code; child.emit('exit', code, null); child.emit('close', code, null); });
    });
  };
  if (!spawnError) setImmediate(() => child.emit('spawn'));
  return child;
}
function readingChild(response) {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.kill = () => {}; child.written = '';
  child.stdin.on('data', chunk => { child.written += chunk; });
  child.stdin.on('finish', () => setImmediate(() => {
    child.stdout.write(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response } }) + '\n');
    child.stdout.end(); child.stderr.end();
    setImmediate(() => { child.exitCode = 0; child.emit('exit', 0, null); child.emit('close', 0, null); });
  }));
  setImmediate(() => child.emit('spawn'));
  return child;
}

test('a launch that closes before reading its message explains why in the CLI’s own words and is marked safe to retry', async t => {
  const child = unreadChild({ stderr: '\u001b[31mError:\u001b[0m deadline exceeded while starting\n', code: 1 });
  const m = manager(child, t), provider = new AntigravityProvider(m, { executablePath: process.execPath });
  const error = await provider.run({ prompt: 'x'.repeat(200000) }, { conversationId: 'eof' }).then(() => null, failure => failure);
  assert.ok(error, 'the launch fails');
  assert.notEqual(error.message, 'write EOF', 'the pipe error is no longer the whole story');
  assert.equal(error.launchRetry, true); assert.notEqual(error.handoffUnsafe, true);
  assert.match(error.message, /closed after \d+ seconds, before it had read your message/);
  assert.match(error.message, /Gemini never received the message, so nothing ran/);
  assert.match(error.message, /exit code 1/);
  assert.match(error.message, /It printed: “Error: deadline exceeded while starting”/, 'terminal colours are removed');
});

test('a dead launch with nothing to say still reports its exit status, and crash codes read as Windows status codes', async t => {
  const child = unreadChild({ code: 3221225477 });
  const m = manager(child, t), provider = new AntigravityProvider(m, { executablePath: process.execPath });
  const error = await provider.run({ prompt: 'x' }, {}).then(() => null, failure => failure);
  assert.equal(error?.launchRetry, true);
  assert.match(error.message, /exit code 0xC0000005/); assert.match(error.message, /It printed nothing\./);
});

test('a dead launch whose CLI says it is signed out, out of quota or given an unknown model reports that instead of retrying', async t => {
  for (const [said, expected] of [['Error: authentication required', /not signed in/], ['Your weekly usage limit is reached.', /usage limit is reached/], ['invalid model selection', /does not offer the selected model/]]) {
    const child = unreadChild({ stderr: said });
    const m = manager(child, t), provider = new AntigravityProvider(m, { executablePath: process.execPath });
    const error = await provider.run({ prompt: 'x' }, {}).then(() => null, failure => failure);
    assert.match(error?.message || '', expected, said); assert.notEqual(error.launchRetry, true, said); assert.notEqual(error.handoffUnsafe, true, said);
  }
});

test('a CLI that could not start at all is a dead launch too', async t => {
  const child = unreadChild({ spawnError: Object.assign(new Error('spawn C:\\agy\\agy.exe EBUSY'), { code: 'EBUSY', syscall: 'spawn C:\\agy\\agy.exe' }) });
  const m = manager(child, t), provider = new AntigravityProvider(m, { executablePath: process.execPath });
  const error = await provider.run({ prompt: 'x' }, {}).then(() => null, failure => failure);
  assert.equal(error?.launchRetry, true); assert.match(error.message, /could not start: spawn .*EBUSY/);
});

test('a CLI that sits on an unread message is told about after a while, stopped at the stall limit and marked safe to retry', async t => {
  const child = unreadChild({ dieAfterMs: null });
  const m = manager(child, t), notices = [];
  m.emit = event => { if (event.type === 'chat.notice') notices.push(event.text); };
  m.stopChild = () => { m.calls.stopped++; child.die(); };
  const provider = new AntigravityProvider(m, { executablePath: process.execPath, slowStartMs: 20, launchStallMs: 120 });
  const error = await provider.run({ prompt: 'x' }, { conversationId: 'stalled' }).then(() => null, failure => failure);
  assert.equal(error?.launchRetry, true); assert.equal(m.calls.stopped, 1);
  assert.match(error.message, /still had not read your message after \d+ seconds, so Exomina stopped it/);
  assert.equal(notices.length, 1); assert.match(notices[0], /has not read your message yet/); assert.match(notices[0], /starts it once more/);
});

test('the stall limit never stops a CLI that has read its message, however long the reply takes', async t => {
  const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.stdin.resume();
  const m = manager(child, t), notices = [];
  m.emit = event => { if (event.type === 'chat.notice') notices.push(event.text); };
  const provider = new AntigravityProvider(m, { executablePath: process.execPath, slowStartMs: 10, launchStallMs: 30 });
  const running = provider.run({ prompt: 'x' }, {});
  // The clock starts at the launch: profile setup can take longer than the stall limit on a slow disk,
  // and a reply that ended before Exomina was listening would never be seen.
  while (!m.calls.spawn.length) await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(m.calls.stopped, 0); assert.deepEqual(notices, []);
  child.stdout.write(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Slow but fine.' } }) + '\n'); child.stdout.end(); child.stderr.end();
  setImmediate(() => child.emit('close', 0));
  assert.equal((await running).text, 'Slow but fine.');
});

test('a launch that showed any progress is never marked for a retry, even if its pipe breaks before it read everything', async t => {
  const child = unreadChild({ stdout: [{ event: 'step_update', step_update: { step_index: 1, step_type: 'agent_response', text_delta: 'Partial.' } }] });
  const m = manager(child, t), provider = new AntigravityProvider(m, { executablePath: process.execPath });
  const error = await provider.run({ prompt: 'x' }, {}).then(() => null, failure => failure);
  assert.notEqual(error?.launchRetry, true); assert.equal(error.handoffUnsafe, true);
});

test('progress that is still in the pipe when the write fails counts: that launch is never retried', async t => {
  const child = unreadChild({ lateStdout: [{ event: 'step_update', step_update: { step_index: 1, step_type: 'tool', tool_name: 'browser_tabs', state: 'DONE', tool_info: { output: '{}' } } }] });
  const m = manager(child, t), provider = new AntigravityProvider(m, { executablePath: process.execPath });
  const error = await provider.run({ prompt: 'x' }, {}).then(() => null, failure => failure);
  assert.equal(m.calls.steps.length, 1, 'the late tool step reached the chat');
  assert.notEqual(error?.launchRetry, true); assert.equal(error.handoffUnsafe, true); assert.match(error.message, /write EOF/);
});

test('a plan-limit or sign-in status on stdout is recognised even when stderr only says something generic', async t => {
  for (const [line, expected] of [[{ event: 'error', error: { message: 'Your weekly usage limit is reached.' } }, /usage limit is reached/], ['Error: please sign in', /not signed in/]]) {
    const child = unreadChild({ stderr: 'Initializing Antigravity…', stdout: [line] });
    const m = manager(child, t), provider = new AntigravityProvider(m, { executablePath: process.execPath });
    const error = await provider.run({ prompt: 'x' }, {}).then(() => null, failure => failure);
    assert.match(error?.message || '', expected); assert.notEqual(error.launchRetry, true);
  }
});

test('bearer values and Google tokens in the CLI’s words are redacted before they reach an error', () => {
  const said = antigravityModule.antigravityLastWords?.('Request failed. Authorization: Bearer abc123opaque-secret-value; token ya29.a0AfB_secretAccess refresh 1//0gSecretRefreshToken-abcdefghij');
  assert.ok(said, 'last words helper exists');
  for (const secret of ['abc123opaque', 'ya29.a0AfB', 'SecretRefreshToken']) assert.ok(!said.includes(secret), secret);
  assert.match(said, /Request failed/);
});

test('Stop ends a turn even when the CLI ignores the stop, through the existing stop check', async t => {
  const child = unreadChild({ dieAfterMs: null });
  const m = manager(child, t), provider = new AntigravityProvider(m, { executablePath: process.execPath }), state = {};
  const running = provider.run({ prompt: 'x' }, state).then(() => null, failure => failure);
  while (!m.calls.spawn.length) await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setTimeout(resolve, 20));
  state.cancelled = true; state.adapterCancel();
  const error = await running;
  assert.equal(m.calls.stopped, 1);
  assert.match(error?.message || '', /could not confirm that its process stopped/); assert.equal(error.handoffUnsafe, true);
});

test('a CLI that exited while another process held its pipes is described as closed, with its exit code', async t => {
  const child = unreadChild({ dieAfterMs: null, code: 9 });
  child.stdin._write = () => { setImmediate(() => { child.exitCode = 9; child.emit('exit', 9, null); }); };
  const m = manager(child, t);
  m.stopChild = () => { m.calls.stopped++; child.die(); };
  const provider = new AntigravityProvider(m, { executablePath: process.execPath, slowStartMs: 0, launchStallMs: 60 });
  const error = await provider.run({ prompt: 'x' }, {}).then(() => null, failure => failure);
  assert.equal(error?.launchRetry, true);
  assert.match(error.message, /closed after \d+ seconds, before it had read your message/); assert.match(error.message, /exit code 9/);
  assert.doesNotMatch(error.message, /so Exomina stopped it/);
});

test('a CLI that read its message and then ended without a result reports its own words, without a retry', async t => {
  const child = fakeChild(['Fatal: profile is locked by another process'], { code: 2, stderr: '' });
  const m = manager(child, t), provider = new AntigravityProvider(m, { executablePath: process.execPath });
  const error = await provider.run({ prompt: 'x' }, {}).then(() => null, failure => failure);
  assert.match(error?.message || '', /profile is locked by another process/); assert.notEqual(error.launchRetry, true);
});

test('launch explanations keep only the readable end of what the CLI printed', () => {
  const said = antigravityModule.antigravityLastWords?.('', `\u001b[2K${'noise '.repeat(400)}final reason https://example.invalid/token?x=1`);
  assert.ok(said, 'last words helper exists');
  assert.ok(said.length <= 600); assert.match(said, /final reason \[provider URL\]$/); assert.ok(said.startsWith('…'));
});

function retryManager(t, launch) {
  const dataDir = path.join(tmpdir(), `exomina-antigravity-retry-${randomUUID()}`), events = [], launches = [];
  const providers = new ProviderManager({ dataDir, workspace: path.join(dataDir, 'workspace'), isProviderEnabled: () => true, codexPath: process.execPath, claudePath: process.execPath,
    emit: event => events.push(event), spawnImpl: () => { const child = launch(launches.length); launches.push(child); return child; } });
  providers.adapters.get('antigravity').executable = async () => process.execPath;
  t.after(async () => { providers.close(); await rm(dataDir, { recursive: true, force: true }); });
  return { providers, events, launches };
}

test('a Gemini launch that dies before reading its message is retried once and the reply arrives (the old “write EOF” failure)', async t => {
  const f = retryManager(t, index => index === 0 ? unreadChild({ stderr: 'Synthetic startup failure' }) : readingChild('Answer after the retry.'));
  const result = await f.providers.run({ provider: 'antigravity', conversationId: 'eof-retry', prompt: 'x'.repeat(200000), noTools: true });
  assert.equal(result.text, 'Answer after the retry.');
  assert.equal(f.launches.length, 2);
  assert.match(f.launches[1].written, /"event":"user"/, 'the second launch received the whole message');
  const retries = f.events.filter(event => event.type === 'chat.retry');
  assert.deepEqual(retries.map(event => event.phase), ['waiting', 'started', 'succeeded']);
  assert.equal(new Set(retries.map(event => event.retryId)).size, 1);
  assert.match(retries[0].reason, /before it had read your message.*Synthetic startup failure.*starting it once more/s);
  assert.equal(f.events.some(event => event.type === 'chat.error'), false);
});

test('a second dead Gemini launch ends with the CLI’s own words and no third try', async t => {
  const f = retryManager(t, index => unreadChild({ stderr: `Synthetic failure ${index + 1}`, code: 7 }));
  const error = await f.providers.run({ provider: 'antigravity', conversationId: 'eof-twice', prompt: 'x', noTools: true }).then(() => null, failure => failure);
  assert.equal(f.launches.length, 2);
  assert.match(error?.message || '', /before it had read your message/); assert.match(error.message, /exit code 7/);
  assert.match(error.message, /Synthetic failure 2/); assert.match(error.message, /already tried a second time/);
  assert.notEqual(error.launchRetry, true, 'nothing above retries it again'); assert.notEqual(error.handoffUnsafe, true);
  assert.deepEqual(f.events.filter(event => event.type === 'chat.retry').map(event => event.phase), ['waiting', 'started', 'failed']);
  assert.equal(f.providers.authRetries.size, 0); assert.equal(f.providers.requests.size, 0);
});

test('stopping a reply while its retry waits prevents the second launch', async t => {
  const f = retryManager(t, () => unreadChild());
  const forward = f.providers.emit;
  f.providers.emit = event => { forward(event); if (event.type === 'chat.retry' && event.phase === 'waiting') f.providers.cancel('eof-stop'); };
  await assert.rejects(f.providers.run({ provider: 'antigravity', conversationId: 'eof-stop', prompt: 'x', noTools: true }), /Stopped/);
  assert.equal(f.launches.length, 1);
  assert.deepEqual(f.events.filter(event => event.type === 'chat.retry').map(event => event.phase), ['waiting', 'cancelled']);
});

test('Antigravity disables print-mode turn timeouts so long runs are never cut off at 60 minutes', async t => {
  const child = fakeChild([
    { event: 'init', conversation_id: 'conv-long-1', init: { tools: [] } },
    { event: 'step_update', step_update: { conversation_id: 'conv-long-1', step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'Finished.' } },
    { event: 'result', result: { conversation_id: 'conv-long-1', status: 'SUCCESS', response: 'Finished.' } },
  ]);
  const m = manager(child, t), provider = new AntigravityProvider(m, { executablePath: process.execPath });
  const result = await provider.run({ prompt: 'Run the full pipeline', noTools: true }, {});
  assert.equal(result.text, 'Finished.');
  const { args } = m.calls.spawn[0];
  const flag = args.indexOf('--print-timeout');
  assert.ok(flag >= 0, 'passes --print-timeout explicitly so older or changed CLI defaults cannot cap long turns');
  assert.equal(args[flag + 1], '0s');
});

test('a step_update after an earlier result invalidates that stale result if the CLI exits without finishing', async t => {
  const child = fakeChild([
    { event: 'init', conversation_id: 'conv-stale-1', init: { tools: [] } },
    { event: 'step_update', step_update: { conversation_id: 'conv-stale-1', step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'Checking back in 7 minutes.' } },
    { event: 'result', result: { conversation_id: 'conv-stale-1', status: 'SUCCESS', response: 'Checking back in 7 minutes.' } },
    { event: 'step_update', step_update: { conversation_id: 'conv-stale-1', step_index: 2, state: 'RUNNING', step_type: 'tool', tool_name: 'schedule', tool_info: { name: 'schedule' } } },
  ], { code: 0, stderr: 'context deadline exceeded' });
  const m = manager(child, t), provider = new AntigravityProvider(m, { executablePath: process.execPath });
  await assert.rejects(provider.run({ prompt: 'Continue', noTools: true }, {}), /context deadline exceeded/);
});

test('a non-zero exit code or error-bearing result never passes as a clean completion', async t => {
  const nonZero = fakeChild([
    { event: 'init', conversation_id: 'conv-nonzero-1', init: { tools: [] } },
    { event: 'step_update', step_update: { conversation_id: 'conv-nonzero-1', step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'Partial.' } },
    { event: 'result', result: { conversation_id: 'conv-nonzero-1', status: 'SUCCESS', response: 'Partial.' } },
  ], { code: 124, stderr: 'turn timed out' });
  const m1 = manager(nonZero, t), p1 = new AntigravityProvider(m1, { executablePath: process.execPath });
  await assert.rejects(p1.run({ prompt: 'Work', noTools: true }, {}), /turn timed out/);

  const withError = fakeChild([
    { event: 'init', conversation_id: 'conv-err-1', init: { tools: [] } },
    { event: 'result', result: { conversation_id: 'conv-err-1', status: 'SUCCESS', error: 'print timeout exceeded', response: 'Partial.' } },
  ], { code: 0 });
  const m2 = manager(withError, t), p2 = new AntigravityProvider(m2, { executablePath: process.execPath });
  await assert.rejects(p2.run({ prompt: 'Work', noTools: true }, {}), /print timeout exceeded/);
});