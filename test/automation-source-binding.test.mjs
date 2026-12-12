import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {Store} from '../desktop/store.mjs';
import {Workbench} from '../desktop/workbench.mjs';
import {AgentTriggers} from '../desktop/agent-triggers.mjs';
import {checkSources, bindSources} from '../desktop/automation-source-binding.mjs';

// Synthetic host source registry: kind+id -> {version, available}.
function registry(initial) {
  const sources = new Map(Object.entries(initial));
  let calls = 0, throwing = false, onCall = null;
  const sourceState = () => {
    calls++; onCall?.(calls);
    if (throwing) throw Error('identity probe failed');
    return [...sources].map(([key, value]) => { const [kind, id] = key.split(':'); return {kind, id, ...value}; });
  };
  return {sources, sourceState, calls:() => calls, throwOn:value => { throwing = value; }, onCall:fn => { onCall = fn; }};
}

const schedule = {name:'Source task', prompt:'Summarise synthetic data.', provider:'codex', frequency:'daily', time:'09:00', delivery:'desktop'};

function bench({sourceState} = {}) {
  const store = new Store('synthetic'); store.save = async () => {};
  let now = new Date('2026-10-06T10:00:00Z'), calls = 0;
  const work = new Workbench({store, now:() => now, sourceState, execute:async () => { calls++; return {text:'result', conversationId:'result-chat'}; }});
  return {store, work, calls:() => calls, due:task => { now = new Date(Date.parse(task.nextRun) + 60000); }};
}

test('schedule: a revoked source blocks the due run, records the precise reason, and re-enabling re-binds', async () => {
  const r = registry({'project:p1': {version:'v1', available:true}});
  const f = bench({sourceState:r.sourceState});
  const task = await f.work.saveSchedule({...schedule, enabled:true});
  assert.deepEqual(task.sourceBinding.sources, [{kind:'project', id:'p1', version:'v1'}]);
  assert.match(task.sourceBinding.sha256, /^[a-f0-9]{64}$/);

  r.sources.set('project:p1', {version:'v1', available:false});
  f.due(task);
  const result = await f.work.run(task.id);
  assert.equal(f.calls(), 0, 'nothing executed');
  assert.equal((f.store.state.workflowRuns || []).length, 0, 'no workflow was begun');
  assert.equal(result.status, 'source_unavailable');
  assert.equal(task.last.status, 'source_unavailable');
  assert.match(task.last.reason, /project source "p1" is unavailable/);
  assert.deepEqual(task.last.source, {kind:'project', id:'p1'});
  assert.equal(task.enabled, false);
  assert.equal(task.needsSourceReview.status, 'source_unavailable');
  // Still blocked for a manual start until the explicit enable.
  assert.equal((await f.work.run(task.id, true)).status, 'source_unavailable');
  assert.equal(f.calls(), 0);

  // Enabling an unavailable source is refused; once available, enable re-binds.
  await assert.rejects(f.work.toggle(task.id, true), /project source "p1" is unavailable/);
  assert.equal(task.enabled, false);
  r.sources.set('project:p1', {version:'v1', available:true});
  await f.work.toggle(task.id, true);
  assert.equal(task.needsSourceReview, undefined);
  f.due(task);
  const ran = await f.work.run(task.id);
  assert.equal(ran.status, 'complete');
  assert.equal(f.calls(), 1);
});

test('schedule: a replaced source (version change) records source_changed and the new version binds on enable', async () => {
  const r = registry({'project:p1': {version:'v1', available:true}, 'feature:notes': {version:'gen-a', available:true}});
  const f = bench({sourceState:r.sourceState});
  const task = await f.work.saveSchedule({...schedule, enabled:true});
  r.sources.set('feature:notes', {version:'gen-b', available:true});
  f.due(task);
  await f.work.run(task.id);
  assert.equal(f.calls(), 0);
  assert.equal(task.last.status, 'source_changed');
  assert.notEqual(task.last.status, 'failed');
  assert.match(task.last.reason, /feature source "notes" was replaced \(bound version gen-a, now gen-b\)/);
  assert.equal(task.enabled, false);
  assert.equal(task.needsSourceReview.status, 'source_changed');

  // An added source also changes the set.
  await f.work.toggle(task.id, true);
  assert.deepEqual(task.sourceBinding.sources.map(s => s.version), ['gen-b', 'v1']);
  r.sources.set('folder:extra', {version:'x', available:true});
  f.due(task);
  await f.work.run(task.id);
  assert.equal(task.last.status, 'source_changed');
  assert.match(task.last.reason, /new folder source "extra" was added/);

  // Saving the enabled task is also an explicit enable and re-binds.
  await f.work.saveSchedule({...schedule, id:task.id, enabled:true});
  const saved = f.store.state.schedules.find(t => t.id === task.id);
  assert.equal(saved.sourceBinding.sources.length, 3);
  f.due(saved);
  assert.equal((await f.work.run(saved.id)).status, 'complete');
  assert.equal(f.calls(), 1);
});

test('schedule: a source revoked after the durable claim cancels the claim, not as a failure or a counted run', async () => {
  const r = registry({'project:p1': {version:'v1', available:true}});
  const f = bench({sourceState:r.sourceState});
  const task = await f.work.saveSchedule({...schedule, frequency:'interval', intervalMinutes:5, maxRuns:3, enabled:true});
  const bindCalls = r.calls();
  // First admission check passes; the post-claim check sees the revocation.
  r.onCall(n => { if (n === bindCalls + 2) r.sources.set('project:p1', {version:'v1', available:false}); });
  f.due(task);
  await f.work.run(task.id);
  assert.equal(f.calls(), 0);
  assert.equal(task.last.status, 'source_unavailable');
  assert.equal(task.runsStarted || 0, 0, 'not counted toward the run limit');
  const [run] = f.store.state.workflowRuns;
  assert.equal(run.status, 'cancelled');
  assert.equal(run.sourceOutcome, 'source_unavailable');
  assert.equal(run.events.at(-1).type, 'source_unavailable');
  assert.equal(task.enabled, false);
});

test('schedule: a throwing sourceState fails closed as source_unavailable, never failed', async () => {
  const r = registry({'project:p1': {version:'v1', available:true}});
  const f = bench({sourceState:r.sourceState});
  const task = await f.work.saveSchedule({...schedule, enabled:true});
  r.throwOn(true);
  f.due(task);
  await f.work.run(task.id);
  assert.equal(f.calls(), 0);
  assert.equal(task.last.status, 'source_unavailable');
  assert.match(task.last.reason, /Source state could not be checked \(identity probe failed\)/);
  assert.deepEqual(task.last.source, {kind:'source-state', id:'host'});
  assert.equal(task.enabled, false);
});

test('schedule: absent dependency and unbound legacy items behave as before', async () => {
  const plain = bench();
  const task = await plain.work.saveSchedule({...schedule, enabled:true});
  assert.equal(task.sourceBinding, undefined);
  plain.due(task);
  assert.equal((await plain.work.run(task.id)).status, 'complete');
  assert.equal(plain.calls(), 1);

  // A task saved before this change (no binding) runs with the dependency present.
  const r = registry({'project:p1': {version:'v1', available:false}});
  const f = bench({sourceState:r.sourceState});
  f.store.state.schedules = [structuredClone(task)];
  const legacy = f.store.state.schedules[0];
  f.due(legacy);
  assert.equal((await f.work.run(legacy.id)).status, 'complete');
  assert.equal(r.calls(), 0, 'no source check for an unbound item');
});

async function agentFixture({sourceState, workSourceState} = {}) {
  const store = new Store('synthetic'); store.save = async () => {};
  let executions = 0, dispatched = 0;
  const work = new Workbench({store, sourceState:workSourceState, execute:async () => { executions++; return {text:'result', conversationId:'c'}; }});
  const task = await work.saveSchedule({...schedule, enabled:false});
  store.state.settings.agent = {enabled:true, dailyBudget:10};
  const watches = [];
  const agent = new AgentTriggers({store, sourceState, cleanup:() => null, clock:() => new Date('2026-10-15T12:00:00Z'),
    runTask:async (id, extra) => { dispatched++; return work.run(id, true, extra); },
    watch:(folder) => { const w = {folder, closed:false}; watches.push(w); return {on() {}, close() { w.closed = true; }}; },
    setTimer:() => ({}), clearTimer:() => {}});
  const folder = path.join(os.tmpdir(), 'synthetic-watched');
  const trigger = await agent.saveTrigger({name:'Synthetic trigger', folder, taskId:task.id});
  return {store, work, agent, task, folder, trigger, watches, dispatched:() => dispatched, executions:() => executions,
    current:() => agent.triggers().find(t => t.id === trigger.id)};
}

test('trigger: revoke and replace between enable and event; no dispatch, precise inbox reason, re-enable re-binds', async () => {
  const r = registry({'folder:watched': {version:'dev1-ino1', available:true}});
  const f = await agentFixture({sourceState:r.sourceState});
  assert.deepEqual(f.trigger.sourceBinding.sources, [{kind:'folder', id:'watched', version:'dev1-ino1'}]);
  assert.equal(f.agent.watchers.has(f.trigger.id), true);

  r.sources.set('folder:watched', {version:'dev1-ino1', available:false});
  await f.agent.handle(f.trigger, ['a.txt']);
  assert.equal(f.dispatched(), 0);
  let [entry] = f.agent.inbox();
  assert.equal(entry.status, 'source_unavailable');
  assert.match(entry.reason, /folder source "watched" is unavailable/);
  assert.equal(f.trigger.enabled, false);
  assert.equal(f.trigger.needsSourceReview.status, 'source_unavailable');
  assert.equal(f.agent.watchers.has(f.trigger.id), false, 'watcher stopped for review');
  assert.equal(f.agent.runsToday(), 0, 'no budget claimed');

  // Replaced folder identity, then the explicit enable binds the new one.
  r.sources.set('folder:watched', {version:'dev1-ino2', available:true});
  await f.agent.saveTrigger({id:f.trigger.id, name:'Synthetic trigger', folder:f.folder, taskId:f.task.id, enabled:true});
  let trigger = f.current();
  assert.equal(trigger.needsSourceReview, undefined);
  assert.equal(trigger.sourceBinding.sources[0].version, 'dev1-ino2');
  await f.agent.handle(trigger, ['b.txt']);
  assert.equal(f.dispatched(), 1);
  assert.equal(f.agent.inbox()[0].status, 'ran');

  r.sources.set('folder:watched', {version:'dev1-ino3', available:true});
  await f.agent.handle(trigger, ['c.txt']);
  assert.equal(f.dispatched(), 1);
  [entry] = f.agent.inbox();
  assert.equal(entry.status, 'source_changed');
  assert.match(entry.reason, /folder source "watched" was replaced \(bound version dev1-ino2, now dev1-ino3\)/);
  assert.equal(trigger.enabled, false);
  assert.equal(f.agent.inbox().some(item => item.status === 'failed'), false);
});

test('trigger: a source change after the budget claim stops before dispatch; a throwing sourceState fails closed', async () => {
  const r = registry({'folder:watched': {version:'v1', available:true}});
  const f = await agentFixture({sourceState:r.sourceState});
  const after = r.calls();
  r.onCall(n => { if (n === after + 2) r.sources.set('folder:watched', {version:'v2', available:true}); });
  const entry = await f.agent.handle(f.trigger, ['a.txt']);
  assert.equal(f.dispatched(), 0);
  assert.equal(entry.status, 'source_changed');
  assert.equal(f.agent.inbox()[0], entry);
  assert.equal(f.trigger.enabled, false);

  r.onCall(null);
  await f.agent.saveTrigger({id:f.trigger.id, name:'Synthetic trigger', folder:f.folder, taskId:f.task.id, enabled:true});
  r.throwOn(true);
  const thrown = await f.agent.handle(f.current(), ['b.txt']);
  assert.equal(f.dispatched(), 0);
  assert.equal(thrown.status, 'source_unavailable');
  assert.match(thrown.reason, /Source state could not be checked/);
  assert.equal(f.current().enabled, false);
});

test('trigger: absent dependency is unchanged; a task held for source review is reported, not failed', async () => {
  const f = await agentFixture();
  assert.equal(f.trigger.sourceBinding, undefined);
  await f.agent.handle(f.trigger, ['a.txt']);
  assert.equal(f.dispatched(), 1);
  assert.equal(f.agent.inbox()[0].status, 'ran');

  // The trigger has no bound sources, but its task does and the task's source changed.
  const r = registry({'project:p1': {version:'v1', available:true}});
  const g = await agentFixture({workSourceState:r.sourceState});
  await g.work.toggle(g.task.id, true);
  r.sources.set('project:p1', {version:'v2', available:true});
  await g.agent.handle(g.trigger, ['a.txt']);
  assert.equal(g.dispatched(), 1);
  assert.equal(g.executions(), 0);
  assert.equal(g.agent.inbox()[0].status, 'source_changed');
  assert.match(g.agent.inbox()[0].reason, /project source "p1" was replaced/);
  // Next event: the task is waiting for review; nothing is dispatched or claimed.
  const claimed = g.agent.runsToday();
  await g.agent.handle(g.trigger, ['b.txt']);
  assert.equal(g.dispatched(), 1);
  assert.equal(g.agent.inbox()[0].status, 'source_changed');
  assert.match(g.agent.inbox()[0].reason, /waiting for source review/);
  assert.equal(g.agent.runsToday(), claimed);
});

test('binding helpers: digest tampering and malformed descriptors fail closed', async () => {
  const binding = await bindSources(() => [{kind:'project', id:'p1', version:'v1', available:true}], {});
  assert.equal((await checkSources(() => [{kind:'project', id:'p1', version:'v1', available:true}], {sourceBinding:binding})), null);
  const tampered = {...binding, sources:[{kind:'project', id:'p1', version:'v0'}]};
  assert.equal((await checkSources(() => [{kind:'project', id:'p1', version:'v0', available:true}], {sourceBinding:tampered})).status, 'source_changed');
  assert.equal((await checkSources(() => 'nope', {sourceBinding:binding})).status, 'source_unavailable');
  assert.equal((await checkSources(() => [{kind:'project', id:'p1', version:'v1'}], {sourceBinding:binding})).status, 'source_unavailable', 'available must be true');
  assert.equal(await checkSources(undefined, {sourceBinding:binding}), null);
});
