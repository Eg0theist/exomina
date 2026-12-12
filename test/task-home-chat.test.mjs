import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertTaskHomeIdle, ownsHomeChat, taskHomeChat, taskHomeSendOptions,
} from '../desktop/task-home-chat.mjs';
import { Store } from '../desktop/store.mjs';
import { temporaryDirectory } from './support/temporary-directory.mjs';

const task = { id: 't1', prompt: 'Do the ROGII work.', projectId: '' };
const chat = (id, extra = {}) => ({ id, updatedAt: '2026-11-20T00:00:00Z', messages: [{ role: 'user', content: 'Do the ROGII work.' }], ...extra });

test('a plain scheduled task owns a home chat; watches, triggers, research and chosen chats do not', () => {
  assert.equal(ownsHomeChat(task), true);
  for (const extra of [{ watch: true }, { event: true }, { research: true }, { discovery: true }, { conversationId: 'c' }]) assert.equal(ownsHomeChat({ ...task, ...extra }), false);
});

test('later runs reuse the newest tagged home chat', () => {
  const chats = [chat('old', { scheduledTaskId: 't1' }), chat('new', { scheduledTaskId: 't1', updatedAt: '2026-11-23T00:00:00Z' }), chat('other', { scheduledTaskId: 't2', updatedAt: '2026-11-24T00:00:00Z' })];
  assert.equal(taskHomeChat(chats, task)?.id, 'new');
});

test('archived, private, channel and other-project chats are not reused', () => {
  for (const extra of [{ archived: true }, { private: true }, { channel: 'discord' }, { projectId: 'p2' }]) {
    assert.equal(taskHomeChat([chat('a', { scheduledTaskId: 't1', ...extra })], task), null);
  }
  assert.equal(taskHomeChat([chat('a', { scheduledTaskId: 't1', projectId: 'p2' })], { ...task, projectId: 'p2' })?.id, 'a');
});

test('a deleted home chat means the next run starts a new one', () => {
  assert.equal(taskHomeChat([], task), null);
});

test('an existing task adopts the newest chat its own runs produced, only if it starts with the task prompt', () => {
  const runs = [{ taskId: 't1', conversationId: 'r1' }, { taskId: 't1', conversationId: 'r2' }, { taskId: 't1', conversationId: 'gone' }];
  assert.equal(taskHomeChat([chat('r1'), chat('r2')], task, runs)?.id, 'r2');
  const foreign = chat('r2', { messages: [{ role: 'user', content: 'Something the owner wrote.' }] });
  assert.equal(taskHomeChat([chat('r1'), foreign], task, runs)?.id, 'r1');
  assert.equal(taskHomeChat([chat('r1')], task, [{ taskId: 'other', conversationId: 'r1' }]), null);
});

test('the host guard holds a busy task home and allows ordinary follow-up dispatch', () => {
  const active = new Set();
  const options = taskHomeSendOptions({id: 'sample-home'});
  assert.equal(options.conversationId, 'sample-home');
  assert.doesNotThrow(() => assertTaskHomeIdle(options, active));

  active.add('sample-home');
  assert.throws(() => assertTaskHomeIdle({...options}, active), /home chat is replying/i);
  assert.doesNotThrow(() => assertTaskHomeIdle({conversationId: 'sample-home'}, active));
  assert.deepEqual(taskHomeSendOptions(null), {});
});

for (const journal of [false, true]) {
  const mode = journal ? 'journal' : 'snapshot';
  const title = `${mode} history skips chats with a different purpose or an explicit destination`;
  test(title, async t => {
    const directory = await temporaryDirectory(t, 'exomina-task-home-');
    const store = new Store(directory, {journal});
    await store.init();
    await store.save();
    const schedule = {id: 'fixture-task', prompt: 'Summarize the sample.'};
    const at = '2026-11-01T09:00:00.000Z';
    const request = {role: 'user', content: schedule.prompt, createdAt: at};
    const addChat = fields => {
      const entry = store.create('codex');
      Object.assign(entry, {messages: [{...request}]}, fields);
      return entry;
    };
    const legacy = addChat();
    const selected = addChat();
    selected.messages.push({
      ...request, scheduled: {taskId: schedule.id, name: 'Sample schedule'},
    });
    const otherHome = addChat({scheduledTaskId: 'other-task'});
    const report = addChat({watchTaskId: 'sample-watch'});
    const scan = addChat({watchScanTaskId: 'sample-watch'});
    const tagged = addChat({scheduledTaskId: schedule.id, background: true, messages: []});
    const history = [legacy, selected, otherHome, report, scan];
    store.state.workflowRuns = history.map((entry, index) => ({
      id: `run-${index}`, taskId: schedule.id, conversationId: entry.id,
      status: 'complete', startedAt: at, finishedAt: at,
      delivery: {channel: 'desktop', status: 'not_required'}, events: [],
    }));
    await store.save();

    const reopened = new Store(directory, {journal});
    await reopened.init();
    const {conversations, workflowRuns} = reopened.state;
    assert.equal(taskHomeChat(conversations, schedule, workflowRuns)?.id, tagged.id);
    const unclaimed = conversations.filter(entry => entry.id !== tagged.id);
    assert.equal(taskHomeChat(unclaimed, schedule, workflowRuns.slice(0, 1))?.id, legacy.id);
    const forbidden = workflowRuns.slice(1);
    assert.deepEqual(
      forbidden.map(run => taskHomeChat(unclaimed, schedule, [run])?.id ?? null),
      [null, null, null, null],
      'Selected destination, foreign home, watch report, and watch scan, in that order.',
    );
    assert.equal(taskHomeChat(unclaimed, schedule, workflowRuns)?.id, legacy.id);
    assert.equal(taskHomeChat(unclaimed, schedule, forbidden), null);
  });
}
