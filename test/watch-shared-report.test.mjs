import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../desktop/store.mjs';
import {deleteSavedConversation} from '../desktop/delete-conversation.mjs';
import {WatchReports} from '../desktop/watch-reports.mjs';
import {validateSchedule} from '../desktop/workbench.mjs';
import {listedConversations} from '../src/watch-scans.js';
import {temporaryDirectory} from './support/temporary-directory.mjs';

const now = () => new Date('2026-11-21T19:00:00Z');
const watch = (id, name, extra = {}) => ({id, name, provider: 'codex', watch: true, delivery: 'desktop', projectId: '', ...extra});
function fixture(schedules) {
  const store = new Store('synthetic'); store.save = async () => {};
  store.state.schedules = schedules;
  const discarded = [];
  const reports = new WatchReports({store, now, discard: async id => {discarded.push(id); store.state.conversations = store.state.conversations.filter(chat => chat.id !== id); return true;}});
  const scan = (id, taskId) => {store.state.conversations.push({id, title: 'New chat', watchScanTaskId: taskId, messages: [{role: 'user', content: 'scan prompt'}, {role: 'assistant', content: 'A find.'}]});};
  return {store, reports, discarded, scan};
}

test('a watch sharing another watch’s report chat posts there, each find labelled, whichever reports first', async () => {
  const desk = watch('desk', 'Paid work desk'), scout = watch('scout', 'Paid work scout', {reportTaskId: 'desk'});
  const f = fixture([desk, scout]);
  f.scan('scan-1', 'scout'); f.scan('scan-2', 'desk');
  const a = await f.reports.publish({task: scout, conversationId: 'scan-1', report: 'Scout find.', runId: 'r1'});
  const b = await f.reports.publish({task: desk, conversationId: 'scan-2', report: 'Desk find.', runId: 'r2'});
  assert.equal(a.conversationId, b.conversationId);
  const chat = f.store.conversation(a.conversationId);
  assert.equal(chat.title, 'Paid work desk'); assert.equal(chat.watchTaskId, 'desk');
  assert.deepEqual(chat.messages.map(row => row.content), ['**Paid work scout**\n\nScout find.', '**Paid work desk**\n\nDesk find.']);
  assert.deepEqual(f.discarded, ['scan-1', 'scan-2']);
  assert.equal(f.store.state.conversations.length, 1);
});

test('a missing shared watch falls back to the watch’s own chat instead of losing the find', async () => {
  const scout = watch('scout', 'Paid work scout', {reportTaskId: 'deleted'});
  const f = fixture([scout]); f.scan('scan-1', 'scout');
  const result = await f.reports.publish({task: scout, conversationId: 'scan-1', report: 'Find.', runId: 'r1'});
  const chat = f.store.conversation(result.conversationId);
  assert.equal(chat.watchTaskId, 'scout'); assert.equal(chat.messages.at(-1).content, 'Find.');
});

test('the shared watch survives an edit that leaves it out and is refused for other tasks', () => {
  const base = {name: 'Scout', prompt: 'Look.', frequency: 'interval', intervalMinutes: 60, provider: 'codex', watch: true};
  const saved = validateSchedule({...base, reportTaskId: 'desk'}, now());
  assert.equal(saved.reportTaskId, 'desk');
  assert.equal(validateSchedule(base, now(), saved).reportTaskId, 'desk');
  assert.equal(validateSchedule({...base, reportTaskId: ''}, now(), saved).reportTaskId, '');
  assert.throws(() => validateSchedule({...base, watch: false, maxRuns: 10, reportTaskId: 'desk'}, now()), /Only a desktop watch/);
  assert.throws(() => validateSchedule({...base, conversationId: 'chat', reportTaskId: 'desk'}, now()), /Only a desktop watch/);
});

test('running watch scans stay out of the chat list; finished, failed and open ones show', () => {
  const chats = [
    {id: 'normal'}, {id: 'report', watchTaskId: 'x'},
    {id: 'running-scan', watchScanTaskId: 'x', background: true},
    {id: 'failed-scan', watchScanTaskId: 'x'},
    {id: 'open-scan', watchScanTaskId: 'x', background: true},
    {id: 'scheduled-in-chat', background: true},
  ];
  assert.deepEqual(listedConversations(chats, 'open-scan').map(chat => chat.id), ['normal', 'report', 'failed-scan', 'open-scan', 'scheduled-in-chat']);
});

test('a shared watch keeps its scan when the destination is still replying', async () => {
  const owner = watch('owner', 'Research watch');
  const peer = watch('peer', 'Review watch', {reportTaskId: owner.id});
  const f = fixture([owner, peer]);
  const seed = await f.reports.publish({task: owner, runId: 'original', report: 'Seed finding.'});
  const id = seed.conversationId;
  f.reports.isActive = chatId => chatId === id;
  let waits = 0;
  f.reports.waitForIdle = async chatId => {
    assert.equal(chatId, id);
    assert.equal(++waits, 1);
  };
  f.scan('scan', peer.id);
  await assert.rejects(f.reports.publish({
    task: peer, conversationId: 'scan', runId: 'pending', report: 'Pending finding.',
  }), /watch report chat is replying/);
  assert.equal(waits, 1);
  assert.equal(f.store.conversation(id).messages.length, 1);
  assert.ok(f.store.conversation('scan'));
  assert.deepEqual(f.discarded, []);
});

async function savedReports(t, journal) {
  const dir = await temporaryDirectory(t, 'exomina-shared-report-');
  const reopen = async () => {
    const store = new Store(dir, {journal, journalAgeMs: Infinity});
    await store.init();
    assert.equal(store.recovery, undefined);
    return store;
  };
  const store = await reopen();
  const projectId = 'research';
  const owner = watch('owner', 'Research watch', {projectId});
  const peer = watch('peer', 'Review watch', {projectId, reportTaskId: owner.id});
  store.state.schedules = [owner, peer];
  const active = new Set(), gates = new Map(), waits = [];
  const reports = new WatchReports({
    store, now, isActive: id => active.has(id),
    waitForIdle(id) {
      waits.push(id);
      return gates.get(id).promise;
    },
  });
  const publish = (task, runId) => reports.publish({task, runId, report: `Finding ${runId}.`});
  const original = (await publish(owner, 'original')).conversationId;
  function hold(id) {
    const gate = Promise.withResolvers();
    gates.set(id, gate);
    active.add(id);
    return () => {
      active.delete(id);
      gate.resolve();
    };
  }
  async function removeOriginal() {
    active.delete(original);
    await deleteSavedConversation({store, id: original});
  }
  return {store, owner, peer, original, reopen, publish, hold, removeOriginal, waits};
}

for (const journal of [false, true]) {
  const mode = journal ? 'journal' : 'snapshot';

  test(`${mode} shared reports converge after the busy destination is deleted`, async t => {
    const f = await savedReports(t, journal);
    const release = f.hold(f.original);
    const pending = Promise.allSettled([f.publish(f.owner, 'first'), f.publish(f.peer, 'second')]);
    try {
      assert.deepEqual(f.waits, [f.original, f.original]);
      await f.removeOriginal();
    } finally {
      release();
      await pending;
    }
    const saved = await f.reopen();
    const chats = saved.state.conversations.filter(chat => chat.watchTaskId === f.owner.id);
    assert.equal(chats.length, 1, 'concurrent publications must save one replacement');
    const [chat] = chats;
    assert.notEqual(chat.id, f.original);
    assert.equal(chat.projectId, f.owner.projectId);
    assert.deepEqual(chat.messages.map(row => [row.watchReport, row.content]), [
      [{taskId: f.owner.id, runId: 'first'}, '**Research watch**\n\nFinding first.'],
      [{taskId: f.peer.id, runId: 'second'}, '**Review watch**\n\nFinding second.'],
    ]);
    assert.deepEqual(saved.state.schedules.map(task => task.watchReportChatId), [chat.id, chat.id]);
    for (const result of await pending) {
      assert.equal(result.status, 'fulfilled');
      assert.equal(result.value.conversationId, chat.id);
    }
  });

  test(`${mode} shared reports wait for a busy replacement destination`, async t => {
    const f = await savedReports(t, journal);
    const releaseOriginal = f.hold(f.original);
    const pending = Promise.allSettled([f.publish(f.peer, 'waiting')]);
    let releaseReplacement;
    let replacement;
    try {
      assert.deepEqual(f.waits, [f.original]);
      await f.removeOriginal();
      replacement = (await f.publish(f.owner, 'replacement')).conversationId;
      releaseReplacement = f.hold(replacement);
      releaseOriginal();
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(f.waits, [f.original, replacement]);
      const saved = await f.reopen();
      assert.equal(saved.state.conversations.length, 1);
      assert.equal(saved.conversation(replacement).messages.length, 1);
    } finally {
      releaseOriginal();
      releaseReplacement?.();
      await pending;
    }
    const [result] = await pending;
    assert.equal(result.status, 'fulfilled');
    assert.equal(result.value.conversationId, replacement);
    const saved = await f.reopen();
    assert.deepEqual(saved.conversation(replacement).messages.map(row => row.watchReport.runId), [
      'replacement', 'waiting',
    ]);
  });

  test(`${mode} shared reports skip a destination moved to another project`, async t => {
    const f = await savedReports(t, journal);
    const release = f.hold(f.original);
    const pending = Promise.allSettled([f.publish(f.peer, 'waiting')]);
    try {
      assert.deepEqual(f.waits, [f.original]);
      f.store.conversation(f.original).projectId = 'different-project';
      await f.store.save();
    } finally {
      release();
      await pending;
    }
    const saved = await f.reopen();
    const moved = saved.conversation(f.original);
    assert.equal(moved.projectId, 'different-project');
    assert.deepEqual(moved.messages.map(row => row.watchReport.runId), ['original']);
    const [result] = await pending;
    assert.equal(result.status, 'fulfilled');
    assert.notEqual(result.value.conversationId, moved.id);
    const replacement = saved.conversation(result.value.conversationId);
    assert.equal(replacement.projectId, f.owner.projectId);
    assert.deepEqual(replacement.messages.map(row => row.watchReport.runId), ['waiting']);
  });
}
