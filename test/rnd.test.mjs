import test from 'node:test';
import assert from 'node:assert/strict';
import {Rnd,RND_DEFAULTS,rndSpec,rndUsageGate,rndPrompt} from '../desktop/rnd.mjs';

const epoch=Date.parse('2026-11-09T01:00:00Z');
const input={name:'Improve this project',objective:'Find useful reliability improvements and test them.',sourceFolder:'C:/projects/source',provider:'codex'};
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const reading=(now=epoch,windows=[{id:'primary',label:'Session',usedPercent:20,resetsAt:new Date(now+4*3600000).toISOString()},{id:'secondary',label:'Weekly',usedPercent:30,resetsAt:new Date(now+4*86400000).toISOString()}])=>({fetchStatus:'ready',updatedAt:new Date(now).toISOString(),windows});
function fixture(options={}){
  let now=epoch;
  const calls=[],cancelled=[],saves=[];
  const timers={jobs:[],setTimeout(fn,ms){const job={fn,ms,type:'timeout'};this.jobs.push(job);return job;},setInterval(fn,ms){const job={fn,ms,type:'interval'};this.jobs.push(job);return job;},clearTimeout(job){job.cleared=true;},clearInterval(job){job.cleared=true;}};
  const store={state:{},save:async()=>{saves.push(JSON.parse(JSON.stringify(store.state)));}};
  const service=new Rnd({store,now:()=>now,timers,refreshUsage:async()=>reading(now),prepare:async()=>({workspace:'C:/candidates/one',sourceRevision:'baseline'}),execute:async request=>{calls.push(request);await request.onStarted('chat-1');return {conversationId:'chat-1',text:'Observed a failing fixture, fixed candidate/parser.mjs, node --test parser.test.mjs: 3 passed. Next: assess real input.'};},cancel:id=>cancelled.push(id),...options});
  return {service,store,calls,cancelled,saves,timers,advance:ms=>{now+=ms;},now:()=>now};
}
async function configured(f,patch={}){await f.service.save({...input,continuous:false,...patch});return f.service.view().programs[0];}
async function finish(f,id){await f.service.run(id,true);await f.service.pending;}

test('configuration whitelists state and enforces decreasing reserves and bounded cycles',()=>{
  const spec=rndSpec({...input,enabled:true,workspace:'evil',steps:[{status:'complete'}],prompt:'evil'});
  assert.deepEqual(spec,{...input,model:'auto',...RND_DEFAULTS});
  for(const patch of [{name:''},{objective:''},{sourceFolder:''},{provider:'paid-api'},{reservePercent:-1},{reservePercent:'10'},{nearResetReserve:11},{useFinalReserve:true,finalReservePercent:6},{useFinalReserve:true,finalResetMinutes:61},{stepMinutes:181},{stepMinutes:4},{scale:'huge'},{maxCyclesPerDay:1.2},{maxCyclesPerDay:101}])assert.throws(()=>rndSpec({...input,...patch}));
});

test('usage gate applies every allowance independently and never treats an expired reset as available',()=>{
  const spec=rndSpec(input);
  assert.equal(rndUsageGate(reading(),spec,epoch).allowed,true);
  const weekly=reading().windows[1],nearSession={...reading().windows[0],usedPercent:93,resetsAt:new Date(epoch+30*60000).toISOString()};
  assert.equal(rndUsageGate(reading(epoch,[nearSession,weekly]),spec,epoch).allowed,true);
  assert.equal(rndUsageGate(reading(epoch,[nearSession,{...weekly,usedPercent:90}]),spec,epoch).allowed,false);
  assert.equal(rndUsageGate(reading(epoch,[{...nearSession,usedPercent:95},weekly]),spec,epoch).allowed,false);
  assert.equal(rndUsageGate(reading(epoch,[{...nearSession,resetsAt:new Date(epoch-1).toISOString()},weekly]),spec,epoch).allowed,false);
  const final={...nearSession,usedPercent:99,resetsAt:new Date(epoch+5*60000).toISOString()};
  assert.equal(rndUsageGate(reading(epoch,[final,weekly]),spec,epoch).allowed,false);
  assert.equal(rndUsageGate(reading(epoch,[final,weekly]),{...spec,useFinalReserve:true},epoch).allowed,true);
  assert.equal(rndUsageGate(reading(epoch,[{...final,usedPercent:100},weekly]),{...spec,useFinalReserve:true},epoch).allowed,false);
});

test('usage requires fresh numeric readings, trusted availability and known future resets',()=>{
  const spec=rndSpec(input);
  for(const patch of [{stale:true},{fetchStatus:'cached'},{fetchStatus:'error'},{updatedAt:new Date(epoch-180001).toISOString()},{updatedAt:new Date(epoch+6000).toISOString()},{ordinaryUsageAllowed:false},{status:'rejected'},{spendControlReached:true},{modelLimits:[{spendControlReached:true}]},{modelLimits:[{blocked:true}]},{windows:[]},{windows:[{usedPercent:'30',resetsAt:new Date(epoch+60000).toISOString()}]},{windows:[{usedPercent:0,resetsAt:null}]},{windows:[{usedPercent:NaN,resetsAt:'tomorrow'}]}])assert.equal(rndUsageGate({...reading(),...patch},spec,epoch).allowed,false,JSON.stringify(patch));
  assert.equal(rndUsageGate(undefined,spec,epoch).allowed,false);
});

test('an in-flight poll keeps a fresh reading and still enforces its reserves and expiry',()=>{
  const current={...reading(),fetchStatus:'refreshing'};
  assert.equal(rndUsageGate(current,{},epoch).allowed,true);
  assert.equal(rndUsageGate({...current,windows:[]},{},epoch).allowed,false);
  assert.equal(rndUsageGate({...current,stale:true},{},epoch).allowed,false);
  assert.equal(rndUsageGate(current,{},epoch+180001).allowed,false);
  assert.equal(rndUsageGate(current,{reservePercent:70},epoch).allowed,false);
  assert.equal(rndUsageGate({...current,fetchStatus:'error'},{},epoch).allowed,false);
});

test('saved assignments start paused and inference is journaled before execution with a checkpoint',async()=>{
  const f=fixture(),p=await configured(f);
  assert.equal(p.enabled,false);assert.equal(p.status,'paused');assert.equal(f.calls.length,0);
  await finish(f,p.id);
  assert.equal(f.calls.length,1);assert.equal(p.status,'paused');assert.equal(p.steps[0].status,'complete');assert.equal(p.dailyCount,1);
  const request=f.calls[0];assert.equal(request.workspace,'C:/candidates/one');assert.ok(request.signal instanceof AbortSignal);assert.match(request.prompt,/independently review|not independent verification/i);
  assert.ok(f.saves.some(state=>state.rndPrograms[0].steps[0]?.status==='running'&&state.rndPrograms[0].dailyCount===1));
  assert.match(p.steps[0].verification,/AI report/);assert.equal(p.sourceRevision,'baseline');
});

test('unknown usage does not prepare or infer and may be retried only after an interval',async()=>{
  let prepared=0;const f=fixture({refreshUsage:async()=>null,prepare:async()=>{prepared++;}}),p=await configured(f);
  await f.service.toggle(p.id,true);await f.service.run(p.id);await f.service.pending;
  assert.equal(prepared,0);assert.equal(f.calls.length,0);assert.equal(p.enabled,true);assert.equal(p.status,'waiting');assert.match(p.reason,/Fresh subscription/);assert.ok(Date.parse(p.nextRunAt)>f.now());assert.equal(p.dailyCount,undefined);
});

test('usage is refreshed again after slow workspace preparation, preventing a stale admission',async()=>{
  let reads=0;const f=fixture({refreshUsage:async()=>++reads===1?reading():({...reading(),ordinaryUsageAllowed:false})}),p=await configured(f);
  await finish(f,p.id);assert.equal(reads,2);assert.equal(f.calls.length,0);assert.match(p.reason,/unavailable usage/);assert.equal(p.workspace,'C:/candidates/one');
});

test('concurrent run calls cannot duplicate a durable execution claim',async()=>{
  const saveGate=deferred(),f=fixture(),p=await configured(f);let first=true;
  f.store.save=async()=>{if(first){first=false;await saveGate.promise;}};
  const running=f.service.run(p.id,true);await assert.rejects(f.service.run(p.id,true),/already active/);assert.equal(f.calls.length,0);
  saveGate.resolve();await running;await f.service.pending;assert.equal(f.calls.length,1);assert.equal(p.steps.length,1);
});

test('an unsaved claim never executes, and a final persistence failure stops recurring work',async()=>{
  const f=fixture(),p=await configured(f);f.store.save=async()=>{throw Error('Disk full');};
  await assert.rejects(f.service.run(p.id,true),/Disk full/);assert.equal(f.calls.length,0);assert.equal(p.enabled,false);assert.equal(f.service.view().busy,false);assert.match(p.steps[0].error,/execution claim/);
  const g=fixture(),q=await configured(g);await g.service.toggle(q.id,true);const save=g.store.save;g.service.execute=async()=>{g.store.save=async()=>{throw Error('Final disk full');};return {text:'Completed one candidate check.'};};
  await g.service.run(q.id);await g.service.pending;assert.equal(q.enabled,false);assert.equal(q.status,'failed');assert.match(q.reason,/persist the checkpoint/);assert.match(g.service.view().persistenceError,/Final disk full/);g.store.save=save;
});

test('pause during preparation prevents inference even if preparation later succeeds',async()=>{
  const entered=deferred(),release=deferred(),f=fixture({prepare:async()=>{entered.resolve();await release.promise;return {workspace:'C:/candidate'};}}),p=await configured(f);
  await f.service.run(p.id,true);const pending=f.service.pending;await entered.promise;await f.service.stop(p.id);release.resolve();await pending;
  assert.equal(f.calls.length,0);assert.equal(p.enabled,false);assert.equal(p.steps[0].status,'stopped');assert.equal(f.service.view().busy,false);
});

test('pause cancels an active chat; late onStarted is also canceled with no automatic replay',async()=>{
  const entered=deferred(),release=deferred(),f=fixture({execute:async request=>{entered.resolve();await release.promise;await request.onStarted('late-chat');return {text:'Late result'};}}),p=await configured(f);
  await f.service.run(p.id,true);const pending=f.service.pending;await entered.promise;await f.service.stop(p.id);release.resolve();await pending;
  assert.deepEqual(f.cancelled,['late-chat']);assert.equal(p.steps[0].status,'stopped');assert.equal(p.steps[0].report,'Late result');assert.equal(p.checkpoints[0].report,'Late result');assert.equal(p.checkpoints[0].status,'stopped');assert.equal(p.enabled,false);await f.service.tick();assert.equal(p.steps.length,1);
});

test('foreground work prevents admission, and an active step yields promptly when foreground work arrives',async()=>{
  let busy=true;const f=fixture({foregroundBusy:()=>busy}),p=await configured(f);
  await f.service.run(p.id,true);assert.equal(f.calls.length,0);assert.match(p.reason,/Foreground work/);
  busy=false;const entered=deferred(),release=deferred();f.service.execute=async request=>{await request.onStarted('yield-chat');entered.resolve();await release.promise;return {text:'Partial'};};
  await f.service.toggle(p.id,true);await f.service.run(p.id);const pending=f.service.pending;await entered.promise;busy=true;f.timers.jobs.find(job=>job.type==='interval'&&job.ms===1000).fn();release.resolve();await pending;
  assert.deepEqual(f.cancelled,['yield-chat']);assert.equal(p.steps[0].status,'yielded');assert.equal(p.enabled,true);assert.equal(p.status,'waiting');assert.ok(Date.parse(p.nextRunAt)>f.now());
});

test('host step timeout cancels execution and preserves reviewable partial work',async()=>{
  const entered=deferred(),release=deferred(),f=fixture({execute:async request=>{await request.onStarted('timeout-chat');entered.resolve();await release.promise;return {text:'Partial'};}}),p=await configured(f);
  await f.service.toggle(p.id,true);await f.service.run(p.id);const pending=f.service.pending;await entered.promise;
  f.timers.jobs.find(job=>job.type==='timeout').fn();assert.equal(f.service.view().busy,true);release.resolve();await pending;
  assert.deepEqual(f.cancelled,['timeout-chat']);assert.equal(p.steps[0].status,'limited');assert.match(p.steps[0].error,/time limit/);
  // An uncertain timed-out step parks its task and the running brief continues; it is never replayed.
  assert.equal(p.enabled,true);assert.equal(p.status,'waiting');assert.equal(p.consecutiveFailures,1);assert.equal(p.tasks[0].status,'parked');assert.match(p.tasks[0].note,/uncertain/);
});

test('manual steps requested in a foreground chat queue once and execute when it ends',async()=>{
  let busy=true;const f=fixture({foregroundBusy:()=>busy}),p=await configured(f);
  await f.service.run(p.id,true);await f.service.run(p.id,true);
  assert.equal(p.pendingManual,true);assert.equal(p.enabled,false);assert.equal(p.steps.length,0);
  await f.service.tick();assert.equal(f.calls.length,0);
  busy=false;await f.service.tick();await f.service.pending;
  assert.equal(f.calls.length,1);assert.equal(p.pendingManual,undefined);assert.equal(p.enabled,false);
  await f.service.tick();assert.equal(f.calls.length,1);
});

test('pause, edit, and restart cancel queued manual steps without replay',async()=>{
  let busy=true;const f=fixture({foregroundBusy:()=>busy}),p=await configured(f);
  await f.service.run(p.id,true);await f.service.stop(p.id);assert.equal(p.pendingManual,undefined);
  await f.service.run(p.id,true);await f.service.save({...input,id:p.id});
  const updated=f.service.program(p.id);assert.equal(updated.pendingManual,undefined);
  await f.service.run(updated.id,true);await f.service.init();assert.equal(updated.pendingManual,undefined);assert.equal(updated.enabled,false);
  busy=false;await f.service.tick();assert.equal(f.calls.length,0);
});

test('a failed or empty step parks its task and continues; three in a row stop; explicit no-work stops',async()=>{
  for(const result of [{error:'Provider refused'},{text:''}]){
    let count=0;const f=fixture({execute:async()=>{count++;return result;}}),p=await configured(f);await f.service.toggle(p.id,true);await f.service.run(p.id);await f.service.pending;
    assert.equal(p.enabled,true);assert.equal(p.status,'waiting');assert.match(p.reason,/parked/);
    for(let i=0;i<4;i++){f.advance(3600000);await f.service.tick();await f.service.pending;}
    assert.equal(count,3);assert.equal(p.enabled,false);assert.equal(p.status,'failed');assert.match(p.reason,/3 problem steps in a row/);
  }
  let count=0;const f=fixture({execute:async()=>{count++;return {text:'Investigated the available scope. No useful independent work remains.\n[RND_IDLE]'};}}),p=await configured(f);await f.service.toggle(p.id,true);await f.service.run(p.id);await f.service.pending;
  assert.equal(p.enabled,false);assert.equal(p.status,'idle');f.advance(86400000);await f.service.tick();assert.equal(count,1);
  // A manually requested single step on a paused brief still stops for review.
  const g=fixture({execute:async()=>({error:'Provider refused'})}),q=await configured(g);await finish(g,q.id);assert.equal(q.enabled,false);assert.equal(q.status,'failed');
});

test('restart retains reports, marks in-flight steps interrupted, and requires deliberate resume',async()=>{
  const f=fixture(),p=await configured(f);p.enabled=true;p.status='running';p.steps=[{id:'finished',status:'complete',report:'Prior checked evidence'},{id:'inflight',status:'running',conversationId:'partial'}];
  const next=new Rnd({store:f.store,now:f.now});await next.init();assert.equal(p.enabled,false);assert.equal(p.recoveryRequired,true);assert.equal(p.steps[0].report,'Prior checked evidence');assert.equal(p.steps[1].status,'interrupted');
  await assert.rejects(next.run(p.id,true),/Review the interrupted step/);await next.toggle(p.id,true);assert.equal(p.recoveryRequired,false);assert.equal(p.enabled,true);
});

test('daily admission ledger survives bounded history and limits manual runs too',async()=>{
  const f=fixture(),p=await configured(f,{maxCyclesPerDay:1});await finish(f,p.id);p.steps=[];
  await finish(f,p.id);assert.equal(f.calls.length,1);assert.match(p.reason,/Daily R&D cycle limit/);
  f.advance(86400000);await finish(f,p.id);assert.equal(f.calls.length,2);assert.equal(p.dailyCount,1);
});

test('a restored backup pauses waiting assignments too because it can omit prior claims',async()=>{
  const f=fixture(),p=await configured(f);p.enabled=true;p.status='waiting';p.dailyCount=1;f.store.recovery={backup:'earlier'};
  await new Rnd({store:f.store,now:f.now}).init();assert.equal(p.enabled,false);assert.equal(p.recoveryRequired,true);assert.match(p.reason,/may omit earlier R&D steps and usage/);
});

test('malformed saved assignments fail closed without preventing other application startup',async()=>{
  const f=fixture();f.store.state.rndPrograms=[null,{...rndSpec(input),id:'bad',enabled:true,steps:{unexpected:true}}];
  await f.service.init();assert.equal(f.service.view().programs.length,2);for(const p of f.service.programs()){assert.equal(p.enabled,false);assert.equal(p.invalidConfiguration,true);assert.equal(p.recoveryRequired,true);}
  await assert.rejects(f.service.toggle('bad',true),/invalid saved/);assert.equal(f.calls.length,0);
  f.store.state.rndPrograms={bad:'collection'};await f.service.init();assert.equal(f.service.programs().length,0);assert.deepEqual(f.store.state.rndRecovery.record,{bad:'collection'});
});

test('scheduler persists configuration failures instead of repeatedly attempting them',async()=>{
  const f=fixture(),p=await configured(f);p.enabled=true;p.stepMinutes=999;
  await f.service.tick();assert.equal(p.enabled,false);assert.equal(p.status,'failed');assert.match(p.reason,/stepMinutes/);assert.equal(f.saves.at(-1).rndPrograms[0].enabled,false);assert.equal(f.calls.length,0);
});

test('waiting admissions cannot evict actual checkpoints from the next prompt',async()=>{
  const f=fixture(),p=await configured(f);await finish(f,p.id);
  const checkpoint=p.checkpoints[0];assert.match(checkpoint.report,/fixed candidate/);
  f.service.refreshUsage=async()=>null;
  for(let index=0;index<55;index++)await finish(f,p.id);
  assert.equal(p.steps.length,50);assert.equal(p.steps.some(step=>step.report),false);assert.equal(p.checkpoints.length,1);assert.deepEqual(p.checkpoints[0],checkpoint);
  const next=new Rnd({store:f.store,now:f.now});await next.init();assert.match(rndPrompt(p,{id:'next'}),/fixed candidate/);assert.equal(f.calls.length,1);
});

test('a valid edit clears invalid configuration while retaining recovery review',async()=>{
  const f=fixture(),p=await configured(f);p.invalidConfiguration=true;p.recoveryRequired=true;
  await f.service.save({...input,id:p.id});const edited=f.service.program(p.id);assert.equal(edited.invalidConfiguration,undefined);assert.equal(edited.recoveryRequired,true);
  await f.service.toggle(p.id,true);assert.equal(edited.recoveryRequired,false);assert.equal(edited.enabled,true);
});

test('prompt carries bounded prior checkpoints as evidence and calls for worthwhile development with honest limits',()=>{
  const program={...rndSpec(input),workspace:'C:/candidate',steps:Array.from({length:9},(_,id)=>({id:String(id),report:'report '+id,status:'complete'}))};
  // A selection step gets the ledger and only the latest report, so old work does not anchor the choice.
  const prompt=rndPrompt(program,{id:'new'});assert.doesNotMatch(prompt,/report 7/);assert.match(prompt,/report 8/);
  for(const pattern of [/selection step/,/at least three candidate opportunities/,/notes_overview/,/research_search/,/baseline/,/Research record/,/sources/,/acceptance check/,/Reject busywork/,/Do not publish/,/Do not modify the source baseline/,/not independent verification/,/\[RND_TASK\]/,/\[RND_IDLE\]/,/no tool-call limit/,/doneWhen/,/save point/])assert.match(prompt,pattern);
});

test('overnight uses every remaining allowance and bypasses the daily cap until the first current reset',async()=>{
  const f=fixture(),p=await configured(f,{maxCyclesPerDay:1});p.dailyCount=12;p.day=new Date(epoch).toISOString().slice(0,10);
  f.service.refreshUsage=async()=>reading(f.now(),reading().windows.map(w=>({...w,usedPercent:99})));
  await f.service.overnight(p.id,8);
  assert.equal(p.reservePercent,10);assert.equal(p.maxCyclesPerDay,1);assert.equal(Date.parse(p.overnight.until),epoch+4*3600000);
  assert.equal(rndUsageGate(reading(f.now(),reading().windows.map(w=>({...w,usedPercent:99}))),p,f.now()).allowed,true);
  for(let i=0;i<8;i++){await f.service.tick();await f.service.pending;f.advance(60001);}
  assert.equal(f.calls.length,8);assert.equal(p.dailyCount,20);assert.equal(p.steps.every(s=>s.usageBefore.windows.every(w=>w.reservePercent===0)),true);
  f.advance(4*3600000);await f.service.tick();assert.equal(p.enabled,false);assert.equal(p.overnight,undefined);assert.match(p.reason,/session finished/);assert.equal(f.calls.length,8);
});

test('overnight refuses unknown, exhausted or stale allowance and concurrent owner edits without mutation',async()=>{
  for(const entry of [null,{...reading(),stale:true},reading(epoch,[{...reading().windows[0],usedPercent:100}])]){
    const f=fixture({refreshUsage:async()=>entry}),p=await configured(f);
    await assert.rejects(f.service.overnight(p.id),/cannot start/);assert.equal(p.enabled,false);assert.equal(p.overnight,undefined);
  }
  const f=fixture(),p=await configured(f),gate=deferred();f.service.refreshUsage=()=>gate.promise;
  const start=f.service.overnight(p.id);await f.service.stop(p.id);gate.resolve(reading());await assert.rejects(start,/state changed/);assert.equal(p.enabled,false);
  for(const hours of [0,13,'8',NaN])await assert.rejects(f.service.overnight(p.id,hours),/duration/);
});

test('overnight expiry pauses while foreground work is busy and survives a waiting restart with the original deadline',async()=>{
  let busy=false;const f=fixture({foregroundBusy:()=>busy}),p=await configured(f);await f.service.overnight(p.id,1);
  const until=p.overnight.until;await f.service.init();assert.equal(p.enabled,true);assert.equal(p.overnight.until,until);
  busy=true;f.advance(3600001);await f.service.tick();assert.equal(p.enabled,false);assert.equal(p.overnight,undefined);assert.equal(f.calls.length,0);
});

test('overnight timeout continues only after a settled tool-free checkpoint, never an uncertain or empty outcome',async()=>{
  for(const result of [{text:'Partial checkpoint; inspect candidate before next work.',safeToContinue:true},{text:'Partial uncertain tool.',safeToContinue:false},{text:'',safeToContinue:true}]){
    const entered=deferred(),release=deferred(),f=fixture({execute:async request=>{await request.onStarted('timed');entered.resolve();await release.promise;return result;}}),p=await configured(f);
    await f.service.overnight(p.id);await f.service.tick();const pending=f.service.pending;await entered.promise;
    f.timers.jobs.find(job=>job.type==='timeout').fn();release.resolve();await pending;
    assert.equal(p.steps[0].status,'limited');assert.equal(p.steps.length,1);
    // Every timeout continues with a fresh step; an uncertain or empty one parks its task and counts as a problem.
    assert.equal(p.enabled,true);assert.equal(p.status,'waiting');assert.equal(Date.parse(p.nextRunAt),f.now()+60000);
    assert.equal(p.consecutiveFailures||0,result.safeToContinue&&result.text?0:1);
  }
});

test('overnight usage is denied after expiry even in direct tool gates and normal configuration retains effort',async()=>{
  const f=fixture(),p=await configured(f,{effort:'high'});assert.equal(p.effort,'high');await f.service.overnight(p.id,1);
  f.advance(3600001);assert.equal(rndUsageGate(reading(f.now()),p,f.now()).allowed,false);
  await f.service.stop(p.id);assert.equal(p.overnight,undefined);assert.equal(p.effort,'high');assert.equal(p.reservePercent,10);
  assert.throws(()=>rndSpec({...input,effort:'execute things'}),/effort/);
});

test('enabling legacy consume-all configuration creates a finite session and waits for journaled reset evidence',async()=>{
  let entry=null;const f=fixture({refreshUsage:async()=>entry}),p=await configured(f,{reservePercent:0,nearResetReserve:0,finalReservePercent:0});
  await f.service.toggle(p.id,true);const outer=p.overnight.until;assert.equal(p.overnight.awaitingAllowance,true);
  assert.equal(rndUsageGate(reading(),p,f.now()).allowed,false);await f.service.tick();await f.service.pending;assert.equal(f.calls.length,0);assert.equal(p.enabled,true);assert.equal(p.overnight.until,outer);
  f.advance(60001);entry=reading(f.now(),[{...reading().windows[0],usedPercent:99,resetsAt:new Date(f.now()+1800000).toISOString()}]);
  await f.service.tick();await f.service.pending;assert.equal(f.calls.length,1);assert.equal(p.overnight.awaitingAllowance,undefined);assert.equal(Date.parse(p.overnight.until),f.now()+1800000);
  assert.ok(f.saves.some(state=>state.rndPrograms[0].overnight?.until===p.overnight.until&&state.rndPrograms[0].steps.at(-1)?.status==='checking'));
  const g=fixture(),q=await configured(g,{reservePercent:0,nearResetReserve:0,finalReservePercent:0});q.enabled=true;q.status='waiting';await g.service.init();assert.equal(q.overnight.awaitingAllowance,true);assert.equal(q.enabled,true);
  q.status='running';q.steps=[{id:'unfinished',status:'running'}];delete q.overnight;await g.service.init();assert.equal(q.enabled,false);assert.equal(q.overnight,undefined);assert.equal(q.recoveryRequired,true);
});

const record=(title,area,status='continue',extra={})=>`Did work.\n[RND_TASK]${JSON.stringify({title,area,status,summary:title+' state',ideas:[],...extra})}[/RND_TASK]`;
async function steps(reports,patch){
  const prompts=[];const f=fixture({execute:async request=>{prompts.push(request);await request.onStarted('one-chat');return {conversationId:'one-chat',text:reports[prompts.length-1]};}}),p=await configured(f,patch);
  await f.service.toggle(p.id,true);
  for(let i=0;i<reports.length;i++){if(i)f.advance(3600000);await f.service.tick();await f.service.pending;}
  return {f,p,prompts};
}
test('a task runs until its fixed done check passes, then a selection step avoids recent areas and done work',async()=>{
  const done='node --test test/backup-cap.test.mjs passes with the late-mutation case';
  const reports=[record('Backup cap safety','cleanup','continue',{doneWhen:done,ideas:[{title:'Capability finder',area:'discoverability',why:'Users lose track'}]}),
    record('Backup cap safety','cleanup','continue',{doneWhen:'also cover every other cleanup path'}),record('Backup cap safety','cleanup'),record('Backup cap safety','cleanup'),
    record('Backup cap safety','cleanup','done',{check:'4 passed, 0 failed'}),record('Capability finder','discoverability','continue',{doneWhen:'finder lists 5 capabilities'})];
  const {p,prompts}=await steps(reports);
  assert.equal(prompts.length,6);
  assert.equal(prompts[0].selecting,true);assert.match(prompts[0].prompt,/concrete done check in doneWhen/);
  for(let i=1;i<5;i++){assert.equal(prompts[i].selecting,false);assert.match(prompts[i].prompt,new RegExp(`Current task \\(step ${i+1}\\)`));}
  assert.ok(prompts.slice(1,5).every(request=>request.prompt.includes(done)),'the first done check stays fixed; a later wider one is ignored');
  assert.doesNotMatch(prompts[3].prompt.split('Current task')[1].split('\n')[0],/also cover every other cleanup path/);
  assert.equal(prompts[5].selecting,true);assert.match(prompts[5].prompt,/recently worked areas \["cleanup"\]/);assert.match(prompts[5].prompt,/Capability finder/);
  const cap=p.tasks.find(task=>task.title==='Backup cap safety');
  assert.equal(cap.status,'done');assert.equal(cap.steps,5);assert.equal(cap.doneWhen,done);assert.equal(cap.check,'4 passed, 0 failed');
  assert.equal(p.tasks.find(task=>task.title==='Capability finder').status,'continue');
  assert.deepEqual(p.ideas,[],'a chosen idea leaves the backlog');
  assert.deepEqual(prompts.map(request=>request.conversationId),[null,'one-chat','one-chat','one-chat','one-chat','one-chat']);assert.equal(p.conversationId,'one-chat');
  assert.ok(prompts.every(request=>request.chatNote&&Number.isFinite(request.saveAt)&&request.toolLimit===undefined));
});
test('done needs an observed check, and only stalled tasks are parked',async()=>{
  const {p,prompts}=await steps([record('Parser fix','parsing','continue',{doneWhen:'parser test passes'}),record('Parser fix','parsing','done'),record('Parser fix','parsing','continue',{progress:false}),record('Parser fix','parsing','continue',{progress:false}),record('Other','docs')],{scale:'fixes'});
  const task=p.tasks.find(item=>item.title==='Parser fix');
  assert.equal(prompts[2].selecting,false,'done without a check result keeps the task');
  assert.equal(task.status,'parked');assert.match(task.note,/without progress/);assert.equal(prompts[4].selecting,true);
  const {p:q}=await steps([record('A','x','continue',{doneWhen:'d'}),record('A','x','continue',{progress:false}),record('A','x'),record('A','x','continue',{progress:false})]);
  assert.equal(q.tasks[0].status,'continue','progress resets the stall count');
});
test('save points and allowance stops keep the checkpoint and continue instead of failing the session',async()=>{
  let n=0;const f=fixture({execute:async request=>{n++;await request.onStarted('c');return n===1?{text:record('Parser fix','parsing'),savePoint:true}:{text:'Partial',usageStopped:'Weekly reached its 0% reserve.'};}}),p=await configured(f);
  await f.service.toggle(p.id,true);await f.service.run(p.id);await f.service.pending;
  assert.equal(p.steps[0].status,'complete');assert.match(p.reason,/Save point/);assert.equal(p.enabled,true);assert.equal(p.status,'waiting');assert.equal(p.consecutiveFailures,0);assert.equal(p.tasks[0].status,'continue');
  f.advance(3600000);await f.service.tick();await f.service.pending;
  assert.equal(p.enabled,true);assert.equal(p.status,'waiting');assert.match(p.reason,/reserve/);
  assert.equal(p.currentTaskId,p.tasks[0].id);assert.equal(p.tasks[0].steps,1);
});

test('usage lost at dispatch does not spend a step or park an active task',async()=>{
  let n=0;
  const f=fixture({execute:async()=>++n===1?{text:record('Parser fix','parsing')}:
    {usageStopped:'Fresh subscription usage is unavailable.',inferenceStarted:false}});
  const p=await configured(f,{continuous:true});
  await f.service.toggle(p.id,true);await f.service.run(p.id);await f.service.pending;
  await f.service.tick();await f.service.pending;
  assert.equal(n,2);assert.equal(p.dailyCount,1);assert.equal(p.consecutiveFailures,0);
  assert.equal(p.currentTaskId,p.tasks[0].id);assert.equal(p.tasks[0].status,'continue');
  assert.equal(p.steps.at(-1).status,'limited');assert.equal(p.status,'waiting');
  assert.equal(Date.parse(p.nextRunAt),f.now()+60_000);
});
test('pre-tracking work is recorded as done, and 0.7.24 parked records are corrected',async()=>{
  const report={id:'s1',stepId:'s1',status:'complete',report:'Fixed backup cap.',finishedAt:new Date(epoch).toISOString()};
  const f=fixture();f.store.state.rndPrograms=[{...rndSpec(input),id:'a',steps:[report]},{...rndSpec(input),id:'b',steps:[report],currentTaskId:'t',tasks:[{id:'t',title:'Work recorded before task tracking',area:'earlier work',status:'parked',steps:10}]}];
  await f.service.init();
  const [a,b]=f.store.state.rndPrograms;
  assert.equal(a.tasks[0].status,'done');assert.equal(b.tasks[0].status,'done');assert.equal(b.currentTaskId,null);assert.match(b.tasks[0].note,/completed work/);
});

test('overnight expiry keeps the real stop reason of an earlier failure',async()=>{
  const f=fixture({execute:async()=>({error:'Provider refused'})}),p=await configured(f);
  await f.service.overnight(p.id);
  for(let i=0;i<3;i++){await f.service.tick();await f.service.pending;f.advance(120000);}
  assert.equal(p.status,'failed');const reason=p.reason;assert.match(reason,/Provider refused/);
  f.advance(9*3600000);await f.service.tick();
  assert.equal(p.overnight,undefined);assert.equal(p.status,'failed');assert.match(p.reason,/^Overnight session ended early\. /);assert.ok(p.reason.endsWith(reason));
  const g=fixture(),q=await configured(g);await g.service.overnight(q.id);g.advance(9*3600000);await g.service.tick();assert.match(q.reason,/^Overnight session finished/);
});
test('overnight steps save at least every 45 minutes and are cancelled only after a grace period',async()=>{
  const f=fixture(),p=await configured(f);await f.service.overnight(p.id);await f.service.tick();await f.service.pending;
  assert.equal(f.calls[0].stepMinutes,45);assert.equal(f.calls[0].saveAt,f.now()+45*60000);assert.equal(f.calls[0].toolLimit,undefined);
  assert.equal(f.timers.jobs.find(job=>job.type==='timeout').ms,50*60000);
});
