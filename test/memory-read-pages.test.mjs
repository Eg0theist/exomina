import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MemoryStore} from '../desktop/note-store.mjs';
import {CAP, SCOPE, collect, wire} from './support/memory-read-pages.mjs';

const AT = '2030-04-15T12:00:00.000Z';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'exomina-memory-read-'));
  const stores = [];
  t.after(async () => {
    for (const store of stores) {
      store.close();
    }
    await rm(dir, {recursive: true, force: true});
  });
  const open = async () => {
    const store = new MemoryStore(dir);
    stores.push(store);
    await store.init();
    return store;
  };
  return {store: await open(), open};
}

async function knowledgeProjection(store, args) {
  // Compare the wire representation, including SQLite rows with no prototype.
  return JSON.parse(JSON.stringify(await store.knowledgeOperation(args)));
}

async function rejected(store, tool, args, scope = SCOPE) {
  let reply;
  try {
    reply = await store.call(tool, args, undefined, scope);
  } catch (error) {
    assert.match(error.message, /cursor|restart/i);
    return;
  }
  assert.equal(reply.isError, true, 'invalid continuation returned a success page');
  assert.match(reply.content[0].text, /cursor|restart/i);
}

const noteId = index => 'specimen-' + index;

async function notes(store, count) {
  for (let index = 0; index < count; index++) {
    const record = 'Record ' + index + ' | ' + '漢字🌙"\\\u001d '.repeat(14);
    await store.note(record, {id: noteId(index), createdAt: AT});
  }
}

async function annotated(store) {
  const op = (...args) => store.knowledgeOperation(...args);
  await notes(store, 53);
  for (let index = 1; index <= 50; index++) {
    await op({action: 'depends', sourceId: noteId(0), dependentId: noteId(index)});
  }
  for (let index = 0; index < 8; index++) {
    const {id} = await op({
      action: 'define', name: 'Specimen group ' + index, type: 'other',
      aliases: ['Reference Group', ...Array.from({length: 14}, (_, row) =>
        'Label ' + index + '-' + row + ' ' + '漢字🌙"\\ '.repeat(6))],
    });
    await op({action: 'link', noteId: noteId(0), entityId: id,
      predicate: 'classification', validFrom: '2030-04-01', validTo: '2030-04-16'});
  }
}

test('fitting tool responses match their existing serialized projections', async t => {
  const {store} = await fixture(t);
  await store.note('Small memory record', {id: 'small', createdAt: AT});
  for (const args of [{}, {part: 1, snapshot: 0, cursor: 1}]) {
    const previous = await store.run(['wake', args.part, args.snapshot, args.cursor]);
    assert.equal((await wire(store, 'memory_wake', args)).text, previous.text);
  }
  for (const args of [{query: 'unmatched'}, {noteId: 'small'}]) {
    const previous = await store.knowledgeOperation(args);
    assert.equal((await wire(store, 'memory_knowledge', args)).text,
      JSON.stringify(previous));
  }
});

test('wake preserves an exact 8192-byte page and splits it at one byte above', async t => {
  const {store} = await fixture(t);
  const tool = 'memory_wake';
  const read = () => store.wake();
  const edit = (id, size) => store.applySyncedNote({
    id, text: 'A'.repeat(size), createdAt: AT,
  });
  for (let index = 0; index < 36; index++) {
    await store.note('A', {id: noteId(index), createdAt: AT});
  }
  let padding = CAP - Buffer.byteLength(JSON.stringify(read()));
  for (let index = 0; padding > 0 && index < 35; index++) {
    const add = Math.min(padding, 279);
    await edit(noteId(index), add + 1);
    padding -= add;
  }
  assert.equal(padding, 0);
  const exact = JSON.stringify(read());
  assert.equal(Buffer.byteLength(exact), CAP);
  assert.equal((await wire(store, tool, {})).text, exact);
  await edit(noteId(35), 2);
  const expected = read();
  assert.equal(Buffer.byteLength(JSON.stringify(expected)), CAP + 1);
  const result = await collect(store, tool, {});
  assert.ok(result.pageCount > 1);
  assert.equal(result.typedRows, expected.notes.length);
  assert.deepEqual(result.joined, expected);
});

test('wake recovers chronological rows, corrections and an escaped summary', async t => {
  const fixtureData = await fixture(t);
  let {store} = fixtureData;
  await notes(store, 64);
  const summary = 'Summary ' + '\u001d'.repeat(1580) + '🌙 end.';
  const source = await wire(store, 'memory_nap', {range: '1-8'});
  const save = await store.call('memory_nap', {
    range: '1-8', summary, version: source.page.version,
  });
  assert.equal(save.isError, false, save.content[0].text);
  for (let index = 0; index < 32; index++) {
    await store.recordEvidence({
      id: noteId(index), otherId: noteId(index + 32), action: 'superseded',
    });
  }

  const seqs = [];
  let args = {}, logicalPages = 0, largest = 0, transportPages = 0;
  let summarySeen = false, fragmentedSummary = false;
  const first = await wire(store, 'memory_wake', {});
  const token = first.page.nextPageCursor;
  for (;;) {
    const previous = await store.run(['wake', args.part, args.snapshot, args.cursor]);
    const expected = JSON.parse(previous.text);
    const result = await collect(store, 'memory_wake', args, logicalPages === 0 ? {
      first,
      afterFirst: async () => {
        store.close();
        store = await fixtureData.open();
        return store;
      },
    } : {});
    assert.deepEqual(result.joined, expected);
    assert.equal(result.joined.corrections.length, 32);
    assert.ok(result.typedRows > 0, 'ordinary rows should remain readable');
    largest = Math.max(largest, result.peak);
    transportPages += result.pageCount;
    logicalPages++;
    for (const entry of result.joined.notes) {
      if (entry.range) {
        assert.equal(entry.range, '1-8');
        assert.equal(entry.summary, summary);
        assert.equal(summarySeen, false);
        summarySeen = true;
      } else {
        seqs.push(entry.seq);
      }
    }
    fragmentedSummary ||= result.fragments.has('notes');
    const {nextPart: part, snapshot, nextCursor: cursor} = result.joined;
    if (part === null) {
      break;
    }
    assert.ok(logicalPages < 8, 'logical pages must advance');
    args = {part, snapshot, cursor};
  }
  assert.ok(summarySeen && fragmentedSummary);
  assert.deepEqual(seqs, Array.from({length: 56}, (_, index) => 64 - index));
  await store.recordEvidence({
    id: noteId(0), otherId: noteId(32), action: 'clearCorrection',
  });
  await rejected(store, 'memory_wake', {pageCursor: token});
  t.diagnostic(logicalPages + ' logical wake pages, ' + transportPages
    + ' replies, maximum ' + largest + ' bytes');
});

test('knowledge recovers typed aliases, dated fact evidence and dependency detail', async t => {
  const {store} = await fixture(t);
  await annotated(store);

  const tool = 'memory_knowledge';
  const search = {query: 'Reference Group', asOf: AT};
  const previous = await knowledgeProjection(store, search);
  const result = await collect(store, tool, search);
  assert.deepEqual(result.joined, previous);
  assert.equal(result.joined.entities.length, 8);
  assert.ok(result.typedRows >= 8);
  assert.ok(result.fragments.has('notes'), 'the dense original must split losslessly');
  assert.ok(result.joined.notes[0].knowledge.every(fact => fact.applicable));

  const detail = {noteId: noteId(0), limit: 1, asOf: AT};
  const first = await collect(store, tool, detail);
  assert.deepEqual(first.joined, await knowledgeProjection(store, detail));
  assert.equal(first.joined.facts.length, 8);
  assert.equal(first.joined.dependents.length, 50);
  assert.equal(first.joined.nextOffset, 1);
  const next = {...detail, offset: first.joined.nextOffset};
  const second = await collect(store, tool, next);
  assert.deepEqual(second.joined, await knowledgeProjection(store, next));
  assert.notEqual(second.joined.entities[0].id, first.joined.entities[0].id);
  t.diagnostic('Knowledge search: ' + result.pageCount + ' replies, max ' + result.peak
    + ' bytes. Detail offsets 0 and 1: max ' + Math.max(first.peak, second.peak) + ' bytes');
});

test('knowledge keeps the evaluation instant and rejects stale or mixed cursors', async t => {
  t.mock.timers.enable({apis: ['Date'], now: Date.parse(AT)});
  const fixtureData = await fixture(t);
  let {store} = fixtureData;
  await annotated(store);
  const tool = 'memory_knowledge', args = {noteId: noteId(0), limit: 1};
  const expected = await knowledgeProjection(store, args);
  const first = await wire(store, tool, args);
  const token = first.page.nextPageCursor;
  assert.ok(token);
  const tampered = token.slice(0, -1) + (token.endsWith('0') ? '1' : '0');
  for (const pageCursor of ['malformed', tampered, token.replace(/:\d{4}:/, ':9999:')]) {
    await rejected(store, tool, {...args, pageCursor});
  }
  await rejected(store, tool, {...args, offset: 1, pageCursor: token});
  await rejected(store, tool, {...args, pageCursor: token}, 'other-review');
  await rejected(store, 'memory_wake', {pageCursor: token});

  t.mock.timers.setTime(Date.parse('2030-04-17T12:00:00.000Z'));
  const restored = await collect(store, tool, args, {
    first, afterFirst: async () => {
      store.close();
      store = await fixtureData.open();
      return store;
    },
  });
  assert.deepEqual(restored.joined, expected);
  assert.ok(restored.joined.facts.every(fact => fact.applicable && fact.at === AT));
  const fresh = await collect(store, tool, args);
  assert.ok(fresh.joined.facts.every(fact => !fact.applicable));
  await store.remove(noteId(1));
  await rejected(store, tool, {...args, pageCursor: token});
  await store.remove(noteId(0));
  await rejected(store, tool, {...args, pageCursor: token});
});

test('an oversized imported detail record stays lossless', async t => {
  const {store} = await fixture(t);
  const id = 'historic-' + '"\\漢字🌙'.repeat(840);
  await store.applySyncedNote({id, text: 'Imported sample record.', createdAt: AT});
  const args = {noteId: id};
  const expected = await knowledgeProjection(store, args);
  const result = await collect(store, 'memory_knowledge', args);
  assert.ok(result.fragments.has('note'));
  assert.deepEqual(result.joined, expected);
});
