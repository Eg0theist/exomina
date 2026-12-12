// Executes actual WorkPlans hooks and JSX callbacks against the real coordinated
// backend through actual main dispatch. Hooks, transport and persistence are
// controlled; this is not a React render, IPC timing or provider acceptance test.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {CoordinatedWorkPlans} from '../../desktop/work-plan-coordinator.mjs';
import {workPlanStore} from './work-plan-store.mjs';
import {goalPlanDraft} from '../../desktop/composer-commands.mjs';

export const workPlanSource=fs.readFileSync(process.env.EXOMINA_WORK_PLAN_SOURCE||new URL('../../src/WorkPlans.jsx',import.meta.url),'utf8');
const mainSource=fs.readFileSync(new URL('../../desktop/main.mjs',import.meta.url),'utf8');
const clone=value=>structuredClone(value);
export const turn=()=>new Promise(resolve=>setImmediate(resolve));
function gate(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
function region(source,start,end){
 const a=source.indexOf(start),b=source.indexOf(end,a+start.length);
 assert.ok(a>=0&&b>a,'actual source region: '+start);return source.slice(a,b);
}
function expression(source,attribute){
 const marker=attribute+'={',at=source.indexOf(marker);assert.ok(at>=0,'actual JSX expression: '+attribute);
 let depth=1,quote='',escaped=false;
 for(let i=at+marker.length;i<source.length;i++){
  const c=source[i];
  if(quote){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c===quote)quote='';}
  else if(['"', "'", '`'].includes(c))quote=c;
  else if(c==='{')depth++;
  else if(c==='}'&&--depth===0)return source.slice(at+marker.length,i);
 }
 assert.fail('unclosed expression: '+attribute);
}
const component=region(workPlanSource,'export default function WorkPlans(',' return <section');
const initial=region(workPlanSource,'const initial=','export default function');
const form=region(workPlanSource,'<form className="workbench-editor"','<label>');
function button(label){
 const end=workPlanSource.indexOf('>'+label+'</button>');
 assert.ok(end>=0,'actual action button: '+label);
 return workPlanSource.slice(workPlanSource.lastIndexOf('<button',end),end);
}
const remove=button('Remove plan'),pause=button('Pause plan');
const errorTag=workPlanSource.match(/\{([^{}\n]+)&&<p role="alert" className="inline-error">\{([^{}]+)\}<\/p>\}/);
assert.ok(errorTag,'actual error display');
const script=initial+'\n'+component.replace('export default function','function')+
 '\nreturn {plans,form,busy,error:('+errorTag[2]+'),load,act,'+
 'submit:('+expression(form,'onSubmit')+'),'+
 'remove:plan=>('+expression(remove,'onClick')+')(),'+
 'pause:plan=>('+expression(pause,'onClick')+')(),'+
 'removeDisabled:plan=>('+expression(remove,'disabled')+'),'+
 'pauseDisabled:('+expression(pause,'disabled')+')};}\nglobalThis.Component=WorkPlans;';
const dispatch=region(mainSource,"    case 'plans.view':","    case 'projects.save':");
export const planInput=()=>({name:'Synthetic review plan',goal:'Compare local fixture evidence',reviewMode:'automatic',coordinatorProvider:'codex',maxRequests:8,
 steps:[{name:'Investigate',prompt:'Collect synthetic evidence',provider:'codex',after:'independent'},{name:'Synthesis',prompt:'Summarize the evidence',provider:'codex',after:'previous'}]});

export async function workPlanFixture({running=true,failSave=false}={}){
 const store=workPlanStore({conversations:[],projects:[]},async()=>{if(failSave)throw Error('Synthetic persistence failure');});
 const active=new Set(),sends=[],cancels=[],events=[];
 const backend=new CoordinatedWorkPlans({store,providerReady:id=>id==='codex',canStart:()=>true,isActive:id=>active.has(id),
  emit:event=>events.push(clone(event)),cancel:async id=>{cancels.push(id);active.delete(id);},
  send:async request=>{sends.push(clone(request));const id='synthetic-child-'+sends.length;active.add(id);store.state.conversations.push({id,messages:[]});return {conversationId:id};}});
 if(!failSave){const created=await backend.create(planInput());if(running)await backend.run({id:created.id});}
 const planId=backend.view()[0]?.id;
 const main=vm.createContext({workPlans:backend});
 vm.runInContext('globalThis.dispatch=async function(method,payload){switch(method){'+dispatch+'default:throw Error("Unexpected dispatch "+method);}};',main);
 const slots=[],effects=[],timers=new Map(),calls=[],holds=[],writes=[];
 let cursor=0,output,mounted=true,dirty=false,nextTimer=0,lateSetters=0;
 const props={catalog:[{id:'codex',name:'Synthetic AI'}],projects:[],conversations:[],onOpen(){},draftRequest:null,onDraftConsumed(){}};
 const context={
  goalPlanDraft,
  useState(value){const i=cursor++;if(!(i in slots))slots[i]=typeof value==='function'?value():value;return [slots[i],next=>{
   if(!mounted)lateSetters++;slots[i]=typeof next==='function'?next(slots[i]):next;dirty=true;writes.push(i);
  }];},
  useRef(value){const i=cursor++;if(!(i in slots))slots[i]={current:value};return slots[i];},
  useEffect(run,deps){const i=cursor++,previous=slots[i];if(!previous||!deps||deps.some((value,n)=>!Object.is(value,previous.deps?.[n]))){
   const slot={deps,run,cleanup:null};slots[i]=slot;effects.push(()=>{previous?.cleanup?.();slot.cleanup=run();});
  }},
  setInterval(run,delay){const id=++nextTimer;timers.set(id,{run,delay});return id;},
  clearInterval(id){timers.delete(id);},
  api:{async invoke(method,payload={}){
   const call={method,payload:clone(payload)};calls.push(call);
   const hold=holds.find(item=>item.method===method&&!item.claimed);if(hold)hold.claimed=true;
   if(hold?.stage==='before'){hold.ready.resolve({call:clone(call)});await hold.release.promise;}
   const reply=clone(await main.dispatch(method,clone(payload)));
   if(hold?.stage!=='before'&&hold){hold.ready.resolve({call:clone(call),reply:clone(reply)});await hold.release.promise;}
   return reply;
  }}
 };
 vm.createContext(context);vm.runInContext(script,context,{filename:'actual-WorkPlans-hooks.js'});
 function render(){
  if(!mounted)return output;
  let count=0;
  do{assert.ok(++count<15,'work plan hooks settle');dirty=false;cursor=0;output=context.Component(props);while(effects.length)effects.shift()();}while(dirty);
  return output;
 }
 render();await turn();render();
 return {
  backend,store,active,sends,cancels,events,planId,props,calls,writes,render,view:()=>render(),lateSetters:()=>lateSetters,
  hold(method='plans.view',stage='after'){const item={method,stage,claimed:false,ready:gate(),release:gate()};holds.push(item);return {
   ready:item.ready.promise,release:()=>item.release.resolve(),fail:(message='Synthetic read failure')=>item.release.reject(Error(message)),get claimed(){return item.claimed;}};},
  tick(){for(const timer of [...timers.values()])timer.run();render();},
  run(name,...args){const result=output[name](...args);render();return Promise.resolve(result).finally(()=>render());},
  action(name,id=planId){return this.run(name,render().plans.find(p=>p.id===id)||{id,steps:[]});},
  async settle(){await turn();return render();},
  replayEffects(){for(const slot of slots)if(slot?.run){slot.cleanup?.();slot.cleanup=slot.run();}render();},
  unmount(){for(const slot of slots)slot?.cleanup?.();mounted=false;},
  dispose(){if(mounted)this.unmount();backend.close();}
 };
}
