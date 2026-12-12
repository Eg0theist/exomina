import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {ArchiveStore} from '../desktop/archive.mjs';
import {sqlitePath} from '../desktop/sqlite-path.mjs';
import {observeArchiveReads} from './support/archive-context-fixture.mjs';

const replyLimit = 8192;
const wireBytes = result => Buffer.byteLength(JSON.stringify(result), 'utf8');
const legacyReply = value => ({content: [{type: 'text', text: JSON.stringify(value)}]});
const escapedText = 'fixtureterm 雪🐈\0"\\\n';

async function fixture(t, encoding = 'UTF-8') {
  const directory = await mkdtemp(path.join(tmpdir(), 'exomina-archive-tool-pages-'));
  const archive = new ArchiveStore(directory);
  t.after(async () => {
    archive.close();
    await rm(directory, {recursive: true, force: true});
  });
  if (encoding !== 'UTF-8') {
    const db = new DatabaseSync(sqlitePath(archive.file));
    try {
      db.exec(`PRAGMA encoding='${encoding}';
        CREATE TABLE fixture_encoding (marker INTEGER);`);
      assert.equal(db.prepare('PRAGMA encoding').get().encoding, encoding);
    } finally {
      db.close();
    }
  }
  await archive.init();
  assert.equal(archive.db.prepare('PRAGMA encoding').get().encoding, encoding);
  return archive;
}

const document = (text, index, overrides) => ({
  provider: 'unknown', kind: 'conversation', sourceId: String(index),
  title: 'Synthetic archive record ' + index, sourceFile: 'fixture.json', text,
  ...overrides,
});

async function page(archive, name, args, sizes) {
  const result = await archive.call(name, args);
  const bytes = wireBytes(result);
  assert.ok(bytes <= replyLimit, name + ' returned ' + bytes + ' bytes');
  sizes.push(bytes);
  return JSON.parse(result.content[0].text);
}

async function* pages(archive, name, args, sizes) {
  let pageCursor;
  do {
    assert.ok(sizes.length < 50, 'Transport continuation must finish');
    const value = await page(archive, name, {...args, pageCursor}, sizes);
    yield value;
    assert.notEqual(value.nextPageCursor, pageCursor, 'Cursor advances');
    pageCursor = value.nextPageCursor;
  } while (pageCursor);
}

test('fitting archive replies match the original wire representation', async t => {
  const archive = await fixture(t);
  const doc = document('Small fixtureterm text with 雪🐈.', 0);
  await archive.importDocuments([doc]);
  const id = archive.findDocumentForSync(doc);
  const request = {query: 'fixtureterm', limit: 1};
  assert.deepEqual(await archive.call('archive_search', request),
    legacyReply(archive.search(request.query, request.limit)));
  assert.deepEqual(await archive.call('archive_read', {id, offset: 2, limit: 5}),
    legacyReply(archive.read(id, 2, 5)));
});

test('default archive reads fit the wire budget using existing UTF-16 offsets', async t => {
  const archive = await fixture(t);
  const original = escapedText.repeat(1500);
  const doc = document(original, 0);
  await archive.importDocuments([doc]);
  const id = archive.findDocumentForSync(doc);
  const originalFields = archive.read(id, 0, 1);
  const sizes = [];
  let combined = '', offset = 0;
  do {
    const value = await page(archive, 'archive_read', {id, offset}, sizes);
    assert.equal(value.offset, offset);
    assert.ok(value.text.length > 0);
    assert.ok(!/[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/.test(value.text));
    combined += value.text;
    assert.equal(combined, original.slice(0, combined.length));
    assert.deepEqual(value, {...originalFields, text: value.text, offset,
      nextOffset: combined.length < original.length ? combined.length : null});
    assert.ok(sizes.length < 20, 'Text continuation must finish');
    offset = value.nextOffset;
  } while (offset !== null);
  assert.ok(sizes.length > 1);
  assert.equal(combined, original);
  t.diagnostic('read pages: ' + sizes.join(', ') + ' bytes');
});

test('archive search pages keep the complete requested ranking and total', async t => {
  const archive = await fixture(t);
  await archive.importDocuments(Array.from({length: 40}, (_, index) =>
    document(escapedText.repeat(18 + index), index)));
  const args = {query: 'fixtureterm', limit: 40};
  const expected = archive.search(args.query, args.limit);
  assert.equal(expected.total, 40);
  const sizes = [], results = [];
  let firstCursor;
  for await (const value of pages(archive, 'archive_search', args, sizes)) {
    assert.ok(value.results.length > 0);
    assert.equal(value.total, expected.total);
    results.push(...value.results);
    firstCursor ??= value.nextPageCursor;
  }
  assert.ok(sizes.length > 1);
  assert.deepEqual(results, expected.results);
  await assert.rejects(archive.call('archive_search', {
    ...args, query: 'differentterm', pageCursor: firstCursor,
  }), /archive.*(?:changed|cursor)/i);
  await archive.importDocuments([document('fixtureterm new match', 41)]);
  await assert.rejects(archive.call('archive_search', {
    ...args, pageCursor: firstCursor,
  }), /archive.*(?:changed|cursor)/i);
  t.diagnostic('search pages: ' + sizes.join(', ') + ' bytes');
});

test('an oversized search hit reconstructs in place between complete results', async t => {
  const archive = await fixture(t);
  const needle = '\0fixtureterm';
  // A literal NUL query exercises the existing newest-first fallback order.
  await archive.importDocuments([
    document(needle + ' third', 3),
    document(needle + escapedText.repeat(40), 2, {
      sourceUrl: 'https://example.invalid/' + 'x'.repeat(13000),
    }),
    document(needle + ' first', 1),
  ]);
  const args = {query: needle};
  const expected = archive.search(args.query);
  const sizes = [], results = [], parts = [];
  for await (const value of pages(archive, 'archive_search', args, sizes)) {
    assert.equal(value.total, 3);
    if (value.fragment) {
      assert.ok(value.fragment.json);
      parts.push(value.fragment.json);
      if (value.fragment.final) {
        results.push(JSON.parse(parts.join('')));
        parts.length = 0;
      }
    } else {
      assert.equal(parts.length, 0);
      results.push(...value.results);
    }
  }
  assert.equal(parts.length, 0);
  assert.ok(sizes.length >= 4);
  assert.deepEqual(results, expected.results);
  t.diagnostic('search with oversized hit: ' + sizes.join(', ') + ' bytes');
});

test('archive provenance fits through transport pages even with a one-character read', async t => {
  const archive = await fixture(t);
  const doc = document(escapedText.repeat(12), 0);
  await archive.importDocuments([doc, ...Array.from({length: 30}, (_, index) => ({
    ...doc, sourceFile: 'fixture-' + index + '-' + escapedText.repeat(15) + '.json',
  }))]);
  const id = archive.findDocumentForSync(doc);
  const args = {id, offset: 2, limit: 1};
  const expected = archive.read(id, args.offset, args.limit);
  assert.equal(expected.sources.length, 31);
  let cursor;
  const sizes = [], parts = [];
  for await (const value of pages(archive, 'archive_read', args, sizes)) {
    assert.ok(value.fragment.json);
    assert.equal(value.fragment.final, value.nextPageCursor === null);
    parts.push(value.fragment.json);
    cursor ??= value.nextPageCursor;
  }
  assert.ok(sizes.length > 1);
  assert.deepEqual(JSON.parse(parts.join('')), expected);
  await assert.rejects(archive.call('archive_read', {
    ...args, offset: 3, pageCursor: cursor,
  }), /archive.*(?:changed|cursor)/i);
  await assert.rejects(archive.call('archive_read', {...args, pageCursor: 'malformed'}),
    /archive.*cursor/i);
  await archive.importDocuments([{...doc, sourceFile: 'another-fixture.json'}]);
  await assert.rejects(archive.call('archive_read', {...args, pageCursor: cursor}),
    /archive.*(?:changed|cursor)/i);
  t.diagnostic('provenance pages: ' + sizes.join(', ') + ' bytes');
});

for (const encoding of ['UTF-8', 'UTF-16le', 'UTF-16be']) {
  test('selected archive pages avoid retransferring a large body in ' + encoding, async t => {
    const archive = await fixture(t, encoding);
    const edge = 128 * 1024 - 1;
    const prefix = ('begin\uFEFF ' + escapedText.repeat(20)).padEnd(edge, 'z');
    const original = prefix + '\u{1F43E}' + escapedText.repeat(100_000);
    const doc = document(original, 1);
    await archive.importDocuments([doc]);
    const id = archive.findDocumentForSync(doc);
    const native = archive.db;
    const measured = observeArchiveReads(native);
    archive.db = measured.db;
    try {
      const first = await archive.call('archive_read', {id});
      const coldBytes = measured.stats.bodyBytes;
      const coldReads = measured.stats.bodyReads;
      assert.ok(coldBytes > 1024 * 1024);
      assert.equal(coldReads, 1);
      assert.deepEqual(await archive.call('archive_read', {id}), first);
      let offset = JSON.parse(first.content[0].text).nextOffset;
      for (let turn = 0; turn < 4; turn++) {
        const value = await page(archive, 'archive_read', {id, offset}, []);
        assert.equal(value.offset, offset);
        assert.equal(value.totalCharacters, original.length);
        assert.equal(value.text, original.slice(offset, value.nextOffset));
        offset = value.nextOffset;
      }
      assert.equal(measured.stats.bodyBytes, coldBytes,
        'covered archive pages must not transfer the body again');
      assert.equal(measured.stats.bodyReads, coldReads,
        'covered archive pages must not fetch document fields from the large row');

      // One pair straddles the first window edge. A split offset must still
      // return the full character and advance from its first code unit.
      const justBefore = archive.read(id, edge - 1, 1);
      assert.equal(justBefore.text, 'z');
      assert.equal(justBefore.nextOffset, edge);
      const atPair = archive.read(id, edge + 1, 1);
      assert.equal(atPair.offset, edge);
      assert.equal(atPair.text, '\u{1F43E}');
      assert.equal(atPair.nextOffset, edge + 2);
      assert.equal(measured.stats.bodyBytes, 2 * coldBytes);
      assert.deepEqual(archive.read(id, edge, 1), atPair);
      assert.equal(measured.stats.bodyBytes, 2 * coldBytes);
    } finally {
      archive.db = native;
    }
  });
}

test('archive provenance fragments remain stable across a body window refill', async t => {
  const archive = await fixture(t);
  const doc = document(escapedText.repeat(100_000), 1);
  await archive.importDocuments([doc, {...doc,
    sourceUrl: 'https://example.invalid/' + 'a'.repeat(15_000),
  }]);
  const id = archive.findDocumentForSync(doc);
  const args = {id, offset: 2, limit: 500};
  const expected = archive.read(id, args.offset, args.limit);
  const fragments = [];
  for await (const value of pages(archive, 'archive_read', args, [])) {
    fragments.push(value.fragment.json);
    // Force the next fragment through a new body read.
    archive.read(id, 500_000, 1);
  }
  assert.ok(fragments.length > 1);
  assert.deepEqual(JSON.parse(fragments.join('')), expected);
});

test('oversized document fields leave the read window empty', async t => {
  const archive = await fixture(t);
  const doc = document(escapedText.repeat(100_000), 1, {
    sourceUrl: 'https://example.invalid/' + 'a'.repeat(15_000),
  });
  await archive.importDocuments([doc]);
  const id = archive.findDocumentForSync(doc);
  const native = archive.db;
  const measured = observeArchiveReads(native);
  archive.db = measured.db;
  try {
    const first = archive.read(id, 0, 40);
    assert.equal(first.sourceUrl, doc.sourceUrl);
    assert.deepEqual(archive.read(id, 0, 40), first);
    assert.equal(measured.stats.bodyReads, 2);
  } finally {
    archive.db = native;
  }
});

test('same-connection changes and rollback invalidate selected archive text', async t => {
  const archive = await fixture(t);
  const tail = escapedText.repeat(100_000);
  const doc = document('old ' + tail, 1);
  await archive.importDocuments([doc]);
  const id = archive.findDocumentForSync(doc);
  const read = () => archive.read(id, 0, 4);
  const update = archive.db.prepare('UPDATE documents SET text=? WHERE id=?');
  assert.equal(read().text, 'old ');

  archive.db.exec('BEGIN');
  try {
    update.run('txn ' + tail, id);
    assert.equal(read().text, 'txn ');
    assert.equal(read().text, 'txn ');
    assert.equal(archive.db.isTransaction, true);
  } finally {
    archive.db.exec('ROLLBACK');
  }
  assert.equal(read().text, 'old ');
  update.run('new ' + tail, id);
  assert.equal(read().text, 'new ');
  archive.close();
  await archive.init();
  assert.equal(read().text, 'new ');
  archive.removeDocument(id);
  assert.throws(read, /record was not found/);
});

for (const beforeRead of [true, false]) {
  const phase = beforeRead ? 'before the snapshot reads' : 'after the snapshot reads';
  test('selected archive text and provenance agree when another writer commits ' + phase, async t => {
    const archive = await fixture(t);
    const tail = escapedText.repeat(100_000);
    const doc = document('old ' + tail, 1, {title: 'old title'});
    await archive.importDocuments([doc]);
    const id = archive.findDocumentForSync(doc);
    const writer = new DatabaseSync(sqlitePath(archive.file));
    const native = archive.db;
    const measured = observeArchiveReads(native);
    const sources = archive.documentSources;
    const read = () => archive.read(id, 0, 4);
    let mark = null;
    const commit = () => {
      if (!mark) {
        return;
      }
      const next = mark;
      mark = null;
      writer.exec('BEGIN IMMEDIATE');
      try {
        writer.prepare('UPDATE documents SET text=?, title=? WHERE id=?')
          .run(next + ' ' + tail, next + ' title', id);
        writer.prepare('UPDATE document_sources SET title=? WHERE document_id=?')
          .run(next + ' title', id);
        writer.exec('COMMIT');
      } catch (error) {
        writer.exec('ROLLBACK');
        throw error;
      }
    };
    measured.db.exec = sql => {
      native.exec(sql);
      if (beforeRead && sql.startsWith('SAVEPOINT ')) {
        commit();
      }
    };
    archive.documentSources = (row, db) => {
      const result = sources.call(archive, row, db);
      if (!beforeRead) {
        commit();
      }
      return result;
    };
    const shape = result => [result.text, result.title, result.sources[0].title];
    archive.db = measured.db;
    try {
      // A commit racing a first access cannot publish an out-of-date window.
      mark = 'one';
      assert.deepEqual(shape(read()),
        beforeRead ? ['one ', 'one title', 'one title'] : ['old ', 'old title', 'old title']);
      assert.deepEqual(shape(read()), ['one ', 'one title', 'one title']);

      // A warmed window cannot combine old bytes with the next snapshot.
      mark = 'two';
      const duringCommit = shape(read());
      if (beforeRead || duringCommit[0] === 'two ') {
        assert.deepEqual(duringCommit, ['two ', 'two title', 'two title']);
      } else {
        assert.deepEqual(duringCommit, ['one ', 'one title', 'one title']);
      }
      assert.deepEqual(shape(read()), ['two ', 'two title', 'two title']);
      assert.equal(measured.db.isTransaction, false);
    } finally {
      archive.db = native;
      archive.documentSources = sources;
      writer.close();
    }
  });
}
