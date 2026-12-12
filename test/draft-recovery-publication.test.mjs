import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { DraftRecovery, invokeDraftRecovery } from '../desktop/draft-recovery.mjs';
import { temporaryDirectory } from './support/temporary-directory.mjs';

const conversationId = 'synthetic-chat';

async function fixture(t) {
  const root = await temporaryDirectory(t, 'exomina-draft-publication-');
  const file = path.join(root, 'draft-recovery.json');
  let notifications = 0;
  const options = {
    file,
    eligible: id => id === conversationId,
    changed: () => { notifications++; },
  };
  const service = await new DraftRecovery(options).init();
  const caller = {};
  const call = (method, payload) => invokeDraftRecovery(service, method, payload, {
    caller, mainCaller: caller,
  });
  const enabled = await call('drafts.configure', {enabled: true, epoch: service.status().epoch});
  const { value: { epoch, revision } } = await call('drafts.save', {
    conversationId, text: 'Previously saved synthetic draft', epoch: enabled.value.epoch,
    revision: null,
  });
  return {
    root, options, call,
    optOut: () => call('drafts.configure', {enabled: false, epoch}),
    save: text => call('drafts.save', {conversationId, text, epoch, revision}),
    read: () => fs.readFile(file, 'utf8'),
    notifications: () => notifications,
  };
}

async function failWrite(t, root, stage, operation) {
  const original = fs.open;
  const failure = Object.assign(Error('Synthetic filesystem failure.'), {code: 'EIO'});
  let faults = 0;
  const open = t.mock.method(fs, 'open', async (file, flags, ...rest) => {
    if (stage === 'staging' && flags === 'wx' && path.dirname(file) === root) {
      faults++;
      throw failure;
    }
    // The actual temporary write and rename still run. On Windows a portable
    // directory handle needs to be simulated to fault only this final phase.
    if (stage !== 'staging' && file === root && flags === 'r') {
      return {
        async sync() {
          if (stage === 'sync') {
            faults++;
            throw failure;
          }
        },
        async close() {
          if (stage === 'close') {
            faults++;
            throw failure;
          }
        },
      };
    }
    return original(file, flags, ...rest);
  });
  syncBuiltinESMExports();
  try {
    const result = await operation();
    assert.equal(faults, 1);
    return result;
  } finally {
    open.mock.restore();
    syncBuiltinESMExports();
  }
}

test('draft opt-out can retry explicitly after definite staging failure', async t => {
  const f = await fixture(t);
  const before = await f.read();
  const notifications = f.notifications();
  const rejected = await failWrite(t, f.root, 'staging', f.optOut);
  assert.equal(rejected.error?.code, 'DRAFT_WRITE_FAILED');
  assert.equal(await f.read(), before);
  assert.equal(f.notifications(), notifications);
  const status = (await f.call('drafts.status')).value;
  assert.equal(status.available, true);
  assert.equal(status.enabled, true);

  const saved = (await f.optOut()).value;
  assert.equal(saved.enabled, false);
  assert.deepEqual(JSON.parse(await f.read()).records, {});
});

test('confirmed draft opt-out stays off after directory close fails', async t => {
  const f = await fixture(t);
  const notifications = f.notifications();
  const changed = await failWrite(t, f.root, 'close', f.optOut);
  const beforeStaleSave = await f.read();
  const staleSave = await f.save('Queued synthetic edit');
  const status = (await f.call('drafts.status')).value;
  const reopened = await new DraftRecovery(f.options).init();
  assert.deepEqual({
    error: changed.error?.code,
    replyEnabled: changed.value?.enabled,
    diskEnabled: JSON.parse(beforeStaleSave).enabled,
    diskRecords: JSON.parse(beforeStaleSave).records,
    staleSaveError: staleSave.error?.code,
    liveEnabled: status.enabled,
    liveAvailable: status.available,
    reopenedEnabled: reopened.status().enabled,
  }, {
    error: undefined, replyEnabled: false, diskEnabled: false, diskRecords: {},
    staleSaveError: 'DRAFT_DISABLED', liveEnabled: false, liveAvailable: true,
    reopenedEnabled: false,
  });
  assert.equal(await f.read(), beforeStaleSave);
  assert.equal(f.notifications(), notifications + 1);
});

test('uncertain draft opt-out prevents a stale editor from turning it back on', async t => {
  const f = await fixture(t);
  const notifications = f.notifications();
  const rejected = await failWrite(t, f.root, 'sync', f.optOut);
  const afterRename = await f.read();
  const staleSave = await f.save('Queued synthetic edit');
  const staleLoad = await f.call('drafts.load', {conversationId});
  const staleOptOut = await f.optOut();
  const status = (await f.call('drafts.status')).value;
  const reopened = await new DraftRecovery(f.options).init();
  assert.deepEqual({
    error: rejected.error?.code,
    staleErrors: [staleSave, staleLoad, staleOptOut].map(reply => reply.error?.code),
    available: status.available,
    liveEnabled: status.enabled,
    diskEnabled: JSON.parse(afterRename).enabled,
    reopenedEnabled: reopened.status().enabled,
  }, {
    error: 'DRAFT_STORAGE_UNAVAILABLE',
    staleErrors: Array(3).fill('DRAFT_STORAGE_UNAVAILABLE'),
    available: false, liveEnabled: false, diskEnabled: false, reopenedEnabled: false,
  });
  assert.match(status.error, /restart Exomina/i);
  assert.equal(await f.read(), afterRename);
  assert.deepEqual(JSON.parse(afterRename).records, {});
  assert.equal(f.notifications(), notifications + 1);
});

test('an uncertain saved draft uses the actual persisted revision after reopen', async t => {
  const f = await fixture(t);
  const text = 'New synthetic draft revision';
  const rejected = await failWrite(t, f.root, 'sync', () => f.save(text));
  const afterRename = await f.read();
  const staleSave = await f.save('Old editor tries again');
  const reopened = await new DraftRecovery(f.options).init();
  const current = await reopened.load({conversationId});
  assert.deepEqual({
    error: rejected.error?.code,
    staleSaveError: staleSave.error?.code,
    saved: current.saved?.text,
    revision: current.revision,
  }, {
    error: 'DRAFT_STORAGE_UNAVAILABLE', staleSaveError: 'DRAFT_STORAGE_UNAVAILABLE',
    saved: text, revision: JSON.parse(afterRename).records[conversationId].revision,
  });
  assert.equal(await f.read(), afterRename);
  await reopened.save({
    conversationId, text: 'Explicit edit after reopen', epoch: current.epoch,
    revision: current.revision,
  });
  assert.equal((await reopened.load({conversationId})).saved.text, 'Explicit edit after reopen');
});
