import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {releaseIsNewer} from '../desktop/public-updates.mjs';
import {Store} from '../desktop/store.mjs';
import {
  pendingUpdateReceipt, pruneSupersededUpdateReceipts, settleUpdateReceipts,
  updateCompletionContext,
} from '../desktop/update-completion.mjs';
import {readStamp, STAMP} from '../desktop/updates.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

const older = {
  id: 'example-package-apricot', version: '3.4.5',
  builtAt: '2031-02-10T09:00:00.000Z',
};
const newer = {
  ...older, id: 'example-package-birch', builtAt: '2031-02-11T09:00:00.000Z',
};
const approvedAt = new Date('2031-02-12T09:00:00.000Z');
const reopenedAt = new Date('2031-02-13T09:00:00.000Z');

function reply(build) {
  return {
    id: build.id + '-reply', role: 'assistant', content: 'Update reviewed.',
    createdAt: approvedAt.toISOString(), pendingUpdate: pendingUpdateReceipt(build, approvedAt),
  };
}

for (const journal of [false, true]) {
  test(`a superseded package stops appearing across saved chats (journal=${journal})`, async t => {
    const root = await temporaryDirectory(t, 'exomina-receipt-stamps-');
    const dir = path.join(root, 'library');
    const open = async () => {
      const store = new Store(dir, {journal, journalAgeMs: Infinity});
      await store.init();
      return store;
    };
    async function stamp(build) {
      const folder = path.join(root, build.id);
      await mkdir(folder);
      await writeFile(path.join(folder, STAMP), JSON.stringify(build));
      return readStamp(folder);
    }

    const approved = await stamp(older);
    const running = await stamp(newer);
    assert.equal(releaseIsNewer(running, approved), true);
    assert.equal(releaseIsNewer(approved, running), false);
    const initial = await open();
    const outdatedChat = initial.create('codex');
    const runningChat = initial.create('codex');
    outdatedChat.messages.push(reply(approved));
    await initial.save();
    runningChat.messages.push(reply(running));
    await initial.save();
    if (journal) {
      assert.ok(initial.journalAppends > 0, 'the second chat used the journal');
    }

    const store = await open();
    const outdatedMessages = store.conversation(outdatedChat.id).messages;
    const currentMessages = store.conversation(runningChat.id).messages;
    assert.equal(updateCompletionContext(outdatedMessages, running), '');
    assert.equal(outdatedMessages[0].pendingUpdate.builtAt, approved.builtAt);
    assert.match(updateCompletionContext(currentMessages, running), /running-approved-build/);
    assert.equal(pruneSupersededUpdateReceipts(outdatedMessages, running, reopenedAt), true);
    assert.equal(pruneSupersededUpdateReceipts(currentMessages, running, reopenedAt), false);
    await store.save();
    if (journal) {
      assert.equal(store.journalAppends, 1, 'retirement must append to the open journal');
    }

    const reopened = await open();
    const obsolete = reopened.conversation(outdatedChat.id).messages[0].pendingUpdate;
    assert.equal(obsolete.status, 'restart-superseded');
    assert.equal(obsolete.supersededBy, running.id);
    assert.equal(obsolete.supersededVersion, running.version);
    assert.equal(obsolete.supersededAt, reopenedAt.toISOString());
    assert.equal(obsolete.markId, undefined);

    const current = reopened.conversation(runningChat.id).messages;
    assert.deepEqual(current[0].pendingUpdate, pendingUpdateReceipt(running, approvedAt));
    const mark = {
      id: 'fixture-host-mark', at: reopenedAt.toISOString(), checkedBy: 'exomina',
      kind: 'update_installed', status: 'verified', observed: {buildId: running.id},
    };
    assert.equal(settleUpdateReceipts(current, mark), true);
    assert.equal(current[0].pendingUpdate.status, 'installed-verified');
    assert.equal(current[0].pendingUpdate.markId, mark.id);
    assert.equal(updateCompletionContext(current, running), '');
  });
}

test('timestamp ordering requires comparable stamps and different exact build IDs', () => {
  for (const [label, approved, running, retired] of [
    ['same effective version', older, {...newer, officialVersion: older.version}, true],
    ['equal build time', older, {...newer, builtAt: older.builtAt}, false],
    ['approved build is newer', newer, older, false],
    ['same package ID', older, {...newer, id: older.id}, false],
    ['older running version', older, {...newer, version: '3.4.4'}, false],
    ['higher running version', older, {...newer, version: '3.4.6', builtAt: ''}, true],
    ['different official version', older, {...newer, officialVersion: '3.4.4'}, false],
    ['unknown running build time', older, {...newer, builtAt: 'unknown'}, false],
    ['unknown approved build time', {...older, builtAt: 'unknown'}, newer, false],
    ['legacy receipt', {...older, builtAt: undefined}, newer, false],
  ]) {
    const messages = [reply(approved)];
    const previous = structuredClone(messages[0].pendingUpdate);
    assert.equal(updateCompletionContext(messages, running) === '', retired, label);
    assert.equal(pruneSupersededUpdateReceipts(messages, running, reopenedAt), retired, label);
    if (!retired) {
      assert.deepEqual(messages[0].pendingUpdate, previous, label);
    }
  }
  const invalid = reply({...older, builtAt: 'unknown'}).pendingUpdate;
  assert.equal(Object.hasOwn(invalid, 'builtAt'), false);
});
