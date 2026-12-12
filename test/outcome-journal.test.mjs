import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { OutcomeJournal } from '../desktop/outcome-journal.mjs';
import { OutcomeMarks } from '../desktop/outcome-marks.mjs';
import { crashCheckpoint, journalCrashFixture } from './support/journal-crash-fixture.mjs';

const mark = id => ({ id, at: '2026-11-08T00:00:00Z', kind: 'file', claim: 'File exists', subject: `file ${id}.txt`, checkedBy: 'exomina', status: 'verified', observed: { exists: true, bytes: 10 } });
async function fixture(t, options = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'exomina-receipts-'));
  const journal = await new OutcomeJournal({ dir, ...options }).init();
  t.after(async () => { journal.close(); await rm(dir, { recursive: true, force: true }); });
  return { dir, journal };
}
function service(journal, options = {}) {
  const chat = { id: 'a', messages: [] }, store = { state: { conversations: [chat] }, save: async () => {} };
  return { chat, store, outcomes: new OutcomeMarks({ store, archive: journal, evaluate: () => ({ decision: 'allow' }), updater: async () => ({ installed: { id: 'abcdefgh-1234', version: 'test' } }), ...options }) };
}
const check = outcomes => outcomes.call({ action: 'check', kind: 'update_installed', buildId: 'abcdefgh' }, 'a');

function observeByteReads(t, { db }) {
  const reads = [];
  const prepare = db.prepare.bind(db);
  t.mock.method(db, 'prepare', sql => {
    const statement = prepare(sql);
    if (/\bSUM\(bytes\)/i.test(sql)) {
      const get = statement.get.bind(statement);
      t.mock.method(statement, 'get', (...args) => {
        reads.push(sql);
        return get(...args);
      });
    }
    return statement;
  });
  return reads;
}

test('receipt migration reads the byte budget once and counts only committed rows', async t => {
  const { journal } = await fixture(t);
  const existing = mark('existing');
  const first = { ...mark('first'), claim: 'Saved café' };
  const second = { ...mark('second'), claim: 'Saved 📁' };
  const newest = mark('newest');
  const capacity = [existing, first, second, newest].reduce((total, receipt) =>
    total + Buffer.byteLength(JSON.stringify(receipt), 'utf8'), 0);
  journal.append('other', null, existing);
  journal.db.exec('DROP INDEX IF EXISTS receipts_bytes');
  const index = journal.db.prepare("SELECT name FROM sqlite_schema WHERE name='receipts_bytes'");
  const legacyMarks = [first, first, second];
  const reads = observeByteReads(t, journal);

  journal.maxBytes = capacity - 1;
  assert.throws(() => journal.append('a', null, newest, { legacyMarks }), /storage limit/);
  assert.equal(journal.head('a', null), undefined);
  assert.deepEqual(journal.get('other', null, existing.id), existing);
  assert.equal(index.get(), undefined, 'a rejected migration also rolls back index creation');
  assert.equal(reads.length, 1, 'a rejected migration should read the byte budget once');

  journal.maxBytes = capacity;
  reads.length = 0;
  const receipt = journal.append('a', null, newest, { legacyMarks });
  assert.equal(receipt.sequence, 3);
  assert.equal(reads.length, 1, 'a successful migration should read the byte budget once');
  assert.deepEqual(journal.view('a', null).marks, [newest, second, first]);
  assert.equal(journal.verify('a', null).status, 'consistent');

  reads.length = 0;
  assert.deepEqual(journal.append('a', null, newest), receipt);
  assert.equal(reads.length, 0, 'a duplicate receipt does not require a quota read');
});

test('existing archives use an indexed byte budget and observe capacity freed by either handle',
  async t => {
    const entry = { ...mark('existing'), claim: 'Saved café' };
    const maxBytes = 4 * Buffer.byteLength(JSON.stringify(entry), 'utf8');
    const { journal: original, dir } = await fixture(t, { maxBytes });
    const one = { organizationId: 'org', clientId: 'one' };
    const two = { organizationId: 'org', clientId: 'two' };
    original.append('a', null, entry);
    original.append('a', one, entry);
    original.append('a', two, entry);
    const history = original.view('a', one, { exportRows: true });
    // Simulate opening the same archive layout from before the quota index.
    original.db.exec('DROP INDEX IF EXISTS receipts_bytes');
    original.close();

    const reader = await new OutcomeJournal({ dir, maxBytes }).init();
    let writer;
    try {
      assert.deepEqual(reader.view('a', one, { exportRows: true }), history);
      const index = reader.db.prepare("SELECT name FROM sqlite_schema WHERE name='receipts_bytes'");
      assert.equal(index.get(), undefined, 'opening an archive does not build the index');
      writer = await new OutcomeJournal({ dir, maxBytes }).init();
      const reads = observeByteReads(t, reader);
      reader.append('other', null, entry);
      assert.equal(reads.length, 1);
      const plan = reader.db.prepare('EXPLAIN QUERY PLAN ' + reads[0]).all();
      assert.match(plan.map(row => row.detail).join('\n'), /USING COVERING INDEX/i);

      assert.throws(() => writer.append('extra', null, entry), /storage limit/);
      assert.equal(writer.prune('a', one, 1).removed, 1);
      assert.equal(reader.append('a', one, entry).sequence, 2);
      assert.equal(reader.verify('a', one).status, 'consistent');
      assert.equal(reader.deleteChat('a', two).removed, 1);
      assert.equal(writer.get('a', two, entry.id), null);
      assert.deepEqual(writer.get('a', null, entry.id), entry);
      writer.append('extra', null, entry);
      assert.equal(writer.deleteConversation('a').removed, 2);
      reader.append('another', null, entry);
      reader.append('last', null, entry);
      assert.throws(() => reader.append('overflow', null, entry), /storage limit/);
    } finally {
      writer?.close();
      reader.close();
    }
  },
);

test('durable archive retains receipts beyond recent projection and exports bounded chain pages', async t => {
  const { journal } = await fixture(t), { outcomes, chat } = service(journal);
  const ids = [];
  for (let i = 0; i < 105; i++) ids.push((await check(outcomes)).mark.id);
  assert.equal(chat.outcomeMarks.length, 100); assert.equal(outcomes.resolve('a', ids[0]).id, ids[0]);
  const page = await outcomes.call({ action: 'view', offset: 100, limit: 3, export: true }, 'a');
  assert.equal(page.total, 105); assert.equal(page.marks.length, 3); assert.equal(page.nextOffset, 103); assert.equal(page.archive.integrity.status, 'consistent');
  assert.equal(page.archive.format, 'exomina-outcome-chain-v1'); assert.equal(page.archive.rows[0].mark.id, ids[4]);
  assert.throws(() => journal.append('a', null, { ...page.marks[0], claim: 'Changed' }), /cannot be changed/);
  assert.equal(journal.append('a', null, page.marks[0]).sequence, 5);
});

test('exact client buckets partition receipts including identical conversation and mark IDs', async t => {
  const { journal } = await fixture(t), one = { organizationId: 'org', clientId: 'one' }, two = { organizationId: 'org', clientId: 'two' };
  journal.append('a', one, mark('same')); journal.append('a', two, { ...mark('same'), subject: 'file other-client.txt' });
  assert.equal(journal.get('a', one, 'same').subject, 'file same.txt'); assert.equal(journal.get('a', two, 'same').subject, 'file other-client.txt');
  assert.equal(journal.get('a', null, 'same'), null); assert.equal(journal.view('b', one).marks.length, 0);
  assert.throws(() => journal.append('a', { clientId: 'one' }, mark('invalid')), /exact host organization/);
});

function afterChainScan(t, journal, callback) {
  const prepare = journal.db.prepare.bind(journal.db);
  let afterScan = callback;
  t.mock.method(journal.db, 'prepare', sql => {
    const statement = prepare(sql);
    const iterate = statement.iterate.bind(statement);
    t.mock.method(statement, 'iterate', function* (...args) {
      yield* iterate(...args);
      const notify = afterScan;
      afterScan = null;
      notify?.();
    });
    return statement;
  });
}

test('archive snapshot keeps a checked page ahead of a concurrent append', async t => {
  const { dir, journal } = await fixture(t);
  const writer = await new OutcomeJournal({ dir }).init();
  try {
    const { outcomes } = service(journal);
    const original = mark('original');
    const appended = mark('appended');
    const first = writer.append('a', null, original);
    let next;
    afterChainScan(t, journal, () => { next = writer.append('a', null, appended); });
    const args = { action: 'view', limit: 1, export: true };

    const view = await outcomes.call(args, 'a');
    assert.equal(next.sequence, 2, 'the writer committed before the first page returned');
    assert.deepEqual(view.marks, [original]);
    assert.equal(view.total, 1);
    assert.equal(view.nextOffset, null);
    assert.equal(view.archive.integrity.checked, 1);
    assert.equal(view.archive.integrity.headHash, first.hash);
    assert.deepEqual(view.archive.rows.map(row => [row.sequence, row.hash, row.mark]),
      [[first.sequence, first.hash, original]]);

    const refreshed = await outcomes.call(args, 'a');
    assert.deepEqual(refreshed.marks, [appended]);
    assert.equal(refreshed.total, 2);
    assert.equal(refreshed.nextOffset, 1);
    assert.equal(refreshed.archive.integrity.headHash, next.hash);
    assert.deepEqual((await outcomes.call({ ...args, offset: 1 }, 'a')).marks, [original]);
  } finally {
    writer.close();
  }
});

test('archive snapshot does not present a concurrently changed payload as checked', async t => {
  const { dir, journal } = await fixture(t);
  const writer = await new OutcomeJournal({ dir }).init();
  try {
    const { outcomes } = service(journal);
    const original = mark('original');
    writer.append('a', null, original);
    const { bucket } = writer.head('a', null);
    let updated;
    afterChainScan(t, journal, () => {
      updated = writer.db.prepare('UPDATE receipts SET payload = ? WHERE bucket = ? AND seq = 1')
        .run(JSON.stringify({ ...original, claim: 'Changed fixture' }), bucket);
    });

    const args = { action: 'view', limit: 1 };
    const view = await outcomes.call(args, 'a');
    assert.equal(updated.changes, 1);
    assert.equal(view.archive.integrity.status, 'consistent');
    assert.deepEqual(view.marks, [original]);
    await assert.rejects(outcomes.call(args, 'a'), /archive is damaged/);
    assert.equal(journal.db.isTransaction, false, 'a refused page releases its read snapshot');
    assert.equal(journal.verify('a', null).status, 'damaged');
  } finally {
    writer.close();
  }
});

test('archive snapshot includes the head in a standalone integrity check', async t => {
  const { dir, journal } = await fixture(t);
  const writer = await new OutcomeJournal({ dir }).init();
  try {
    const first = writer.append('a', null, mark('original'));
    const head = journal.head.bind(journal);
    let next;
    t.mock.method(journal, 'head', (...args) => {
      const current = head(...args);
      next ??= writer.append('a', null, mark('appended'));
      return current;
    });

    const integrity = journal.verify('a', null);
    assert.equal(next.sequence, 2);
    assert.equal(integrity.status, 'consistent');
    assert.equal(integrity.checked, 1);
    assert.equal(integrity.headHash, first.hash);
    assert.equal(journal.verify('a', null).headHash, next.hash);
  } finally {
    writer.close();
  }
});

test('damaged payload, removed interior rows and missing suffix fail explicit consistency checks', async t => {
  const { journal } = await fixture(t);
  for (const chat of ['payload', 'interior', 'suffix']) for (let i = 1; i <= 3; i++) journal.append(chat, null, mark('row' + i));
  const payload = journal.head('payload', null).bucket; journal.db.prepare('UPDATE receipts SET payload=? WHERE bucket=? AND seq=2').run(JSON.stringify(mark('faked')), payload);
  const interior = journal.head('interior', null).bucket; journal.db.prepare('DELETE FROM receipts WHERE bucket=? AND seq=2').run(interior);
  const suffix = journal.head('suffix', null).bucket; journal.db.prepare('DELETE FROM receipts WHERE bucket=? AND seq=3').run(suffix);
  for (const chat of ['payload', 'interior', 'suffix']) { assert.equal(journal.verify(chat, null).status, 'damaged'); assert.throws(() => journal.view(chat, null), /damaged/); assert.throws(() => journal.prune(chat, null, 1), /consistent archive/); }
  assert.throws(() => journal.get('payload', null, 'row2'), /integrity/);
});

test('pruning is explicit, keeps an inspectable anchor and subsequent records continue the chain', async t => {
  const { journal } = await fixture(t);
  for (let i = 1; i <= 5; i++) journal.append('a', null, mark('m' + i));
  assert.deepEqual(journal.prune('a', null, 3).removed, 3); assert.equal(journal.get('a', null, 'm1'), null);
  assert.equal(journal.view('a', null).archive.retainedFrom, 4); assert.equal(journal.verify('a', null).status, 'consistent');
  assert.equal(journal.append('a', null, mark('m6')).sequence, 6);
  journal.prune('a', null, 6); assert.equal(journal.verify('a', null).status, 'consistent'); assert.equal(journal.append('a', null, mark('m7')).sequence, 7);
});

test('archive failure blocks returned success and concurrent saves preserve the projection', async t => {
  const { journal } = await fixture(t, { maxRecords: 2 }), { outcomes, chat } = service(journal);
  await check(outcomes); await check(outcomes); await assert.rejects(check(outcomes), /record limit/); assert.equal(chat.outcomeMarks.length, 2);
  journal.maxRecords = 50;
  const { outcomes: concurrent, chat: concurrentChat } = service(journal, { save: async () => new Promise(resolve => setTimeout(resolve, 2)) });
  const results = await Promise.all(Array.from({ length: 8 }, () => check(concurrent)));
  assert.equal(concurrentChat.outcomeMarks.length, 8); assert.equal(new Set(results.map(item => item.mark.id)).size, 8); assert.equal(journal.view('a', null).total, 10);
});

test('permission and scope changes during checks prevent stale observations from escaping', async t => {
  const { journal } = await fixture(t); let denied = false;
  const f = service(journal, { evaluate: () => ({ decision: denied ? 'deny' : 'allow' }), updater: async () => { denied = true; return { installed: { id: 'abcdefgh-1234' } }; } });
  const result = await check(f.outcomes); assert.equal(result.mark.status, 'refused'); assert.equal(result.mark.observed, undefined);
  await assert.rejects(f.outcomes.call({ action: 'view' }, 'a'), /blocked/);
  let scope = null;
  const g = service(journal, { getScope: () => scope, updater: async () => { scope = { organizationId: 'org', clientId: 'two' }; return { installed: { id: 'abcdefgh-1234' } }; } });
  await assert.rejects(check(g.outcomes), /scope changed/); assert.equal(journal.head('a', scope), undefined);
  f.outcomes.getScope = () => scope; assert.equal(f.outcomes.view('a').marks.length, 0); assert.equal(f.outcomes.resolve('a', result.mark.id), null);
});

test('owner archive pruning/deletion needs direct action, exact review and rejects changed heads', async t => {
  const { journal } = await fixture(t), f = service(journal, { approve: async () => true });
  for (let i = 0; i < 4; i++) await check(f.outcomes);
  await assert.rejects(f.outcomes.archiveControl({ action: 'delete' }, 'a'), /direct owner/);
  f.outcomes.approve = async () => { journal.append('a', null, mark('changed-during-review')); return true; };
  await assert.rejects(f.outcomes.archiveControl({ action: 'prune', throughSequence: 2 }, 'a', { userInitiated: true }), /changed during review/);
  f.outcomes.approve = async request => { assert.equal(request.requireConfirmation, true); return true; };
  assert.equal((await f.outcomes.archiveControl({ action: 'prune', throughSequence: 2 }, 'a', { userInitiated: true })).removed, 2); assert.equal(f.chat.outcomeMarks.length, 2);
  const deleted = await f.outcomes.archiveControl({ action: 'delete' }, 'a', { userInitiated: true }); assert.equal(deleted.removed, 3); assert.equal(f.chat.outcomeMarks.length, 0); assert.equal((await f.outcomes.call({ action: 'view' }, 'a')).marks.length, 0);
});

test('a committed WAL receipt survives abrupt writer death before normal close', async t => {
  const { dir, launch } = await journalCrashFixture(t, 'exomina-receipts-crash-');
  const script = path.join(dir, 'writer.mjs');
  const module = new URL('../desktop/outcome-journal.mjs', import.meta.url).href;
  await writeFile(script, [
    `import { OutcomeJournal } from ${JSON.stringify(module)};`,
    `const db = await new OutcomeJournal({ dir: ${JSON.stringify(dir)} }).init();`,
    `db.append('crash', null, ${JSON.stringify(mark('durable'))});`,
    "process.once('disconnect', () => process.exit(1));",
    'setTimeout(() => process.exit(1), 30000);',
    "process.send({ phase: 'committed' });",
  ].join('\n'), 'utf8');
  const writer = launch(script, []);
  await crashCheckpoint(writer, 'phase', 'committed');
  assert.equal(writer.child.kill('SIGKILL'), true);
  const { code, signal, error } = await writer.closed;
  assert.ifError(error);
  assert.ok(signal || code !== 0, 'writer must be terminated before a normal close');
  const reopened = await new OutcomeJournal({ dir }).init();
  try {
    assert.equal(reopened.get('crash', null, 'durable').status, 'verified');
    assert.equal(reopened.verify('crash', null).status, 'consistent');
  } finally {
    reopened.close();
  }
});
