import test from 'node:test';
import assert from 'node:assert/strict';
import {recentConversation} from '../desktop/context.mjs';
import {recallTerms} from '../desktop/chat-memory-recall.mjs';
import {councilBackground} from '../desktop/council.mjs';

function trackHistory(recent) {
  const earlier = {role: 'user', content: 'Previous example at original001.txt'};
  const history = Array(256).fill(earlier).concat(recent);
  let reads = 0;
  const messages = new Proxy(history, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) {
        reads++;
      }
      return Reflect.get(target, key, receiver);
    },
  });
  return {messages, reads: () => reads};
}

test('the prompt preview stops after 24 eligible messages and keeps their order', () => {
  const eligible = Array.from({length: 30}, (_, index) => ({
    id: String(index),
    role: index % 2 ? 'assistant' : 'user',
    content: 'Example ↔ ' + index,
  }));
  const recent = eligible.slice();
  recent.splice(17, 0, {id: 'failed', role: 'assistant', error: 'Fixture error'});
  recent.length++;
  recent.push({id: 'last', role: 'assistant', error: 'Fixture error'});
  const {messages, reads} = trackHistory(recent);
  const entries = JSON.parse(recentConversation(messages));
  assert.deepEqual(entries, eligible.slice(-24));
  assert.ok(reads() <= 27, 'inspected ' + reads() + ' messages');
});

test('the smaller preview stops at the first message that will not fit', () => {
  const {messages, reads} = trackHistory([
    {role: 'user', content: 'This older message fits.'},
    {role: 'assistant', content: 'x'.repeat(1000)},
  ]);
  assert.equal(recentConversation(messages, 100, 200), '[]');
  assert.equal(reads(), 1);
});

test('recall ranks the last six dialogue entries and skips other roles', () => {
  const recent = Array.from({length: 7}, (_, index) => ({
    role: index % 2 ? 'assistant' : 'user',
    content: 'record' + index + '.mjs',
  }));
  recent.splice(3, 0, {role: 'tool', content: 'ignored99.mjs'});
  recent.push(null);
  const {messages, reads} = trackHistory(recent);
  assert.deepEqual(recallTerms(messages), [
    'record6.mjs', 'record5.mjs', 'record4.mjs',
    'record3.mjs', 'record2.mjs', 'record1.mjs',
  ]);
  assert.ok(reads() <= 8, 'inspected ' + reads() + ' messages');
});

test('Council reads six nonempty dialogue entries in transcript order', () => {
  const dialogue = Array.from({length: 8}, (_, index) => ({
    role: index % 2 ? 'assistant' : 'user',
    content: '  Passage 🌿 ' + index + '  ',
  }));
  const recent = dialogue.slice();
  recent.splice(6, 0, {role: 'assistant', content: ' \t\n'});
  recent.push({role: 'system', content: 'Omit this.'}, {role: 'user', content: 42});
  const {messages, reads} = trackHistory(recent);
  const background = councilBackground(messages);
  assert.equal(
    background.slice(background.indexOf('\n') + 1),
    'User: Passage 🌿 2\n\nAssistant: Passage 🌿 3\n\n' +
      'User: Passage 🌿 4\n\nAssistant: Passage 🌿 5\n\n' +
      'User: Passage 🌿 6\n\nAssistant: Passage 🌿 7',
  );
  assert.ok(reads() <= 9, 'inspected ' + reads() + ' messages');
});
