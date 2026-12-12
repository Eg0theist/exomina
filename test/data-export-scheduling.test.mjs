import test from 'node:test';
import assert from 'node:assert/strict';
import {createHook} from 'node:async_hooks';
import {createDataExport} from '../desktop/data-export.mjs';

function fixture(width, includeOriginals) {
  const ids = Array.from({length: width}, (_, index) => 'source-' + index);
  const messages = ids.map(id => ({
    id, role: 'user', content: 'Quoted "reply"\n\u8336 \u{1f319} ' + id
  }));
  const chat = {id: 'chat', title: 'Export fixture', messages};
  const notes = [{text: 'Saved note', sourceChatIds: ids}];
  const documents = [{title: 'Saved document', text: 'Archive', sources: ids}];
  const deps = {
    store: {state: {conversations: [chat]}},
    memory: {
      list: async () => notes,
      exportSnapshot: async () => ({rows: notes.values(), close() {}})
    },
    archive: {
      exportDocuments: () => documents,
      exportSnapshot: () => ({rows: documents.values(), close() {}})
    }
  };
  if (includeOriginals) {
    const source = {
      id: 0, count: 1, role: 'user', kind: 'message', eventKey: 'record',
      text: 'Visible original', metadata: {sourceIds: ids}
    };
    deps.chatMemoryTree = {
      stats: async () => ({total: 1}),
      originals: async () => ({originals: [source], snapshot: 1, nextOffset: null})
    };
  }
  return deps;
}

async function exportWithPromiseCount(width, includeOriginals) {
  const deps = fixture(width, includeOriginals);
  const chunks = [];
  let promises = 0;
  const hook = createHook({
    init(_id, type) {
      if (type === 'PROMISE') {
        promises++;
      }
    }
  });

  hook.enable();
  try {
    await createDataExport(deps, {scope: 'all', format: 'json'}, {
      write: async chunk => { chunks.push(chunk); }
    });
  } finally {
    hook.disable();
  }

  assert.equal(chunks.length, 1, 'both fixture sizes must use one sink write');
  const normalize = text => ({...JSON.parse(text), exportedAt: 'fixed'});
  const expected = await createDataExport(deps, {scope: 'all', format: 'json'});
  assert.deepEqual(normalize(chunks[0]), normalize(expected.content));
  return promises;
}

for (const includeOriginals of [false, true]) {
  const route = includeOriginals ? 'with originals' : 'without originals';
  test('streamed JSON ' + route + ' keeps field iteration synchronous', async t => {
    const narrow = await exportWithPromiseCount(4, includeOriginals);
    const wide = await exportWithPromiseCount(256, includeOriginals);
    t.diagnostic(JSON.stringify({narrow, wide}));
    assert.ok(wide <= narrow + 32, `promise allocations grew from ${narrow} to ${wide}`);
  });
}
