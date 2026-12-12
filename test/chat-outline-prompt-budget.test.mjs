import assert from 'node:assert/strict';
import test from 'node:test';
import { BATCH, ChatOutlineService } from '../desktop/chat-outline-ai.mjs';

function savedTopic(index) {
  const label = ('Instrument series ' + index + ' ').padEnd(32, 'N');
  return { id: 'instrument-' + index, label, edited: true };
}

function request(index) {
  return {
    id: 'reading-' + index,
    role: 'user',
    createdAt: '2026-01-03T00:00:00.000Z',
    content: 'Sensor data ' + 'level range '.repeat(11) + 'record ' + index + ' \u{1f9ea}',
  };
}

test('Topics sends the complete numbered batch even with many saved topic names', async t => {
  const first = request(1);
  // A seven-request tail joins the preceding batch in the real service.
  const pending = Array.from({ length: BATCH + 7 }, (_, index) => request(index + 2));
  const topics = Array.from({ length: 350 }, (_, index) => savedTopic(index));
  const chat = {
    id: 'sensor-chat',
    title: 'Lab readings',
    messages: [first, ...pending],
    outline: {
      v: 1,
      through: first.id,
      topics,
      sections: [
        { id: 'initial', start: first.id, title: 'First calibration', topic: topics[0].id },
      ],
    },
  };

  const prompts = [];
  const writes = [];
  const service = new ChatOutlineService({
    getChat: id => id === chat.id ? chat : null,
    async ask(prompt) {
      prompts.push(prompt);
      const firstVisible = /^R(\d+) \[/m.exec(prompt);
      return JSON.stringify({ sections: firstVisible
        ? [{ start: Number(firstVisible[1]), title: 'Sensor readings', topic: topics[0].label }]
        : [] });
    },
    async save(source) {
      writes.push(source.outline.through);
    },
  });

  assert.equal(service.view(chat.id).pending, pending.length);
  const result = await service.generate(chat.id);
  assert.equal(prompts.length, 1);
  const [prompt] = prompts;
  const rows = prompt.split('\n').filter(line => /^R\d+ \[/.test(line));
  t.diagnostic('Planner saw ' + rows.length + ' of ' + pending.length
    + ' requests, remaining after generation ' + result.pending
    + ', prompt UTF-16 units ' + prompt.length);
  assert.equal(rows.length, pending.length, 'Every request must be visible to the planner');
  assert.deepEqual(rows, pending.map(({ content }, index) => (
    'R' + (index + 2) + ' [2026-01-03] ' + content
  )));
  assert.ok(prompt.length <= 19000);
  assert.ok(prompt.isWellFormed());
  assert.match(prompt, /Previous section .*"First calibration"/);

  const labels = prompt.split('\n').filter(line => line.startsWith('- '));
  const expectedLabels = topics.map(topic => '- ' + topic.label + ' (named by the user)');
  assert.ok(labels.length > 0 && labels.length < topics.length);
  assert.deepEqual(labels, expectedLabels.slice(0, labels.length));
  assert.match(prompt, /additional topics omitted/i);
  assert.deepEqual(result.outline.topics, topics);
  assert.equal(result.pending, 0);
  assert.equal(result.incomplete, false);
  assert.deepEqual(writes, [pending.at(-1).id]);
});
