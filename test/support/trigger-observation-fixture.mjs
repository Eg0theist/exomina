import assert from 'node:assert/strict';
import path from 'node:path';
import {AgentTriggers} from '../../desktop/agent-triggers.mjs';
const start=Date.parse('2026-11-15T00:00:00Z');
export const settle=async()=>{for(let i=0;i<6;i++)await new Promise(resolve=>setImmediate(resolve));};
export async function observationFixture({store:givenStore,verdict={abstained:true},budget=10,save}={}){
  let tick=0,next=0,asks=0,writes=0;const jobs=new Map(),watches=[],runs=[],events=[];
  const store=givenStore||{state:{settings:{agent:{enabled:true,dailyBudget:budget}},schedules:[{id:'task'}],agentTriggers:[],agentInbox:[]},save:async()=>{writes++;if(save)await save();}};
  const agent=new AgentTriggers({store,clock:()=>new Date(start+tick),decisions:()=>({ask:async()=>{asks++;return verdict;}}),cleanup:()=>null,emit:e=>events.push(e),
    watch:(folder,options,callback)=>{const watcher={folder,options,callback,closed:false,handlers:{}};watches.push(watcher);return {on(type,fn){watcher.handlers[type]=fn;return this;},close(){watcher.closed=true;}};},
    runTask:async(id,extra)=>{runs.push({id,at:tick,extra});return {status:'complete',conversationId:'synthetic-result'};},
    setTimer:(fn,ms)=>{const key=++next;jobs.set(key,{at:tick+ms,fn});return key;},clearTimer:key=>jobs.delete(key)});
  let trigger=await agent.saveTrigger({name:'Synthetic folder',folder:path.resolve('synthetic-observation-folder'),taskId:'task',filter:'*.txt'});
  const advance=async until=>{let limit=0;while(true){const due=[...jobs.entries()].filter(([,v])=>v.at<=until).sort((a,b)=>a[1].at-b[1].at||a[0]-b[0])[0];if(!due)break;assert.ok(++limit<1000,'finite timer work');tick=due[1].at;jobs.delete(due[0]);await due[1].fn();await settle();}tick=until;await settle();};
  const retire=async kind=>{const previous=watches.at(-1),queued=[...jobs.values()].map(job=>job.fn);if(kind==='edit')trigger=await agent.saveTrigger({...trigger,filter:'*.md'});else{store.state.schedules=[{id:'task'}];agent.refresh();}previous.callback('change',null);previous.callback('change','stale.txt');for(const fn of queued)await fn();await settle();};
  const summary=()=>({runAt:runs.map(x=>x.at),files:agent.inbox().filter(x=>x.runStarted).reverse().map(x=>x.files),asks,diagnostics:agent.inbox().filter(x=>!x.runStarted&&x.observation).reverse().map(x=>({kind:x.observation.kind,files:x.files||[],notifications:x.observation.unnamedNotifications||0,omitted:x.observation.filesOmitted===true}))});
  return {agent,store,jobs,watches,runs,events,advance,retire,summary,trigger:()=>trigger,asks:()=>asks,writes:()=>writes,tick:()=>tick};
}
export async function runObservationJourney(testCase){
  const f=await observationFixture();let maxFiles=0,maxTimers=0;
  try{for(const action of testCase.actions){await f.advance(action.at);if(action.kind==='event')f.watches.at(-1).callback('change',action.buffer?Buffer.alloc(0):action.name);
    else if(action.kind==='storm')for(let i=0;i<action.count;i++)f.watches.at(-1).callback('change',null);
    else if(action.kind==='error')f.watches.at(-1).handlers.error(Error('Synthetic watcher failure'));
    else await f.retire(action.kind);
    for(const entry of f.agent.watchers.values())maxFiles=Math.max(maxFiles,entry.files.size);maxTimers=Math.max(maxTimers,f.jobs.size);await settle();}
    await f.advance(testCase.until);return {id:testCase.id,observed:f.summary(),expected:testCase.expected,inbox:f.agent.inbox(),budget:f.agent.runsToday(),maxFiles,maxTimers,watching:f.agent.watchers.size};
  }finally{f.agent.stop();}
}
