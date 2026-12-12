import test from 'node:test';
import assert from 'node:assert/strict';
import {ConversationTools} from '../desktop/conversation-tools.mjs';

function literalSearch(chats, query, limit = 20) {
  const tools = new ConversationTools({
    getConversations: () => chats,
    getMemoryEnabled: () => true,
  });
  return async offset => {
    const {content: [{text}]} = await tools.call(
      'conversation_search', {query, offset, limit}, chats[0].id,
    );
    return JSON.parse(text);
  };
}

test('late literal-search pages seek past earlier message slots', async () => {
  let countReads = 0;
  const chats = Array.from({length: 60}, (_, chatIndex) => ({
    id: 'volume-' + chatIndex,
    title: 'Volume ' + chatIndex,
    messages: new Proxy(Array.from({length: 1000}, (_, index) => ({
      id: 'entry-' + index,
      role: 'user',
      content: chatIndex === 59 && index === 350 ? 'Short reference Q.' : 'General text',
    })), {
      get(target, key) {
        if (key === 'length') {
          countReads++;
        }
        return Reflect.get(target, key);
      },
    }),
  }));
  const search = literalSearch(chats, 'Q.');

  const first = await search(58000);
  const firstReads = countReads;
  assert.equal(first.totalMessages, 60000);
  assert.equal(first.scannedMessages, 1000);
  assert.deepEqual(first.results, []);
  assert.equal(first.nextOffset, 59000);

  const second = await search(first.nextOffset);
  assert.equal(second.offset, 59000);
  assert.equal(second.scannedMessages, 1000);
  assert.equal(second.nextOffset, null);
  assert.deepEqual(second.results.map(hit => [
    hit.conversation.id, hit.message.id, hit.message.messageIndex, hit.matchOffset,
  ]), [['volume-59', 'entry-350', 350, 16]]);
  const counts = [firstReads, countReads - firstReads];
  assert.ok(counts.every(reads => reads <= 125), 'Message count reads: ' + counts.join(', '));
});

test('literal search reuses the transcript for its budget, match and result metadata', async () => {
  let transcriptReads = 0;
  const answer = 'Long report with quoted status, "example" and a line break.\n'.repeat(790);
  const messages = Array.from({length: 420}, (_, index) => ({
    id: 'm' + index,
    role: 'assistant',
    content: 'Saved reply',
    followups: [{
      id: 'f' + index, text: 'Synthetic follow-up', status: 'done',
      get answer() {
        transcriptReads++;
        return (index % 133 === 132 ? '[Q.]: ' : '') + answer;
      },
    }],
  }));
  const search = literalSearch([{id: 'saved', title: 'Saved history', messages}], '[Q.]', 7);

  const pages = [];
  let offset = 0;
  do {
    const page = await search(offset);
    pages.push(page);
    assert.ok(pages.length <= 3);
    offset = page.nextOffset;
  } while (offset !== null);

  assert.deepEqual(pages.map(page => [page.offset, page.scannedMessages, page.nextOffset]), [
    [0, 168, 168], [168, 168, 336], [336, 84, null],
  ]);
  const hits = pages.flatMap(page => page.results);
  assert.deepEqual(hits.map(hit => hit.message.id), ['m132', 'm265', 'm398']);
  for (const hit of hits) {
    const start = hit.matchOffset - hit.snippetOffset;
    assert.equal(hit.snippet.slice(start, start + 4), '[Q.]');
    assert.ok(hit.message.characters > answer.length);
  }
  // Each of the two capped pages may inspect one candidate for the following page.
  assert.ok(transcriptReads <= 422, 'Transcript projections: ' + transcriptReads);
});

test('an oversized first message preserves the next chat’s offset', async () => {
  const content = 'x'.repeat(8 * 1024 * 1024) + ' Q.';
  const search = literalSearch([
    {id: 'large', messages: [{id: 'long', role: 'user', content}]},
    {id: 'empty', messages: []},
    {id: 'next', messages: [{id: 'short', role: 'user', content: 'Q.'}]},
  ], 'Q.');

  const first = await search(0);
  assert.equal(first.scannedMessages, 1);
  assert.equal(first.nextOffset, 1);
  assert.equal(first.results[0].message.characters, content.length);
  assert.equal(first.results[0].matchOffset, content.length - 2);

  const next = await search(first.nextOffset);
  assert.deepEqual(next.results.map(hit => [hit.conversation.id, hit.message.messageIndex]),
    [['next', 0]]);
  assert.equal(next.nextOffset, null);
  const pastEnd = await search(10);
  assert.equal(pastEnd.offset, 2);
  assert.equal(pastEnd.scannedMessages, 0);
  assert.equal(pastEnd.nextOffset, null);
});
