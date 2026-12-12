import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiAgent } from '../desktop/api-agent.mjs';
import { chatMemoryPrompt, formatChatView } from '../desktop/chat-memory-context.mjs';
import { PROVIDER_CATALOG } from '../desktop/provider-catalog.mjs';

const header = 'Fixture instructions.\n';
const requestEnd = '\nKeep the final marker Ω-7392 🦉.\r\n ';
const sample = '🧭\t\\"雪\r\nCafe\u0301\n';
const body = sample.repeat(Math.floor((100_000 - requestEnd.length) / sample.length));
const request = body.padEnd(100_000 - requestEnd.length, '-') + requestEnd;
const memoryPlan = formatChatView({
  entries: Array.from({ length: 4 }, (_, index) => ({
    id: index + 1,
    count: 1,
    text: 'Fixture history row ' + (index + 1),
  })),
});
const assembled = () => chatMemoryPrompt({
  prompt: header + '\nCurrent user request:\n' + request,
  stableContext: header,
  memoryPlan,
});

function setup(connection) {
  const dispatched = [];
  const reply = 'Fixture complete.';
  const api = new ApiAgent({
    getConnection: () => ({
      ...connection,
      baseUrl: 'https://fixture.invalid/v1',
      optionalKey: true,
      model: 'fixture-model',
    }),
    fetchImpl: async (_url, { body }) => {
      dispatched.push(JSON.parse(body));
      return Response.json(connection.protocol === 'anthropic'
        ? { content: [{ type: 'text', text: reply }], stop_reason: 'end_turn' }
        : { choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }] });
    },
  });
  return {
    dispatched,
    reply,
    run: input => api.run({
      provider: connection.id,
      conversationId: 'fixture-chat',
      ...input,
    }),
  };
}

for (const connection of PROVIDER_CATALOG.filter(item => item.mode === 'api')) {
  test(connection.id + ' sends the complete current request after chat memory', async () => {
    const { run, dispatched, reply } = setup(connection);
    const { prompt, promptBlocks } = assembled();

    assert.equal((await run({ prompt, promptBlocks })).text, reply);
    assert.equal(dispatched.length, 1);
    const [message] = dispatched[0].messages;
    assert.equal(message.role, 'user');

    let delivered = message.content;
    if (connection.protocol === 'anthropic') {
      const cached = message.content.filter(block => block.cache_control);
      assert.equal(cached.length, 1);
      assert.deepEqual(cached[0].cache_control, { type: 'ephemeral' });
      assert.match(cached[0].text, /^1\+1\|Fixture history row 1/);
      assert.equal(message.content.at(-1).cache_control, undefined);
      delivered = message.content.map(block => block.text).join('');
    }

    assert.equal(delivered, prompt);
    assert.ok(delivered.includes(memoryPlan.text));
    assert.equal(delivered.slice(-100_000), request);
  });
}

test('invalid prompt blocks send nothing and a corrected request can run', async () => {
  const connection = PROVIDER_CATALOG.find(item => item.id === 'anthropic-api');
  const { run, dispatched, reply } = setup(connection);
  const { prompt, promptBlocks } = assembled();
  const clipped = promptBlocks.map((block, index) => index === promptBlocks.length - 1
    ? { ...block, text: block.text.slice(0, -requestEnd.length) }
    : block);
  for (const blocks of [clipped, [...promptBlocks].reverse()]) {
    await assert.rejects(run({ prompt, promptBlocks: blocks }), /ordered prompt blocks/i);
    assert.equal(dispatched.length, 0);
  }

  assert.equal((await run({ prompt, promptBlocks })).text, reply);
  assert.equal(dispatched.length, 1);
});
