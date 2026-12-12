import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { acquireAntigravityTurn, acquireAntigravityStart, prepareAntigravityProfile, resetAntigravityProfile, removeAntigravityLane,
  antigravityLaneId, antigravityLaneSession, parseAntigravitySession, antigravityLaneExists } from '../desktop/antigravity-profile.mjs';
import { AntigravityProvider } from '../desktop/provider-antigravity.mjs';

async function dataDirFor(t) {
  const parent = path.resolve('.verification');
  await mkdir(parent, { recursive: true });
  const dataDir = await mkdtemp(path.join(parent, 'antigravity-lanes-'));
  t.after(() => rm(dataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
  return dataDir;
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 6; i++) await tick(); };
const read = async file => JSON.parse(await readFile(file, 'utf8'));
const configOf = home => path.join(home, '.gemini', 'config', 'mcp_config.json');
const configured = token => ({ mcpServers: { exomina: { command: 'synthetic-exomina', env: { EXOMINA_TOOL_TOKEN: token } } } });
const exists = file => stat(file).then(() => true, () => false);

test('a saved session names its lane, and older saved sessions stay plain', () => {
  const lane = antigravityLaneId('chat-1');
  assert.match(lane, /^[a-f0-9]{24}$/);
  assert.equal(antigravityLaneId('chat-1'), lane);
  assert.notEqual(antigravityLaneId('chat-2'), lane);
  assert.deepEqual(parseAntigravitySession(antigravityLaneSession(lane, 'native-42')), { lane, id: 'native-42' });
  assert.equal(antigravityLaneSession(null, 'native-42'), 'native-42');
  assert.deepEqual(parseAntigravitySession('9d3f1c2e-aaaa-bbbb-cccc-0123456789ab'), { lane: null, id: '9d3f1c2e-aaaa-bbbb-cccc-0123456789ab' });
  assert.deepEqual(parseAntigravitySession(undefined), { lane: null, id: undefined });
});

test('turns in different lanes hold their own tool setup at the same time; one lane still runs one turn at a time', async t => {
  const dataDir = await dataDirFor(t), a = antigravityLaneId('chat-a'), b = antigravityLaneId('chat-b');
  const first = await acquireAntigravityTurn(dataDir, {}, { lane: a });
  // The second lane is granted while the first is still held: on the old single profile this waited.
  const second = await acquireAntigravityTurn(dataDir, {}, { lane: b });
  assert.notEqual(first.path, second.path);
  await first.configure(configured('token-a')); await second.configure(configured('token-b'));
  assert.deepEqual(await read(configOf(first.path)), configured('token-a'));
  assert.deepEqual(await read(configOf(second.path)), configured('token-b'));
  const waits = [], state = {};
  let third;
  const queued = acquireAntigravityTurn(dataDir, state, { lane: a, onWait: info => waits.push(info.reason) }).then(turn => { third = turn; return turn; });
  await settle();
  assert.equal(third, undefined);
  assert.deepEqual(waits, ['turn']);
  await first.close();
  await queued;
  assert.equal(third.path, first.path);
  assert.deepEqual(await read(configOf(third.path)), { mcpServers: {} });
  assert.deepEqual(await read(configOf(second.path)), configured('token-b'), 'closing one lane leaves another lane’s live setup alone');
  await third.close(); await second.close();
});

test('the shared profile keeps running one turn at a time and says why a turn waits', async t => {
  const dataDir = await dataDirFor(t), first = await acquireAntigravityTurn(dataDir, {});
  const waits = [];
  let second;
  const queued = acquireAntigravityTurn(dataDir, {}, { onWait: info => waits.push(info.reason) }).then(turn => { second = turn; return turn; });
  await settle();
  assert.equal(second, undefined);
  assert.deepEqual(waits, ['turn']);
  // A chat with its own lane does not wait for the shared profile.
  const lane = await acquireAntigravityTurn(dataDir, {}, { lane: antigravityLaneId('chat-own'), onWait: () => waits.push('lane waited') });
  assert.deepEqual(waits, ['turn']);
  await lane.close(); await first.close(); await (await queued).close();
});

test('sign-in needs every lane idle, and a new turn waits for an open sign-in', async t => {
  const dataDir = await dataDirFor(t), lane = antigravityLaneId('chat-a');
  const turn = await acquireAntigravityTurn(dataDir, {}, { lane });
  await assert.rejects(acquireAntigravityTurn(dataDir, {}, { idleOnly: true }), /before opening another sign-in/);
  await assert.rejects(resetAntigravityProfile(dataDir), /before signing out/);
  await turn.close();
  const signIn = await acquireAntigravityTurn(dataDir, {}, { idleOnly: true });
  const waits = [];
  let next;
  const queued = acquireAntigravityTurn(dataDir, {}, { lane, onWait: info => waits.push(info.reason) }).then(value => { next = value; return value; });
  await settle();
  assert.equal(next, undefined);
  assert.deepEqual(waits, ['sign-in']);
  await signIn.close();
  await (await queued).close();
});

test('a stopped turn leaves the queue without blocking the lane', async t => {
  const dataDir = await dataDirFor(t), lane = antigravityLaneId('chat-a');
  const first = await acquireAntigravityTurn(dataDir, {}, { lane }), state = {};
  const queued = acquireAntigravityTurn(dataDir, state, { lane });
  const rejected = assert.rejects(queued, /Stopped/);
  while (!state.adapterCancel) await tick();
  state.cancelled = true; state.adapterCancel();
  await rejected;
  await first.close();
  await (await acquireAntigravityTurn(dataDir, {}, { lane })).close();
});

test('a deleted chat’s lane folder is removed, a lane in use is kept, and signing out removes every lane', async t => {
  const dataDir = await dataDirFor(t), lane = antigravityLaneId('chat-a'), other = antigravityLaneId('chat-b');
  const turn = await acquireAntigravityTurn(dataDir, {}, { lane });
  assert.equal(await removeAntigravityLane(dataDir, lane), false, 'in use');
  assert.equal(await antigravityLaneExists(dataDir, lane), true);
  await turn.close();
  assert.equal(await removeAntigravityLane(dataDir, lane), true);
  assert.equal(await antigravityLaneExists(dataDir, lane), false);
  assert.equal(await removeAntigravityLane(dataDir, lane), false, 'already gone');
  await assert.rejects(removeAntigravityLane(dataDir, '../antigravity-home'), /lane is invalid/);
  await (await acquireAntigravityTurn(dataDir, {}, { lane: other })).close();
  await prepareAntigravityProfile(dataDir);
  assert.equal(await resetAntigravityProfile(dataDir), true);
  assert.equal(await antigravityLaneExists(dataDir, other), false);
  assert.equal(await exists(path.join(dataDir, 'antigravity-home')), false);
  // A lane can be created again after sign-out.
  await (await acquireAntigravityTurn(dataDir, {}, { lane: other })).close();
  assert.equal(await antigravityLaneExists(dataDir, other), true);
});

test('login-renewal guard: Gemini processes start one at a time, and a stopped or slow start does not hold the rest', async t => {
  const dataDir = await dataDirFor(t);
  const first = await acquireAntigravityStart(dataDir);
  let secondStarted = false;
  const second = acquireAntigravityStart(dataDir).then(release => { secondStarted = true; return release; });
  await settle();
  assert.equal(secondStarted, false, 'the second process waits while the first is still starting');
  first();
  const releaseSecond = await second;
  // A turn stopped while it waits leaves the line.
  const state = {};
  const stopped = acquireAntigravityStart(dataDir, { state });
  const rejected = assert.rejects(stopped, /Stopped/);
  while (!state.adapterCancel) await tick();
  state.cancelled = true; state.adapterCancel();
  await rejected;
  assert.equal(state.adapterCancel, null);
  let fourthStarted = false;
  const fourth = acquireAntigravityStart(dataDir).then(release => { fourthStarted = true; return release; });
  await settle();
  assert.equal(fourthStarted, false);
  releaseSecond();
  (await fourth)();
  // A start that never reports ready stops holding the line after its limit.
  await acquireAntigravityStart(dataDir, { holdMs: 20 });
  const afterLimit = await acquireAntigravityStart(dataDir);
  afterLimit();
  // Another data directory has its own line.
  const held = await acquireAntigravityStart(dataDir), elsewhere = await acquireAntigravityStart(await dataDirFor(t));
  elsewhere(); held();
});

function heldChild(sessionId, text = 'done') {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.stdin.resume();
  child.ready = () => child.stdout.write(JSON.stringify({ event: 'init', conversation_id: sessionId }) + '\n');
  child.finish = () => {
    child.stdout.write(JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', step_index: 1, text_delta: text } }) + '\n');
    child.stdout.write(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', conversation_id: sessionId, response: text } }) + '\n');
    child.stdout.end(); child.stderr.end();
    setImmediate(() => child.emit('close', 0));
  };
  return child;
}
function providerFor(dataDir, children) {
  const calls = { spawn: [], notices: [] };
  const manager = { calls, workspace: process.cwd(), dataDir, prepare: async () => {}, environment: () => ({}), modelCache: new Map(),
    spawn: (exe, args, provider, cwd, env) => { const child = children.shift(); calls.spawn.push({ args, cwd, env, child }); return child; },
    stopChild: child => child?.emit?.('close', null), emit: event => { if (event.type === 'chat.notice') calls.notices.push(event); },
    delta(state, text) { state.text = (state.text || '') + text; }, toolStep() {} };
  return { calls, provider: new AntigravityProvider(manager, { executablePath: process.execPath }) };
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const spawned = async (calls, count) => { for (let i = 0; i < 600 && calls.spawn.length < count; i++) await pause(5); assert.equal(calls.spawn.length, count); };

test('two chats reply through Gemini at the same time, each in its own folder, and each resumes in its own folder', async t => {
  const dataDir = await dataDirFor(t), one = heldChild('native-one'), two = heldChild('native-two');
  const { calls, provider } = providerFor(dataDir, [one, two, heldChild('native-one'), heldChild('legacy-native')]);
  const first = provider.run({ prompt: 'desk run', noTools: false }, { conversationId: 'desk-chat' });
  await spawned(calls, 1);
  one.ready();
  // The second chat starts while the first is still replying. On the old single profile it stayed queued here.
  const second = provider.run({ prompt: 'my question' }, { conversationId: 'my-chat' });
  await spawned(calls, 2);
  assert.notEqual(calls.spawn[0].cwd, calls.spawn[1].cwd);
  for (const call of calls.spawn) {
    assert.equal(call.env.HOME, call.cwd); assert.equal(call.env.USERPROFILE, call.cwd);
    assert.equal(path.dirname(call.cwd), path.join(dataDir, 'antigravity-lanes'));
  }
  assert.deepEqual(calls.notices, [], 'nothing waited, so nothing is announced');
  two.ready(); two.finish(); one.finish();
  const [a, b] = await Promise.all([first, second]);
  assert.deepEqual(parseAntigravitySession(a.sessionId), { lane: antigravityLaneId('desk-chat'), id: 'native-one' });
  assert.deepEqual(parseAntigravitySession(b.sessionId), { lane: antigravityLaneId('my-chat'), id: 'native-two' });
  // Resuming uses the native ID inside the chat's own folder.
  const resumed = provider.run({ prompt: 'again', sessionId: a.sessionId }, { conversationId: 'desk-chat' });
  await spawned(calls, 3);
  assert.equal(calls.spawn[2].cwd, calls.spawn[0].cwd);
  assert.deepEqual(calls.spawn[2].args.slice(calls.spawn[2].args.indexOf('--conversation'), calls.spawn[2].args.indexOf('--conversation') + 2), ['--conversation', 'native-one']);
  calls.spawn[2].child.ready(); calls.spawn[2].child.finish();
  assert.equal((await resumed).sessionId, a.sessionId);
  // A session saved before lanes existed resumes in the shared profile, with its plain ID.
  const legacy = provider.run({ prompt: 'older chat', sessionId: 'legacy-native' }, { conversationId: 'older-chat' });
  await spawned(calls, 4);
  assert.equal(calls.spawn[3].cwd, path.join(dataDir, 'antigravity-home'));
  assert.ok(calls.spawn[3].args.includes('legacy-native'));
  calls.spawn[3].child.ready(); calls.spawn[3].child.finish();
  assert.equal((await legacy).sessionId, 'legacy-native');
});

test('a waiting Gemini reply says what it waits for, and a helper beside a replying chat gets a temporary folder', async t => {
  const dataDir = await dataDirFor(t), one = heldChild('legacy-a'), two = heldChild('legacy-b'), helper = heldChild('helper-native');
  const { calls, provider } = providerFor(dataDir, [one, helper, two]);
  const first = provider.run({ prompt: 'a', sessionId: 'legacy-a' }, { conversationId: 'older-a' });
  await spawned(calls, 1); one.ready();
  const second = provider.run({ prompt: 'b', sessionId: 'legacy-b' }, { conversationId: 'older-b' });
  for (let i = 0; i < 600 && !calls.notices.length; i++) await pause(5);
  await pause(60);
  assert.equal(calls.spawn.length, 1, 'two older chats still share the one profile');
  assert.equal(calls.notices.length, 1);
  assert.equal(calls.notices[0].conversationId, 'older-b');
  assert.match(calls.notices[0].text, /Waiting for another Gemini reply to finish/);
  // A tool-free helper does not wait for either of them and leaves no folder behind.
  const helping = provider.run({ prompt: 'review', noTools: true }, { conversationId: 'older-a' });
  await spawned(calls, 2);
  const helperHome = calls.spawn[1].cwd;
  assert.equal(path.dirname(helperHome), path.join(dataDir, 'antigravity-lanes'));
  helper.ready(); helper.finish(); await helping;
  assert.equal(await exists(helperHome), false);
  one.finish(); await first;
  await spawned(calls, 3); two.ready(); two.finish(); await second;
});

test('a chat whose own folder is gone starts a new session and says so', async t => {
  const dataDir = await dataDirFor(t), child = heldChild('fresh-native');
  const { calls, provider } = providerFor(dataDir, [child]);
  const lane = antigravityLaneId('my-chat');
  const run = provider.run({ prompt: 'hello again', sessionId: antigravityLaneSession(lane, 'gone-native') }, { conversationId: 'my-chat' });
  await spawned(calls, 1);
  assert.equal(calls.spawn[0].args.includes('--conversation'), false);
  assert.match(calls.notices[0].text, /starts a new one/);
  child.ready(); child.finish();
  assert.deepEqual(parseAntigravitySession((await run).sessionId), { lane, id: 'fresh-native' });
});
