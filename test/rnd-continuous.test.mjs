import test from 'node:test';
import assert from 'node:assert/strict';
import {Rnd,rndSpec,rndForegroundBlocked} from '../desktop/rnd.mjs';

const epoch=Date.parse('2026-11-09T21:00:00Z');
function fixture(){
  let now=epoch,foreground=true,used=1;
  const calls=[],jobs=[],cancelled=[],store={state:{},save:async()=>{}};
  const timers={setTimeout(fn,ms){const job={fn,ms};jobs.push(job);return job;},setInterval(fn,ms){const job={fn,ms};jobs.push(job);return job;},clearInterval(job){job.cleared=true;},clearTimeout(job){job.cleared=true;}};
  const service=new Rnd({store,now:()=>now,timers,foregroundBusy:p=>rndForegroundBlocked(p,{foreground}),refreshUsage:async()=>({fetchStatus:'ready',updatedAt:new Date(now).toISOString(),windows:[{id:'session',label:'Session',usedPercent:used,resetsAt:new Date(epoch+6*3600000).toISOString()}]}),prepare:async()=>({workspace:'C:/synthetic/candidate'}),cancel:id=>cancelled.push(id),execute:async spec=>{calls.push(spec);await spec.onStarted('synthetic-rnd');return {text:'Retained checked candidate.\n[RND_TASK]'+JSON.stringify({title:'Task '+calls.length,area:'synthetic',status:'done',doneWhen:'A check is observed',check:'Synthetic check observed',baseline:'A reproduced failure'})+'[/RND_TASK]'};}});
  const input={name:'Continuous test',objective:'Investigate synthetic work.',sourceFolder:'C:/synthetic/source',provider:'codex',reservePercent:80,nearResetReserve:80,finalReservePercent:80,maxCyclesPerDay:1,intervalMinutes:30};
  return {service,input,calls,jobs,cancelled,store,advance:ms=>now+=ms,usage:value=>used=value,foreground:value=>foreground=value,now:()=>now};
}
async function setup(f){await f.service.save(f.input);const p=f.service.programs()[0];await f.service.toggle(p.id,true);return p;}
async function step(f,p){await f.service.tick();await f.service.pending;}

test('continuous is explicit, validated, and the default for legacy briefs',()=>{
  const f=fixture();assert.equal(rndSpec(f.input).continuous,true);assert.equal(rndSpec({...f.input,continuous:false}).continuous,false);
  assert.throws(()=>rndSpec({...f.input,continuous:'yes'}),/continuously/);
  assert.equal(rndForegroundBlocked({}, {foreground:true}),false);
  assert.equal(rndForegroundBlocked({continuous:false}, {foreground:true}),true);
  assert.equal(rndForegroundBlocked({}, {closing:true}),true);
});

test('successful continuous steps move to a new task immediately even during ordinary chat and above the old daily cap',async()=>{
  const f=fixture(),p=await setup(f);
  await step(f,p);assert.equal(f.calls.length,1);assert.equal(p.currentTaskId,null);assert.equal(p.tasks[0].status,'done');
  assert.equal(Date.parse(p.nextRunAt),f.now());
  await step(f,p);assert.equal(f.calls.length,2);assert.match(f.calls[1].prompt,/selection step/);assert.equal(p.dailyCount,2);assert.equal(p.enabled,true);
  assert.equal(f.cancelled.length,0);
});

test('controller schedules the next real step without waiting for its polling interval, and pause prevents a queued handoff',async()=>{
  const f=fixture(),p=await setup(f);f.service.start();await step(f,p);
  const wake=f.jobs.find(job=>job.ms===0);assert.ok(wake);wake.fn();await new Promise(resolve=>setImmediate(resolve));await f.service.pending;
  assert.equal(f.calls.length,2);await f.service.stop(p.id);
  const latest=f.jobs.filter(job=>job.ms===0).at(-1);latest.fn();await f.service.pending;
  assert.equal(f.calls.length,2);f.service.close();
});

test('continuous continuation retains the same task until its done check passes',async()=>{
  const f=fixture(),p=await setup(f);let count=0;
  f.service.execute=async spec=>{f.calls.push(spec);return {text:'[RND_TASK]'+JSON.stringify({title:'Multi-step experiment',status:++count===1?'continue':'done',doneWhen:'Two steps observed',check:count===2?'Second observed':'',baseline:'Before'})+'[/RND_TASK]'};};
  await step(f,p);const id=p.currentTaskId;assert.ok(id);await step(f,p);assert.match(f.calls[1].prompt,/Current task \(step 2\)/);assert.equal(p.tasks.length,1);assert.equal(p.tasks[0].id,id);assert.equal(p.tasks[0].status,'done');
});

test('80% remaining halts inference, preserves the enabled brief and resumes only on a fresh eligible reading',async()=>{
  const f=fixture(),p=await setup(f);await step(f,p);f.usage(20);await step(f,p);
  assert.equal(f.calls.length,1);assert.equal(p.enabled,true);assert.match(p.reason,/80% reserve/);assert.equal(Date.parse(p.nextRunAt),f.now()+60000);
  f.usage(1);await step(f,p);assert.equal(f.calls.length,1);f.advance(60000);await step(f,p);assert.equal(f.calls.length,2);
});

test('failed steps and empty scouting retain the enabled run with bounded retry delay',async()=>{
  const f=fixture(),p=await setup(f);f.service.execute=async()=>{f.calls.push('failed');return {error:'Transient service error'};};
  for(let i=0;i<4;i++){await step(f,p);assert.equal(p.enabled,true);assert.ok(Date.parse(p.nextRunAt)>f.now());await step(f,p);assert.equal(f.calls.length,i+1);f.advance(16*60000);}
  f.service.execute=async()=>({text:'No worthwhile work yet.\n[RND_IDLE]'});await step(f,p);
  assert.equal(p.enabled,true);assert.equal(p.status,'waiting');assert.equal(Date.parse(p.nextRunAt),f.now()+300000);assert.equal(p.consecutiveFailures,0);
});

test('preparation errors back off, while persistence failures and crash recovery still stop execution',async()=>{
  const f=fixture(),p=await setup(f);f.service.prepare=async()=>{throw Error('Temporary source read failure');};await step(f,p);assert.equal(p.enabled,true);assert.equal(f.calls.length,0);assert.match(p.reason,/Retrying other work/);
  const g=fixture(),q=await setup(g);g.store.save=async()=>{throw Error('Disk full');};await assert.rejects(g.service.run(q.id),/Disk full/);assert.equal(q.enabled,false);assert.equal(g.calls.length,0);
  const h=fixture(),r=await setup(h);r.status='running';r.steps=[{status:'running'}];await h.service.init();assert.equal(r.enabled,false);assert.equal(r.recoveryRequired,true);await h.service.tick();assert.equal(h.calls.length,0);
});

test('lack of an execution slot and unavailable usage never create a tight retry loop',async()=>{
  const f=fixture(),p=await setup(f);f.service.available=()=>false;await step(f,p);assert.equal(f.calls.length,0);assert.equal(Date.parse(p.nextRunAt),f.now()+60000);
  f.advance(60000);f.service.available=()=>true;f.service.refreshUsage=async()=>null;await step(f,p);assert.equal(f.calls.length,0);assert.equal(Date.parse(p.nextRunAt),f.now()+60000);
});

test('finalization failure stops the continuous brief before any automatic replay',async()=>{
  const f=fixture(),p=await setup(f);f.service.start();
  f.service.applyTask=()=>{throw Error('Injected ledger failure');};await step(f,p);
  assert.equal(f.calls.length,1);assert.equal(p.enabled,false);assert.equal(p.recoveryRequired,true);assert.match(p.reason,/finalize.*Injected ledger failure/);
  assert.equal(f.jobs.filter(job=>job.ms===0).length,0);await f.service.tick();assert.equal(f.calls.length,1);f.service.close();
});

test('close during candidate finalization cannot re-enable work or bypass restart review',async()=>{
  const f=fixture(),p=await setup(f);let release,entered;
  const waiting=new Promise(resolve=>entered=resolve),blocked=new Promise(resolve=>release=resolve);
  f.service.inspectCandidate=async()=>{entered();await blocked;return {files:[]};};
  await f.service.tick();const pending=f.service.pending;await waiting;f.service.close();release();await pending;
  assert.equal(p.enabled,false);assert.equal(p.recoveryRequired,true);assert.equal(p.status,'interrupted');assert.equal(f.calls.length,1);
  const next=new Rnd({store:f.store,now:f.now});await next.init();await next.tick();assert.equal(p.recoveryRequired,true);assert.equal(p.enabled,false);
});

test('two due continuous briefs share work fairly and a pending manual request has priority',async()=>{
  const f=fixture(),p=await setup(f);await f.service.save({...f.input,name:'Other project'});const q=f.service.programs()[1];await f.service.toggle(q.id,true);
  await step(f,p);assert.equal(f.calls[0].id,p.id);await step(f,p);assert.equal(f.calls[1].id,q.id);
  await f.service.save({...f.input,name:'Manual project'});const r=f.service.programs()[2];r.pendingManual=true;
  await step(f,p);assert.equal(f.calls[2].id,r.id);assert.equal(r.enabled,false);assert.equal(r.pendingManual,undefined);
});

test('simultaneous polling, manual and immediate-wake triggers cannot duplicate a journal claim',async()=>{
  const f=fixture(),p=await setup(f);let release,entered;
  const waiting=new Promise(resolve=>entered=resolve),blocked=new Promise(resolve=>release=resolve);
  const save=f.store.save;let first=true;f.store.save=async()=>{if(first){first=false;entered();await blocked;}return save();};
  const poll=f.service.tick();await waiting;await f.service.tick();await assert.rejects(f.service.run(p.id,true),/already active/);
  assert.equal(f.calls.length,0);release();await poll;await f.service.pending;assert.equal(f.calls.length,1);assert.equal(p.steps.length,1);
});

test('an explicit pause after a time limit wins over a late safe checkpoint',async()=>{
  const f=fixture(),p=await setup(f);let entered,release;
  const waiting=new Promise(resolve=>entered=resolve),blocked=new Promise(resolve=>release=resolve);
  f.service.execute=async spec=>{await spec.onStarted('late-checkpoint');entered();await blocked;return {text:'A retained safe checkpoint',safeToContinue:true};};
  await f.service.tick();const pending=f.service.pending;await waiting;
  f.jobs.find(job=>job.ms===50*60000).fn();await f.service.stop(p.id);release();await pending;
  assert.equal(p.enabled,false);assert.equal(p.status,'paused');assert.equal(p.reason,'Paused by you.');assert.equal(p.nextRunAt,undefined);
});
