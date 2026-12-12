import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, readFile, mkdir, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {watch as fsWatch} from 'node:fs';
import {Store} from '../desktop/store.mjs';
import {durableReplace} from '../desktop/durable-state.mjs';
import {Workbench} from '../desktop/workbench.mjs';
import {AgentTriggers} from '../desktop/agent-triggers.mjs';

const schedule = name => ({name, prompt:'Summarize synthetic changes.', provider:'codex', frequency:'daily', time:'09:00', delivery:'desktop', enabled:false});
const deferred = () => {let resolve, reject; const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const turn = () => new Promise(resolve=>setImmediate(resolve));

function assertRetired(f) {
  assert.equal(f.store.state.schedules.some(task=>task.id===f.task.id),false);
  for (const id of [f.trigger.id,f.linked.id]) {
    const current=f.agent.triggers().find(trigger=>trigger.id===id);
    assert.equal(current.enabled,false);
    assert.equal(f.agent.watchers.has(id),false);
    assert.equal(f.agent.view().triggers.find(trigger=>trigger.id===id).taskMissing,true);
  }
  assert.equal(f.agent.triggers().find(trigger=>trigger.id===f.unrelated.id),f.unrelated);
  assert.equal(f.agent.watchers.has(f.unrelated.id),true);
}

async function fixture(t, {journal=false, decisions=()=>null}={}) {
  const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-trigger-retirement-'));
  let intercept=null, executions=0, attempts=0, agent;
  const writes=[], watches=[], jobs=new Map(), events=[];
  const store=new Store(dir,{journal,writeState:async(file,data)=>{
    const write=async()=>{await durableReplace(file,data);writes.push(JSON.parse(await readFile(file,'utf8')));};
    if(intercept)await intercept(write);else await write();
  }});
  await store.init();
  const work=new Workbench({store,execute:async()=>{executions++;return {text:'Synthetic result',conversationId:'synthetic-result'};},
    emit:event=>events.push(event),tasksChanged:()=>agent?.refresh()});
  const task=await work.saveSchedule(schedule('Synthetic task'));
  const other=await work.saveSchedule(schedule('Other task'));
  store.state.settings.agent={enabled:true,dailyBudget:10};
  agent=new AgentTriggers({store,decisions,cleanup:()=>null,clock:()=>new Date('2026-10-15T12:00:00Z'),runTask:async(id,extra)=>{attempts++;return work.run(id,true,extra);},
    emit:event=>events.push(event),
    watch:(folder,options,callback)=>{const watched={folder,callback,closed:false,handlers:{}};watches.push(watched);return {on(type,handler){watched.handlers[type]=handler;},close(){watched.closed=true;}};},
    setTimer:fn=>{const key={};jobs.set(key,fn);return key;},clearTimer:key=>jobs.delete(key)});
  t.after(async()=>{agent.stop();await store.queue.catch(()=>{});assert.equal(path.dirname(dir),os.tmpdir());await rm(dir,{recursive:true,force:true});});
  const trigger=await agent.saveTrigger({name:'Synthetic trigger',folder:path.join(dir,'watched'),taskId:task.id});
  const linked=await agent.saveTrigger({name:'Second linked trigger',folder:path.join(dir,'watched'),taskId:task.id});
  const unrelated=await agent.saveTrigger({name:'Unrelated trigger',folder:path.join(dir,'other'),taskId:other.id});
  store.state.agentUsage={day:'2026-10-15',started:4};
  const history={id:'synthetic-history',status:'ran',triggerId:trigger.id,conversationId:'synthetic-original',at:'2000-01-01T00:00:00.000Z'};
  store.state.agentInbox=[history];
  await store.save();
  return {dir,store,work,agent,task,other,trigger,linked,unrelated,history,watches,jobs,events,writes,
    executions:()=>executions,attempts:()=>attempts,setIntercept:value=>{intercept=value;}};
}

test('task removal retires linked trigger configuration in the same saved state and preserves history',async t=>{
  const f=await fixture(t);
  const beforeUsage=structuredClone(f.store.state.agentUsage),beforeHistory=structuredClone(f.store.state.agentInbox);
  await f.work.remove('schedules',f.task.id);
  assertRetired(f);
  const expected=[{...f.trigger,enabled:false},{...f.linked,enabled:false},f.unrelated];
  t.diagnostic(JSON.stringify({activeLinked:f.store.state.agentTriggers.filter(x=>x.taskId===f.task.id&&x.enabled).length,watching:f.agent.watchers.size}));
  assert.deepEqual(f.store.state.agentTriggers,expected);
  assert.deepEqual(f.writes.at(-1).agentTriggers,expected);
  assert.deepEqual([...f.agent.watchers.keys()],[f.unrelated.id]);
  assert.deepEqual(f.store.state.agentUsage,beforeUsage);
  assert.deepEqual(f.store.state.agentInbox,beforeHistory);
  assert.deepEqual(f.work.view().schedules.map(x=>x.id),[f.other.id]);
});

test('events for a removed task spend no budget and create no failed run claim',async t=>{
  const f=await fixture(t);
  await f.work.remove('schedules',f.task.id);
  const usage=structuredClone(f.store.state.agentUsage),inbox=structuredClone(f.store.state.agentInbox);
  await f.agent.handle(f.trigger,['synthetic.txt']);
  t.diagnostic(JSON.stringify({spent:f.agent.runsToday()-usage.started,claims:f.store.state.agentInbox.length-inbox.length,attempts:f.attempts(),executions:f.executions()}));
  assert.deepEqual(f.store.state.agentUsage,usage);
  assert.deepEqual(f.store.state.agentInbox,inbox);
  assert.equal(f.attempts(),0);
  assert.equal(f.executions(),0);
});

test('a reopened library does not watch triggers whose tasks are missing',async t=>{
  const f=await fixture(t);
  await f.work.remove('schedules',f.task.id);
  const reopened=new Store(f.dir);await reopened.init();
  const watched=[];
  const agent=new AgentTriggers({store:reopened,runTask:async()=>{throw Error('must not dispatch');},watch:folder=>{watched.push(folder);return {on(){},close(){}};}});
  t.after(()=>agent.stop());agent.start();
  t.diagnostic(JSON.stringify({reopenedWatchers:agent.watchers.size,expectedWatchers:1}));
  assert.deepEqual([...agent.watchers.keys()],[f.unrelated.id]);
  assert.equal(watched.length,1);
});

test('an orphan from an older saved library cannot consume a run claim',async t=>{
  const f=await fixture(t);
  f.store.state.schedules=f.store.state.schedules.filter(x=>x.id!==f.task.id);await f.store.save();
  f.agent.refresh();
  assert.deepEqual([...f.agent.watchers.keys()],[f.unrelated.id]);
  const usage=structuredClone(f.store.state.agentUsage),inbox=structuredClone(f.store.state.agentInbox);
  await f.agent.handle(f.trigger,['synthetic.txt']);
  assert.deepEqual(f.store.state.agentUsage,usage);
  assert.deepEqual(f.store.state.agentInbox,inbox);
  assert.equal(f.attempts(),0);
});

test('watchers and pending events retire before a held removal write acknowledges',async t=>{
  const f=await fixture(t),entered=deferred(),release=deferred();
  f.agent.noticed(f.trigger.id,'before-removal.txt');
  const queued=[...f.jobs.values()][0];
  f.setIntercept(async write=>{entered.resolve();await release.promise;await write();});
  const pending=f.work.remove('schedules',f.task.id);
  try {
    await entered.promise;
    assertRetired(f);
    assert.equal(f.watches.filter(watch=>watch.closed).length,2);
    assert.equal(f.jobs.size,0);
    f.watches[0].callback('change','late.txt');queued();await turn();
    assert.equal(f.store.state.agentUsage.started,4);
    assert.deepEqual(f.store.state.agentInbox,[f.history]);
    assert.equal(f.attempts(),0);
  } finally {release.resolve();await pending;}
});

for (const verdict of [{abstained:true},{answer:false,tier:1}]) {
  test('task removal during inference prevents a late '+(verdict.abstained?'run':'skip')+' claim',async t=>{
    const answer=deferred();let asks=0;
    const f=await fixture(t,{decisions:()=>({ask:()=>{asks++;return answer.promise;}})});
    const pending=f.agent.handle(f.trigger,['synthetic.txt']);
    assert.equal(asks,1);
    await f.work.remove('schedules',f.task.id);
    answer.resolve(verdict);await pending;
    assertRetired(f);
    assert.equal(f.store.state.agentUsage.started,4);
    assert.deepEqual(f.store.state.agentInbox,[f.history]);
    assert.equal(f.attempts(),0);
  });
}

test('a spent claim awaiting persistence is cancelled without refund or dispatch after removal',async t=>{
  const f=await fixture(t),entered=deferred(),release=deferred();
  let first=true;
  f.setIntercept(async write=>{if(first){first=false;entered.resolve();await release.promise;}await write();});
  const pending=f.agent.handle(f.trigger,['synthetic.txt']);
  let removal;
  try {
    await entered.promise;
    const claim=f.store.state.agentInbox[0];
    assert.equal(claim.status,'running');assert.equal(f.store.state.agentUsage.started,5);
    removal=f.work.remove('schedules',f.task.id);
    assertRetired(f);
    release.resolve();await Promise.all([pending,removal]);
    assert.equal(claim.status,'cancelled');assert.equal(f.store.state.agentUsage.started,5);
    assert.deepEqual(f.store.state.agentInbox.slice(1),[f.history]);
    assert.equal(f.attempts(),0);assert.equal(f.executions(),0);
    const reopened=new Store(f.dir);await reopened.init();
    assert.equal(reopened.state.agentInbox[0].status,'cancelled');
    assert.equal(reopened.state.agentUsage.started,5);
    assert.equal(reopened.state.schedules.some(task=>task.id===f.task.id),false);
  } finally {release.resolve();await Promise.allSettled([pending,removal]);}
});

test('an edit waiting for decision cleanup cannot reenable a removed task binding',async t=>{
  const f=await fixture(t),entered=deferred(),release=deferred();
  f.agent.cleanup=()=>({forgetSource:async()=>{entered.resolve();await release.promise;}});
  const edit=f.agent.saveTrigger({...f.trigger,condition:'A changed synthetic condition.'});
  const rejected=assert.rejects(edit,/Choose the Workbench task/);
  try {
    await entered.promise;await f.work.remove('schedules',f.task.id);
    release.resolve();await rejected;
    assertRetired(f);
    assert.equal(f.agent.triggers().find(trigger=>trigger.id===f.trigger.id).condition,f.trigger.condition);
    assert.equal(f.store.state.agentUsage.started,4);
  } finally {release.resolve();await rejected;}
});

for (const afterReplace of [false,true]) {
  test('failed removal '+(afterReplace?'after':'before')+' replacement keeps local retirement and reveals disk uncertainty',async t=>{
    const f=await fixture(t),failure=Error('Synthetic removal save failure');
    f.setIntercept(async write=>{if(afterReplace)await write();throw failure;});
    await assert.rejects(f.work.remove('schedules',f.task.id),error=>error===failure);
    assertRetired(f);
    await f.agent.handle(f.trigger,['synthetic.txt']);
    assert.equal(f.store.state.agentUsage.started,4);assert.equal(f.attempts(),0);
    assert.deepEqual(f.store.state.agentInbox,[f.history]);
    const reopened=new Store(f.dir);await reopened.init();
    assert.equal(reopened.state.schedules.some(task=>task.id===f.task.id),!afterReplace);
    assert.equal(reopened.state.agentTriggers.find(trigger=>trigger.id===f.trigger.id).enabled,!afterReplace);
    assert.equal(f.events.some(event=>event.type==='agent.changed'),true);
    f.setIntercept(null);
  });
}

for (const journal of [false,true]) {
  test('acknowledged retirement survives '+(journal?'journal':'snapshot')+' reopen with original history intact',async t=>{
    const f=await fixture(t,{journal});
    const history=structuredClone(f.store.state.agentInbox),usage=structuredClone(f.store.state.agentUsage);
    await f.work.remove('schedules',f.task.id);
    const reopened=new Store(f.dir,{journal});await reopened.init();
    assert.equal(reopened.state.schedules.some(task=>task.id===f.task.id),false);
    assert.equal(reopened.state.agentTriggers.find(trigger=>trigger.id===f.trigger.id).enabled,false);
    assert.deepEqual(reopened.state.agentInbox,history);assert.deepEqual(reopened.state.agentUsage,usage);
    assert.equal(reopened.state.agentTriggers.find(trigger=>trigger.id===f.unrelated.id).enabled,true);
  });
}

test('rebinding preserves settings and requires explicit reenabling after task removal',async t=>{
  const f=await fixture(t);
  await f.work.remove('schedules',f.task.id);
  const retired=f.agent.triggers().find(trigger=>trigger.id===f.trigger.id);
  const rebound=await f.agent.saveTrigger({...retired,taskId:f.other.id});
  assert.equal(rebound.enabled,false);assert.equal(f.agent.watchers.has(rebound.id),false);
  for(const key of ['name','folder','filter','condition'])assert.equal(rebound[key],f.trigger[key]);
  assert.equal(f.agent.view().triggers.find(trigger=>trigger.id===rebound.id).taskMissing,false);
  const enabled=await f.agent.saveTrigger({...rebound,enabled:true});
  assert.equal(f.agent.watchers.has(enabled.id),true);
  await f.agent.handle(enabled,['new-event.txt']);
  assert.equal(f.attempts(),1);assert.equal(f.executions(),1);
  assert.equal(f.store.state.agentUsage.started,5);
});

for (const guard of ['busy','recovery','workflow']) {
  test('the '+guard+' removal guard preserves the task and its active triggers',async t=>{
    const f=await fixture(t);
    if(guard==='busy')f.work.busy.add(f.task.id);
    if(guard==='recovery')f.task.recoveryRequired=true;
    if(guard==='workflow')f.work.workflows.begin(f.task,f.task.nextRun);
    await assert.rejects(f.work.remove('schedules',f.task.id),/finish|Review recovered|unfinished workflow/);
    assert.equal(f.store.state.schedules.includes(f.task),true);
    assert.equal(f.agent.triggers().find(trigger=>trigger.id===f.trigger.id),f.trigger);
    assert.equal(f.agent.watchers.has(f.trigger.id),true);
    assert.equal(f.store.state.agentUsage.started,4);
  });
}

test('removing unrelated library items does not pause folder triggers',async t=>{
  const f=await fixture(t);
  const project=await f.work.saveProject({name:'Synthetic project',instructions:''});
  const prompt=await f.work.savePrompt({name:'Synthetic prompt',shortcut:'synthetic',text:'Synthetic instruction'});
  await f.work.remove('projects',project.id);await f.work.remove('prompts',prompt.id);
  assert.equal(f.agent.triggers().find(trigger=>trigger.id===f.trigger.id),f.trigger);
  assert.equal(f.agent.watchers.has(f.trigger.id),true);assert.equal(f.store.state.agentUsage.started,4);
});

test('missing targets are visible and cannot be saved as enabled triggers',async t=>{
  const f=await fixture(t);
  f.store.state.schedules=f.store.state.schedules.filter(task=>task.id!==f.task.id);
  const view=f.agent.view();
  assert.equal(view.triggers.find(trigger=>trigger.id===f.trigger.id).taskMissing,true);
  assert.equal(view.triggers.find(trigger=>trigger.id===f.unrelated.id).taskMissing,false);
  await assert.rejects(f.agent.saveTrigger({...f.trigger,enabled:true}),/Choose the Workbench task/);
  assert.equal(Object.hasOwn(f.trigger,'taskMissing'),false,'computed status is not added to stored configuration');
});

test('events queued for a removed task cannot wake or stop its rebound trigger',async t=>{
  const f=await fixture(t),old=f.watches[0];
  f.agent.noticed(f.trigger.id,'before-removal.txt');
  const timer=[...f.jobs.values()][0];
  await f.work.remove('schedules',f.task.id);
  const retired=f.agent.triggers().find(trigger=>trigger.id===f.trigger.id);
  const rebound=await f.agent.saveTrigger({...retired,taskId:f.other.id,enabled:true});
  const replacement=f.agent.watchers.get(rebound.id);
  old.callback('change','stale-native-event.txt');
  assert.equal(f.jobs.size,0,'an event from the removed task cannot enter the rebound trigger');
  timer();await turn();
  assert.equal(f.store.state.agentUsage.started,4);assert.equal(f.attempts(),0);
  old.handlers.error(Error('Synthetic old watcher failure'));await turn();
  assert.equal(f.agent.watchers.get(rebound.id),replacement);
  assert.deepEqual(f.store.state.agentInbox,[f.history]);
  f.watches.at(-1).callback('change','new-event.txt');
  assert.equal(f.jobs.size,1,'the explicitly rebound trigger still receives its own new events');
});

test('native folder watchers close during task removal before the save acknowledges',{timeout:5000},async t=>{
  const f=await fixture(t);
  f.agent.stop();await mkdir(path.join(f.dir,'watched'));await mkdir(path.join(f.dir,'other'));
  f.agent.watch=fsWatch;f.agent.refresh();
  const observed=deferred(),noticed=f.agent.noticed.bind(f.agent);
  f.agent.noticed=(...args)=>{noticed(...args);observed.resolve();};
  await writeFile(path.join(f.dir,'watched','synthetic.txt'),'Synthetic event.');await observed.promise;
  assert.ok(f.jobs.size>0);
  const closed=[f.trigger,f.linked].map(trigger=>new Promise(resolve=>f.agent.watchers.get(trigger.id).watcher.once('close',resolve)));
  const entered=deferred(),release=deferred();
  f.setIntercept(async write=>{entered.resolve();await release.promise;await write();});
  const pending=f.work.remove('schedules',f.task.id);
  try {
    await entered.promise;await Promise.all(closed);
    assertRetired(f);assert.equal(f.jobs.size,0);assert.equal(f.attempts(),0);
  } finally {release.resolve();await pending;}
});

for (const afterReplace of [false,true]) {
  test('a removed task keeps its pending claim locally cancelled when the shared save fails '+(afterReplace?'after':'before')+' replacement',async t=>{
    const f=await fixture(t),entered=deferred(),release=deferred(),failure=Error('Synthetic shared save failure');
    let writes=0;
    f.setIntercept(async write=>{
      writes++;
      if(writes===1){entered.resolve();await release.promise;await write();return;}
      if(afterReplace)await write();throw failure;
    });
    const pending=f.agent.handle(f.trigger,['synthetic.txt']);
    const failedRun=assert.rejects(pending,error=>error===failure);
    let failedRemoval;
    try {
      await entered.promise;
      failedRemoval=assert.rejects(f.work.remove('schedules',f.task.id),error=>error===failure);
      release.resolve();await Promise.all([failedRun,failedRemoval]);
      assertRetired(f);
      assert.equal(f.store.state.agentInbox[0].status,'cancelled');
      assert.match(f.store.state.agentInbox[0].reason,/save failed|persistence/i);
      assert.deepEqual(f.store.state.agentInbox.slice(1),[f.history]);
      assert.equal(f.store.state.agentUsage.started,5);assert.equal(f.attempts(),0);assert.equal(writes,2);
      const reopened=new Store(f.dir);await reopened.init();
      assert.equal(reopened.state.schedules.some(task=>task.id===f.task.id),!afterReplace);
    } finally {release.resolve();await Promise.allSettled([failedRun,failedRemoval]);f.setIntercept(null);}
  });
}

for (const afterCommit of [false,true]) {
  test('journal claim acknowledgement held '+(afterCommit?'after':'before')+' commit cannot dispatch a removed task',async t=>{
    const f=await fixture(t,{journal:true}),entered=deferred(),release=deferred();
    const pass=f.store.journalPass.bind(f.store);let first=true;
    f.store.journalPass=async(...args)=>{
      if(!first)return pass(...args);
      first=false;
      if(afterCommit){const result=await pass(...args);entered.resolve();await release.promise;return result;}
      entered.resolve();await release.promise;return pass(...args);
    };
    const pending=f.agent.handle(f.trigger,['synthetic.txt']);let removal;
    try {
      await entered.promise;
      removal=f.work.remove('schedules',f.task.id);assertRetired(f);
      release.resolve();await Promise.all([pending,removal]);
      assert.equal(f.store.state.agentInbox[0].status,'cancelled');
      assert.equal(f.store.state.agentUsage.started,5);assert.equal(f.attempts(),0);
      const reopened=new Store(f.dir,{journal:true});await reopened.init();
      assert.equal(reopened.state.schedules.some(task=>task.id===f.task.id),false);
      assert.equal(reopened.state.agentTriggers.find(trigger=>trigger.id===f.trigger.id).enabled,false);
      assert.equal(reopened.state.agentInbox[0].status,'cancelled');
      assert.equal(reopened.state.agentUsage.started,5);
      assert.deepEqual(reopened.state.agentInbox.slice(1),[f.history]);
    } finally {release.resolve();await Promise.allSettled([pending,removal]);}
  });
}

test('startup of an older orphan library neither opens its watcher nor asks for an inference',async t=>{
  const f=await fixture(t);
  f.store.state.schedules=f.store.state.schedules.filter(task=>task.id!==f.task.id);await f.store.save();
  f.agent.stop();
  const reopened=new Store(f.dir,{journal:true});await reopened.init();let asks=0,runs=0;
  const agent=new AgentTriggers({store:reopened,decisions:()=>({ask:async()=>{asks++;return {abstained:true};}}),runTask:async()=>{runs++;},watch:()=>({on(){},close(){}})});
  t.after(()=>agent.stop());agent.start();
  assert.deepEqual([...agent.watchers.keys()],[f.unrelated.id]);
  const orphan=agent.triggers().find(trigger=>trigger.id===f.trigger.id);
  assert.equal(orphan.enabled,true,'legacy configuration is preserved while its unavailable target is excluded');
  assert.equal(agent.view().triggers.find(trigger=>trigger.id===orphan.id).taskMissing,true);
  const usage=structuredClone(reopened.state.agentUsage),inbox=structuredClone(reopened.state.agentInbox);
  await agent.handle(orphan,['synthetic.txt']);
  assert.equal(asks,0);assert.equal(runs,0);
  assert.deepEqual(reopened.state.agentUsage,usage);assert.deepEqual(reopened.state.agentInbox,inbox);
});
