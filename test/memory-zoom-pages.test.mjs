import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {MemoryStore} from '../desktop/memory.mjs';

async function fixture(t, count, body = n => 'Synthetic note ' + n) {
  const dir = await mkdtemp(path.join(tmpdir(), 'exomina-zoom-pages-'));
  const stores = [];
  t.after(async () => {
    for (const store of stores) {
      store.close();
    }
    await rm(dir, {recursive: true, force: true});
  });
  const open = () => {
    const store = new MemoryStore(dir);
    stores.push(store);
    return store;
  };
  const store = open(), notes = [];
  for (let seq = 1; seq <= count; seq++) {
    const note = {seq, id: 'synthetic-note-' + seq, text: body(seq)};
    await store.note(note.text, {id: note.id});
    notes.push(note);
  }
  return {store, notes, open};
}

async function zoom(store, range, cursor) {
  const result = await store.call('memory_zoom', {range, cursor});
  const text = result.content[0].text;
  assert.equal(result.isError, false, text);
  const bytes = Buffer.byteLength(text);
  assert.ok(bytes <= 8192, 'memory_zoom returned ' + bytes + ' bytes in one page');
  return {page: JSON.parse(text), bytes};
}

async function saveSummary(store, range, summary) {
  const input = await store.call('memory_nap', {range});
  assert.equal(input.isError, false, input.content[0].text);
  const {version} = JSON.parse(input.content[0].text);
  const result = await store.call('memory_nap', {range, version, summary});
  assert.equal(result.isError, false, result.content[0].text);
}

async function collect(store, first) {
  const seen = new Set(), records = [], notes = [];
  let current = first, largest = 0, parts = [], kind, summary = null;
  for (;;) {
    const {page, bytes} = current;
    assert.equal(page.range, first.page.range);
    largest = Math.max(largest, bytes);
    records.push(page);
    assert.ok(page.notes.length <= 200);
    if (page.fragment) {
      const {kind: type, json, final} = page.fragment;
      assert.ok(type === 'summary' || type === 'note');
      assert.equal(page.notes.length, 0);
      assert.equal(page.summary, null);
      if (parts.length) {
        assert.equal(type, kind);
      }
      kind = type;
      parts.push(json);
      if (final) {
        const entry = JSON.parse(parts.join(''));
        if (type === 'summary') {
          assert.equal(summary, null);
          summary = entry;
        } else {
          notes.push(entry);
        }
        parts = [];
      }
    } else {
      assert.equal(parts.length, 0, 'all fragments of one value must be contiguous');
      notes.push(...page.notes);
      if (page.summary !== null) {
        assert.equal(summary, null, 'read the cached summary once per traversal');
        summary = page.summary;
      }
    }
    if (page.nextCursor === null) {
      break;
    }
    assert.equal(typeof page.nextCursor, 'string');
    assert.equal(seen.has(page.nextCursor), false, 'continuation must advance');
    seen.add(page.nextCursor);
    assert.ok(seen.size < 50, 'fixture needs fewer than 50 pages');
    current = await zoom(store, page.range, page.nextCursor);
  }
  assert.equal(parts.length, 0);
  return {notes, records, summary, largest};
}

const longNote = seq => String(seq).padStart(3, '0') + '\u{1f319}'.repeat(69);

test('a broad zoom stays within 8 KiB and resumes after reopening the store', async t => {
  const {store, notes, open} = await fixture(t, 208, longNote);
  await store.remove(notes[128].id);
  const first = await zoom(store, '1-208');
  assert.ok(first.page.nextCursor);
  assert.ok(first.page.notes.length > 0);
  store.close();

  const reopened = open();
  const result = await collect(reopened, first);
  assert.deepEqual(result.notes, notes.filter(note => note.seq !== 129));
  assert.equal(result.summary, null);
  assert.ok(result.records.every(page => !page.fragment));
  t.diagnostic('207 originals: ' + result.records.length + ' pages, largest '
    + result.largest + ' UTF-8 bytes');
});

test('an escaped cached summary is recoverable without an oversized zoom page', async t => {
  const {store, notes} = await fixture(t, 8, longNote);
  const summary = 'a' + '\u0001'.repeat(3995) + '\u{1f319}';
  await saveSummary(store, '1-8', summary);
  const result = await collect(store, await zoom(store, '1-8'));
  assert.deepEqual(result.notes, notes);
  assert.equal(result.summary, summary);
  assert.ok(result.records.filter(page => page.fragment?.kind === 'summary').length > 1);
  t.diagnostic('Escaped summary: ' + result.records.length + ' pages, largest '
    + result.largest + ' UTF-8 bytes');
});

test('a large synced ID does not skip its note or the following note', async t => {
  const {store, notes} = await fixture(t, 1);
  const note = {seq: 2, id: '\u{1f339}'.repeat(2600) + '"\\', text: 'Synced original.'};
  await store.applySyncedNote({...note, createdAt: '2026-01-01T00:00:00Z'});
  const tail = {seq: 3, id: 'tail', text: 'Following original.'};
  await store.note(tail.text, {id: tail.id});
  const first = await zoom(store, '1-3');
  assert.deepEqual(first.page.notes, notes);
  const result = await collect(store, first);
  assert.deepEqual(result.notes, [...notes, note, tail]);
  assert.ok(result.records.filter(page => page.fragment?.kind === 'note').length > 1);
  const lastFragment = await collect(store, await zoom(store, '2-2'));
  assert.deepEqual(lastFragment.notes, [note]);
  assert.equal(lastFragment.records.at(-1).fragment?.final, true);
  t.diagnostic('Large note ID: ' + result.records.length + ' pages, largest '
    + result.largest + ' UTF-8 bytes');
});

test('a zoom continuation rejects changed sources, another range and malformed input', async t => {
  const {store, notes, open} = await fixture(t, 36, longNote);
  const {page} = await zoom(store, '1-36');
  assert.ok(page.nextCursor);
  const wrongRange = await store.call('memory_zoom', {range: '1-35', cursor: page.nextCursor});
  assert.equal(wrongRange.isError, true);
  assert.match(wrongRange.content[0].text, /cursor/i);

  for (const cursor of ['invalid', 'z1:' + '0'.repeat(95), null, 37, -1, 2.5]) {
    const failed = await store.call('memory_zoom', {range: '1-36', cursor});
    assert.equal(failed.isError, true);
    assert.match(failed.content[0].text, /cursor/i);
  }

  const writer = open();
  await writer.applySyncedNote({
    id: notes[0].id, text: 'Updated note.', createdAt: '2026-01-01T00:00:00Z',
  });
  const stale = await store.call('memory_zoom', {range: '1-36', cursor: page.nextCursor});
  assert.equal(stale.isError, true);
  assert.match(stale.content[0].text, /changed.*without a cursor/i);
  const current = await collect(store, await zoom(store, '1-36'));
  assert.deepEqual(current.notes, [{...notes[0], text: 'Updated note.'}, ...notes.slice(1)]);
});

test('small zoom reads keep their fields and integer seeks are still accepted', async t => {
  const {store, notes} = await fixture(t, 8);
  const summary = 'A short cached summary.';
  await saveSummary(store, '1-8', summary);
  assert.deepEqual((await zoom(store, '1-8')).page, {
    range: '1-8', notes, summary, nextCursor: null,
  });
  assert.deepEqual((await zoom(store, '1-8', 3)).page, {
    range: '1-8', notes: notes.slice(3), summary, nextCursor: null,
  });
  assert.deepEqual((await zoom(store, '1-8', 8)).page, {
    range: '1-8', notes: [], summary, nextCursor: null,
  });
});
