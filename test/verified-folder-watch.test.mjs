import test from 'node:test';
import assert from 'node:assert/strict';
import {VerifiedFolderWatch,createFolderProbePool,FOLDER_WATCH_LIMITS} from '../desktop/verified-folder-watch.mjs';
import {folderFixture,deferred,settle,timers} from './support/folder-watch-fixture.mjs';

for(const id of ['normal-named','normal-child-save','normal-duplicates'])test(id,async t=>{
 const f=await folderFixture(t);const name=id==='normal-child-save'?'child/report.txt':'report.txt';f.event(name);if(id==='normal-duplicates'){f.event(name);f.event(name);}
 await f.time.advance(30000);assert.equal(f.runs.length,1);assert.equal(f.agent.runsToday(),1);assert.ok(f.runs[0].prompt.endsWith('Files changed in '+f.trigger.folder+':\n- '+name));assert.equal(f.trigger.enabled,true);assert.equal(f.agent.inbox().filter(x=>x.observation).length,0);
});

for(const id of ['delete-pending','rename-pending','replace-pending','root-to-file','alias-retarget'])test(id+' refuses observed invalidation before inference',async t=>{
 const f=await folderFixture(t,{decisions:()=>({abstained:true})});f.event('pending.txt');f.changeRoot();await f.time.advance(1000);
 assert.equal(f.runs.length,0);assert.equal(f.asks(),0);assert.equal(f.agent.runsToday(),0);assert.equal(f.trigger.enabled,false);assert.deepEqual(f.agent.view().watching,[]);
 const notice=f.agent.inbox()[0];assert.equal(notice.observation.rootUnverified,true);assert.deepEqual(notice.files,['pending.txt']);assert.equal(notice.input,undefined);assert.equal(notice.runStarted,undefined);assert.equal(f.agent.inbox().length,1);assert.equal(f.time.jobs.size,0);
 f.refresh();assert.equal(f.wrappers.length,1);assert.equal(f.trigger.enabled,false);
});

test('recreate-silent is detected by idle health without any notification',async t=>{
 const f=await folderFixture(t);f.changeRoot();await f.time.advance(FOLDER_WATCH_LIMITS.healthMs);assert.equal(f.trigger.enabled,false);assert.equal(f.agent.inbox().length,1);assert.equal(f.runs.length,0);assert.equal(f.agent.runsToday(),0);assert.deepEqual(f.agent.view().watching,[]);
});

test('decision-root-loss prevents a claim and preserves the frozen in-flight batch',async t=>{
 const answer=deferred(),f=await folderFixture(t,{decisions:()=>answer.promise});const pending=f.agent.handle(f.trigger,['inflight.txt']);await settle();assert.equal(f.asks(),1);
 f.changeRoot();answer.resolve({abstained:true});await pending;assert.equal(f.runs.length,0);assert.equal(f.agent.runsToday(),0);assert.deepEqual(f.agent.inbox()[0].files,['inflight.txt']);assert.equal(f.trigger.enabled,false);
});

test('claim-save-root-loss cancels a spent claim before dispatch',async t=>{
 const gate=deferred(),entered=deferred(),f=await folderFixture(t);let once=true;f.setSave(async()=>{if(once){once=false;entered.resolve();await gate.promise;}});
 const pending=f.agent.handle(f.trigger,['claimed.txt']);await entered.promise;assert.equal(f.agent.runsToday(),1);f.changeRoot();gate.resolve();await pending;
 assert.equal(f.runs.length,0);assert.equal(f.agent.runsToday(),1);const claim=f.agent.inbox().find(x=>x.runStarted);assert.equal(claim.status,'cancelled');assert.match(claim.reason,/watched folder changed/);assert.deepEqual(f.agent.inbox().find(x=>x.observation).files,['claimed.txt']);
});

test('trigger-edit-during-check and late-native-error cannot retire a new version',async t=>{
 const f=await folderFixture(t),gate=deferred();f.setVerify(()=>gate.promise);const old=f.wrappers[0],oldNative=f.native[0];const pending=f.agent.handle(f.trigger,['old.txt']);await settle();
 const updated=await f.agent.saveTrigger({...f.trigger,filter:'*.md'});f.setVerify(null);await f.wrappers.at(-1).ready;assert.equal(old.closed,true);
 oldNative.handlers.error(Error('Late native error'));gate.reject(Error('Late old check failure'));await pending;await settle();assert.equal(updated.enabled,true);assert.equal(f.agent.inbox().length,0);assert.equal(f.runs.length,0);assert.deepEqual(f.agent.view().watching,[updated.id]);
});

test('stop-during-check settles promptly and ignores late OS completion',async t=>{
 const f=await folderFixture(t),gate=deferred();f.setVerify(()=>gate.promise);const pending=f.agent.handle(f.trigger,['old.txt']);await settle();assert.equal(f.pool.outstanding,1);f.agent.stop();await pending;
 assert.equal(f.time.jobs.size,0);assert.equal(f.agent.inbox().length,0);assert.equal(f.runs.length,0);gate.resolve();await settle();assert.equal(f.pool.outstanding,0);assert.equal(f.native[0].closed,true);
});

test('metadata-failure is terminal and a failed notice save exposes persistence uncertainty',async t=>{
 const f=await folderFixture(t);f.setSave(async()=>{throw Error('Synthetic save refusal');});f.setVerify(async()=>{throw Error('Synthetic metadata failure');});await f.agent.handle(f.trigger,['pending.txt']);await settle();
 assert.equal(f.trigger.enabled,false);assert.equal(f.agent.view().inbox[0].persistenceUnconfirmed,true);assert.equal(f.agent.inbox().length,1);f.refresh();assert.equal(f.wrappers.length,1);assert.equal(f.runs.length,0);assert.equal(f.time.jobs.size,0);
});

test('metadata-timeout stops, retains the IO slot and ignores a late success',async t=>{
 const f=await folderFixture(t),gate=deferred();f.setVerify(()=>gate.promise);const pending=f.agent.handle(f.trigger,['pending.txt']);await settle();await f.time.advance(2000);await pending;
 assert.equal(f.trigger.enabled,false);assert.equal(f.pool.outstanding,1);assert.equal(f.runs.length,0);assert.equal(f.time.jobs.size,0);gate.resolve();await settle();assert.equal(f.pool.outstanding,0);assert.deepEqual(f.agent.view().watching,[]);assert.equal(f.agent.inbox().length,1);
});

test('explicit-enable-new-root starts a new subscription with only new notifications',async t=>{
 const f=await folderFixture(t);f.event('old.txt');f.changeRoot();await f.time.advance(1000);f.refresh();assert.equal(f.wrappers.length,1);
 const enabled=await f.agent.saveTrigger({...f.trigger,enabled:true});await f.wrappers.at(-1).ready;f.native[0].callback('change','late.txt');f.event('new.txt');await f.time.advance(31000);
 assert.equal(f.runs.length,1);assert.deepEqual(f.agent.inbox().find(x=>x.runStarted).files,['new.txt']);assert.equal(enabled.enabled,true);assert.equal(f.agent.runsToday(),1);
});

test('storm-bounded-health coalesces notifications and releases settled waiters',async t=>{
 const f=await folderFixture(t),before=f.checks();for(let i=0;i<100000;i++)f.event('pending.txt');assert.equal(f.checks(),before);assert.equal(f.time.jobs.size,2);assert.equal(f.agent.watchers.get(f.trigger.id).files.size,1);
 await f.time.advance(1000);assert.equal(f.checks(),before+1);assert.equal(f.wrappers[0].waiters.size,0);assert.equal(f.pool.outstanding,0);assert.equal(f.time.jobs.size,2);
});

test('fresh verification waits for a previous observation then starts one shared new observation',async t=>{
 const f=await folderFixture(t),gate=deferred();let first=true;f.setVerify(async()=>{if(first){first=false;await gate.promise;}});
 const a=f.wrappers[0].check();await settle();const count=f.checks(),b=f.wrappers[0].check(),c=f.wrappers[0].check();await settle();assert.equal(f.checks(),count);gate.resolve();await Promise.all([a,b,c]);assert.equal(f.checks(),count+1);assert.equal(f.wrappers[0].waiters.size,0);
});

function lifecycle(t,{capture,verify,watch,pool=createFolderProbePool(),limits}={}){
 const time=timers(),errors=[],native=[];
 const w=new VerifiedFolderWatch('/synthetic',{},()=>{}, {pool,setTimer:time.set,clearTimer:time.clear,monotonic:time.now,limits:limits||FOLDER_WATCH_LIMITS,capture:capture|| (async()=>({workspace:'/synthetic'})),verify:verify|| (async()=>{}),watch:watch|| (()=>{const n={closed:false};native.push(n);return {on(){},close(){n.closed=true;}};})});w.on('error',e=>errors.push(e));t.after(()=>w.close());return {w,time,errors,native,pool};
}

test('registration-substitution fails the post-registration observation and closes once',async t=>{
 const f=lifecycle(t,{verify:async()=>{throw Error('Registration substitution');}});await f.w.ready;assert.equal(f.w.active,false);assert.equal(f.native[0].closed,true);assert.equal(f.errors.length,1);assert.equal(f.time.jobs.size,0);await assert.rejects(f.w.check(),{code:'watchedFolderUnverified'});
});

test('task-retire-during-start: closing a held initial capture never registers a late native watcher',async t=>{
 const gate=deferred(),f=lifecycle(t,{capture:async()=>{await gate.promise;return {workspace:'/synthetic'};}});await settle();assert.equal(f.pool.outstanding,1);f.w.close();await f.w.ready;assert.equal(f.native.length,0);assert.equal(f.errors.length,0);assert.equal(f.time.jobs.size,0);gate.resolve();await settle();assert.equal(f.pool.outstanding,0);assert.equal(f.native.length,0);
});

test('synchronous registration failure and early native errors share one terminal path',async t=>{
 const f=lifecycle(t,{watch:()=>{throw Error('Synthetic native registration failure');}});await f.w.ready;assert.equal(f.errors.length,1);assert.equal(f.time.jobs.size,0);
 const g=lifecycle(t,{watch:()=>({on(type,handler){if(type==='error')handler(Error('Synthetic immediate native error'));},close(){}})});await g.w.ready;assert.equal(g.errors.length,1);assert.equal(g.w.active,false);assert.equal(g.time.jobs.size,0);
});

test('a global outstanding-IO cap includes timed-out startup and rejects new attempts',async t=>{
 const pool=createFolderProbePool(2),gate=deferred();const capture=async()=>{await gate.promise;return {workspace:'/synthetic'};};
 const a=lifecycle(t,{pool,capture}),b=lifecycle(t,{pool,capture});await settle();assert.equal(pool.outstanding,2);
 await a.time.advance(2000);await b.time.advance(2000);await Promise.all([a.w.ready,b.w.ready]);assert.equal(pool.outstanding,2);
 const c=lifecycle(t,{pool,capture});await c.w.ready;assert.equal(c.native.length,0);assert.equal(c.errors.length,1);assert.equal(pool.outstanding,2);assert.equal(c.time.jobs.size,0);
 gate.resolve();await settle();assert.equal(pool.outstanding,0);assert.equal(a.native.length+b.native.length+c.native.length,0);
});

for(const change of ['remove-task','replace-task','disable-agent','change-folder-in-place'])test(change+' retires a held controller verification without another notice or run',async t=>{
 const f=await folderFixture(t),gate=deferred();f.setVerify(()=>gate.promise);const pending=f.agent.handle(f.trigger,['old.txt']);await settle();
 if(change==='remove-task')f.store.state.schedules=[];else if(change==='replace-task')f.store.state.schedules=[{id:'task'}];else if(change==='disable-agent')f.store.state.settings.agent.enabled=false;else f.trigger.folder+='-changed';
 if(change!=='change-folder-in-place')f.refresh();gate.resolve();await pending;await settle();assert.equal(f.runs.length,0);assert.equal(f.agent.runsToday(),0);assert.equal(f.agent.inbox().length,0);
});

test('task removal during controller startup prevents late registration',async t=>{
 const f=await folderFixture(t),gate=deferred();f.setCapture(()=>gate.promise);const updated=await f.agent.saveTrigger({...f.trigger,filter:'*.md'});const starting=f.wrappers.at(-1);await settle();assert.equal(starting.active,false);
 f.store.state.schedules=[];f.refresh();await starting.ready;assert.equal(starting.closed,true);gate.resolve();await settle();assert.equal(f.native.length,1);assert.equal(f.runs.length,0);assert.equal(f.agent.inbox().length,0);assert.deepEqual(f.agent.view().watching,[]);
});

test('the default pool admits at most twenty actual unfinished operations',async()=>{
 const pool=createFolderProbePool(),gate=deferred();const requests=Array.from({length:20},()=>pool.run(()=>gate.promise));assert.equal(pool.outstanding,20);await assert.rejects(pool.run(()=>assert.fail('not admitted')),{code:'watchedFolderUnverified'});assert.equal(pool.outstanding,20);gate.resolve();await Promise.all(requests);assert.equal(pool.outstanding,0);
});

test('a notification never postpones an earlier idle-health deadline',async t=>{
 const f=await folderFixture(t);await f.time.advance(29500);const before=f.checks();f.event('pending.txt');assert.deepEqual([...f.time.jobs.values()].map(x=>x.at).sort((a,b)=>a-b),[30000,59500]);await f.time.advance(30000);assert.equal(f.checks(),before+1);
});
