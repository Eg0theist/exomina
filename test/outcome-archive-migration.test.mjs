import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {OutcomeJournal} from '../desktop/outcome-journal.mjs';
import {OutcomeMarks} from '../desktop/outcome-marks.mjs';
import {Store} from '../desktop/store.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

const scope = {organizationId: 'fixture', clientId: 'one'};
const otherScope = {organizationId: 'fixture', clientId: 'two'};
const view = {action: 'view', export: true};
const check = {action: 'check', kind: 'file', path: 'example.txt'};
const mark = id => ({
  id, at: '2026-01-01T12:00:00Z', kind: 'file', claim: 'Fixture café',
  subject: 'file example.txt', checkedBy: 'exomina', status: 'verified',
  observed: {exists: true, bytes: 7},
});

for (const journal of [false, true]) {
  const mode = journal ? 'Journal' : 'Snapshot';

  for (const limit of ['record limit', 'storage limit']) {
    test(`${mode}: first outcome archival rolls back at the ${limit}`, async t => {
      let archive;
      const directory = await temporaryDirectory(t, 'exomina-outcome-migration-', {
        dispose: () => archive?.close(),
      });
      const archiveDir = path.join(directory, 'outcome-archive');
      async function open() {
        archive?.close();
        archive = await new OutcomeJournal({dir: archiveDir}).init();
        const store = new Store(directory, {journal});
        await store.init();
        const outcomes = new OutcomeMarks({
          store, archive, getScope: () => scope,
          // The real service records a policy refusal without checking a file.
          evaluate: ({target}) => ({
            decision: target === 'verified outcome archive' ? 'allow' : 'deny',
          }),
        });
        return {store, outcomes, archive};
      }

      const before = await open();
      const chat = before.store.create('codex');
      await before.store.save();
      const legacy = [mark('oldest'), mark('newest')];
      chat.outcomeMarks = legacy;
      chat.outcomeScope = JSON.stringify(scope);
      await before.store.save();
      const writes = before.store.completedWrites;
      const other = mark('other-client');
      before.archive.append(chat.id, otherScope, other);
      const otherHistory = before.archive.view(chat.id, otherScope, {exportRows: true});
      if (limit === 'record limit') {
        // Admit the first legacy row, then fail while adding the second one.
        before.archive.maxRecords = 1;
      } else {
        // Admit both legacy rows, then fail while adding the triggering receipt.
        before.archive.maxBytes = [...legacy, other].reduce((sum, row) =>
          sum + Buffer.byteLength(JSON.stringify(row), 'utf8'), 0);
      }

      const savedHistory = await before.outcomes.call(view, chat.id);
      assert.deepEqual(savedHistory.marks, legacy.toReversed());
      await assert.rejects(before.outcomes.call(check, chat.id), new RegExp(limit));
      const rejectedHistory = await before.outcomes.call(view, chat.id);
      assert.deepEqual(rejectedHistory, savedHistory);
      assert.equal(before.archive.head(chat.id, scope), undefined);
      assert.equal(before.store.completedWrites, writes);
      assert.deepEqual(before.archive.view(chat.id, otherScope, {exportRows: true}), otherHistory);

      const reopened = await open();
      assert.deepEqual(await reopened.outcomes.call(view, chat.id), savedHistory);
      for (const receipt of legacy) {
        assert.deepEqual(reopened.outcomes.resolve(chat.id, receipt.id), receipt);
      }
      assert.equal(reopened.outcomes.resolve(chat.id, other.id), null);
      const retried = await reopened.outcomes.call(check, chat.id);
      assert.equal(retried.mark.status, 'refused');
      assert.equal(retried.archive.sequence, 3);

      const final = await open();
      const history = await final.outcomes.call(view, chat.id);
      assert.deepEqual(history.marks, [retried.mark, ...legacy.toReversed()]);
      assert.deepEqual(history.archive.rows.map(row => row.sequence), [3, 2, 1]);
      assert.equal(history.archive.integrity.status, 'consistent');
      assert.deepEqual(final.store.conversation(chat.id).outcomeMarks, [...legacy, retried.mark]);
      assert.deepEqual(final.archive.view(chat.id, otherScope, {exportRows: true}), otherHistory);
    });
  }
}
