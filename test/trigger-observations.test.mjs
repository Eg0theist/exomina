import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {Store} from '../desktop/store.mjs';
import {durableReplace} from '../desktop/durable-state.mjs';
import {triggerObservationCases} from './support/trigger-observation-cases.mjs';
import {observationFixture,runObservationJourney,settle} from './support/trigger-observation-fixture.mjs';

for(const c of triggerObservationCases)test('frozen folder notification journey: '+c.id,async()=>{
  const actual=await runObservationJourney(c);
  assert.deepEqual(actual.observed,c.expected);
  assert.ok(actual.maxFiles<=40);assert.ok(actual.maxTimers<=2);
  assert.equal(actual.budget,c.expected.runAt.length);
  for(const item of actual.inbox.filter(x=>x.observation)){
    assert.equal(item.input,undefined);assert.equal(item.runStarted,undefined);
    assert.equal(item.status,'failed');assert.ok(item.triggerVersion);assert.ok(path.isAbsolute(item.observation.folder));
  }
});

for(const c of triggerObservationCases)test('unnamed hints preserve the named-work outcome: '+c.id,async()=>{
  const without={...c,actions:c.actions.filter(a=>a.kind!=='storm'&&!(a.kind==='event'&&(a.name==null||a.name===''||a.buffer)))};
  const [mixed,named]=await Promise.all([runObservationJourney(c),runObservationJourney(without)]);
  for(const key of ['runAt','files','asks'])assert.deepEqual(mixed.observed[key],named.observed[key],key);
  const work=report=>report.inbox.filter(x=>typeof x.input==='string').map(x=>({files:x.files,input:x.input,status:x.status,reason:x.reason,runStarted:x.runStarted}));
  assert.deepEqual(work(mixed),work(named),'complete named-work prompts and outcomes');
  assert.equal(mixed.budget,named.budget);
});

async function fixture(t,options){const f=await observationFixture(options);t.after(()=>f.agent.stop());return f;}

test('unnamed hints cannot become classifier training or an automatic run',async t=>{
  const f=await fixture(t);f.watches[0].callback('rename',null);await f.advance(30000);
  const item=f.agent.inbox()[0];assert.equal(f.asks(),0);assert.equal(f.runs.length,0);assert.equal(f.agent.runsToday(),0);
  await assert.rejects(f.agent.feedback(item.id,true),/cannot be rated/);
  assert.equal(f.agent.watchers.size,1);assert.match(item.reason,/watcher was left open/);
});

test('unnamed notifications do not override a negative named-event classifier',async t=>{
  const f=await fixture(t,{verdict:{answer:false,tier:1}});
  f.watches[0].callback('change','ignored-by-model.txt');f.watches[0].callback('change',null);await f.advance(30000);
  assert.equal(f.asks(),1);assert.equal(f.runs.length,0);assert.equal(f.agent.runsToday(),0);
  assert.deepEqual(f.agent.inbox().map(x=>x.status).sort(),['failed','skipped']);
  assert.doesNotMatch(f.agent.inbox().find(x=>x.status==='skipped').input,/without a filename/);
});

test('unnamed diagnostics are independent of a fully spent run budget',async t=>{
  const f=await fixture(t,{budget:1});f.store.state.agentUsage={day:'2026-11-15',started:1};
  f.watches[0].callback('change','later.txt');f.watches[0].callback('change',null);await f.advance(30000);
  assert.equal(f.runs.length,0);assert.equal(f.agent.runsToday(),1);
  assert.deepEqual(f.agent.inbox().map(x=>x.status).sort(),['failed','over-budget']);
});

test('a million unnamed callbacks keep one accumulator/timer and explicitly saturate',async t=>{
  const f=await fixture(t);for(let i=0;i<1_000_001;i++)f.watches[0].callback('change',null);
  const entry=f.agent.watchers.get(f.trigger().id);
  assert.equal(entry.files.size,0);assert.equal(f.jobs.size,1);assert.equal(entry.unnamed.notifications,1_000_000);
  await f.advance(30000);const item=f.agent.inbox()[0];
  assert.equal(item.observation.unnamedNotifications,1_000_000);assert.equal(item.observation.countLimited,true);
  assert.match(item.reason,/at least 1000000 notifications/);assert.equal(f.agent.runsToday(),0);
  assert.equal(entry.unnamed,null);assert.equal(f.jobs.size,0);
});

test('wall-clock reversal changes observation timestamps but not the fixed deadline',async t=>{
  const f=await fixture(t);f.agent.clock=()=>new Date('2026-11-15T01:00:00Z');f.watches[0].callback('change',null);
  f.agent.clock=()=>new Date('2026-11-15T00:00:00Z');f.watches[0].callback('change',null);
  assert.equal([...f.jobs.values()][0].at,30000);await f.advance(30000);
  const x=f.agent.inbox()[0].observation;assert.equal(x.firstObservedAt,'2026-11-15T01:00:00.000Z');assert.equal(x.lastObservedAt,'2026-11-15T00:00:00.000Z');
});

for(const errorFirst of [true,false])test('deadline/error consume unnamed evidence exactly once: '+errorFirst,async t=>{
  const f=await fixture(t);f.watches[0].callback('change',null);const old=[...f.jobs.values()][0].fn;
  if(errorFirst){f.watches[0].handlers.error(Error('Synthetic error'));await old();}
  else{await f.advance(30000);f.watches[0].handlers.error(Error('Synthetic error'));}
  await settle();assert.equal(f.agent.inbox().reduce((n,x)=>n+(x.observation?.unnamedNotifications||0),0),1);
  assert.equal(f.agent.watchers.size,0);assert.equal(f.jobs.size,0);assert.equal(f.runs.length,0);
});

test('a stale consumed timer cannot clear the next unnamed window',async t=>{
  const f=await fixture(t);f.watches[0].callback('change',null);const old=[...f.jobs.values()][0].fn;await f.advance(30000);
  f.watches[0].callback('change',null);const current=f.agent.watchers.get(f.trigger().id).unnamedTimer;
  await old();assert.equal(f.agent.watchers.get(f.trigger().id).unnamedTimer,current);assert.equal(f.jobs.size,1);
  await f.advance(60000);assert.equal(f.agent.inbox().length,2);
});

for(const retire of ['global-disable','trigger-remove','task-remove','stop'])test('explicit retirement discards pending uncertainty: '+retire,async t=>{
  const f=await fixture(t);f.watches[0].callback('change',null);const old=[...f.jobs.values()][0].fn;
  if(retire==='global-disable'){f.store.state.settings.agent.enabled=false;f.agent.refresh();}
  else if(retire==='trigger-remove')await f.agent.removeTrigger(f.trigger().id);
  else if(retire==='task-remove'){f.store.state.schedules=[];f.agent.refresh();}
  else f.agent.stop();
  await old();f.watches[0].callback('change',null);f.watches[0].handlers.error(Error('Stale error'));await settle();
  assert.equal(f.jobs.size,0);assert.equal(f.agent.inbox().length,0);assert.equal(f.runs.length,0);
});

test('a repeated path in a pending failure does not erase its earlier completed run',async t=>{
  const f=await fixture(t);f.watches[0].callback('change','again.txt');await f.advance(30000);
  f.watches[0].callback('change','again.txt');f.watches[0].handlers.error(Error('Synthetic failure'));await settle();
  assert.equal(f.runs.length,1);assert.deepEqual(f.agent.inbox().map(x=>x.files),[['again.txt'],['again.txt']]);
  assert.match(f.agent.inbox()[0].reason,/pending matching notifications were not dispatched/);assert.equal(f.agent.inbox()[1].status,'ran');
});

test('error closure rejects repeated queued errors and callbacks',async t=>{
  const f=await fixture(t);const old=f.watches[0];old.callback('change',null);old.handlers.error(Error('First'));
  old.handlers.error(Error('Repeated'));old.callback('change',null);await f.advance(30000);
  assert.equal(f.agent.inbox().length,1);assert.equal(f.agent.inbox()[0].observation.unnamedNotifications,1);assert.equal(f.jobs.size,0);
});

for(const mode of ['acknowledged','before-write','after-write'])test('Store diagnostic persistence and local-only uncertainty: '+mode,async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-trigger-observation-store-'));let fault=null,attempts=0;
  const store=new Store(dir,{journal:false,writeState:async(file,data)=>{attempts++;if(fault==='before-write')throw Error('Synthetic write refusal');await durableReplace(file,data);if(fault==='after-write')throw Error('Synthetic acknowledgment loss');}});
  await store.init();store.state.settings.agent={enabled:true,dailyBudget:10};store.state.schedules=[{id:'task'}];
  const f=await observationFixture({store});t.after(async()=>{f.agent.stop();await store.queue.catch(()=>{});await rm(dir,{recursive:true,force:true});});
  fault=mode==='acknowledged'?null:mode;const before=attempts;f.watches[0].callback('change',null);await f.advance(30000);await store.queue.catch(()=>{});await settle();
  assert.equal(attempts,before+1,'one save attempt, no retry');const item=f.agent.inbox()[0];
  assert.equal(item.persistenceUnconfirmed,undefined);assert.doesNotMatch(item.reason,/save.*not confirmed/);
  assert.equal(f.agent.view().inbox[0].persistenceUnconfirmed,mode==='acknowledged'?undefined:true);
  const reopened=new Store(dir,{journal:false});await reopened.init();
  assert.equal(reopened.state.agentInbox?.some(x=>x.id===item.id)||false,mode!=='before-write');
  if(mode!=='before-write')assert.deepEqual(reopened.state.agentInbox.find(x=>x.id===item.id),item);
  fault=null;await store.save();const later=new Store(dir,{journal:false});await later.init();
  assert.deepEqual(later.state.agentInbox.find(x=>x.id===item.id),item);assert.equal(later.state.agentInbox[0].persistenceUnconfirmed,undefined);
  assert.equal(f.agent.unconfirmedObservations.size,mode==='acknowledged'?0:1);assert.equal(f.agent.runsToday(),0);
});

test('a diagnostic held during a trigger edit retains its old source identity',async t=>{
  const f=await fixture(t);const original=f.trigger();let release;const held=new Promise(resolve=>release=resolve);let first=true;
  f.store.save=()=>first?(first=false,held):Promise.resolve();
  f.watches[0].callback('change',null);await f.advance(30000);const item=f.agent.inbox()[0];
  const edited=await f.agent.saveTrigger({...original,folder:path.resolve('different-synthetic-folder')});release();await settle();
  assert.equal(item.triggerVersion,original.version);assert.equal(item.observation.folder,original.folder);assert.notEqual(item.triggerVersion,edited.version);
  assert.equal(f.agent.inbox().length,1);assert.equal(f.runs.length,0);
});

test('inbox retention bounds local unconfirmed IDs under repeated save failures',async t=>{
  const f=await fixture(t);f.store.save=async()=>{throw Error('Synthetic save failure');};
  for(let i=1;i<=205;i++){f.watches[0].callback('change',null);await f.advance(i*30000);}
  assert.equal(f.agent.inbox().length,20);assert.equal(f.agent.unconfirmedObservations.size,20);
  assert.equal(f.agent.view().inbox.length,20);assert.ok(f.agent.view().inbox.every(x=>x.persistenceUnconfirmed));assert.equal(f.agent.runsToday(),0);
});

test('diagnostic pressure preserves all 200 ordinary inbox records, including a running claim',async t=>{
  const f=await fixture(t);let release;const pending=new Promise(resolve=>release=resolve);
  f.agent.runTask=async()=>pending;
  for(let i=0;i<199;i++)await f.agent.addInbox({id:'ordinary-'+i,status:'ran',input:'Synthetic historical evidence'});
  f.watches[0].callback('change','running.txt');await f.advance(30000);const claim=f.agent.inbox()[0];
  assert.equal(claim.status,'running');
  try{for(let i=2;i<=26;i++){f.watches[0].callback('change',null);await f.advance(i*30000);}
    assert.equal(f.agent.inbox().length,220);assert.equal(f.agent.inbox().filter(x=>!x.observation).length,200);
    assert.equal(f.agent.inbox().find(x=>x.id===claim.id),claim);
    for(let i=0;i<199;i++)assert.ok(f.agent.inbox().some(x=>x.id==='ordinary-'+i));
  }finally{release({status:'complete'});await settle();}
  assert.equal(f.agent.inbox().find(x=>x.id===claim.id).status,'ran');
});

test('a held diagnostic Store write can delay dispatch, without moving the named batch deadline',async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-trigger-observation-contention-'));
  let hold=false,entered,release,attempts=0;const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);
  const store=new Store(dir,{journal:false,writeState:async(file,data)=>{attempts++;if(hold){hold=false;entered();await gate;}await durableReplace(file,data);}});
  await store.init();store.state.settings.agent={enabled:true,dailyBudget:10};store.state.schedules=[{id:'task'}];const f=await observationFixture({store});
  t.after(async()=>{release();f.agent.stop();await store.queue.catch(()=>{});await rm(dir,{recursive:true,force:true});});
  hold=true;const initial=attempts;f.watches[0].callback('change',null);await f.advance(1000);f.watches[0].callback('change','waiting.txt');
  await f.advance(30000);await started;assert.equal(attempts,initial+1);
  await f.advance(31000);assert.equal(f.agent.runsToday(),1);assert.equal(f.runs.length,0);assert.equal(f.jobs.size,0,'named deadline already fired');
  await f.advance(60000);release();await store.queue;await settle();
  assert.equal(f.runs.length,1);assert.equal(f.runs[0].at,60000);assert.equal(f.agent.inbox().find(x=>x.runStarted).status,'ran');
  t.diagnostic('The named deadline fired at 31000 ms, but an intentionally held diagnostic save delayed dispatch until release at 60000 ms. This is a synthetic contention limit, not an observed disk-speed measurement.');
});
