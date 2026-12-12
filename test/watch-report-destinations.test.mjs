import assert from 'node:assert/strict';
import test from 'node:test';
import { windowLibrary } from '../desktop/chat-window-view.mjs';
import { Store } from '../desktop/store.mjs';
import { WatchReports } from '../desktop/watch-reports.mjs';
import { Workbench } from '../desktop/workbench.mjs';
import { watchReportDestinations } from '../src/watch-report-destinations.js';

const watch = (id, extra = {}) => ({ id, name: id, provider: 'codex', watch: true, delivery: 'desktop', projectId: 'workshop', ...extra });
const chat = (id, extra = {}) => ({ id, projectId: 'workshop', title: id, messages: [], ...extra });

test('the current report destination follows the same owner as publication across saved route edits', async () => {
  const store = new Store('synthetic-watch-routes');
  store.save = async () => {};
  store.state.projects = [{ id: 'workshop' }];
  const selected = watch('selected');
  const host = watch('desk');
  const sibling = watch('sibling', { reportTaskId: host.id });
  store.state.schedules = [selected, host, sibling];
  const workbench = new Workbench({ store });
  const publisher = new WatchReports({ store });
  const publish = (task, runId) => publisher.publish({ task, runId, report: 'Synthetic finding.' });
  function inspect() {
    const before = structuredClone(store.state);
    const routes = watchReportDestinations(workbench.view().schedules, windowLibrary(store.state.conversations, { compact: true }));
    assert.deepEqual(store.state, before);
    return routes.get(selected.id);
  }

  assert.deepEqual(inspect(), { status: 'on-finding', sharedWith: null });
  const own = await publish(selected, 'own-first');
  const shared = await publish(sibling, 'sibling-first');
  Object.assign(store.conversation(shared.conversationId), { title: 'Renamed findings', archived: true });
  selected.last = { status: 'complete', conversationId: own.conversationId };
  assert.equal(inspect().chat.id, own.conversationId);

  selected.reportTaskId = host.id;
  const current = inspect();
  assert.equal(current.status, 'open');
  assert.equal(current.sharedWith, host.name);
  assert.equal(current.chat.id, shared.conversationId);
  assert.equal(current.chat.title, 'Renamed findings');
  assert.equal(current.chat.messagesLoaded, false);
  assert.equal(selected.last.conversationId, own.conversationId);
  assert.equal((await publish(selected, 'after-route-edit')).conversationId, current.chat.id);

  host.reportTaskId = 'another-host';
  assert.equal(inspect().chat.id, own.conversationId, 'A host that no longer keeps its own reports is ineligible');
  host.reportTaskId = '';
  store.state.conversations = store.state.conversations.filter(row => row.id !== shared.conversationId);
  assert.deepEqual(inspect(), { status: 'on-finding', sharedWith: host.name });
});

test('only desktop watches with an eligible project get a report destination', () => {
  const tasks = [
    watch('selected', { reportTaskId: 'foreign', last: { status: 'running', conversationId: 'live' } }),
    watch('foreign', { projectId: 'annex' }),
    watch('invalid', { projectId: 'missing', projectMissing: true }),
    watch('ordinary', { watch: false }),
    watch('fixed-chat', { conversationId: 'fixed' }),
    watch('connector', { delivery: 'discord' })
  ];
  const conversations = [
    chat('foreign-report', { watchTaskId: 'foreign', projectId: 'annex' }),
    chat('hidden', { watchTaskId: 'selected', private: true }),
    chat('bridge', { watchTaskId: 'selected', channel: 'discord' }),
    chat('active-result', { watchTaskId: 'selected', background: true }),
    chat('live', { watchScanTaskId: 'selected', background: true }),
    chat('lookalike', { title: 'selected' })
  ];
  const routes = watchReportDestinations(tasks, conversations);
  assert.deepEqual(routes.get('selected'), { status: 'on-finding', sharedWith: null });
  assert.deepEqual(routes.get('invalid'), { status: 'missing-project' });
  for (const id of ['ordinary', 'fixed-chat', 'connector']) assert.equal(routes.has(id), false);
});

test('ambiguous or invalid report identities withhold the open action', () => {
  const task = watch('watch');
  const first = chat('first', { watchTaskId: task.id });
  const second = chat('other', { watchTaskId: task.id, archived: true });
  const malformedScan = chat('scan', { watchTaskId: task.id, watchScanTaskId: task.id });
  for (const rows of [[first, second], [second, first], [first, chat(first.id)], [malformedScan]]) {
    assert.equal(watchReportDestinations([task], rows).get(task.id).status, 'unavailable');
  }
  const grouped = watch('grouped', { reportTaskId: 'owner' });
  const hosts = [watch('owner'), watch('owner')];
  assert.equal(watchReportDestinations([grouped, ...hosts], []).get(grouped.id).status, 'unavailable');
});
