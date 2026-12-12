import assert from 'node:assert/strict';
import test from 'node:test';
import {deleteSavedConversation} from '../desktop/delete-conversation.mjs';
import {Store} from '../desktop/store.mjs';
import {WatchReports} from '../desktop/watch-reports.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

const finding = 'A synthetic finding.';
const watch = (id, extra) => ({
  id, name: id, provider: 'codex', watch: true, delivery: 'desktop',
  projectId: 'workshop', ...extra,
});

function setRoutes(store) {
  const first = watch('first'), second = watch('second');
  const peer = watch('peer', {reportTaskId: first.id});
  store.state.schedules = [first, second, peer];
  return {first, second, peer};
}

function copies(store, taskId, runId) {
  return store.state.conversations.flatMap(chat => chat.messages
    .filter(row => row.watchReport?.taskId === taskId && row.watchReport.runId === runId)
    .map(() => chat.id));
}

for (const journal of [false, true]) {
  const mode = journal ? 'journal' : 'snapshot';

  test(`${mode} recovers a committed watch finding after a route edit`, async t => {
    const dir = await temporaryDirectory(t, 'exomina-watch-report-recovery-');
    async function open() {
      const store = new Store(dir, {journal, journalAgeMs: Infinity});
      await store.init();
      assert.equal(store.recovery, undefined);
      return store;
    }
    function migrate(store) {
      const publisher = new WatchReports({
        store,
        discard: async id => (await deleteSavedConversation({store, id})).deleted,
      });
      return publisher.migrate(store.state.schedules, store.state.workflowRuns);
    }

    const store = await open();
    const {first, second, peer} = setRoutes(store);
    const scan = store.create(peer.provider);
    Object.assign(scan, {projectId: peer.projectId, watchScanTaskId: peer.id});
    scan.messages.push({role: 'user', content: 'Check.'}, {role: 'assistant', content: finding});
    const runId = 'completed-scan';
    store.state.workflowRuns = [{
      id: runId, taskId: peer.id, conversationId: scan.id, status: 'complete',
      delivery: {channel: 'desktop'}, artifact: {text: finding},
    }];
    await store.save();
    const save = store.save.bind(store);
    store.save = (...args) => {
      if (store.state.workflowRuns[0].conversationId !== scan.id) {
        return Promise.reject(Error('Synthetic workflow association write failed'));
      }
      return save(...args);
    };

    await assert.rejects(migrate(store), /Synthetic workflow association write failed/);
    const reopened = await open();
    assert.equal(reopened.state.workflowRuns[0].conversationId, scan.id);
    assert.ok(reopened.conversation(scan.id));
    const [originalId] = copies(reopened, peer.id, runId);
    const original = reopened.conversation(originalId);
    assert.equal(original.watchTaskId, first.id);
    const reopenedPeer = reopened.state.schedules.find(task => task.id === peer.id);
    reopenedPeer.reportTaskId = second.id;
    original.archived = true;
    original.sessions = {codex: 'existing-discussion'};
    original.messages.push({id: 'discussion', role: 'user', content: 'Discuss this.'});
    const committed = structuredClone(original);
    await reopened.save();

    const [result] = await migrate(reopened);
    const saved = await open();
    assert.deepEqual(copies(saved, peer.id, runId), [originalId]);
    assert.deepEqual(result, {conversationId: originalId, cleanupPending: false});
    assert.equal(saved.state.workflowRuns[0].conversationId, originalId);
    assert.equal(saved.state.conversations.some(chat => chat.id === scan.id), false);
    assert.deepEqual(saved.conversation(originalId), committed);
    assert.deepEqual(await migrate(saved), []);

    const task = saved.state.schedules.find(task => task.id === peer.id);
    const next = await new WatchReports({store: saved}).publish({
      task, runId: 'fresh-scan', report: 'A fresh finding.',
    });
    const final = await open();
    assert.equal(final.conversation(next.conversationId).watchTaskId, second.id);
    assert.deepEqual(copies(final, peer.id, runId), [originalId]);
    assert.deepEqual(copies(final, peer.id, 'fresh-scan'), [next.conversationId]);
  });
}

test('same-run publishers agree even when the route changes during publication', async () => {
  const store = new Store('synthetic');
  store.save = async () => {};
  const {second, peer} = setRoutes(store);
  const syncing = Promise.withResolvers(), finish = Promise.withResolvers();
  let syncCount = 0;
  const publisher = new WatchReports({
    store,
    async sync() {
      if (++syncCount === 1) {
        syncing.resolve();
        await finish.promise;
      }
    },
  });
  const publish = () => publisher.publish({task: peer, runId: 'one-run', report: finding});
  const first = publish();
  try {
    await syncing.promise;
    peer.reportTaskId = second.id;
    const retry = await publish();
    finish.resolve();
    assert.equal(retry.conversationId, (await first).conversationId);
    assert.deepEqual(copies(store, peer.id, 'one-run'), [retry.conversationId]);
  } finally {
    finish.resolve();
    await first;
  }
});

test('multiple saved destinations for one watch run keep the scan for review', async () => {
  const store = new Store('synthetic');
  const {first, second, peer} = setRoutes(store);
  for (const owner of [first, second]) {
    const chat = store.create(owner.provider);
    Object.assign(chat, {projectId: owner.projectId, watchTaskId: owner.id});
    chat.messages.push({content: finding, watchReport: {taskId: peer.id, runId: 'one-run'}});
  }
  const scan = store.create(peer.provider);
  scan.watchScanTaskId = peer.id;
  scan.messages.push({role: 'user', content: 'Check.'}, {role: 'assistant', content: finding});
  let effects = 0;
  store.save = async () => { effects++; };
  const publisher = new WatchReports({
    store, sync: async () => { effects++; }, discard: async () => { effects++; },
  });
  const before = structuredClone(store.state);
  await assert.rejects(publisher.publish({
    task: peer, runId: 'one-run', report: finding, conversationId: scan.id,
    onSaved: async () => { effects++; },
  }), /more than one saved report/i);
  assert.equal(effects, 0);
  assert.deepEqual(store.state, before);
});

test('saved receipt lookup stays within eligible same-project report chats', async () => {
  const store = new Store('synthetic');
  store.save = async () => {};
  const {second, peer} = setRoutes(store);
  peer.reportTaskId = second.id;
  function savedReport(extra, marker = {taskId: peer.id, runId: 'one-run'}) {
    const chat = store.create(peer.provider);
    Object.assign(chat, {projectId: peer.projectId, watchTaskId: 'earlier-owner', ...extra});
    chat.messages.push({role: 'assistant', content: finding, watchReport: marker});
    return chat;
  }
  savedReport({projectId: 'another-project'});
  savedReport({private: true});
  savedReport({channel: {type: 'discord'}});
  savedReport({background: true});
  savedReport({watchTaskId: undefined});
  savedReport({watchScanTaskId: peer.id});
  const scoped = savedReport({});
  store.state.clientScopes = {bindings: [{kind: 'chat', id: scoped.id}]};
  savedReport({}, {taskId: 'another-watch', runId: 'one-run'});
  savedReport({}, {taskId: peer.id, runId: 'different-run'});
  const before = structuredClone(store.state.conversations);
  const result = await new WatchReports({store}).publish({
    task: peer, runId: 'one-run', report: finding,
  });
  assert.equal(store.conversation(result.conversationId).watchTaskId, second.id);
  assert.deepEqual(store.state.conversations.slice(1), before);
});
