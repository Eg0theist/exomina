import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {ChatMemoryService} from '../desktop/chat-memory-service.mjs';
import {ChatMemoryTree} from '../desktop/chat-memory-tree.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

const date = '2026-11-01T00:00:00Z';
const chatId = 'synthetic-chat';

function transcript(count) {
  return {
    id: chatId,
    messages: Array.from({length: count}, (_, i) => ({
      id: 'message-' + i,
      role: i % 2 ? 'assistant' : 'user',
      content: 'Independent synthetic message ' + i,
      createdAt: date,
      finishedAt: date,
    })),
  };
}

async function fixture(t) {
  const settings = {chatMemoryEnabled: true};
  let service;
  const dir = await temporaryDirectory(t, 'exomina-replay-', {
    dispose: () => service?.close(),
  });
  async function open() {
    await service?.close();
    const tree = new ChatMemoryTree(dir);
    service = new ChatMemoryService({tree, settings: () => settings});
    await tree.init();
    return service;
  }
  return {service: await open(), open, settings};
}

// Simulate elapsed CPU work without depending on the runner or adding a clock
// option to the production service. The immediate itself is a real event turn.
function advanceClock(t) {
  let now = 0;
  t.mock.method(performance, 'now', () => now += 10);
}

test('initial and reopened transcript replay leave a real event turn between messages', async t => {
  const {service, open} = await fixture(t);
  const chat = transcript(16);
  advanceClock(t);
  async function replay(current) {
    let finished = false;
    const pending = current.sync(chat).then(() => { finished = true; });
    await nextTurn();
    const ranDuringReplay = !finished;
    await pending;
    assert.equal(ranDuringReplay, true, 'the queued immediate ran before replay finished');
    assert.equal(current.failures, 0);
    return current.inspectSnapshot(chatId);
  }
  assert.equal((await replay(service)).coverage.throughMessages, chat.messages.length);
  const originals = await service.tree.originals(chatId);
  const kinds = ['turn', 'compaction'];
  const views = await Promise.all(kinds.map(kind => service.tree.view(chatId, {kind})));
  const reopened = await open();
  const coverage = (await replay(reopened)).coverage;
  assert.equal(coverage.throughMessages, chat.messages.length);
  assert.equal(coverage.transcriptSynced, true);
  assert.deepEqual(await reopened.tree.originals(chatId), originals);
  const reopenedViews = await Promise.all(kinds.map(kind => reopened.tree.view(chatId, {kind})));
  assert.deepEqual(reopenedViews, views);
  assert.deepEqual(originals.originals.map(row => row.text), chat.messages.map(row => row.content));
});

test('disabling memory during replay preserves coverage and the committed prefix', async t => {
  const {service, settings} = await fixture(t);
  const chat = transcript(16);
  advanceClock(t);
  const pending = service.prepare(chat);
  await nextTurn();
  settings.chatMemoryEnabled = false;
  assert.equal((await pending).usable, false);

  const partial = await service.tree.originals(chatId);
  assert.ok(partial.total > 0 && partial.total < chat.messages.length);
  const coverage = (await service.inspectSnapshot(chatId)).coverage;
  assert.equal(coverage.transcriptSynced, false);
  assert.equal(coverage.throughMessages, 0);
  settings.chatMemoryEnabled = true;
  await service.sync(chat);
  const recovered = await service.tree.originals(chatId);
  assert.deepEqual(recovered.originals.slice(0, partial.total), partial.originals);
  assert.deepEqual(recovered.originals.map(row => row.text), chat.messages.map(row => row.content));
  const complete = await service.inspectSnapshot(chatId);
  assert.equal(complete.coverage.throughMessages, chat.messages.length);
});
