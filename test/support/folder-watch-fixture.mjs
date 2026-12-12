import path from 'node:path';
import {AgentTriggers} from '../../desktop/agent-triggers.mjs';
import {VerifiedFolderWatch,createFolderProbePool} from '../../desktop/verified-folder-watch.mjs';
export const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
export const settle=async()=>{for(let i=0;i<12;i++)await new Promise(r=>setImmediate(r));};
export function timers(){let now=0,id=0;const jobs=new Map();const set=(fn,ms)=>{const key=++id;jobs.set(key,{fn,at:now+ms});return key;};const clear=key=>jobs.delete(key);const advance=async target=>{let n=0;while(true){const next=[...jobs].filter(([,x])=>x.at<=target).sort((a,b)=>a[1].at-b[1].at||a[0]-b[0])[0];if(!next)break;if(++n>1000)throw Error('Unbounded timer work');now=next[1].at;jobs.delete(next[0]);next[1].fn();await settle();}now=target;await settle();};return {jobs,set,clear,advance,now:()=>now};}
export async function folderFixture(t,options={}){
 const time=timers(),native=[],wrappers=[],runs=[],events=[],pool=createFolderProbePool();let root=1,checks=0,captures=0,asks=0,saveHook=null,verifyHook=null,captureHook=null;
 const store={state:{settings:{agent:{enabled:true,dailyBudget:10}},schedules:[{id:'task'}],agentTriggers:[],agentInbox:[]},save:async()=>{if(saveHook)await saveHook();}};
 const folder=path.resolve('synthetic-folder-watch');
 const agent=new AgentTriggers({store,clock:()=>new Date(Date.parse('2026-11-15T00:00:00Z')+time.now()),emit:e=>events.push(e),
  decisions:()=>options.decisions?{ask:async()=>{asks++;return options.decisions();}}:null,
  runTask:async(id,prompt)=>{runs.push({id,prompt});return {status:'complete'};},setTimer:time.set,clearTimer:time.clear,
  watch:(p,o,cb)=>{const w=new VerifiedFolderWatch(p,o,cb,{pool,setTimer:time.set,clearTimer:time.clear,monotonic:time.now,
   capture:async()=>{captures++;if(captureHook)await captureHook();return {workspace:p,root};},
   verify:async b=>{checks++;if(verifyHook)await verifyHook();if(root!==b.root)throw Error('Synthetic directory identity changed');},
   watch:(p,o,cb)=>{if(options.registration)options.registration();const row={p,o,callback:cb,handlers:{},closed:false};native.push(row);return {on:(type,fn)=>{row.handlers[type]=fn;},close:()=>{row.closed=true;}};}});wrappers.push(w);return w;}});
 t.after(()=>agent.stop());
 const trigger=await agent.saveTrigger({name:'Synthetic root watch',folder,taskId:'task',filter:'*.txt'});await wrappers[0].ready;await settle();
 return {agent,store,time,native,wrappers,runs,events,pool,trigger,checks:()=>checks,captures:()=>captures,asks:()=>asks,
  changeRoot:()=>root++,setSave:fn=>{saveHook=fn;},setVerify:fn=>{verifyHook=fn;},setCapture:fn=>{captureHook=fn;},
  event:name=>native.at(-1).callback('change',name),refresh:()=>agent.refresh()};
}
