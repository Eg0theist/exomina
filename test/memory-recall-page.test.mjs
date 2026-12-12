import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {MemoryStore} from '../desktop/memory.mjs';
async function store(t){const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-recall-'));const s=new MemoryStore(dir);t.after(async()=>{s.close();await rm(dir,{recursive:true,force:true})});await s.init();return s;}
test('memory_recall follows nextOffset without gaps or repeats', async t => {
  const s = await store(t);
  for (let n = 1; n <= 120; n++) {
    await s.note('Launch note ' + n + ': ' + 'x'.repeat(200));
  }
  await s.note('Unrelated');
  const { page: first } = await boundedRecall(s, { query: 'launch' });
  assert.ok(first.results.length > 0 && first.results.length <= 20);
  assert.equal(first.total, 120);
  assert.equal(first.offset, 0);
  assert.equal(first.nextOffset, first.results.length);

  const seen = new Set();
  let page = first;
  while (true) {
    for (const row of page.results) {
      assert.ok(!seen.has(row.id));
      seen.add(row.id);
    }
    if (page.nextOffset === null) {
      break;
    }
    assert.ok(page.results.length > 0);
    ({ page } = await boundedRecall(s, { query: 'launch', offset: page.nextOffset, limit: 50 }));
  }
  assert.equal(seen.size, 120);

  const feature = await s.recallPage({ query: 'launch' });
  assert.equal(feature.results.length, 20);
  assert.equal(feature.nextOffset, 20);
  assert.equal((await s.recall('launch')).length, 120);
});

test('memory_recall bounds pages and keeps the existing source-chat preview', async t => {
  const s = await store(t);
  for (let n = 1; n <= 60; n++) {
    await s.note('Budget note ' + n + ' ' + 'y'.repeat(250));
  }
  const original = await s.note('Budget shared note');
  for (let n = 0; n < 40; n++) {
    await s.note('Budget shared note', { conversationId: 'chat-' + n });
  }
  const { page } = await boundedRecall(s, { query: 'budget', limit: 50 });
  assert.ok(page.results.length < 50);
  assert.equal(page.nextOffset, page.results.length);
  const { page: shared } = await boundedRecall(s, { query: 'budget shared note' });
  const entry = shared.results.find(row => row.id === original.id);
  assert.equal(entry.sourceChatIds.length, 8);
  assert.equal(entry.sourceChatCount, 40);
});

test('memory_recall rejects invalid paging arguments', async t => {
  const s = await store(t);
  await s.note('Anything');
  for (const args of [{ offset: -1 }, { limit: 0 }, { limit: 51 }, { offset: 1.5 }]) {
    await assert.rejects(() => s.call('memory_recall', { query: 'a', ...args }), /valid/);
  }
  const { properties } = s.definitions.find(d => d.name === 'memory_recall').inputSchema;
  assert.ok(properties.offset);
  assert.ok(properties.cursor);
});

async function boundedRecall(store, input) {
  const response = await store.call('memory_recall', input);
  assert.equal(response.isError, false);
  const text = response.content[0].text;
  const bytes = Buffer.byteLength(text);
  assert.ok(bytes <= 8192, 'recall response uses ' + bytes + ' UTF-8 bytes');
  return { page: JSON.parse(text), bytes };
}

async function completeResult(s, args, first) {
  let { page, bytes: maxBytes } = first;
  const parts = [];
  while (true) {
    assert.ok(page.fragment && typeof page.fragment.json === 'string');
    assert.doesNotMatch(page.fragment.json, /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u);
    assert.deepEqual(page.results, []);
    parts.push(page.fragment.json);
    if (page.fragment.final) {
      assert.equal(page.nextCursor, null);
      break;
    }
    assert.equal(page.nextOffset, null);
    assert.equal(typeof page.nextCursor, 'string');
    assert.ok(parts.length < 30, 'each cursor must advance');
    const next = await boundedRecall(s, { ...args, cursor: page.nextCursor });
    page = next.page;
    maxBytes = Math.max(maxBytes, next.bytes);
  }
  return { result: JSON.parse(parts.join('')), nextOffset: page.nextOffset, maxBytes, parts };
}

test('memory_recall bounds full UTF-8 pages and preserves ranked order', async t => {
  const s = await store(t);
  const multibyte = '\u{1f600}\u6f22'.repeat(35) + '\u0001'.repeat(12);
  for (let i = 0; i < 62; i++) {
    await s.note('Quartz sample ' + i + ' ' + multibyte);
  }
  const args = { query: 'quartz', limit: 50 };
  const expected = await s.recall(args.query);
  const recovered = [];
  let offset = 0;
  let maxBytes = 0;
  let pages = 0;
  while (offset !== null) {
    const { page, bytes } = await boundedRecall(s, { ...args, offset });
    assert.equal(page.query, args.query);
    assert.equal(page.offset, offset);
    assert.equal(page.total, expected.length);
    assert.ok(page.results.length > 0);
    if (page.nextOffset !== null) {
      assert.equal(page.nextOffset, offset + page.results.length);
    }
    recovered.push(...page.results);
    offset = page.nextOffset;
    maxBytes = Math.max(maxBytes, bytes);
    pages++;
    assert.ok(pages <= expected.length);
  }
  assert.deepEqual(recovered, expected);
  assert.equal(recovered.length, 62);
  t.diagnostic(pages + ' pages, largest ' + maxBytes + ' UTF-8 bytes');
});

test('memory_recall fragments an oversized correction and resumes after reopen', async t => {
  const s = await store(t);
  const earlier = await s.note('Ochre prior sample');
  const anchor = await s.note('Ochre anchor');
  const targets = [];
  for (let i = 0; i < 28; i++) {
    const target = await s.note('Synthetic target ' + i + ': ' + '\u6728'.repeat(78));
    await s.recordEvidence({ id: anchor.id, otherId: target.id, action: 'superseded' });
    targets.push(target);
  }
  const later = await s.note('Ochre later sample');
  const args = { query: 'ochre' };
  const feature = await s.recallPage({ ...args, offset: 1, limit: 1 });
  assert.equal(feature.results[0].id, anchor.id);
  assert.equal(feature.results[0].evidence.supersession.links.length, 28);
  assert.ok(Buffer.byteLength(JSON.stringify(feature)) > 8192);
  assert.equal(feature.nextOffset, 2);

  const { page } = await boundedRecall(s, args);
  assert.deepEqual(page.results.map(row => row.id), [later.id]);
  assert.equal(page.nextOffset, 1);
  const first = await boundedRecall(s, { ...args, offset: page.nextOffset });
  assert.equal(first.page.offset, 1);
  assert.equal(first.page.fragment.final, false);
  const cursor = first.page.nextCursor;
  s.close();
  await s.init();

  const recovered = await completeResult(s, args, first);
  assert.deepEqual(recovered.result, feature.results[0]);
  assert.equal(recovered.nextOffset, 2);
  const last = await boundedRecall(s, { ...args, offset: recovered.nextOffset });
  assert.deepEqual(last.page.results.map(row => row.id), [earlier.id]);
  assert.equal(last.page.nextOffset, null);

  await assert.rejects(s.call('memory_recall', { ...args, offset: 2, cursor }), /cursor/i);
  const otherQuery = s.call('memory_recall', { query: 'ochre ', cursor });
  await assert.rejects(otherQuery, /restart/i);
  const otherChat = s.call('memory_recall', { ...args, cursor }, undefined, 'other-chat');
  await assert.rejects(otherChat, /restart/i);
  await assert.rejects(s.call('memory_recall', { ...args, cursor: 'invalid' }), /cursor/i);
  const wideArgs = { query: args.query + ' '.repeat(4089) };
  const wide = await boundedRecall(s, { ...wideArgs, offset: 1 });
  assert.equal(wide.page.query, wideArgs.query);
  assert.deepEqual((await completeResult(s, wideArgs, wide)).result, recovered.result);

  await s.recordEvidence({ id: anchor.id, otherId: targets[0].id, action: 'clearCorrection' });
  await assert.rejects(s.call('memory_recall', { ...args, cursor }), /restart/i);
  t.diagnostic(recovered.parts.length + ' fragments, largest ' + recovered.maxBytes + ' bytes');
});

test('memory_recall preserves fact validity while continuing a row', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-02T03:00:00Z') });
  const s = await store(t);
  const note = await s.note('Puce compass has a recorded setting.');
  const entity = await s.knowledgeOperation({
    action: 'define',
    type: 'product',
    name: 'Puce compass',
    aliases: Array.from({ length: 20 }, (_, i) => i + ': ' + '\u{1f600}\\\u0001'.repeat(24))
  });
  for (const predicate of ['shape', 'finish', 'weight']) {
    await s.knowledgeOperation({
      action: 'link', noteId: note.id, entityId: entity.id, predicate,
      validFrom: '2026-01-02T04:00:00Z'
    });
  }
  const args = { query: 'puce compass' };
  const expected = (await s.recallPage(args)).results[0];
  assert.equal(expected.knowledge.length, 3);
  assert.ok(expected.knowledge.every(fact => !fact.applicable));
  const first = await boundedRecall(s, args);
  assert.equal(first.page.fragment.final, false);
  const { page } = await boundedRecall(s, { ...args, asOf: '2026-01-02T03:00:00Z' });
  assert.equal(page.total, 0);
  t.mock.timers.setTime(Date.parse('2026-01-02T05:00:00Z'));
  const result = await completeResult(s, args, first);
  assert.deepEqual(result.result, expected);
  assert.equal(result.nextOffset, null);
  assert.ok((await s.recallPage(args)).results[0].knowledge.every(fact => fact.applicable));
  t.diagnostic(result.parts.length + ' fragments, largest ' + result.maxBytes + ' bytes');
});

test('recall pages review only the selected dependencies', async t => {
  const s = await store(t);
  const query = 'spruce';
  const asOf = '2026-03-01T04:05:06Z';
  for (let i = 0; i < 48; i++) {
    await s.note(`Spruce specimen ${i}.`, {id: 'specimen-' + i});
  }
  await s.note('Pressure gauge initial reading.', {id: 'premise'});
  await s.knowledgeOperation({
    action: 'depends', sourceId: 'premise', dependentId: 'specimen-40',
  });
  await s.applySyncedNote({
    id: 'premise', text: 'Pressure gauge updated reading.', createdAt: asOf,
  });
  const expected = (await s.recall(query, {asOf})).slice(7, 9);
  assert.equal(expected[0].id, 'specimen-40');
  assert.deepEqual(expected[0].dependencyReview.edges[0].reasons, ['source-changed']);
  const review = t.mock.method(s.knowledge, 'reviewSummary');
  const args = {query, offset: 7, limit: 2, asOf};

  const {page} = await boundedRecall(s, args);
  assert.deepEqual(page.results, expected);
  assert.equal(page.total, 48);
  assert.equal(page.nextOffset, 9);
  assert.deepEqual(review.mock.calls.map(call => call.arguments[0]), [
    'specimen-40', 'specimen-39',
  ]);

  review.mock.resetCalls();
  assert.deepEqual(await s.recallPage(args), page);
  assert.deepEqual(review.mock.calls.map(call => call.arguments[0]), [
    'specimen-40', 'specimen-39',
  ]);
});

test('recall skips fact lookup for lexical matches without annotations', async t => {
  const s = await store(t);
  for (let i = 0; i < 32; i++) {
    await s.note(`Sandstone sample ${i}.`, {id: 'sample-' + i});
  }
  const entity = await s.knowledgeOperation({
    action: 'define', type: 'product', name: 'Spring gauge',
  });
  await s.knowledgeOperation({
    action: 'link', noteId: 'sample-30', entityId: entity.id,
    predicate: 'finish', validFrom: '2026-01-02T00:00:00Z',
  });
  const links = t.mock.method(s.knowledge, 'links');
  const {page} = await boundedRecall(s, {
    query: 'sandstone', asOf: '2026-02-01T00:00:00Z', limit: 3,
  });
  assert.equal(page.total, 32);
  assert.deepEqual(page.results.map(row => row.id), ['sample-31', 'sample-30', 'sample-29']);
  assert.equal(page.results[0].knowledge, undefined);
  assert.equal(page.results[1].knowledge[0].applicable, true);
  assert.equal(page.results[1].knowledge[0].entity.id, entity.id);
  assert.equal(page.results[2].knowledge, undefined);
  assert.deepEqual(links.mock.calls.map(call => call.arguments[0]), ['sample-30']);
});

test('memory_recall limits the query echo without changing the search', async t => {
  const s = await store(t);
  const note = await s.note('Quartz sample');
  const query = 'quartz ' + '\u0001'.repeat(3000);
  const { page, bytes } = await boundedRecall(s, { query, limit: 1 });
  assert.equal(page.queryOmitted, true);
  assert.equal('query' in page, false);
  assert.deepEqual(page.results.map(row => row.id), [note.id]);
  const ordinary = await boundedRecall(s, { query: 'quartz  ' });
  assert.equal(ordinary.page.query, 'quartz  ');
  assert.equal('queryOmitted' in ordinary.page, false);
  t.diagnostic('long query page: ' + bytes + ' UTF-8 bytes');
});
