import test from 'node:test';
import assert from 'node:assert/strict';
import {trimChat} from '../desktop/remote-bridge.mjs';

test('phone history fits an exact UTF-8 suffix without shaping older messages', () => {
  const content = 'M\u00fcnchen \u{1f343}\n"\\\t'.repeat(12);
  const rows = Array.from({length: 12}, (_, i) => ({
    id: 'reply-' + i, role: 'assistant', content,
  }));
  const pending = {
    id: 'pending', status: 'waiting', questions: [{id: 'item', question: 'Proceed?'}],
  };
  let reads = 0;
  const chat = {
    id: 'boundary', title: 'Fixture',
    messages: rows.map(({id, role}, i) => ({
      id, role,
      ...(i === 0 ? {questions: [pending]} : {}),
      get content() {
        reads++;
        return content;
      },
    })),
  };
  const expected = {
    id: chat.id, title: chat.title, messages: rows.slice(-3),
    pendingQuestions: [pending], pendingQuestionsOmitted: 0, earlierOmitted: 9,
  };
  const exact = JSON.stringify(expected);
  const maxBytes = Buffer.byteLength(exact);
  assert.equal(JSON.stringify(trimChat(chat, {maxMessages: 10, maxBytes})), exact);
  assert.ok(reads <= 4, 'only the three kept messages and the boundary probe are shaped');

  const under = trimChat(chat, {maxMessages: 10, maxBytes: maxBytes - 1});
  assert.deepEqual(under, {...expected, messages: rows.slice(-2), earlierOmitted: 10});
});

test('a phone chat with one oversized reply keeps its text and suggested next message', () => {
  const row = {
    id: 'recent', role: 'assistant', nextPrompt: 'Continue here', content: 'Result ready.',
  };
  const chat = {
    id: 'fixture',
    messages: [
      {id: 'old', role: 'user', content: 'Check the examples.'},
      {
        ...row,
        questions: [{id: 'closed', status: 'answered'}],
        followups: [{id: 'followup', answer: 'Long answer '.repeat(100)}],
        activity: [{kind: 'tool', title: 'Check', output: 'Details '.repeat(100)}],
      },
    ],
  };
  const expected = {
    id: chat.id, messages: [row],
    pendingQuestions: [], pendingQuestionsOmitted: 0, earlierOmitted: 1,
  };
  const exact = JSON.stringify(expected);
  assert.equal(JSON.stringify(trimChat(chat, {maxBytes: Buffer.byteLength(exact)})), exact);
});
