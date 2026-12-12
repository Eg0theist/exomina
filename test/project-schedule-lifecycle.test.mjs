import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, readFile, mkdir, writeFile} from 'node:fs/promises';
import {watch as fsWatch} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../desktop/store.mjs';
import {Workbench} from '../desktop/workbench.mjs';
import {AgentTriggers} from '../desktop/agent-triggers.mjs';
import {durableReplace} from '../desktop/durable-state.mjs';

const schedule = projectId => ({name:'Synthetic project task',prompt:'Review synthetic project work.',provider:'fixture',frequency:'interval',intervalMinutes:5,maxRuns:10,delivery:'desktop',projectId});
const test = (name, run) => nodeTest(name, {timeout:10000}, run);
const turn = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {let resolve; const promise=new Promise(yes=>{resolve=yes;});return {promise,resolve};};
const waitFor = async predicate => {
  const deadline=Date.now()+5000;
  while(!predicate()) {assert.ok(Date.now()<deadline,'synthetic operation did not settle');await new Promise(resolve=>setTimeout(resolve,2));}
};

async function fixture(t, {journal=false, decisions=()=>null}={}) {
  const dir = await mkdtemp(path.join(os.tmpdir(),'exomina-project-schedule-'));
  let intercept=null;
  const store = new Store(dir,{journal,writeState:async(file,data)=>{
    const write=()=>durableReplace(file,data);
    if(intercept)await intercept(write);else await write();
  }});
  let calls=0, agent;
  let work;
  t.after(async()=>{agent?.stop();work?.stop();await store.queue?.catch(()=>{});assert.equal(path.dirname(dir),os.tmpdir());await rm(dir,{recursive:true,force:true});});
  await store.init();
  const events=[],watches=[],jobs=new Map();
  const now=new Date('2026-10-15T12:00:00Z');
  work = new Workbench({store,now:()=>now,emit:event=>events.push(event),tasksChanged:()=>agent?.refresh(),execute:async request=>{
    calls++;
    // The provider boundary is controlled. Main's missing-project rejection is
    // represented here; no provider or account is contacted by these tests.
    if(request.projectId&&!work.project(request.projectId))throw Error('Project not found.');
    return {text:'Synthetic result',conversationId:'synthetic-result'};
  }});
  const project=await work.saveProject({name:'Synthetic project',instructions:'Synthetic instructions'});
  const task=await work.saveSchedule(schedule(project.id));
  store.state.settings.agent={enabled:true,dailyBudget:10};
  agent=new AgentTriggers({store,decisions,cleanup:()=>null,clock:()=>now,emit:event=>events.push(event),runTask:(id,extra)=>work.run(id,true,extra),
    watch:(folder,options,callback)=>{const entry={callback,closed:false,handlers:{}};watches.push(entry);return {on:(type,fn)=>{entry.handlers[type]=fn;},close:()=>{entry.closed=true;}};},
    setTimer:fn=>{const key={};jobs.set(key,fn);return key;},clearTimer:key=>jobs.delete(key)});
  const trigger=await agent.saveTrigger({name:'Synthetic folder event',folder:path.join(dir,'watched'),taskId:task.id});
  return {dir,store,work,project,task,agent,trigger,calls:()=>calls,now,events,watches,jobs,setIntercept:value=>{intercept=value;}};
}

async function orphan(f) {
  // A legacy persisted library can contain a task referencing a deleted project.
  f.store.state.projects=[];
  await f.store.save();
  f.agent.refresh();
}

test('project removal rejects linked schedules without mutating their project or history',async t=>{
  const f=await fixture(t);
  const before=structuredClone(f.store.state);
  const result=await Promise.allSettled([f.work.remove('projects',f.project.id)]);
  t.diagnostic(JSON.stringify({removal:result[0].status,projects:f.store.state.projects.length,linkedSchedules:f.store.state.schedules.filter(task=>task.projectId===f.project.id).length}));
  assert.equal(result[0].status,'rejected');
  assert.match(result[0].reason.message,/scheduled task|schedule/i);
  assert.deepEqual(f.store.state,before);
});

test('missing-project manual starts leave execution, workflow and interval budget untouched',async t=>{
  const f=await fixture(t);await orphan(f);
  const before=structuredClone(f.store.state);
  await f.work.run(f.task.id,true).catch(()=>{});
  t.diagnostic(JSON.stringify({executeCalls:f.calls(),runsStarted:f.task.runsStarted||0,workflowRuns:f.work.workflows.runs().length,last:f.task.last?.status}));
  assert.equal(f.calls(),0);
  assert.deepEqual(f.store.state,before);
  assert.equal(f.work.busy.size,0);
});

test('missing-project folder events create no claims or budget charge',async t=>{
  const f=await fixture(t);await orphan(f);
  const before=structuredClone(f.store.state);
  await f.agent.handle(f.trigger,['synthetic.txt']);
  t.diagnostic(JSON.stringify({watchers:f.agent.watchers.size,executeCalls:f.calls(),budget:f.agent.runsToday(),inbox:f.store.state.agentInbox?.length||0}));
  assert.equal(f.agent.watchers.size,0);
  assert.equal(f.calls(),0);
  assert.deepEqual(f.store.state,before);
});

test('repeated due ticks leave a missing-project interval unclaimed and explain its dependency',async t=>{
  const f=await fixture(t);await orphan(f);
  f.task.nextRun=new Date(+f.now-1000).toISOString();await f.store.save();
  const before=structuredClone(f.store.state);
  for(let index=0;index<3;index++){
    await f.work.tick();
    await waitFor(()=>!f.work.busy.size);
    f.now.setMinutes(f.now.getMinutes()+5);
  }
  t.diagnostic(JSON.stringify({executeCalls:f.calls(),runsStarted:f.task.runsStarted||0,workflowRuns:f.work.workflows.runs().length}));
  assert.equal(f.calls(),0);
  assert.deepEqual(f.store.state,before);
  assert.equal(f.work.view().schedules[0].projectMissing,true);
});

for(const enabled of [false,true]) {
  test('linked '+(enabled?'enabled':'paused')+' schedules block removal before changing chats or saved state',async t=>{
    const f=await fixture(t);f.task.enabled=enabled;
    const chat=f.store.create('fixture');chat.projectId=f.project.id;chat.sessions={fixture:'synthetic-session'};
    f.task.last={status:'complete',conversationId:chat.id};f.task.runsStarted=2;
    await f.store.save();
    const before=structuredClone(f.store.state),disk=await readFile(path.join(f.dir,'state.json'),'utf8');
    f.setIntercept(()=>assert.fail('refusal must not write'));
    await assert.rejects(f.work.remove('projects',f.project.id),/Synthetic project task.*another project or No project/);
    assert.deepEqual(f.store.state,before);
    assert.equal(await readFile(path.join(f.dir,'state.json'),'utf8'),disk);
    assert.equal(f.calls(),0);
  });
}

test('unreferenced project removal retains ordinary chat detachment and unrelated schedules',async t=>{
  const f=await fixture(t),other=await f.work.saveProject({name:'Unreferenced project',instructions:''});
  const chat=f.store.create('fixture');chat.projectId=other.id;chat.sessions={fixture:'synthetic-session'};
  const task=structuredClone(f.task),trigger=structuredClone(f.trigger);
  await f.work.remove('projects',other.id);
  assert.equal(f.work.project(other.id),undefined);assert.equal(chat.projectId,undefined);assert.deepEqual(chat.sessions,{});
  assert.deepEqual(f.store.state.schedules,[task]);assert.deepEqual(f.store.state.agentTriggers,[trigger]);
  assert.equal(f.agent.watchers.size,1);
  const reopened=new Store(f.dir);await reopened.init();assert.equal(reopened.conversation(chat.id).projectId,undefined);
});

test('invalid task assignment is rejected in the service before replacing a task or writing',async t=>{
  const f=await fixture(t),before=structuredClone(f.store.state);
  f.setIntercept(()=>assert.fail('invalid assignment must not write'));
  for(const input of [schedule('missing-project'),{...f.task,projectId:'missing-project'}])
    await assert.rejects(f.work.saveSchedule(input),/project is missing/);
  assert.deepEqual(f.store.state,before);assert.equal(f.agent.watchers.size,1);
});

test('an orphan can be paused, but cannot be resumed or resaved with the missing assignment',async t=>{
  const f=await fixture(t);await orphan(f);
  await f.work.toggle(f.task.id,false);const before=structuredClone(f.store.state);
  await assert.rejects(f.work.toggle(f.task.id,true),/project is missing/);
  await assert.rejects(f.work.saveSchedule({...f.task,name:'Still missing'}),/project is missing/);
  await assert.rejects(f.work.run(f.task.id,true),/project is missing/);
  assert.deepEqual(f.store.state,before);assert.equal(f.calls(),0);assert.equal(f.agent.watchers.size,0);
});

for(const project of ['none','existing'])for(const enabled of [false,true]) {
  test('repair to '+project+' project preserves '+(enabled?'enabled':'paused')+' intent, history and run allowance without replay',async t=>{
    const f=await fixture(t);await orphan(f);f.task.enabled=enabled;f.task.runsStarted=3;
    f.task.last={status:'complete',conversationId:'earlier-result'};
    f.task.nextRun=new Date(+f.now-60000).toISOString();
    const target=project==='existing'?await f.work.saveProject({name:'Replacement project',instructions:''}):null;
    const item=await f.work.saveSchedule({...f.task,projectId:target?.id||''});
    assert.equal(item.projectId,target?.id||'');assert.equal(item.enabled,enabled);
    assert.equal(item.runsStarted,3);assert.deepEqual(item.last,f.task.last);
    assert.equal(Date.parse(item.nextRun),+f.now+5*60000);
    assert.equal(f.work.view().schedules[0].projectMissing,false);assert.equal(Object.hasOwn(item,'projectMissing'),false);
    await f.work.tick();assert.equal(f.calls(),0);assert.equal(f.agent.watchers.size,1);
    const reopened=new Store(f.dir);await reopened.init();
    assert.equal(reopened.state.schedules[0].projectId,item.projectId);assert.equal(reopened.state.schedules[0].enabled,enabled);
    assert.equal(Object.hasOwn(reopened.state.schedules[0],'projectMissing'),false);
    // Paused schedules deliberately remain runnable from explicit/manual and
    // folder requests; missing dependency, rather than pause, is the barrier.
    await f.agent.handle(f.trigger,['new-after-repair.txt']);assert.equal(f.calls(),1);
    assert.equal(item.runsStarted,4);assert.equal(item.enabled,enabled);
  });
}

test('repair does not reset an exhausted loop or bypass recovered-history/workflow guards',async t=>{
  const f=await fixture(t);await orphan(f);f.task.runsStarted=f.task.maxRuns;
  const repaired=await f.work.saveSchedule({...f.task,projectId:''});assert.equal(repaired.enabled,false);
  await assert.rejects(f.work.run(repaired.id,true),/run limit/);assert.equal(f.calls(),0);
  repaired.runsStarted=2;repaired.recoveryRequired=true;
  await assert.rejects(f.work.saveSchedule({...repaired}),/recovered delivery history/);
  repaired.recoveryRequired=false;f.work.workflows.begin(repaired,repaired.nextRun);
  await assert.rejects(f.work.run(repaired.id,true),/unfinished workflow/);assert.equal(f.calls(),0);
});

for(const journal of [false,true]) {
  test('legacy missing project remains blocked through '+(journal?'journal':'snapshot')+' reopen and service start',async t=>{
    const f=await fixture(t,{journal});await orphan(f);
    f.task.nextRun=new Date(+f.now-1000).toISOString();await f.store.save();
    if(journal)assert.ok(f.store.journalAppends>0,'qualification must use real journal appends');
    const reopened=new Store(f.dir,{journal});await reopened.init();
    const before=structuredClone(reopened.state.schedules),seen=[];
    const work=new Workbench({store:reopened,now:()=>f.now,execute:async()=>assert.fail('orphan must not execute')});
    const agent=new AgentTriggers({store:reopened,runTask:()=>assert.fail('orphan must not dispatch'),watch:folder=>{seen.push(folder);return {on(){},close(){}};}});
    t.after(()=>{work.stop();agent.stop();});
    await work.start();work.stop();agent.start();await turn();
    await work.tick();
    assert.deepEqual(reopened.state.schedules,before);assert.equal(work.view().schedules[0].projectMissing,true);
    assert.equal(agent.view().triggers[0].projectMissing,true);assert.equal(agent.view().triggers[0].taskMissing,false);
    assert.deepEqual(seen,[]);assert.equal(work.workflows.runs().length,0);assert.equal(agent.runsToday(),0);
    assert.equal(reopened.state.schedules[0].enabled,true);
  });
}

for(const verdict of [{abstained:true},{abstained:false,answer:false,tier:1}])for(const change of ['missing','edited']) {
  test('a '+change+' project/task during inference rejects a late '+(verdict.abstained?'start':'skip')+' decision without a claim',async t=>{
    const answer=deferred(),f=await fixture(t,{decisions:()=>({ask:()=>answer.promise})});
    const pending=f.agent.handle(f.trigger,['before-change.txt']);
    if(change==='missing')await orphan(f);else await f.work.saveSchedule({...f.task,prompt:'New synthetic instructions',projectId:''});
    const before=structuredClone(f.store.state);
    answer.resolve(verdict);assert.equal(await pending,null);
    assert.deepEqual(f.store.state,before);assert.equal(f.calls(),0);
  });
}

test('task reassignment discards buffered names, stale timers and old native callbacks without pausing the trigger',async t=>{
  const f=await fixture(t),old=f.watches[0];
  f.agent.noticed(f.trigger.id,'before-edit.txt');const timer=[...f.jobs.values()][0];assert.equal(f.jobs.size,1);
  await f.work.saveSchedule({...f.task,projectId:''});
  const replacement=f.agent.watchers.get(f.trigger.id);
  assert.equal(old.closed,true);assert.equal(f.jobs.size,0);assert.equal(f.trigger.enabled,true);
  old.callback('change','stale-native.txt');old.handlers.error(Error('Synthetic retired error'));timer();await turn();
  assert.equal(f.agent.watchers.get(f.trigger.id),replacement);assert.equal(f.jobs.size,0);
  assert.equal(f.agent.runsToday(),0);assert.equal(f.agent.inbox().length,0);assert.equal(f.calls(),0);
  f.watches.at(-1).callback('change','after-edit.txt');assert.equal(f.jobs.size,1);
  const job=[...f.jobs.values()][0];job();
  await waitFor(()=>!f.work.busy.size&&!f.agent.inbox().some(item=>item.status==='running'));
  assert.equal(f.calls(),1);assert.deepEqual(f.agent.inbox()[0].files,['after-edit.txt']);
});

test('an enabled trigger cannot be saved for an orphan task, including after awaited cleanup',async t=>{
  const f=await fixture(t);await orphan(f);
  const before=structuredClone(f.store.state.agentTriggers);
  await assert.rejects(f.agent.saveTrigger({...f.trigger}),/project is missing/);
  assert.deepEqual(f.store.state.agentTriggers,before);
  const disabled=await f.agent.saveTrigger({...f.trigger,enabled:false});assert.equal(disabled.enabled,false);assert.equal(f.agent.watchers.size,0);
  // Restore the original project only to enter cleanup, then remove the
  // dependency while cleanup waits. A stale trigger edit must not enable it.
  f.store.state.projects=[f.project];
  const entered=deferred(),release=deferred();
  f.agent.cleanup=()=>({forgetSource:async()=>{entered.resolve();await release.promise;}});
  const pending=f.agent.saveTrigger({...disabled,condition:'Changed synthetic filter',enabled:true});
  const rejected=assert.rejects(pending,/project is missing/);
  try {await entered.promise;await orphan(f);release.resolve();await rejected;assert.equal(f.store.state.agentTriggers[0],disabled);}
  finally {release.resolve();await rejected;}
});

for(const first of ['assignment','removal']) {
  test('a held '+first+' save cannot commit an orphan during a simultaneous project mutation',async t=>{
    const f=await fixture(t),target=await f.work.saveProject({name:'Race target',instructions:''});
    const entered=deferred(),release=deferred();let writes=0;
    f.setIntercept(async write=>{writes++;entered.resolve();await release.promise;await write();});
    const pending=first==='assignment'?f.work.saveSchedule({...f.task,projectId:target.id}):f.work.remove('projects',target.id);
    try {
      await entered.promise;
      if(first==='assignment')await assert.rejects(f.work.remove('projects',target.id),/scheduled task/);
      else await assert.rejects(f.work.saveSchedule({...f.task,projectId:target.id}),/project is missing/);
      release.resolve();await pending;assert.equal(writes,1);
      const reopened=new Store(f.dir);await reopened.init();
      for(const task of reopened.state.schedules)assert.ok(!task.projectId||reopened.state.projects.some(project=>project.id===task.projectId));
      assert.equal(f.calls(),0);assert.equal(f.work.view().schedules[0].projectMissing,false);
    } finally {release.resolve();await pending;}
  });
}

test('project removal is refused while a valid workflow claim waits for persistence',async t=>{
  const f=await fixture(t),entered=deferred(),release=deferred();let first=true;
  f.setIntercept(async write=>{if(first){first=false;entered.resolve();await release.promise;}await write();});
  const pending=f.work.run(f.task.id,true);
  try {
    await entered.promise;assert.equal(f.calls(),0);
    await assert.rejects(f.work.remove('projects',f.project.id),/scheduled task/);
    assert.equal(f.work.project(f.project.id),f.project);
    release.resolve();const result=await pending;assert.equal(result.status,'complete');assert.equal(f.calls(),1);
    const reopened=new Store(f.dir);await reopened.init();assert.equal(reopened.state.projects[0].id,f.project.id);
    assert.equal(reopened.state.schedules[0].runsStarted,1);
  } finally {release.resolve();await pending;}
});

test('a dependency replaced outside the project service after a durable claim closes that claim without executing',async t=>{
  const f=await fixture(t),entered=deferred(),release=deferred();let first=true;
  f.setIntercept(async write=>{await write();if(first){first=false;entered.resolve();await release.promise;}});
  const pending=f.work.run(f.task.id,true);
  try {
    await entered.promise;f.store.state.projects=[];f.agent.refresh();release.resolve();
    const result=await pending;assert.equal(result.status,'failed');assert.match(result.error,/project is missing/);
    assert.equal(f.calls(),0);assert.equal(f.task.runsStarted,1);assert.equal(f.work.busy.size,0);
    assert.equal(f.work.workflows.runs()[0].status,'failed');
    const reopened=new Store(f.dir);await reopened.init();
    assert.equal(reopened.state.workflowRuns[0].status,'failed');assert.equal(reopened.state.schedules[0].runsStarted,1);
    assert.equal(reopened.state.projects.length,0);
  } finally {release.resolve();await pending;}
});

for(const journal of [false,true]) {
  test('a held '+(journal?'journal':'snapshot')+' folder claim is cancelled when its task is reassigned before acknowledgement',async t=>{
    const f=await fixture(t,{journal}),entered=deferred(),release=deferred();let first=true;
    if(journal){const pass=f.store.journalPass.bind(f.store);f.store.journalPass=async(...args)=>{if(first){first=false;entered.resolve();await release.promise;}return pass(...args);};}
    else f.setIntercept(async write=>{if(first){first=false;entered.resolve();await release.promise;}await write();});
    const pending=f.agent.handle(f.trigger,['before-reassignment.txt']);let edit;
    try {
      await entered.promise;edit=f.work.saveSchedule({...f.task,projectId:''});
      release.resolve();const [entry]=await Promise.all([pending,edit]);
      assert.equal(entry.status,'cancelled');assert.equal(f.calls(),0);assert.equal(f.agent.runsToday(),1);
      assert.equal(f.work.workflows.runs().length,0);assert.equal(f.task.runsStarted,undefined);
      assert.equal(f.trigger.enabled,true);assert.equal(f.agent.watchers.size,1);
      assert.ok(f.events.some(event=>event.type==='agent.changed'));
      const reopened=new Store(f.dir,{journal});await reopened.init();
      assert.equal(reopened.state.agentInbox[0].status,'cancelled');assert.equal(reopened.state.agentUsage.started,1);
      assert.equal(reopened.state.schedules[0].projectId,'');
      if(journal)assert.ok(f.store.journalAppends>0,'qualification must use real journal appends');
    } finally {release.resolve();await Promise.allSettled([pending,edit]);}
  });
}

for(const afterReplace of [false,true]) {
  test('a failed admission '+(afterReplace?'after':'before')+' replacement never dispatches or retries when its project disappears',async t=>{
    const f=await fixture(t),entered=deferred(),release=deferred(),failure=Error('Synthetic admission failure');let writes=0;
    f.setIntercept(async write=>{writes++;entered.resolve();await release.promise;if(afterReplace)await write();throw failure;});
    const pending=f.agent.handle(f.trigger,['before-failure.txt']);const rejected=assert.rejects(pending,error=>error===failure);
    try {
      await entered.promise;f.store.state.projects=[];f.agent.refresh();release.resolve();await rejected;
      assert.equal(f.calls(),0);assert.equal(writes,1);assert.equal(f.agent.runsToday(),1);
      assert.equal(f.agent.inbox()[0].status,'cancelled');assert.match(f.agent.inbox()[0].reason,/persistence is unverified/);
      assert.equal(f.agent.watchers.size,0);assert.equal(f.work.workflows.runs().length,0);
      const reopened=new Store(f.dir);await reopened.init();
      assert.equal(reopened.state.projects[0].id,f.project.id,'a rejected save is not a project-removal acknowledgement');
      assert.equal(reopened.state.agentInbox?.[0]?.status,afterReplace?'running':undefined);
      assert.equal(reopened.state.agentUsage?.started||0,afterReplace?1:0);
    } finally {release.resolve();await rejected;f.setIntercept(null);}
  });
}

for(const afterReplace of [false,true]) {
  test('failed repair '+(afterReplace?'after':'before')+' replacement reports uncertainty and can only execute after a new complete claim',async t=>{
    const f=await fixture(t);await orphan(f);
    const failure=Error('Synthetic repair failure');let writes=0;
    f.setIntercept(async write=>{writes++;if(afterReplace)await write();throw failure;});
    const notified=f.events.length;
    await assert.rejects(f.work.saveSchedule({...f.task,projectId:''}),error=>{
      assert.equal(error.cause,failure);assert.match(error.message,/Saving was not confirmed.*may still be active/);return true;
    });
    assert.equal(writes,1);assert.equal(f.calls(),0);
    assert.ok(f.events.slice(notified).some(event=>event.type==='state.changed'));
    assert.ok(f.events.slice(notified).some(event=>event.type==='agent.changed'));
    // Existing Store mutations are live before acknowledgement. Reopening
    // distinguishes the two possible disk states; no rollback is claimed.
    const reopened=new Store(f.dir);await reopened.init();
    assert.equal(reopened.state.schedules[0].projectId,afterReplace?'':f.project.id);
    assert.equal(reopened.state.schedules[0].runsStarted,undefined);
    f.setIntercept(null);
    f.work.execute=async request=>{
      const disk=new Store(f.dir);await disk.init();
      assert.equal(disk.state.schedules[0].projectId,'');assert.equal(request.projectId,'');
      assert.equal(disk.state.schedules[0].runsStarted,1);assert.equal(disk.state.workflowRuns[0].status,'generating');
      return {text:'Synthetic post-failure result'};
    };
    const result=await f.work.run(f.task.id,true);assert.equal(result.status,'complete');
    assert.equal(f.work.workflows.runs().length,1);
  });
}

test('pending report delivery remains explicitly reviewable when its generation project is missing',async t=>{
  const f=await fixture(t);
  const task=await f.work.saveSchedule({...f.task,delivery:'telegram',recipient:'synthetic-recipient'});
  await f.work.run(task.id,true);const run=f.work.workflows.runs()[0];assert.equal(run.status,'ready');
  const artifact=structuredClone(run.artifact);await orphan(f);let sends=0;
  f.work.workflows.approve=async()=>true;f.work.workflows.check=()=> 'synthetic-authorization';
  f.work.deliver=async(binding,text)=>{sends++;assert.equal(text,artifact.text);assert.equal(binding.recipient,'synthetic-recipient');};
  const delivered=await f.work.workflows.resume(run.id);
  assert.equal(delivered.status,'complete');assert.equal(sends,1);assert.deepEqual(run.artifact,artifact);
  await assert.rejects(f.work.run(task.id,true),/project is missing/);assert.equal(f.calls(),1);
});

test('native events cannot enter a trigger deleted during a held save',async t=>{
  const f=await fixture(t),old=f.watches[0],entered=deferred(),release=deferred();
  f.setIntercept(async write=>{entered.resolve();await release.promise;await write();});
  const pending=f.agent.removeTrigger(f.trigger.id);
  try {
    await entered.promise;assert.doesNotThrow(()=>f.agent.noticed(f.trigger.id,'late.txt'));
    old.callback('change','late-native.txt');assert.equal(f.jobs.size,0);assert.equal(f.agent.inbox().length,0);
    release.resolve();await pending;assert.equal(f.agent.watchers.size,0);
  } finally {release.resolve();await pending;}
});

test('native watchers retire buffered events during project reassignment before save acknowledgement',async t=>{
  const f=await fixture(t);f.agent.stop();
  const folder=path.join(f.dir,'watched');await mkdir(folder);
  f.agent.watch=fsWatch;f.agent.refresh();
  const old=f.agent.watchers.get(f.trigger.id),noticed=f.agent.noticed.bind(f.agent);
  let observed=deferred();
  f.agent.noticed=(...args)=>{noticed(...args);observed.resolve();};
  await writeFile(path.join(folder,'before.txt'),'Synthetic pre-edit event');await observed.promise;
  assert.ok(f.jobs.size>0);const staleTimer=[...f.jobs.values()][0];
  const closed=new Promise(resolve=>old.watcher.once('close',resolve)),entered=deferred(),release=deferred();
  f.setIntercept(async write=>{entered.resolve();await release.promise;await write();});
  const pending=f.work.saveSchedule({...f.task,projectId:''});
  try {
    await entered.promise;await closed;
    assert.notEqual(f.agent.watchers.get(f.trigger.id),old);assert.equal(f.jobs.size,0);
    staleTimer();await turn();assert.equal(f.calls(),0);assert.equal(f.agent.runsToday(),0);
    release.resolve();await pending;f.setIntercept(null);
    observed=deferred();await writeFile(path.join(folder,'after.txt'),'Synthetic post-edit event');await observed.promise;
    assert.ok(f.jobs.size>0);[...f.jobs.values()].at(-1)();
    await waitFor(()=>!f.work.busy.size&&!f.agent.inbox().some(item=>item.status==='running'));
    assert.equal(f.calls(),1);assert.deepEqual(f.agent.inbox()[0].files,['after.txt']);
    assert.equal(f.trigger.enabled,true);
  } finally {release.resolve();await pending;f.setIntercept(null);}
});
