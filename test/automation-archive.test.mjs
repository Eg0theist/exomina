import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../desktop/store.mjs';
import {Workbench} from '../desktop/workbench.mjs';
import {AgentTriggers} from '../desktop/agent-triggers.mjs';
async function fixture(t,{journal=false}={}){
 const dir=await mkdtemp(path.join(os.tmpdir(),'automation-archive-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const reopen=async()=>{
   const store=new Store(dir,{journal});
   await store.init();
   return store;
 };
 const store=await reopen();
 const work=new Workbench({store,execute:async()=>({text:'result'})});
 const task=await work.saveSchedule({name:'Task',prompt:'Report',provider:'codex',frequency:'daily',time:'09:00'});
 const agent=new AgentTriggers({store,runTask:async()=>{},watch:()=>({on(){},close(){}})});
 t.after(()=>agent.stop());
 const trigger=await agent.saveTrigger({name:'Trigger',folder:dir,taskId:task.id,enabled:false});
 return {dir,store,work,task,agent,trigger,reopen};
}
test('schedule archive survives reopen, retains revision/history and restores disabled',async t=>{
 const f=await fixture(t);await f.work.run(f.task.id,true);
 const before=JSON.parse(JSON.stringify(f.task));
 await f.work.remove('schedules',f.task.id);
 const reopened=new Store(f.dir);await reopened.init();
 const w=new Workbench({store:reopened,execute:async()=>{throw Error('must not execute');}});
 assert.deepEqual(w.listArchives()[0].definition,before);
 assert.equal(w.listArchives()[0].history.length,1);
 const restored=await w.restoreSchedule(f.task.id);
 assert.deepEqual(restored,{...before,enabled:false});
 assert.equal(reopened.state.agentTriggers[0].enabled,false);
});
test('schedule restore refuses conflicts, running work and unresolved runs; permanent delete removes archive',async t=>{
 const f=await fixture(t);await f.work.remove('schedules',f.task.id);
 f.store.state.schedules.push(f.task);
 await assert.rejects(f.work.restoreSchedule(f.task.id),/exists/);
 f.store.state.schedules=[];f.work.busy.add(f.task.id);
 await assert.rejects(f.work.restoreSchedule(f.task.id),/finish/);f.work.busy.clear();
 f.store.state.workflowRuns=[{id:'pending',taskId:f.task.id,status:'generating'}];
 await assert.rejects(f.work.restoreSchedule(f.task.id),/unfinished/);
 f.store.state.workflowRuns=[];
 await f.work.permanentlyDeleteSchedule(f.task.id);assert.equal(f.work.listArchives().length,0);
});
test('trigger archive retains version and history; restore is disabled and refuses conflicts/running work',async t=>{
 const f=await fixture(t);
 f.store.state.agentInbox=[{id:'result',triggerId:f.trigger.id,status:'ran'}];
 await f.agent.removeTrigger(f.trigger.id);
 assert.equal(f.agent.listArchives()[0].history.length,1);
 const restored=await f.agent.restoreTrigger(f.trigger.id);
 assert.equal(restored.enabled,false);assert.equal(restored.version,f.trigger.version);
 await assert.rejects(f.agent.restoreTrigger(f.trigger.id),/exists/);
 await f.agent.removeTrigger(f.trigger.id);
 f.store.state.agentInbox.push({triggerId:f.trigger.id,status:'running'});
 await assert.rejects(f.agent.restoreTrigger(f.trigger.id),/finish/);
 f.store.state.agentInbox.pop();
 await f.agent.permanentlyDeleteTrigger(f.trigger.id);
 assert.equal(f.agent.listArchives().length,0);assert.equal(f.agent.inbox().length,0);
});

test('archives bound count, history and age without touching active definitions',async()=>{
 const {archive,archives,ARCHIVE_AGE_MS}=await import('../desktop/automation-archive.mjs');
 const state={schedules:[{id:'active'}]},now=Date.now();
 for(let i=0;i<110;i++)archive(state,'schedules',{id:String(i)},Array.from({length:250},(_,id)=>({id})),now);
 assert.equal(state.automationArchives.length,100);assert.equal(archives(state,'schedules',now)[0].history.length,200);
 assert.equal(archives(state,'schedules',now+ARCHIVE_AGE_MS+1).length,0);
 archive(state,'triggers',{id:'new'},[],now+ARCHIVE_AGE_MS+1);
 assert.equal(state.automationArchives.length,1);assert.deepEqual(state.schedules,[{id:'active'}]);
});

const runLimit=200;
const noticeLimit=20;
const recordedAt='2026-11-18T09:00:00.000Z';

function workflowRun(id,taskId,status='complete') {
  return {
    id, taskId, name:`Report ${id}`, status, startedAt:recordedAt, events:[],
    delivery:status==='ready'
      ? {channel:'discord', recipient:'synthetic', status:'unknown'}
      : {channel:'desktop', recipient:'', status:'not_required'}
  };
}

function inboxRow(id,triggerId,status='ran') {
  return {id, triggerId, triggerName:`Trigger ${triggerId}`, at:recordedAt, status};
}

function notice(id,triggerId) {
  return {...inboxRow(id,triggerId,'failed'), observation:{kind:'unnamed'}};
}

for (const journal of [false,true]) {
  const mode=journal?'Journal':'Snapshot';

  test(`${mode}: schedule restore at capacity keeps all unresolved runs`,async t=>{
    const f=await fixture(t,{journal});
    f.store.state.workflowRuns=[workflowRun('archived',f.task.id)];
    await f.work.remove('schedules',f.task.id);
    const active=Array.from({length:runLimit},(_,i)=>workflowRun(`run-${i}`,`task-${i}`,'ready'));
    f.store.state.workflowRuns=active;
    await f.store.save();

    assert.equal((await f.work.restoreSchedule(f.task.id)).enabled,false);
    const rows=f.work.view().workflowRuns;
    t.diagnostic(`Scheduled runs after restore: ${rows.length}/${runLimit}`);
    assert.equal(rows.length,runLimit);
    assert.deepEqual(rows,active);
    assert.deepEqual((await f.reopen()).state.workflowRuns,active);
  });

  test(`${mode}: schedule restore keeps live order and the current copy`,async t=>{
    const f=await fixture(t,{journal});
    const older=workflowRun('archived-only',f.task.id);
    const saved=workflowRun('shared',f.task.id);
    f.store.state.workflowRuns=[older,saved];
    await f.work.remove('schedules',f.task.id);
    const copy={...saved,name:'Current report metadata'};
    const active=workflowRun('active','other','ready');
    const recent=workflowRun('recent','new');
    f.store.state.workflowRuns=[active,copy,recent];

    await f.work.restoreSchedule(f.task.id);
    const expected=[older,active,copy,recent];
    assert.deepEqual(f.work.view().workflowRuns.map(row=>row.id),expected.map(row=>row.id));
    assert.deepEqual((await f.reopen()).state.workflowRuns,expected);
  });

  test(`${mode}: trigger restore keeps current report and notice slots`,async t=>{
    const f=await fixture(t,{journal});
    f.store.state.agentInbox=[notice('archived-notice',f.trigger.id),
      inboxRow('archived-report',f.trigger.id)];
    await f.agent.removeTrigger(f.trigger.id);
    const notices=Array.from({length:noticeLimit},(_,i)=>notice(`notice-${i}`,'other'));
    const recent=Array.from({length:runLimit-1},(_,i)=>inboxRow(`result-${i}`,'other'));
    const running=inboxRow('running','other','running');
    const active=[recent[0],...notices,...recent.slice(1),running];
    f.store.state.agentInbox=active;
    await f.store.save();

    assert.equal((await f.agent.restoreTrigger(f.trigger.id)).enabled,false);
    const rows=f.agent.inbox();
    const observed=rows.filter(row=>row.observation).length;
    t.diagnostic(`Trigger inbox after restore: ${rows.length-observed} reports, ${observed} notices`);
    assert.equal(observed,noticeLimit);
    assert.equal(rows.length-observed,runLimit);
    assert.equal(rows.at(-1),running);
    assert.deepEqual(rows,active);
    assert.deepEqual((await f.reopen()).state.agentInbox,active);
  });

  test(`${mode}: trigger restore appends older rows and honors current feedback`,async t=>{
    const f=await fixture(t,{journal});
    const saved=inboxRow('shared',f.trigger.id);
    const older=[notice('archived-notice',f.trigger.id),inboxRow('archived',f.trigger.id)];
    f.store.state.agentInbox=[saved,...older];
    await f.agent.removeTrigger(f.trigger.id);
    const current={...saved,feedback:false};
    const recent=inboxRow('recent','other');
    f.store.state.agentInbox=[recent,current];

    await f.agent.restoreTrigger(f.trigger.id);
    const expected=[recent,current,...older];
    assert.deepEqual(f.agent.view().inbox,expected);
    assert.deepEqual((await f.reopen()).state.agentInbox,expected);
  });
}

test('trigger archive captures the newest records within its history cap',async t=>{
  const f=await fixture(t);
  const reports=Array.from({length:runLimit},(_,i)=>inboxRow(`report-${i}`,f.trigger.id));
  const notices=Array.from({length:noticeLimit},(_,i)=>notice(`notice-${i}`,f.trigger.id));
  const history=[reports[0],...notices,...reports.slice(1)];
  f.store.state.agentInbox=history;

  await f.agent.removeTrigger(f.trigger.id);
  const [{history:saved}]=f.agent.listArchives();
  t.diagnostic(`First archived trigger entry: ${saved[0].id}; ${saved.length} entries`);
  assert.equal(saved.length,runLimit);
  assert.deepEqual(saved.map(row=>row.id),history.slice(0,runLimit).map(row=>row.id));
});

test('schedule restore cannot overwrite a legacy ledger over capacity with unresolved runs',
  async t=>{
    const f=await fixture(t);
    await f.work.remove('schedules',f.task.id);
    const active=Array.from({length:runLimit+1},(_,i)=>workflowRun(`run-${i}`,`task-${i}`,'ready'));
    f.store.state.workflowRuns=active;
    await f.store.save();
    const writes=f.store.completedWrites;

    await assert.rejects(f.work.restoreSchedule(f.task.id),/Resolve unfinished workflow runs/);
    assert.equal(f.store.completedWrites,writes);
    assert.equal(f.work.listArchives()[0].id,f.task.id);
    assert.deepEqual(f.store.state.schedules,[]);
    assert.equal(f.store.state.workflowRuns,active);
  });
