import assert from 'node:assert/strict';
import {Workbench, nextOccurrence} from '../../desktop/workbench.mjs';
import {Store} from '../../desktop/store.mjs';
import {transitionCases} from './schedule-calendar-cases.mjs';

export async function lifecycleChecks(zone) {
  const results=[];
  const check=async(name,run)=>{try{await run();results.push({name});}catch(error){results.push({name,error:error.message});}};
  const transition=transitionCases[zone];
  if (!transition) return results;
  const input={name:'Synthetic calendar task',prompt:'Return a synthetic report.',provider:'codex',frequency:'daily',time:transition.time,delivery:'desktop'};
  function fixture(after=transition.before,state) {
    let now=new Date(after);
    const store=state?{state:structuredClone(state)}:new Store('synthetic');
    const saves=[],calls=[];
    store.save=async()=>{saves.push(structuredClone(store.state.schedules||[]));};
    const work=new Workbench({store,now:()=>now,execute:async request=>{
      calls.push({request,claim:structuredClone(saves.at(-1).find(task=>task.id===request.id))});
      return {text:'Synthetic result',conversationId:'synthetic-result'};
    }});
    const settle=async()=>{for(let i=0;i<30&&work.busy.size;i++)await new Promise(resolve=>setImmediate(resolve));assert.equal(work.busy.size,0,'synthetic work completed');};
    return {work,store,calls,saves,setNow:at=>{now=new Date(at);},settle};
  }
  await check('saving on gap day restores requested daily and weekly clocks',async()=>{
    const f=fixture(transition.late);
    const daily=await f.work.saveSchedule(input);
    const weekly=await f.work.saveSchedule({...input,frequency:'weekly',day:0});
    assert.equal(daily.nextRun,transition.next);
    assert.equal(weekly.nextRun,transition.weekly);
    assert.equal(f.saves.at(-1).find(task=>task.id===daily.id).nextRun,transition.next);
    assert.equal(f.calls.length,0);
  });
  await check('resume recomputes in host zone despite different saved metadata',async()=>{
    const f=fixture(),task=await f.work.saveSchedule({...input,enabled:false});
    task.timezone='UTC';f.setNow(transition.late);
    await f.work.toggle(task.id,true);
    assert.equal(task.nextRun,transition.next);
    assert.equal(f.saves.at(-1)[0].nextRun,transition.next);
    assert.equal(task.timezone,'UTC');
    assert.equal(f.calls.length,0);
  });
  await check('due claims precede execution and repeated ticks cannot duplicate a slot',async()=>{
    const f=fixture(),task=await f.work.saveSchedule(input);
    assert.equal(task.nextRun,transition.gap);f.setNow(transition.gap);
    await Promise.all([f.work.tick(),f.work.tick()]);await f.settle();
    assert.equal(f.calls.length,1);assert.equal(task.nextRun,transition.next);
    assert.equal(f.calls[0].claim.nextRun,transition.next);
    assert.equal(f.calls[0].claim.last.status,'running');
    assert.equal(task.last.status,'complete');
    assert.equal(f.work.workflows.runs()[0].planned,transition.gap);
    await f.work.tick();await f.settle();assert.equal(f.calls.length,1);
    f.setNow(transition.next);await f.work.tick();await f.settle();
    assert.equal(f.calls.length,2);assert.equal(task.nextRun,transition.following);
  });
  await check('overdue ordinary tasks are missed without dispatch or clock drift',async()=>{
    const f=fixture(),task=await f.work.saveSchedule(input);f.setNow(transition.late);
    await f.work.tick();await f.settle();
    assert.equal(task.last.status,'missed');assert.equal(task.nextRun,transition.next);
    assert.equal(f.saves.at(-1)[0].nextRun,transition.next);assert.equal(f.calls.length,0);
  });
  await check('catch-up coalesces missed work once and restores the chosen clock',async()=>{
    const f=fixture(),task=await f.work.saveSchedule({...input,catchUp:true});f.setNow(transition.late);
    await f.work.tick();await f.settle();await f.work.tick();await f.settle();
    assert.equal(f.calls.length,1);assert.equal(task.last.status,'complete');
    assert.equal(task.nextRun,transition.next);assert.equal(f.calls[0].claim.nextRun,transition.next);
  });
  await check('paused and manual runs preserve existing nextRun and enabled intent',async()=>{
    const f=fixture(),task=await f.work.saveSchedule({...input,enabled:false});
    const planned=task.nextRun;f.setNow(transition.late);
    await f.work.tick();await f.settle();assert.equal(f.calls.length,0);
    await f.work.run(task.id,true);
    assert.equal(f.calls.length,1);assert.equal(task.nextRun,planned);assert.equal(task.enabled,false);
  });
  await check('unavailable tasks remain due until available without an early claim',async()=>{
    const f=fixture(),task=await f.work.saveSchedule(input);f.setNow(transition.gap);
    f.work.available=()=>false;await f.work.tick();await f.settle();
    assert.equal(task.nextRun,transition.gap);assert.equal(task.last,undefined);assert.equal(f.calls.length,0);
    f.work.available=()=>true;await f.work.tick();await f.settle();
    assert.equal(f.calls.length,1);assert.equal(task.nextRun,transition.next);
  });
  await check('reconstruction keeps persisted nextRun until an ordinary recomputation',async()=>{
    const f=fixture(),task=await f.work.saveSchedule(input);
    const persisted=new Date(Date.parse(transition.next)+60*60000).toISOString();task.nextRun=persisted;
    const restored=fixture(transition.late,f.store.state);
    try {await restored.work.start();}finally{restored.work.stop();}
    assert.equal(restored.store.state.schedules[0].nextRun,persisted);assert.equal(restored.calls.length,0);
    await restored.work.toggle(task.id,true);
    assert.equal(restored.store.state.schedules[0].nextRun,transition.next);
  });
  await check('once remains absolute and intervals remain elapsed through the gap',async()=>{
    const f=fixture();
    const once=await f.work.saveSchedule({...input,frequency:'once',onceAt:transition.gap});
    const interval=await f.work.saveSchedule({...input,frequency:'interval',intervalMinutes:60,maxRuns:2});
    assert.equal(once.nextRun,transition.gap);
    assert.equal(interval.nextRun,new Date(Date.parse(transition.before)+60*60000).toISOString());
    const after=new Date(Date.parse(transition.gap)-30*60000);
    assert.equal(nextOccurrence({frequency:'interval',intervalMinutes:60},after),new Date(+after+60*60000).toISOString());
    f.setNow(transition.gap);await f.work.run(once.id);
    assert.equal(once.enabled,false);assert.equal(once.nextRun,transition.gap);
    assert.equal(f.calls.length,1);
  });
  return results;
}
