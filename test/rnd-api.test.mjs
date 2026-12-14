import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiAgent } from '../desktop/api-agent.mjs';
import { ApiConnections } from '../desktop/api-connections.mjs';
import {
  assertRndTool, rndExecutor, rndToolDefinitions, RndUsageWait,
} from '../desktop/rnd-execution.mjs';
import { rndConnectionIssue } from '../desktop/rnd-provider.mjs';

const provider = 'custom-api';
const model = 'fixture-model';
const local = 'http://127.0.0.1:5000/v1';
const hosted = 'https://fixture.invalid/v1';
const reply = 'Candidate listing reviewed.';
const toolOutput = 'README.md';
const listArgs = { path: '.' };
const listTool = {
  name: 'workspace_list',
  description: 'List the candidate directory.',
  inputSchema: {
    type: 'object',
    properties: { path: { type: 'string' } },
    required: ['path'],
    additionalProperties: false,
  },
};

function completion(content, tool) {
  const message = { role: 'assistant', content };
  if (tool) message.tool_calls = [{
    id: 'tool-1',
    type: 'function',
    function: { name: tool, arguments: JSON.stringify(listArgs) },
  }];
  return Response.json({ choices: [{ message, finish_reason: tool ? 'tool_calls' : 'stop' }] });
}

async function fixture({
  baseUrl = local, supportsTools = true, allowPaidApi = false, definitions,
  checkAdmission = true, onTool, respond,
} = {}) {
  const requests = [], calls = [], events = [], native = [];
  const active = new Map();
  const controller = new AbortController();
  const connections = new ApiConnections({
    fetchImpl: () => assert.fail('Unexpected model discovery'),
  });
  connections.save = async () => {};
  const configure = patch => connections.configure({
    provider, model, baseUrl, supportsTools, allowPaidApi: true, ...patch,
  });
  const reviewed = await configure();
  let limitsEnabled = true;
  const store = {
    state: { conversations: [] },
    create(provider) {
      const chat = { id: 'rnd-chat', provider, messages: [] };
      this.state.conversations.push(chat);
      return chat;
    },
    save: async () => {},
  };
  const emit = event => {
    events.push(event);
    if (event.type === 'chat.delta') active.get(event.conversationId).message.content += event.text;
  };
  const apiAgent = new ApiAgent({
    getConnection: id => connections.getConnection(id),
    getTools: () => assert.fail('Unexpected ordinary chat tool lookup'),
    emit,
    requestTimeoutMs: 2000,
    async callTool(name, args, id) {
      calls.push({ name, args, id });
      assertRndTool(name, args, active.get(id).selection.provider);
      await onTool?.(controls);
      return { content: [{ type: 'text', text: toolOutput }] };
    },
    async fetchImpl(url, options) {
      requests.push({ url: String(url), body: JSON.parse(options.body) });
      if (respond) return respond(options.signal, controller);
      assert.ok(requests.length <= 2, 'Unexpected additional API request');
      return requests.length === 1 ? completion(null, listTool.name) : completion(reply);
    },
  });
  const execute = rndExecutor({
    store, active, apiAgent, emit,
    providers: {
      run() { native.push('run'); throw Error('Unexpected native fallback'); },
      cancel() { native.push('cancel'); },
    },
    activity: message => ({ finish: text => { message.content = text; } }),
    gate(spec) {
      if (!checkAdmission) return;
      const connection = connections.status().find(item => item.id === spec.provider);
      const issue = rndConnectionIssue(spec, connection);
      if (issue) throw new RndUsageWait(issue);
      if (!connection.local && !limitsEnabled) {
        throw new RndUsageWait('Enable request and token safety limits before using hosted APIs for R&D.');
      }
    },
  });
  const controls = { configure, disableLimits: () => { limitsEnabled = false; } };
  return {
    requests, calls, events, active, apiAgent, store,
    async run() {
      const result = await execute({
        id: 'rnd-brief',
        name: 'Fixture brief',
        provider,
        model,
        connectionId: reviewed.rndConnectionId,
        allowPaidApi,
        workspace: 'fixture-candidate',
        prompt: 'List the candidate directory and report a checkpoint.',
        signal: controller.signal,
        tools: id => rndToolDefinitions(definitions ?? [
          listTool,
          { ...listTool, name: 'model_consult' },
          { ...listTool, name: 'model_available' },
        ], active.get(id).selection.provider),
      });
      assert.deepEqual(native, []);
      assert.equal(active.size, 0);
      assert.equal(apiAgent.active.size, 0);
      assert.equal(store.state.conversations[0].background, undefined);
      return result;
    },
  };
}

test('local custom API runs an R&D host tool and delivers the final checkpoint', async () => {
  const f = await fixture();
  const result = await f.run();

  assert.equal(result.error, undefined);
  assert.equal(result.text, reply);
  assert.deepEqual(f.calls, [{ name: 'workspace_list', args: listArgs, id: result.conversationId }]);
  assert.equal(f.requests.length, 2);
  for (const { url, body } of f.requests) {
    assert.equal(url, local + '/chat/completions');
    assert.equal(body.model, model);
    assert.deepEqual(body.tools.map(tool => tool.function.name), ['workspace_list']);
    assert.match(body.messages[0].content, /Only the selected connection may work on this brief/);
  }
  assert.deepEqual(f.requests[1].body.messages.map(message => message.role), ['user', 'assistant', 'tool']);
  assert.deepEqual(f.requests[1].body.messages.at(-1), {
    role: 'tool', tool_call_id: 'tool-1', content: toolOutput,
  });
  assert.equal(f.store.state.conversations[0].messages.at(-1).content, reply);
  assert.ok(f.events.some(event => event.type === 'chat.complete'));
});

test('API R&D rejects an unsolicited helper call before host dispatch', async () => {
  const f = await fixture({ respond: () => completion(null, 'model_consult') });
  const result = await f.run();

  assert.match(result.error, /unknown tool/);
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.calls, []);
});

for (const [label, options, onTool, reason] of [
  ['connection identity changes', {}, ({ configure }) => configure({ baseUrl: 'http://127.0.0.1:5001/v1' }),
    /connection or model changed/],
  ['hosted safety limits are disabled', { baseUrl: hosted, allowPaidApi: true }, ({ disableLimits }) => disableLimits(),
    /Enable request and token safety limits/],
]) {
  test(`API R&D stops before the second request when ${label}`, async () => {
    const f = await fixture({ ...options, onTool });
    const result = await f.run();

    assert.match(result.usageStopped, reason);
    assert.equal(result.error, undefined);
    assert.equal(result.inferenceStarted,true);
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.requests.map(({ url }) => url), [
      (options.baseUrl ?? local) + '/chat/completions',
    ]);
    assert.ok(!f.events.some(event => event.type === 'chat.error'));
    assert.ok(f.events.some(event => event.type === 'chat.complete' && event.silent));
  });
}

// Let these requests reach ApiAgent's own preflight so the outer gate cannot mask a regression.
for (const [label, options, reason] of [
  ['connection tools are disabled', { supportsTools: false }, /tool support enabled/],
  ['no host tools are supplied', { definitions: [] }, /requires a reviewed connection, model and host tools/],
  ['hosted consent is missing', { baseUrl: hosted }, /Confirm hosted API costs and data sharing/],
]) {
  test(`API R&D sends nothing when ${label}`, async () => {
    const f = await fixture({ ...options, checkAdmission: false });
    const result = await f.run();

    assert.match(result.error, reason);
    assert.deepEqual(f.requests, []);
    assert.deepEqual(f.calls, []);
  });
}

test('cancelling an in-flight API R&D request aborts the mocked transport', async () => {
  let transportAborted = false;
  const f = await fixture({
    respond: (signal, controller) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => {
        transportAborted = true;
        reject(signal.reason);
      }, { once: true });
      controller.abort();
    }),
  });
  const result = await f.run();

  assert.equal(transportAborted, true);
  assert.match(result.error, /Stopped/);
  assert.equal(result.safeToContinue, true);
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.calls, []);
  assert.ok(f.events.some(event => event.type === 'chat.error'));
});
