// Executes actual Research hooks and JSX control/feedback expressions through
// actual main dispatch and the real Research service. Controlled hooks, transport,
// persistence and execution; this is not a React DOM, IPC or provider test.
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {Research} from '../../desktop/research.mjs';

export const researchSource=readFileSync(process.env.EXOMINA_RESEARCH_SOURCE||new URL('../../src/Research.jsx',import.meta.url),'utf8');
const mainSource=readFileSync(new URL('../../desktop/main.mjs',import.meta.url),'utf8');
function region(source,start,end){
 const a=source.indexOf(start),b=source.indexOf(end,a+start.length);
 assert.ok(a>=0&&b>a,'actual source region: '+start);return source.slice(a,b);
}
function expression(source,name){
 const marker=name+'={',at=source.indexOf(marker);assert.ok(at>=0,'actual JSX '+name);
 let depth=1,quote='',escaped=false;
 for(let i=at+marker.length;i<source.length;i++){
  const char=source[i];
  if(quote){if(escaped)escaped=false;else if(char==='\\')escaped=true;else if(char===quote)quote='';}
  else if(['"', "'", String.fromCharCode(96)].includes(char))quote=char;
  else if(char==='{')depth++;
  else if(char==='}'&&--depth===0)return source.slice(at+marker.length,i);
 }
 assert.fail('unclosed expression '+name);
}
const component=region(researchSource,'export default function Research(','  return <details');
const markup=researchSource.slice(researchSource.indexOf('  return <details'));
const form=markup.slice(markup.indexOf('<form onSubmit='));
const question=markup.slice(markup.indexOf('<textarea aria-label="Research question"'));
const stop=markup.slice(markup.indexOf('<button className="secondary-button"'));
const start=markup.slice(markup.indexOf('<button className="primary-button"'));
const open=markup.slice(markup.indexOf('<button className="text-button"'));
const alert=markup.match(/\{([^{}\n]+)&&<p className="inline-error" role="alert">\{([^{}]+)\}<\/p>\}/);
const stopCondition=markup.match(/\{([^{}]+)&&<button className="secondary-button"/);
assert.ok(alert&&stopCondition,'actual error and Stop visibility expressions');
const script=component.replace('export default function','function')+
 '\nreturn {view,topic,busy,running,error:('+alert[1]+')?('+alert[2]+'):"",load,'+
 'submit:('+expression(form,'onSubmit')+'),'+
 'changeTopic:('+expression(question,'onChange')+'),'+
 'startDisabled:('+expression(start,'disabled')+'),'+
 'questionDisabled:('+expression(question,'disabled')+'),'+
 'stop:run=>('+expression(stop,'onClick')+')(),'+
 'stopDisabled:('+expression(stop,'disabled')+'),'+
 'stopVisible:run=>Boolean('+stopCondition[1]+'),'+
 'open:run=>('+expression(open,'onClick')+')()};}\nglobalThis.Component=Research;';
const dispatch=region(mainSource,"    case 'research.view':","    case 'discoveries.view':");
export const turn=()=>new Promise(resolve=>setImmediate(resolve));
export const researchInput={topic:'Compare synthetic local evidence',provider:'codex',budget:'brief',approach:'source_review'};
const clone=value=>structuredClone(value);
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}

export async function researchFixture({running=true}={}){
 const listeners=new Set(),events=[],executions=[],cancels=[],calls=[],holds=[],writes=[],opened=[];
 let failSave=null,saveCount=0;
 const emit=event=>{events.push(clone(event));for(const listener of [...listeners])listener(clone(event));};
 const store={state:{settings:{browserEnabled:true}},async save(){saveCount++;if(failSave){const message=failSave;failSave=null;throw Error(message);}}};
 const backend=new Research({store,emit,cancel:id=>cancels.push(id),available:()=>true,
  async execute(request){const result=deferred(),entry={request,result};executions.push(entry);await request.onStarted('synthetic-report-'+executions.length);return result.promise;}
 });
 if(running){await backend.start(researchInput);await turn();}
 const runId=backend.view().runs[0]?.id;
 const main=vm.createContext({research:backend});
 vm.runInContext('globalThis.dispatch=async function(method,payload){switch(method){'+dispatch+'default:throw Error("Unexpected dispatch "+method);}};',main);
 const slots=[],effects=[];
 let cursor=0,output,mounted=true,dirty=false;
 const props={connections:[{id:'codex',connected:true}],providers:[{id:'codex',name:'Synthetic AI'}],onOpenChat:id=>opened.push(id)};
 const context={
  useState(initial){const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return [slots[i],value=>{
   writes.push({slot:i,afterUnmount:!mounted});const next=typeof value==='function'?value(slots[i]):value;
   if(!Object.is(next,slots[i])){slots[i]=next;dirty=true;}
  }];},
  useRef(initial){const i=cursor++;return slots[i]||=({current:initial});},
  useCallback(run,deps){const i=cursor++,old=slots[i];if(!old||deps.some((dep,n)=>!Object.is(dep,old.deps[n])))slots[i]={callback:run,deps};return slots[i].callback;},
  useEffect(run,deps){const i=cursor++,old=slots[i];if(!old||deps.some((dep,n)=>!Object.is(dep,old.deps[n]))){
   const slot={run,deps,cleanup:null};slots[i]=slot;effects.push(()=>{old?.cleanup?.();slot.cleanup=run();});
  }},
  api:{
   async invoke(method,payload={}){
    const call={method,payload:clone(payload)};calls.push(call);
    const held=holds.find(item=>item.method===method&&!item.claimed);if(held)held.claimed=true;
    if(held?.stage==='before'){held.ready.resolve({call:clone(call)});await held.release.promise;}
    const reply=clone(await main.dispatch(method,clone(payload)));
    if(held&&held.stage==='after'){held.ready.resolve({call:clone(call),reply:clone(reply)});await held.release.promise;}
    return reply;
   },
   onEvent(listener){listeners.add(listener);return()=>listeners.delete(listener);}
  }
 };
 vm.createContext(context);vm.runInContext(script,context,{filename:'actual-Research-hooks-and-controls.js'});
 function render(){
  if(!mounted)return output;
  let count=0;do{
   assert.ok(++count<20,'Research hooks settle');dirty=false;cursor=0;output=context.Component(props);
   while(effects.length)effects.shift()();
  }while(dirty);
  return output;
 }
 render();await turn();render();
 const fixture={
  backend,store,props,runId,events,executions,cancels,calls,writes,opened,
  view:()=>render(),render,listenerCount:()=>listeners.size,saveCount:()=>saveCount,
  changeTopic(text=researchInput.topic){render().changeTopic({target:{value:text}});render();},
  submit({renderAfter=true}={}){const result=output.submit({preventDefault(){}});if(renderAfter)render();return result;},
  stop(id=runId,{renderAfter=true}={}){const run=output.view?.runs.find(item=>item.id===id)||{id,status:'running'};const result=output.stop(run);if(renderAfter)render();return result;},
  emit(){emit({type:'research.changed'});render();},
  emitOther(){emit({type:'synthetic.other'});render();},
  async settle(){await turn();return render();},
  hold(method='research.view',stage='after'){
   const item={method,stage,claimed:false,ready:deferred(),release:deferred()};holds.push(item);
   return {ready:item.ready.promise,release:()=>item.release.resolve(),fail:(message='Synthetic transport failure')=>item.release.reject(Error(message)),get claimed(){return item.claimed;}};
  },
  failNextSave(message='Synthetic disk failure'){failSave=message;},
  async complete(index=executions.length-1,result={sources:['https://example.org/synthetic']}){
   const pending=backend.pending;executions[index].result.resolve(result);await pending;await turn();render();
  },
  replayEffects(){
   const active=slots.filter(slot=>slot?.run);for(const slot of active)slot.cleanup?.();for(const slot of active)slot.cleanup=slot.run();render();
  },
  unmount(){if(!mounted)return;for(const slot of slots)slot?.cleanup?.();mounted=false;},
  async dispose(){
   fixture.unmount();const pending=backend.pending;for(const entry of executions)entry.result.resolve({sources:['https://example.org/synthetic']});
   await pending?.catch(()=>{});backend.close();
  }
 };
 return fixture;
}
