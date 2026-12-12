import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {DIGESTS, readDigests, scanState, writeDigests} from '../desktop/state-journal.mjs';

test('snapshot digest encoding yields during a long chat and preserves exact sidecar bytes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'exomina-digest-sidecar-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const unusual = '"\\\u0000\ud800 e\u0301 日本語 🌙';
  const messages = Array.from({length: 20_000}, (_, index) => ({
    id: 'message-' + index + (index % 257 === 0 ? unusual : ''),
    content: 'Synthetic message ' + index,
  }));
  const state = {
    settings: {title: unusual},
    conversations: [
      {id: 'long-' + unusual, messages},
      {id: 'empty', messages: []},
      {id: 'short', messages: [{id: unusual, content: 'Short history'}]},
    ],
  };
  const {cache} = await scanState(state);
  const file = join(dir, DIGESTS);
  const oldBase = 'older snapshot';
  const base = 'current snapshot';
  const versionOne = snapshot => JSON.stringify({
    exominaDigests: 1,
    base: snapshot,
    top: [...cache.top],
    order: cache.order,
    conversations: cache.order.map(id => {
      const entry = cache.conversations.get(id);
      return [id, entry.meta, entry.ids, entry.ids.map(key => entry.messages.get(key))];
    }),
  });
  const previous = versionOne(oldBase);
  const expected = versionOne(base);
  await writeFile(file, previous);

  const digests = cache.conversations.get(state.conversations[0].id).messages;
  const get = digests.get.bind(digests);
  let lookups = 0, callbackAt, visibleSidecar;
  const spy = t.mock.method(digests, 'get', id => {
    lookups++;
    if (lookups === 1) {
      setImmediate(() => {
        callbackAt = lookups;
        visibleSidecar = readFileSync(file, 'utf8');
      });
    }
    return get(id);
  });
  const clock = globalThis.performance;
  // Two thousand lookups represent one millisecond of processing in this test.
  globalThis.performance = {now: () => lookups / 2_000};
  try {
    await writeDigests(dir, base, cache);
    await nextTurn();
  } finally {
    globalThis.performance = clock;
    spy.mock.restore();
  }

  assert.ok(callbackAt > 0 && callbackAt < messages.length,
    `Callback ran after ${callbackAt} of ${messages.length} digest lookups`);
  assert.equal(visibleSidecar, previous, 'The previous complete file remains visible until rename');
  assert.equal(await readFile(file, 'utf8'), expected);
  assert.deepEqual(await readDigests(dir, base, state), cache);
  assert.equal(await readDigests(dir, oldBase, state), null);
});
