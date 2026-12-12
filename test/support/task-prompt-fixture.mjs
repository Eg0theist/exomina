// Executes actual TaskActions hooks and JSX callbacks, the App save handler and
// main dispatch with real Workbench prompt validation. Hook/DOM/IPC/storage
// boundaries are controlled: this is not a React render or durability test.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {Workbench} from '../../desktop/workbench.mjs';
import {reusableTaskStarter} from '../../desktop/task-guide.mjs';

const taskSource=fs.readFileSync(process.env.EXOMINA_TASK_PROMPT_SOURCE||new URL('../../src/TaskStart.jsx',import.meta.url),'utf8');
const appSource=fs.readFileSync(process.env.EXOMINA_TASK_PROMPT_APP_SOURCE||new URL('../../src/App.jsx',import.meta.url),'utf8');
const mainSource=fs.readFileSync(new URL('../../desktop/main.mjs',import.meta.url),'utf8');
function region(source,from,to){
 const start=source.indexOf(from),end=source.indexOf(to,start+from.length);
 assert.ok(start>=0&&end>start,'actual source markers: '+from);return source.slice(start,end);
}
function expression(source,attribute){
 const marker=attribute+'={',at=source.indexOf(marker);assert.ok(at>=0,'actual JSX attribute: '+attribute);
 let depth=1,quote='',escaped=false;
 for(let i=at+marker.length;i<source.length;i++){
  const char=source[i];
  if(quote){if(escaped)escaped=false;else if(char==='\\')escaped=true;else if(char===quote)quote='';}
  else if(['"',"'","`"].includes(char))quote=char;
  else if(char==='{')depth++;else if(char==='}'&&--depth===0)return source.slice(at+marker.length,i);
 }
 assert.fail('unclosed JSX attribute: '+attribute);
}
function tag(source,marker,end){return region(source,marker,end);}
const component=taskSource.slice(taskSource.indexOf('export function TaskActions('));
const split=component.indexOf('  return <>');assert.ok(split>0,'actual TaskActions JSX boundary');
const markup=component.slice(split),body=component.slice(0,split).replace('export function','function');
const fieldMarkers={
 name:['<input aria-label="Reusable task name"','/>'],
 shortcut:['<input aria-label="Reusable task shortcut"','/>'],
 text:['<textarea aria-label="Reusable task instructions"','/>'],
 source:['<select aria-label="Reusable prompt starting text"','</select>']
};
const controls=Object.fromEntries(Object.entries(fieldMarkers).map(([name,markers])=>[name,tag(markup,...markers)]));
for(const control of Object.values(controls))assert.doesNotMatch(control,/\bdisabled[=\s>]/,'prompt fields remain editable while saving');
const formTag=tag(markup,'<form onSubmit=','<label ');
const saveButton=tag(markup,'<button className="primary-button"','</button>');
const closeButton=tag(markup,'<button className="modal-close','</button>');
// Read the status text through its actual JSX expression when present.
const statusMatch=markup.match(/\{([a-zA-Z_$][\w$]*)\s*&&\s*<p[^>]*role="status"[^>]*>\{\1\}<\/p>/);
const script=body+'\nreturn {form,error,saving,openSave,close,submit:('+expression(formTag,'onSubmit')+'),'+
 Object.entries(controls).map(([name,source])=>name+'Change:('+expression(source,'onChange')+')').join(',')+
 ',saveDisabled:('+expression(saveButton,'disabled')+'),closeDisabled:('+expression(closeButton,'disabled')+'),'+
 'status:'+(statusMatch?statusMatch[1]:"''")+'};}\nglobalThis.Component=TaskActions;';
const appHandler=region(appSource,'  async function saveTaskPrompt(form)','  function cancelChatHitScroll(');
const dispatch=region(mainSource,"    case 'prompts.save':","    case 'workbench.remove':").replace("    case 'prompts.save':",'');
const clone=value=>structuredClone(value);
export const turn=()=>new Promise(resolve=>setImmediate(resolve));
function gate(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}

export function taskPromptFixture({deferEffects=false}={}){
 const slots=[],effects=[],listeners=new Map(),calls=[],requests=[],events=[],modal=[],notices=[],refreshes=[],writes=[];
 let cursor=0,output,unmounted=false,lateSetters=0,refreshGate=null,effectsDeferred=deferEffects;
 const state={prompts:[],conversations:[]};
 const backend=new Workbench({store:{state,async save(){writes.push(clone(state.prompts));}},emit:event=>events.push(clone(event)),execute:()=>{assert.fail('saving a prompt must not execute it');}});
 const main=vm.createContext({workbench:backend});
 vm.runInContext('globalThis.dispatch=async function(payload){'+dispatch+'};',main);
 const app=vm.createContext({
  api:{invoke(method,payload){
   assert.equal(method,'prompts.save','only explicit prompt save is allowed');
   calls.push({method,payload:clone(payload)});const held=gate();requests.push({payload:clone(payload),resolve:held.resolve,reject:held.reject});
   return held.promise.then(()=>main.dispatch(clone(payload)));
  }},
  refresh:async()=>{refreshes.push('bootstrap');if(refreshGate)await refreshGate.promise;},
  setNotice:text=>notices.push(text)
 });
 vm.runInContext(appHandler+'\nglobalThis.save=saveTaskPrompt;',app);
 const props={guide:{sourceKind:'text',goal:'Review material'},draft:false,running:false,
  messages:[{role:'user',content:'Synthetic material'},{role:'assistant',content:'First reusable procedure'},{role:'assistant',content:'Second reusable procedure'}],
  onSave:form=>app.save(form),onModalChange:open=>modal.push(open)};
 const context={
  reusableTaskStarter,
  document:{activeElement:{isConnected:true,focus(){}},
   addEventListener(type,fn){if(!listeners.has(type))listeners.set(type,new Set());listeners.get(type).add(fn);},
   removeEventListener(type,fn){listeners.get(type)?.delete(fn);}},
  useState(initial){const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return [slots[i],value=>{if(unmounted)lateSetters++;slots[i]=typeof value==='function'?value(slots[i]):value;}];},
  useRef(initial){const i=cursor++;if(!(i in slots))slots[i]={current:initial};return slots[i];},
  useEffect(run,deps){
   const i=cursor++,before=slots[i];
   if(!before||!deps||deps.length!==before.deps?.length||deps.some((value,n)=>!Object.is(value,before.deps?.[n]))){
    const slot={deps,run,cleanup:null};slots[i]=slot;effects.push(()=>{before?.cleanup?.();slot.cleanup=run();});
   }
  }
 };
 vm.createContext(context);vm.runInContext(script,context,{filename:'actual-TaskActions-handlers.js'});
 function flushEffects(){while(effects.length)effects.shift()();}
 function render(){assert.equal(unmounted,false,'cannot render unmounted fixture');cursor=0;output=context.Component(props);if(!effectsDeferred)flushEffects();return output;}
 render();
 return {backend,calls,requests,events,modal,notices,refreshes,writes,render,
  view:()=>output,records:()=>clone(state.prompts),lateSetters:()=>lateSetters,
  flushEffects(){effectsDeferred=false;flushEffects();},
  replayEffects(){for(const slot of slots)if(slot?.run){slot.cleanup?.();slot.cleanup=slot.run();}},
  open(){output.openSave();render();},
  close(){output.close();render();},
  change(name,value,{rerender=true}={}){output[name+'Change']({target:{value}});if(rerender)render();},
  submit({rerender=true}={}){const result=output.submit({preventDefault(){}});if(rerender)render();return result;},
  resolve(index=0){requests[index].resolve();},
  reject(index=0,message='Synthetic prompt save failure'){requests[index].reject(Error(message));},
  async settle(){await turn();if(!unmounted)render();return output;},
  holdRefresh(){refreshGate=gate();return ()=>refreshGate.resolve();},
  escape(){const event={key:'Escape',preventDefault(){}};for(const fn of listeners.get('keydown')||[])fn(event);render();},
  unmount(){for(const slot of slots)slot?.cleanup?.();unmounted=true;},
  props
 };
}
