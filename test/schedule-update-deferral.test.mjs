import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Workbench} from '../desktop/workbench.mjs';
import {Store} from '../desktop/store.mjs';
import {UpdateRestartGuard} from '../desktop/update-restart-guard.mjs';

// On 18 Nov the 05:00 adoption run fired the moment an approved update began restarting
// Exomina. The restart guard refused it; the run was logged as failed and moved to the next day.
const schedule={name:'Daily adoption',prompt:'Adopt finished work.',provider:'codex',frequency:'daily',time:new Date('2026-11-18T04:00:00Z').toTimeString().slice(0,5),delivery:'desktop'};
const settle=async done=>{for(let i=0;i<200&&!done();i++)await new Promise(resolve=>setImmediate(resolve));};
const fixture=()=>{
  const store=new Store('synthetic');store.save=async()=>{};
  let now=new Date('2026-11-18T04:18:31Z'),calls=0;
  const guard=new UpdateRestartGuard({launch:async()=>{},finish:()=>{}});
  const reply=async()=>{calls++;return {text:'adopted',conversationId:'run-chat'};};
  // The real guard sits in front of every send, as it does in the desktop host.
  const work=new Workbench({store,now:()=>now,execute:()=>guard.work(reply),updating:()=>guard.handingOver||guard.completed});
  // After the restart a new host process starts with an idle guard and the saved schedules.
  const reopen=()=>new Workbench({store,now:()=>now,execute:reply,updating:()=>false});
  return {store,work,guard,reopen,calls:()=>calls,setNow:value=>{now=new Date(value);}};
};

test('a scheduled run refused by an update restart is handed back and starts after Exomina reopens',async()=>{
  const f=fixture();const t=await f.work.saveSchedule(schedule);t.nextRun='2026-11-18T04:00:00Z';
  f.guard.handingOver=true; // the approved restart began just as the run was sent
  const result=await f.work.run(t.id);
  assert.equal(f.calls(),0,'nothing was sent');
  assert.equal(result.status,'deferred');assert.equal(t.last.status,'deferred');assert.match(t.last.error,/reopens/);
  assert.equal(t.nextRun,'2026-11-18T04:00:00Z','the claim is handed back instead of moving to tomorrow');
  assert.equal(t.enabled,true);assert.equal(t.deferredByUpdate,true);
  assert.equal(f.work.workflows.get(t.last.workflowId).status,'cancelled','the refused attempt does not block the rerun');
  // Exomina reopens 20 minutes after the planned time, past the usual 15-minute window.
  f.setNow('2026-11-18T04:20:30Z');const reopened=f.reopen();
  await reopened.tick();await settle(()=>f.calls()>0&&t.last.status!=='running');
  assert.equal(f.calls(),1);assert.equal(t.last.status,'complete');assert.equal(t.deferredByUpdate,undefined);
  assert.ok(Date.parse(t.nextRun)>Date.parse('2026-11-18T12:00:00Z'),'the next run moves on only after a real start');
});

test('due runs wait while an update restart is under way, then start once Exomina reopens',async()=>{
  const f=fixture();const t=await f.work.saveSchedule(schedule);t.nextRun='2026-11-18T04:00:00Z';
  f.setNow('2026-11-18T04:05:00Z');f.guard.handingOver=true;
  await f.work.tick();await settle(()=>false);
  assert.equal(f.calls(),0);assert.equal(t.last,undefined,'no attempt was made during the restart');assert.equal(t.deferredByUpdate,true);
  f.setNow('2026-11-18T04:30:00Z');const reopened=f.reopen();
  await reopened.tick();await settle(()=>f.calls()>0&&t.last?.status!=='running');
  assert.equal(f.calls(),1);assert.equal(t.last.status,'complete');
});

test('other failures, and manual runs refused by a restart, still fail and move on',async()=>{
  const f=fixture();const t=await f.work.saveSchedule(schedule);t.nextRun='2026-11-18T04:00:00Z';
  f.work.execute=async()=>{throw Error('The selected AI is unavailable.');};
  await f.work.run(t.id);
  assert.equal(t.last.status,'failed');assert.equal(t.deferredByUpdate,undefined);
  assert.ok(Date.parse(t.nextRun)>Date.parse('2026-11-18T12:00:00Z'));
  // A manual run refused by the restart reports the refusal; the owner can run it again after reopening.
  const g=fixture();const m=await g.work.saveSchedule(schedule);g.guard.handingOver=true;
  await g.work.run(m.id,true);
  assert.equal(m.last.status,'failed');assert.match(m.last.error,/after the app reopens/);assert.equal(m.deferredByUpdate,undefined);
  // Without a restart, a run more than 15 minutes late is still reported as missed.
  const h=fixture();const late=await h.work.saveSchedule(schedule);late.nextRun='2026-11-18T04:00:00Z';h.setNow('2026-11-18T04:30:00Z');
  await h.work.tick();assert.equal(late.last.status,'missed');assert.equal(h.calls(),0);
});

test('the desktop scheduler is told when an update restart is under way',async()=>{
  const main=await readFile(new URL('../desktop/main.mjs',import.meta.url),'utf8');
  const updating = main.match(/new Workbench\(\{[^{}]*\bupdating:\s*\(\)\s*=>\s*([^,]+)/);
  assert.match(
    updating?.[1] || '',
    /^restartGuard\.handingOver\s*\|\|\s*restartGuard\.completed\s*$/,
  );
});

const due = Date.parse('2026-06-01T12:00:00Z');
const minute = 60_000;
const scenarios = [
  {name: 'an interval paused at its run limit', action: 'pause', priorRun: true},
  {name: 'a paused one-time task', action: 'pause', once: true},
  {name: 'a resumed interval', action: 'resume'},
  {name: 'an unchanged due interval', action: 'retry'},
];

for (const journal of [false, true]) {
  const mode = journal ? 'journal' : 'snapshot';
  for (const scenario of scenarios) {
    test(mode + ' update handover with ' + scenario.name, {timeout: 10_000}, async t => {
      const dir = await mkdtemp(join(tmpdir(), 'exomina-schedule-handover-'));
      t.after(() => rm(dir, {recursive: true, force: true}));
      const open = async () => {
        const store = new Store(dir, {journal});
        await store.init();
        assert.equal(store.recovery, undefined);
        return store;
      };
      const store = await open();
      let clock = due - 60 * minute;
      const now = () => new Date(clock);
      const initial = new Workbench({store, now, execute: async () => ({
        text: 'Previous report.',
      })});
      const timing = scenario.once
        ? {frequency: 'once', onceAt: new Date(due).toISOString()}
        : {frequency: 'interval', intervalMinutes: 60, maxRuns: 2};
      const task = await initial.saveSchedule({...schedule, ...timing});
      if (scenario.priorRun) {
        await initial.run(task.id, true);
      }
      const original = (await open()).state.schedules.find(item => item.id === task.id);
      assert.equal(Date.parse(original.nextRun), due);

      const arrived = Promise.withResolvers();
      const release = Promise.withResolvers();
      const guard = new UpdateRestartGuard({launch: async () => {}, finish() {}});
      const starts = [];
      const execute = async () => {
        starts.push(clock);
        return {text: 'Example report.'};
      };
      const work = new Workbench({store, now, execute: async () => {
        arrived.resolve();
        await release.promise;
        return guard.work(execute);
      }});
      clock = due;
      const pending = work.run(task.id);
      let result, changedNextRun;
      try {
        await Promise.race([
          arrived.promise,
          pending.then(() => assert.fail('The due occurrence did not reach dispatch.')),
        ]);
        clock += 5 * minute;
        if (scenario.action !== 'retry') {
          await work.toggle(task.id, false);
        }
        if (scenario.action === 'resume') {
          await work.toggle(task.id, true);
        }
        changedNextRun = task.nextRun;
        await guard.run(null);
      } finally {
        release.resolve();
        result = await pending;
      }

      assert.deepEqual(starts, []);
      assert.equal(work.busy.size, 0);
      const persisted = await open();
      const saved = persisted.state.schedules.find(item => item.id === task.id);
      const cancelled = persisted.state.workflowRuns.at(-1);
      assert.equal(cancelled.status, 'cancelled');
      assert.equal(cancelled.planned, original.nextRun);
      assert.equal(cancelled.conversationId, undefined);
      assert.equal(cancelled.finishedAt, new Date(clock).toISOString());
      assert.equal(saved.runsStarted, original.runsStarted);

      if (scenario.action === 'retry') {
        assert.equal(saved.enabled, true);
        assert.equal(saved.nextRun, original.nextRun);
        assert.equal(saved.deferredByUpdate, true);
        assert.equal(saved.last.status, 'deferred');
        assert.equal(result.status, 'deferred');
        assert.equal(cancelled.events.at(-1).type, 'deferred_for_update');
      } else {
        assert.equal(saved.enabled, scenario.action === 'resume');
        assert.equal(saved.nextRun, changedNextRun);
        assert.equal(saved.deferredByUpdate, undefined);
        assert.deepEqual(saved.last, original.last);
        assert.equal(result.status, 'cancelled');
        assert.equal(cancelled.events.at(-1).type, 'cancelled');
      }

      const reopened = new Workbench({store: persisted, now, execute});
      clock = due + 20 * minute;
      await reopened.run(saved.id);
      assert.deepEqual(starts, scenario.action === 'retry' ? [clock] : []);
      if (scenario.action === 'resume') {
        clock = Date.parse(changedNextRun);
        await reopened.run(saved.id);
        await reopened.run(saved.id);
        assert.deepEqual(starts, [clock]);
        assert.equal(persisted.state.workflowRuns.at(-1).planned, changedNextRun);
      }
    });
  }
}

const scheduleChanges = [
  ['edit', async (work, task) => {
    await work.saveSchedule({...task, intervalMinutes: 120});
    return [];
  }],
  ['pause and rearm', async (work, task, open) => {
    await work.toggle(task.id, false);
    const paused = (await open()).state.schedules[0];
    await work.toggle(task.id, true);
    return [paused];
  }],
  ['remove and restore', async (work, task, open) => {
    await work.remove('schedules', task.id);
    const legacy = await open();
    const archived = legacy.state.automationArchives[0].definition;
    const savedDefinition = {...archived};
    // Earlier builds also saved the live deferral in the archive.
    archived.deferredByUpdate = true;
    await legacy.save();
    const restoredWork = new Workbench({store: await open(), now: work.now});
    await restoredWork.restoreSchedule(task.id);
    const restored = (await open()).state.schedules[0];
    await restoredWork.toggle(task.id, true);
    return [savedDefinition, restored];
  }],
  ['no change', async () => []],
];

for (const journal of [false, true]) {
  const mode = journal ? 'journal' : 'snapshot';
  for (const [action, change] of scheduleChanges) {
    test(mode + ' saved update deferral after ' + action, async t => {
      const dir = await mkdtemp(join(tmpdir(), 'exomina-schedule-deferral-'));
      t.after(() => rm(dir, {recursive: true, force: true}));
      const open = async () => {
        const store = new Store(dir, {journal});
        await store.init();
        assert.equal(store.recovery, undefined);
        return store;
      };
      const starts = [];
      let clock = due - 60 * minute;
      const now = () => new Date(clock);
      const execute = async () => {
        starts.push(clock);
        return {text: 'Example report.'};
      };
      const guard = new UpdateRestartGuard({launch: async () => {}, finish() {}});
      const original = new Workbench({
        store: await open(), now, execute: () => guard.work(execute),
        updating: () => guard.handingOver || guard.completed,
      });
      const task = await original.saveSchedule({
        ...schedule, frequency: 'interval', intervalMinutes: 60, maxRuns: 2,
      });

      clock = due;
      await guard.run(null);
      await original.tick();
      assert.deepEqual(starts, []);
      const saved = await open();
      assert.equal(saved.state.schedules[0].nextRun, new Date(due).toISOString());
      assert.equal(saved.state.schedules[0].deferredByUpdate, true);

      clock += 5 * minute;
      const afterHandover = new Workbench({store: saved, now, execute});
      const retired = await change(afterHandover, saved.state.schedules[0], open);
      const store = await open();
      const scheduled = store.state.schedules[0];
      const untouched = action === 'no change';
      assert.equal(scheduled.id, task.id);
      if (untouched) {
        assert.equal(scheduled.nextRun, task.nextRun);
      } else {
        assert.notEqual(scheduled.nextRun, task.nextRun);
      }

      const savedDeferral = scheduled.deferredByUpdate ?? null;
      clock = Date.parse(scheduled.nextRun) + 20 * minute;
      const reopened = new Workbench({store, now, execute});
      const run = t.mock.method(reopened, 'run');
      await reopened.tick();
      await Promise.all(run.mock.calls.map(call => call.result));
      await reopened.tick();

      const persisted = await open();
      const final = persisted.state.schedules[0];
      const observation = {
        retiredMarkers: retired.map(task => task.deferredByUpdate ?? null),
        savedDeferral,
        starts: starts.length,
        status: final.last?.status,
        workflows: (persisted.state.workflowRuns || []).length,
      };
      t.diagnostic(JSON.stringify(observation));
      assert.deepEqual(observation, {
        retiredMarkers: retired.map(() => null),
        savedDeferral: untouched ? true : null,
        starts: untouched ? 1 : 0,
        status: untouched ? 'complete' : 'missed',
        workflows: untouched ? 1 : 0,
      });
      assert.equal(final.deferredByUpdate, undefined);
      assert.ok(Date.parse(final.nextRun) > clock);
      if (untouched) {
        assert.equal(persisted.state.workflowRuns[0].planned, task.nextRun);
      }
    });
  }
}
