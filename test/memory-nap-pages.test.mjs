import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {MemoryStore} from '../desktop/memory.mjs';

async function fixture(t, count) {
  const dir = await mkdtemp(path.join(tmpdir(), 'exomina-nap-pages-'));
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
  const store = open();
  for (let n = 1; n <= count; n++) {
    await store.note('Synthetic source ' + n + ' ' + 'Packing record '.repeat(15), {
      id: 'source-' + n,
    });
  }
  return {store, open};
}

async function read(store, args = {}) {
  const result = await store.call('memory_nap', args);
  const text = result.content[0].text;
  assert.equal(result.isError, false, text);
  const bytes = Buffer.byteLength(text);
  assert.ok(bytes <= 8_192, 'memory_nap returned ' + bytes + ' bytes in one page');
  return {page: JSON.parse(text), bytes};
}

async function save(store, {range, version}, summary) {
  const result = await store.call('memory_nap', {range, version, summary});
  assert.equal(result.isError, false, result.content[0].text);
}

async function summarizeChildren(store, count, summaryFor) {
  const children = [];
  for (let i = 0; i < count; i++) {
    const {page} = await read(store);
    const summary = summaryFor(page.range);
    await save(store, page, summary);
    children.push({range: page.range, summary});
  }
  return children;
}

async function collect(store, first) {
  let {page, bytes} = first;
  const sources = [...page.sources], cursors = new Set();
  let maxBytes = bytes;
  while (page.nextCursor) {
    assert.equal(page.version, undefined);
    assert.equal(cursors.has(page.nextCursor), false, 'continuation must advance');
    cursors.add(page.nextCursor);
    ({page, bytes} = await read(store, {cursor: page.nextCursor}));
    assert.equal(page.range, first.page.range);
    maxBytes = Math.max(maxBytes, bytes);
    sources.push(...page.sources);
  }
  assert.equal(typeof page.version, 'number');
  return {last: page, sources, pages: cursors.size + 1, maxBytes};
}

test('a pending 512-note summary can be completed inline after reopening', async t => {
  const {store, open} = await fixture(t, 512);
  const chunk = 'Synthetic travel fact, caf\u00e9 and \u{1f319}. ';
  const long = chunk.repeat(Math.floor(4000 / Buffer.byteLength(chunk))).trim();
  const summaries = await summarizeChildren(store, 72, name => {
    const [first, last] = name.split('-').map(Number);
    return last - first === 63 ? long : 'Leaf summary for ' + name + '.';
  });
  const first = await read(store);
  assert.equal(first.page.range, '1-512');
  assert.ok(first.page.nextCursor);
  assert.deepEqual(first, await read(store, {range: first.page.range}));
  const premature = await store.call('memory_nap', {
    range: first.page.range, summary: 'An incomplete view.',
  });
  assert.equal(premature.isError, true);
  store.close();

  const reopened = open();
  const result = await collect(reopened, first);
  assert.deepEqual(result.sources, summaries.slice(-8));
  t.diagnostic('512-note range: ' + result.pages + ' pages; largest '
    + result.maxBytes + ' UTF-8 bytes');
  await save(reopened, result.last, 'Parent summary across all eight children.');
  const parent = await reopened.call('memory_zoom', {range: first.page.range});
  assert.equal(JSON.parse(parent.content[0].text).summary,
    'Parent summary across all eight children.');
  assert.deepEqual((await reopened.list('', 512)).map(note => note.id),
    Array.from({length: 512}, (_, i) => 'source-' + (512 - i)));
});

test('an escaped child summary can be recovered byte for byte across pages', async t => {
  const {store} = await fixture(t, 64);
  const long = '\u0001'.repeat(1610) + '\u{1f319} \t "source" \\';
  const expected = await summarizeChildren(store, 8, range => {
    return range === '1-8' ? long : 'Leaf summary for ' + range + '.';
  });
  const result = await collect(store, await read(store, {range: '1-64'}));
  const pieces = result.sources.filter(item => item.sourceJsonPart !== undefined);
  assert.ok(pieces.length > 1);
  assert.ok(pieces.every((item, i) => item.sourceIndex === 0
    && item.part === i + 1 && item.parts === pieces.length));
  const recovered = JSON.parse(pieces.map(item => item.sourceJsonPart).join(''));
  assert.deepEqual(recovered, expected[0]);
  assert.deepEqual(result.sources.filter(item => item.sourceJsonPart === undefined),
    expected.slice(1));
  t.diagnostic('Escaped source: ' + result.pages + ' pages; largest '
    + result.maxBytes + ' UTF-8 bytes');
  await save(store, result.last, 'Parent summary includes the complete escaped source.');
});

test('memory_nap rejects stale, malformed and mixed-purpose cursors', async t => {
  const {store, open} = await fixture(t, 64);
  await summarizeChildren(store, 8, range => range + ' ' + 'word '.repeat(610).trim());
  const {page} = await read(store);
  assert.ok(page.nextCursor);

  for (const args of [
    {cursor: 'bad'},
    {cursor: page.nextCursor, range: page.range},
    {cursor: page.nextCursor, summary: 'An incomplete view.'},
  ]) {
    const result = await store.call('memory_nap', args);
    assert.equal(result.isError, true, JSON.stringify(args));
    assert.match(result.content[0].text, /cursor/i);
  }

  const writer = open();
  await writer.applySyncedNote({
    id: 'source-1', text: 'Updated original.', createdAt: '2026-01-01T00:00:00Z',
  });
  const resumed = await store.call('memory_nap', {cursor: page.nextCursor});
  assert.equal(resumed.isError, true);
  assert.match(resumed.content[0].text, /sources changed.*without a cursor/i);
  const current = await read(store);
  assert.equal(current.page.range, '1-8');
  assert.equal(current.page.sources[0].text, 'Updated original.');
});

test('a cursor stays bound to its sources at the same revision in another store', async t => {
  const {store: first} = await fixture(t, 64);
  const {store: second} = await fixture(t, 64);
  await summarizeChildren(first, 8, range => range + ' ' + 'one '.repeat(700).trim());
  await summarizeChildren(second, 8, range => range + ' ' + 'two '.repeat(700).trim());
  const pending = await read(first);
  assert.ok(pending.page.nextCursor);
  const [a, b] = await Promise.all([
    collect(first, pending), collect(second, await read(second)),
  ]);
  assert.equal(a.last.version, b.last.version);
  const resumed = await second.call('memory_nap', {cursor: pending.page.nextCursor});
  assert.equal(resumed.isError, true);
  assert.match(resumed.content[0].text, /sources changed/i);
});
