import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { sqlitePath } from '../desktop/sqlite-path.mjs';
import { temporaryDirectory } from './support/temporary-directory.mjs';
import { ChatMemoryTree } from '../desktop/chat-memory-tree.mjs';
import { RequestGuard, RequestLimitError } from '../desktop/request-guard.mjs';
import { backfillHourlyCap } from '../desktop/chat-memory-backfill.mjs';
import { ProviderManager } from '../desktop/providers.mjs';

test('catch-up has independent durable rolling limits, including no hourly limit', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'catchup-limits-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let now = Date.now(), hour = 2;
  const options = { file: path.join(directory, 'guard.json'), now: () => now, getLimits: () => ({ background: { hour: 1, day: 1 } }), getCatchUpLimit: () => hour };
  const guard = await new RequestGuard(options).init();
  await guard.checkAndPersist({ provider: 'codex', kind: 'background' });
  assert.throws(() => guard.check({ provider: 'codex', kind: 'background' }), RequestLimitError);
  for (let i = 0; i < 2; i++) await guard.checkAndPersist({ provider: 'codex', kind: 'catchup' });
  assert.equal(guard.view().used.codex.background.hour, 1);
  assert.equal(guard.view().used.codex.catchup.hour, 2);
  const retry = guard.availability({ provider: 'codex', kind: 'catchup' }).retryAt;
  assert.equal(retry, now + 3600000); await guard.close();
  const restarted = await new RequestGuard(options).init();
  assert.throws(() => restarted.check({ provider: 'codex', kind: 'catchup' }), /Memory & privacy/);
  hour = null; for (let i = 0; i < 151; i++) restarted.check({ provider: 'codex', kind: 'catchup' });
  assert.equal(restarted.availability({ provider: 'codex', kind: 'background' }).blocked, true);
  hour = 2; assert.equal(restarted.availability({ provider: 'codex', kind: 'catchup' }).blocked, true);
  now += 3600001; assert.equal(restarted.availability({ provider: 'codex', kind: 'catchup' }).blocked, false);
  await restarted.close();
  assert.equal(backfillHourlyCap({}), 300); assert.equal(backfillHourlyCap({ chatMemoryBackfillHourlyCap: null }), null);
  for (const value of [0, -1, 1.5, '300', 20001]) assert.equal(backfillHourlyCap({ chatMemoryBackfillHourlyCap: value }), 300);
});

test('only the explicit catch-up provider run uses the catch-up counter', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'catchup-routing-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const seen = [];
  const manager = new ProviderManager({ dataDir: directory, workspace: directory, beforeRequest: request => { seen.push(request.kind); throw new RequestLimitError('Stopped before account access.', request); } });
  t.after(() => manager.close());
  for (const options of [{}, { ephemeral: true }, { ephemeral: true, memoryCatchUp: true }]) await assert.rejects(manager.run({ provider: 'codex', conversationId: 'synthetic', prompt: 'Synthetic', ...options }), /Stopped before account access/);
  assert.deepEqual(seen, ['reply', 'background', 'catchup']);
});

test('progress counts committed summaries, pages contents, scopes chats and survives restart', async t => {
  const parent = os.tmpdir();
  await mkdir(parent, { recursive: true }); const directory = await mkdtemp(path.join(parent, 'memory-progress-'));
  let tree = await new ChatMemoryTree(directory).init();
  t.after(async () => { await tree.close(); await rm(directory, { recursive: true, force: true }); });
  for (const chatId of ['visible', 'excluded']) for (let id = 0; id < 3; id++) await tree.append(chatId, { key: `source-${id}`, role: 'user', kind: 'message', text: 'Important original user decision. '.repeat(50) });
  let view = await tree.progress(['visible']); assert.equal(view.totals.pending, 3); assert.equal(view.totals.saved, 0);
  const [first] = await tree.readyJobs(1, { chatId: 'visible' });
  await assert.rejects(tree.commitSummary(first, 'x'.repeat(600)), /512/);
  assert.equal((await tree.progress(['visible'])).totals.savedCatchUp, 0);
  assert.equal((await tree.commitSummary(first, 'Saved user decision.', { origin: 'catchup', provider: 'codex', model: 'synthetic-model' })).committed, true);
  assert.equal((await tree.commitSummary(first, 'Duplicate.', { origin: 'catchup' })).committed, false);
  const [second] = await tree.readyJobs(1, { chatId: 'visible' }); await tree.commitSummary(second, 'Earlier summary.');
  view = await tree.progress(['visible'], { limit: 1 });
  assert.equal(view.totals.saved, 2); assert.equal(view.totals.savedCatchUp, 1); assert.equal(view.entries.length, 1); assert.equal(view.nextOffset, 1);
  assert.equal(view.entries[0].model, 'synthetic-model'); assert.match(view.entries[0].text, /Saved user decision/); assert.ok(Date.parse(view.entries[0].savedAt));
  assert.ok(view.totals.pending >= 1, 'Parents created by commits remain pending.');
  const page2 = await tree.progress(['visible'], { offset: view.nextOffset, limit: 1 }); assert.equal(page2.entries[0].origin, null); assert.equal(page2.nextOffset, null);
  const pending = await tree.progress(['visible'], { state: 'pending' }); assert.ok(pending.entries.every(row => row.chatId === 'visible'));
  await assert.rejects(tree.progress(['visible'], { chatId: 'excluded' }), /unavailable/);
  for (const options of [{ state: 'invalid' }, { limit: 51 }, { offset: -1 }]) await assert.rejects(tree.progress(['visible'], options));
  await tree.close(); tree = await new ChatMemoryTree(directory).init();
  view = await tree.progress(['visible'], { state: 'catchup' }); assert.equal(view.total, 1); assert.equal(view.totals.savedCatchUp, 1); assert.equal(view.entries[0].origin, 'catchup');
  await tree.removeChat('visible'); assert.equal((await tree.progress(['visible'])).totals.savedCatchUp, 0);
});

test('progress preserves exact pages with tied, absent, and out-of-scope receipts', async t => {
  let tree;
  const directory = await temporaryDirectory(t, 'summary-progress-', {
    dispose: () => tree?.close(),
  });
  tree = await new ChatMemoryTree(directory).init();
  const db = new DatabaseSync(sqlitePath(path.join(directory, 'chat-memory', 'tree.sqlite')));
  const timestamp = '2026-01-02T00:00:00.000Z';
  const earlier = '2026-01-01T00:00:00.000Z';
  const latest = '2026-01-03T00:00:00.000Z';
  const visible = ['scope-b', 'legacy', 'scope-a'];
  const expected = [];
  const addChat = db.prepare('INSERT INTO tree_chats(chat_id) VALUES (?)');
  const addSummary = db.prepare(`
    INSERT INTO tree_nodes(chat_id,id,count,text,source_hash,built_as)
      VALUES (?,?,?,?, 'fixture', 'summary')
  `);
  const addReceipt = db.prepare('INSERT INTO tree_summary_commits VALUES (?,?,?,?,?,?,?)');
  const insert = (chatId, id, count, savedAt, origin = 'catchup') => {
    const text = 'Synthetic summary 🌒 ' + id + '+' + count;
    addSummary.run(chatId, id, count, text);
    if (savedAt !== null) {
      addReceipt.run(chatId, id, count, origin, 'fixture', 'fixture-model', savedAt);
    }
    if (visible.includes(chatId)) {
      expected.push({chatId, id, count, text, savedAt, origin: savedAt === null ? null : origin});
    }
  };
  const compare = (a, b) => {
    const date = (b.savedAt ?? '').localeCompare(a.savedAt ?? '');
    return date || a.chatId.localeCompare(b.chatId) || b.id - a.id || b.count - a.count;
  };
  const scan = async ({state = 'saved', chatId = null, limit = 20} = {}) => {
    const rows = expected.filter(row => (!chatId || row.chatId === chatId) &&
      (state !== 'catchup' || row.origin === 'catchup')).sort(compare);
    let offset = 0;
    while (offset < rows.length) {
      const page = await tree.progress(visible, {state, chatId, offset, limit});
      const entries = page.entries.map(({chatId, id, count, text, savedAt, origin}) =>
        ({chatId, id, count, text, savedAt, origin}));
      assert.equal(page.total, rows.length);
      assert.deepEqual(entries, rows.slice(offset, offset + limit));
      assert.equal(page.nextOffset, offset + limit < rows.length ? offset + limit : null);
      assert.equal(page.totals.saved, expected.length);
      assert.equal(page.totals.savedCatchUp,
        expected.filter(row => row.origin === 'catchup').length);
      offset += limit;
    }
    const end = await tree.progress(visible, {state, chatId, offset, limit});
    assert.deepEqual(end.entries, []);
    assert.equal(end.nextOffset, null);
  };

  try {
    db.exec('PRAGMA foreign_keys=ON; BEGIN');
    for (const chat of [...visible, 'excluded']) {
      addChat.run(chat);
    }
    for (let id = 29; id >= 0; id--) {
      insert('scope-a', id, 1, timestamp, id % 3 ? 'catchup' : 'on-demand');
    }
    insert('scope-a', 0, 2, timestamp);
    insert('scope-a', 30, 1, '');
    insert('scope-b', 0, 1, timestamp);
    insert('scope-b', 1, 1, earlier, 'on-demand');
    insert('scope-b', 2, 1, null);
    insert('legacy', 0, 1, null);
    insert('excluded', 0, 1, latest);
    db.exec('COMMIT');

    await scan();
    await scan({state: 'catchup'});
    await scan({chatId: 'legacy', limit: 1});

    db.exec('BEGIN');
    // A cutoff inside this timestamp must never admit a partial tie.
    for (let id = 30; id <= 560; id++) {
      insert('scope-b', id, 1, latest);
    }
    db.exec('COMMIT');
    await scan({limit: 50});
    await scan({state: 'catchup', limit: 50});
    const none = await tree.progress([], {limit: 20});
    assert.deepEqual(none.entries, []);
    assert.equal(none.totals.saved, 0);
  } finally {
    db.close();
  }
});
