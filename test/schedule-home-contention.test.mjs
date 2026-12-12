import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertTaskHomeIdle, taskHomeChat, taskHomeSendOptions,
} from '../desktop/task-home-chat.mjs';
import {Workbench} from '../desktop/workbench.mjs';

const minute = 60_000;
const due = Date.parse('2026-06-01T12:00:00Z');

function fixture({fields, journal = []} = {}) {
  const task = {
    id: 'sample-schedule', name: 'Sample schedule', prompt: 'Summarize the sample.',
    provider: 'codex', delivery: 'desktop', frequency: 'interval', intervalMinutes: 60,
    nextRun: new Date(due).toISOString(), enabled: true, runsStarted: 1, maxRuns: 3,
    last: {status: 'complete', conversationId: 'sample-home'},
    ...fields,
  };
  const home = {id: 'sample-home', scheduledTaskId: task.id, messages: []};
  const state = {schedules: [task], conversations: [home], workflowRuns: journal};
  const saves = [], attempts = [], requests = [];
  const store = {state, save: async () => {
    saves.push(structuredClone(store.state));
  }};
  let clock = due;
  const f = {
    task, state, saves, attempts, requests, busy: true, beforeDispatch: async () => {},
    advance(minutes) { clock += minute * minutes; },
  };
  f.work = new Workbench({
    store, now: () => new Date(clock),
    homeBusy: task => f.busy
      && Boolean(taskHomeChat(state.conversations, task, state.workflowRuns)),
    execute: async request => {
      attempts.push(request);
      const target = taskHomeChat(state.conversations, request, state.workflowRuns);
      const payload = taskHomeSendOptions(target);
      await f.beforeDispatch();
      assertTaskHomeIdle(payload, {has: id => f.busy && id === home.id});
      requests.push(payload);
      const conversationId = payload.conversationId || 'sample-new';
      await request.onStarted(conversationId);
      return {text: 'Sample report.', conversationId};
    },
  });
  return f;
}

test('an automatic run keeps its due occurrence while the home is busy', async () => {
  const f = fixture();
  const original = structuredClone(f.task);
  await f.work.run(f.task.id);
  assert.equal(f.attempts.length, 0);
  assert.deepEqual(f.state.workflowRuns, []);
  assert.deepEqual(f.saves, []);
  assert.deepEqual(f.task, original);

  f.busy = false;
  f.advance(2);
  const result = await f.work.run(f.task.id);
  assert.equal(result.conversationId, 'sample-home');
  assert.equal(f.requests.length, 1);
  assert.equal(f.task.runsStarted, original.runsStarted + 1);
  assert.equal(f.state.workflowRuns[0].planned, original.nextRun);
  await f.work.run(f.task.id);
  assert.equal(f.requests.length, 1);
});

test('a busy manual run leaves the previous result and run allowance intact', async () => {
  const f = fixture();
  const original = structuredClone(f.task);
  await assert.rejects(f.work.run(f.task.id, true), /home chat is replying/i);
  assert.equal(f.attempts.length, 0);
  assert.deepEqual(f.state.workflowRuns, []);
  assert.deepEqual(f.saves, []);
  assert.deepEqual(f.task, original);
});

test('a busy home still observes the ordinary missed-run deadline', async () => {
  const f = fixture({fields: {catchUp: false}});
  f.advance(16);
  await f.work.tick();
  assert.equal(f.task.last.status, 'missed');
  assert.equal(f.task.runsStarted, 1);
  assert.equal(f.attempts.length, 0);
  assert.deepEqual(f.state.workflowRuns, []);
  assert.notEqual(f.task.nextRun, new Date(due).toISOString());
});

test('a late busy refusal releases the persisted claim and restores prior state', async () => {
  const f = fixture({fields: {catchUp: true, deferredByUpdate: true, maxRuns: 2}});
  const original = structuredClone(f.task);
  f.busy = false;
  f.beforeDispatch = async () => {
    const saved = f.saves.at(-1);
    assert.equal(saved.workflowRuns[0].status, 'generating');
    assert.equal(saved.schedules[0].enabled, false);
    assert.equal(saved.schedules[0].runsStarted, 2);
    f.busy = true;
  };

  await f.work.run(f.task.id);
  assert.equal(f.attempts.length, 1);
  assert.equal(f.requests.length, 0);
  assert.deepEqual(f.task, original);
  const cancelled = f.state.workflowRuns[0];
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.conversationId, undefined);
  assert.equal(cancelled.events.at(-1).type, 'deferred_for_home_chat');
  const saved = f.saves.at(-1);
  assert.deepEqual(saved.schedules, [original]);
  assert.deepEqual(saved.workflowRuns, [cancelled]);

  const reopened = fixture({fields: saved.schedules[0], journal: saved.workflowRuns});
  reopened.busy = false;
  reopened.advance(20);
  const result = await reopened.work.run(original.id);
  assert.equal(result.conversationId, 'sample-home');
  assert.equal(reopened.requests.length, 1);
  assert.equal(reopened.state.workflowRuns[1].planned, original.nextRun);
  assert.equal(reopened.task.runsStarted, 2);
});

test('a late busy manual run preserves a pause recorded during its claim', async () => {
  const f = fixture({fields: {maxRuns: 2}});
  const original = structuredClone(f.task);
  f.busy = false;
  f.beforeDispatch = async () => {
    await f.work.toggle(f.task.id, false);
    f.busy = true;
  };

  await assert.rejects(f.work.run(f.task.id, true), /home chat is replying/i);
  assert.equal(f.requests.length, 0);
  assert.deepEqual(f.task, {...original, enabled: false});
  assert.deepEqual(f.saves.at(-1).schedules, [f.task]);
  assert.equal(f.state.workflowRuns[0].status, 'cancelled');
  assert.equal(f.state.workflowRuns[0].conversationId, undefined);
});

test('a folder event still opens its own result when the scheduled home is busy', async () => {
  const f = fixture();
  const result = await f.work.run(f.task.id, true, 'sample-change.txt');
  assert.equal(f.attempts[0].event, true);
  assert.equal(f.requests.length, 1);
  assert.equal(result.conversationId, 'sample-new');
  assert.equal(f.state.conversations.length, 1);
});
