import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store } from '../desktop/store.mjs';
import { digestFile, durableReplace } from '../desktop/durable-state.mjs';
import { JOURNAL, JOURNAL_PREVIOUS, appendJournal, readJournal, startJournal } from '../desktop/state-journal.mjs';
import { beginSettingsTransaction } from '../desktop/runtime-settings-transaction.mjs';

const PRIMARY = 'state.json';
const FIRST = 'state.backup.1.json';
const SECOND = 'state.backup.2.json';
const CORRUPT = Buffer.alloc(4096);
const message = id => ({ id, role: 'user', content: 'Synthetic message ' + id + ' 🌙' });
const syntheticFailure = stage => Object.assign(Error('Injected ' + stage), { code: 'EIO' });

async function fixture(t, { compact = false } = {}) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'exomina-journal-lineage-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = name => path.join(dir, name);
  const store = new Store(dir, {
    journal: true,
    journalBytes: compact ? 0 : Infinity,
    journalAgeMs: Infinity,
    writeState: async (target, chunks, receipt) => {
      if (failReplacement) {
        failReplacement = false;
        receipt?.notPublished();
        throw syntheticFailure('before replacement');
      }
      await durableReplace(target, chunks, receipt);
    },
  });
  let failReplacement = false;
  await store.init();
  store.state.conversations.push({ id: 'test-chat', title: 'Initial title', messages: [message('first')] });
  await store.save();
  await store.queue;
  return {
    dir, file, store,
    chat: () => store.state.conversations[0],
    failReplacement() { failReplacement = true; },
    async reopen({ journal = true } = {}) {
      const fresh = new Store(dir, { journal, journalAgeMs: Infinity });
      await fresh.init();
      return fresh;
    },
    async corrupt({ missing = false } = {}) {
      if (missing) await fs.rm(file(PRIMARY));
      else await fs.writeFile(file(PRIMARY), CORRUPT);
    },
    async record(...names) {
      return Promise.all(names.map(name => fs.readFile(file(name))));
    },
  };
}

function injectRename(target, stage, { after = false } = {}) {
  const rename = fs.rename;
  let pending = true;
  fs.rename = async (from, to) => {
    if (!pending || to !== target) return rename(from, to);
    pending = false;
    if (after) await rename(from, to);
    throw syntheticFailure(stage);
  };
  syncBuiltinESMExports();
  return () => {
    fs.rename = rename;
    syncBuiltinESMExports();
  };
}

async function rejectedAndRestored(t, boundary) {
  const f = await fixture(t, { compact: true });
  const tx = await beginSettingsTransaction(f.store.state.settings, { autoTitle: false });
  f.store.state.settings.autoTitle = false;
  let release;
  if (boundary === 'primary') f.failReplacement();
  else release = injectRename(f.file(JOURNAL), 'required header');
  try {
    await assert.rejects(f.store.save(), boundary === 'primary' ? /before replacement/ : /required header/);
  } finally {
    release?.();
  }
  await tx.rollback({ persist: () => f.store.save() });
  assert.equal(f.store.state.settings.autoTitle, true);
  f.store.journalLimit = Infinity;
  const primaryHash = await digestFile(f.file(PRIMARY));
  const firstHash = await digestFile(f.file(FIRST));
  const active = await readJournal(f.file(JOURNAL));
  const retired = await readJournal(f.file(JOURNAL_PREVIOUS));
  assert.equal(active.header.base, primaryHash);
  assert.ok(retired.batches.length > 0);
  if (boundary === 'primary') {
    assert.equal(firstHash, primaryHash);
    assert.equal(retired.header.base, primaryHash);
  } else {
    assert.notEqual(firstHash, primaryHash);
    assert.equal(active.header.previous, firstHash);
    assert.equal(await digestFile(f.file(SECOND)), primaryHash);
  }
  return f;
}

async function afterRestore(f, id = 'later') {
  f.chat().messages.push(message(id));
  f.store.state.settings.model = 'retained-model';
  await f.store.save();
  await f.store.queue;
}

async function exactRecovery(f, expected, { backup = FIRST, missing = false, opens = 2, afterOpen } = {}) {
  await f.corrupt({ missing });
  const recovered = await f.reopen();
  assert.equal(recovered.recovery?.backup, backup);
  assert.deepEqual(recovered.state, expected);
  if (missing) assert.equal(recovered.recovery.preservedFile, undefined);
  else assert.deepEqual(await fs.readFile(f.file(recovered.recovery.preservedFile)), CORRUPT);
  await afterOpen?.();
  for (let count = 0; count < opens; count++) {
    const reopened = await f.reopen();
    assert.equal(reopened.recovery, undefined);
    assert.deepEqual(reopened.state, expected);
  }
  return recovered;
}

async function twoGenerations(t, change = () => {}) {
  const f = await fixture(t);
  f.chat().messages.push(message('before-fold'));
  f.chat().title = 'Checkpoint title';
  await f.store.save();
  await f.store.checkpoint();
  f.chat().messages.push(message('after-fold'));
  change(f);
  await f.store.save();
  await f.store.queue;
  return f;
}

async function legacyBridge(t) {
  const f = await fixture(t);
  const old = await fs.readFile(f.file(FIRST), 'utf8');
  const oldHash = await digestFile(f.file(FIRST));
  const reference = JSON.parse(old);
  reference.conversations[0].messages.push(message('first-log'));
  const differentlyOrdered = JSON.stringify({
    conversations: reference.conversations,
    settings: reference.settings,
  }, null, 2);
  await fs.writeFile(f.file(PRIMARY), differentlyOrdered);
  const successor = await digestFile(f.file(PRIMARY));
  await startJournal(f.dir, { base: oldHash });
  await appendJournal(f.file(JOURNAL), [
    JSON.stringify(['msg', 'test-chat', 'first-log', message('first-log')]),
    '["ids+","test-chat",1,["first-log"]]',
  ]);
  await fs.rename(f.file(JOURNAL), f.file(JOURNAL_PREVIOUS));
  await startJournal(f.dir, { base: successor, previous: oldHash });
  await appendJournal(f.file(JOURNAL), [
    JSON.stringify(['msg', 'test-chat', 'second-log', message('second-log')]),
    '["ids+","test-chat",2,["second-log"]]',
  ]);
  reference.conversations[0].messages.push(message('second-log'));
  return { f, expected: reference };
}

test('A1 same-base rollback stays restored after damage and repeated opens', async t => {
  const f = await rejectedAndRestored(t, 'primary');
  const expected = structuredClone(f.store.state);
  const evidence = await f.record(FIRST, SECOND, JOURNAL, JOURNAL_PREVIOUS);
  assert.deepEqual((await f.reopen()).state, expected);
  await exactRecovery(f, expected, {
    async afterOpen() { assert.deepEqual(await f.record(FIRST, SECOND, JOURNAL, JOURNAL_PREVIOUS), evidence); },
  });
});

test('A2 same-base rollback retains a newer directly attached frame', async t => {
  const f = await rejectedAndRestored(t, 'primary');
  await afterRestore(f);
  await exactRecovery(f, f.store.state);
});

test('A3 same-base rollback handles a missing primary and an acknowledged append', async t => {
  const f = await rejectedAndRestored(t, 'primary');
  await afterRestore(f, 'after-rollback');
  await exactRecovery(f, f.store.state, { missing: true });
});

test('A4 a torn active suffix does not authorize the retired same-base journal', async t => {
  const f = await rejectedAndRestored(t, 'primary');
  await afterRestore(f);
  await fs.appendFile(f.file(JOURNAL), Buffer.alloc(100));
  await exactRecovery(f, f.store.state);
});

test('B1 rollback after a header failure selects the exact successor backup', async t => {
  const f = await rejectedAndRestored(t, 'header');
  const evidence = await f.record(FIRST, SECOND, JOURNAL, JOURNAL_PREVIOUS);
  assert.deepEqual((await f.reopen()).state, f.store.state);
  await exactRecovery(f, f.store.state, {
    backup: SECOND,
    async afterOpen() { assert.deepEqual(await f.record(FIRST, SECOND, JOURNAL, JOURNAL_PREVIOUS), evidence); },
  });
});

test('B2 successor backup recovery keeps a later acknowledged message and setting', async t => {
  const f = await rejectedAndRestored(t, 'header');
  await afterRestore(f);
  await exactRecovery(f, f.store.state, { backup: SECOND });
});

test('B3 no-content-change compaction keeps the evidenced successor recoverable', async t => {
  const f = await rejectedAndRestored(t, 'header');
  f.store.state.settings.model = 'short-lived model';
  await f.store.save();
  f.store.state.settings.model = '';
  await f.store.save();
  await f.store.checkpoint();
  assert.equal((await readJournal(f.file(JOURNAL))).batches.length, 0);
  await exactRecovery(f, f.store.state, { backup: SECOND });
});

test('B4 a damaged first backup permits the valid direct second backup', async t => {
  const f = await rejectedAndRestored(t, 'header');
  await afterRestore(f);
  await fs.writeFile(f.file(FIRST), 'truncated');
  await exactRecovery(f, f.store.state, { backup: SECOND });
});

test('C1 ordinary two-generation recovery survives two immediate opens', async t => {
  const f = await twoGenerations(t);
  await exactRecovery(f, f.store.state);
});

test('C2 chained recovery preserves updated metadata, settings, and dependent appends', async t => {
  const f = await twoGenerations(t, fixture => {
    fixture.chat().messages[0].content = 'Edited after checkpoint';
    fixture.chat().title = 'Later title';
    fixture.store.state.settings.model = 'model after fold';
  });
  await exactRecovery(f, f.store.state);
});

test('C3 legacy formatted snapshot retains both linked logs across restart', async t => {
  const { f, expected } = await legacyBridge(t);
  await exactRecovery(f, expected);
});

test('C4 net-zero active frames do not erase prior checkpointed messages', async t => {
  const f = await fixture(t);
  f.chat().messages.push(message('kept-in-snapshot'));
  await f.store.save();
  await f.store.checkpoint();
  f.store.state.settings.model = 'transient value';
  await f.store.save();
  f.store.state.settings.model = '';
  await f.store.save();
  await f.store.checkpoint();
  await exactRecovery(f, f.store.state);
});

test('D1 a journal retired before snapshot replacement remains usable', async t => {
  const f = await fixture(t);
  await afterRestore(f);
  await fs.rename(f.file(JOURNAL), f.file(JOURNAL_PREVIOUS));
  await exactRecovery(f, f.store.state);
});

test('D2 a torn active header cannot hide acknowledged retired frames on a second open', async t => {
  const f = await fixture(t);
  await afterRestore(f);
  await fs.rename(f.file(JOURNAL), f.file(JOURNAL_PREVIOUS));
  await fs.writeFile(f.file(JOURNAL), '{"exominaJournal":');
  await exactRecovery(f, f.store.state);
});

test('D3 a torn active frame keeps the verified preceding frames across restart', async t => {
  const f = await twoGenerations(t);
  await fs.appendFile(f.file(JOURNAL), 'f'.repeat(64) + ' ["incomplete"]\n');
  await exactRecovery(f, f.store.state);
});

test('D4 an incompatible active operation preserves the valid predecessor and its evidence', async t => {
  const f = await fixture(t);
  await afterRestore(f, 'valid-predecessor');
  await f.store.checkpoint();
  await appendJournal(f.file(JOURNAL), ['["ids+","test-chat",99,["unknown"]]']);
  const evidence = await fs.readFile(f.file(JOURNAL));
  await exactRecovery(f, f.store.state);
  const names = await fs.readdir(f.dir);
  const saved = await Promise.all(names.filter(name => name.startsWith('state.journal.orphan-')).map(name => fs.readFile(f.file(name))));
  assert.ok(saved.some(bytes => bytes.equals(evidence)));
});

test('E1 valid primary startup still takes precedence over both backups', async t => {
  const f = await twoGenerations(t);
  const evidence = await f.record(PRIMARY, FIRST, SECOND, JOURNAL, JOURNAL_PREVIOUS);
  const intact = await f.reopen();
  assert.equal(intact.recovery, undefined);
  assert.deepEqual(intact.state, f.store.state);
  assert.deepEqual(await f.record(PRIMARY, FIRST, SECOND, JOURNAL, JOURNAL_PREVIOUS), evidence);
});

test('E2 a direct older hash without a link cannot displace a newer valid backup', async t => {
  const f = await twoGenerations(t);
  const expected = JSON.parse(await fs.readFile(f.file(FIRST), 'utf8'));
  const obsolete = JSON.parse(await fs.readFile(f.file(SECOND), 'utf8'));
  obsolete.settings.model = 'older backup';
  await fs.writeFile(f.file(SECOND), JSON.stringify(obsolete));
  obsolete.settings.model = 'unrelated append';
  await fs.rm(f.file(JOURNAL_PREVIOUS));
  await startJournal(f.dir, { base: await digestFile(f.file(SECOND)) });
  await appendJournal(f.file(JOURNAL), [JSON.stringify(['top', 'settings', obsolete.settings])]);
  await exactRecovery(f, expected);
});

test('E3 an unrelated active journal stays out of otherwise usable recovery', async t => {
  const f = await fixture(t);
  await afterRestore(f, 'journaled-before-interruption');
  await fs.rename(f.file(JOURNAL), f.file(JOURNAL_PREVIOUS));
  await startJournal(f.dir, { base: 'd'.repeat(64), previous: 'e'.repeat(64) });
  await appendJournal(f.file(JOURNAL), ['["top","schedules",[{"id":"unrelated"}]]']);
  await exactRecovery(f, f.store.state);
});

test('E4 snapshot-only startup keeps the existing first-valid-backup rule', async t => {
  const f = await twoGenerations(t);
  const first = await fs.readFile(f.file(FIRST), 'utf8');
  const logs = await f.record(JOURNAL, JOURNAL_PREVIOUS);
  await f.corrupt();
  const reopened = await f.reopen({ journal: false });
  assert.equal(reopened.recovery.backup, FIRST);
  assert.deepEqual(reopened.state, JSON.parse(first));
  assert.equal(await fs.readFile(f.file(PRIMARY), 'utf8'), first);
  assert.deepEqual(await f.record(JOURNAL, JOURNAL_PREVIOUS), logs);
});

test('F1 failed recovery replacement keeps the recoverable sidecars for retry', async t => {
  const f = await twoGenerations(t);
  const evidence = await f.record(FIRST, SECOND, JOURNAL, JOURNAL_PREVIOUS);
  await f.corrupt();
  const release = injectRename(f.file(PRIMARY), 'recovery replacement');
  try { await assert.rejects(f.reopen(), /recovery replacement/); }
  finally { release(); }
  assert.deepEqual(await fs.readFile(f.file(PRIMARY)), CORRUPT);
  assert.deepEqual(await f.record(FIRST, SECOND, JOURNAL, JOURNAL_PREVIOUS), evidence);
  assert.deepEqual((await f.reopen()).state, f.store.state);
  assert.deepEqual((await f.reopen()).state, f.store.state);
});

test('F2 replacement that becomes visible before throwing restarts with exact state', async t => {
  const f = await twoGenerations(t);
  await f.corrupt();
  const release = injectRename(f.file(PRIMARY), 'recovery acknowledgment', { after: true });
  try { await assert.rejects(f.reopen(), /recovery acknowledgment/); }
  finally { release(); }
  assert.deepEqual((await f.reopen()).state, f.store.state);
});

test('F3 a failure installing the header after legacy recovery preserves all replayed rows', async t => {
  const { f, expected } = await legacyBridge(t);
  await f.corrupt();
  const release = injectRename(f.file(JOURNAL), 'header after recovery');
  try { await assert.rejects(f.reopen(), /header after recovery/); }
  finally { release(); }
  assert.deepEqual((await f.reopen()).state, expected);
  assert.deepEqual((await f.reopen()).state, expected);
});

test('F4 the next save and checkpoint keep prior recovered frames recoverable', async t => {
  const f = await twoGenerations(t);
  await f.corrupt();
  const recovered = await f.reopen();
  assert.deepEqual(recovered.state, f.store.state);
  recovered.state.conversations[0].messages.push(message('after-recovery'));
  await recovered.save();
  await recovered.checkpoint();
  await exactRecovery(f, recovered.state);
});

test('R1 an exact older backup and claimed predecessor need corroboration', async t => {
  const f = await twoGenerations(t);
  await fs.copyFile(f.file(PRIMARY), f.file(SECOND));
  await fs.rm(f.file(JOURNAL_PREVIOUS));
  const expected = JSON.parse(await fs.readFile(f.file(FIRST), 'utf8'));
  await exactRecovery(f, expected);
});

test('R2 a current operation from a failed legacy replay cannot leak into the repair', async t => {
  const { f, expected } = await legacyBridge(t);
  await appendJournal(f.file(JOURNAL), ['["top","schedules",[{"id":"partial"}]]']);
  await appendJournal(f.file(JOURNAL), ['["ids+","test-chat",99,["unknown"]]']);
  expected.conversations[0].messages.pop();
  const current = await fs.readFile(f.file(JOURNAL));
  await exactRecovery(f, expected);
  const names = await fs.readdir(f.dir);
  const retained = await Promise.all(names.filter(name => name.startsWith('state.journal.orphan-')).map(name => fs.readFile(f.file(name))));
  assert.ok(retained.some(bytes => bytes.equals(current)));
});

test('R3 materialized legacy recovery survives another damaged primary before Save', async t => {
  const { f, expected } = await legacyBridge(t);
  const originalBackup = await fs.readFile(f.file(FIRST));
  await exactRecovery(f, expected);
  await exactRecovery(f, expected);
  assert.deepEqual(JSON.parse(await fs.readFile(f.file(FIRST), 'utf8')), expected);
  assert.deepEqual(await fs.readFile(f.file(SECOND)), originalBackup);
});

test('R4 failure to publish a rebuilt backup keeps the original chain for retry', async t => {
  const { f, expected } = await legacyBridge(t);
  const evidence = await f.record(FIRST, JOURNAL, JOURNAL_PREVIOUS);
  await f.corrupt();
  const release = injectRename(f.file(FIRST), 'rebuilt backup');
  try { await assert.rejects(f.reopen(), /rebuilt backup/); }
  finally { release(); }
  assert.deepEqual(await fs.readFile(f.file(PRIMARY)), CORRUPT);
  assert.deepEqual(await f.record(FIRST, JOURNAL, JOURNAL_PREVIOUS), evidence);
  await exactRecovery(f, expected);
});

test('R5 a fully replayed legacy journal is preserved without a merge-failure notice', async t => {
  const { f, expected } = await legacyBridge(t);
  const current = await fs.readFile(f.file(JOURNAL));
  const recovered = await exactRecovery(f, expected);
  assert.equal(recovered.journalNotice, null);
  const names = await fs.readdir(f.dir);
  const retained = await Promise.all(names.filter(name => name.startsWith('state.journal.orphan-')).map(name => fs.readFile(f.file(name))));
  assert.ok(retained.some(bytes => bytes.equals(current)));
});
