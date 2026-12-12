// Runs actual PhoneNotebook hooks/handlers and JSX event expressions.
// Hooks and transport timing are controlled; this does not render React or use a phone.
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {Scratchpad} from '../../desktop/scratchpad.mjs';
import {phoneNotebookView,phoneNotebookNote} from '../../desktop/remote-notebook.mjs';
import {REMOTE_METHODS} from '../../desktop/remote-bridge.mjs';

export const phoneNotebookSource=readFileSync(process.env.EXOMINA_PHONE_NOTEBOOK_SOURCE||new URL('../../src/PhoneNotebook.jsx',import.meta.url),'utf8');
const mainSource=readFileSync(new URL('../../desktop/main.mjs',import.meta.url),'utf8');
const overviewSource=readFileSync(new URL('../../src/NotebookOrganization.jsx',import.meta.url),'utf8');
function region(source,start,end){
 const a=source.indexOf(start),b=source.indexOf(end,a+start.length);
 assert.ok(a>=0&&b>a,'actual source region: '+start);return source.slice(a,b);
}
function expression(source,attribute){
 const marker=attribute+'={',at=source.indexOf(marker);assert.ok(at>=0,'actual JSX expression: '+attribute);
 let depth=1,quote='',escaped=false;
 for(let i=at+marker.length;i<source.length;i++){
  const char=source[i];
  if(quote){if(escaped)escaped=false;else if(char==='\\')escaped=true;else if(char===quote)quote='';}
  else if(['"', "'", '`'].includes(char))quote=char;
  else if(char==='{')depth++;
  else if(char==='}'&&--depth===0)return source.slice(at+marker.length,i);
 }
 assert.fail('unclosed expression: '+attribute);
}
function beforeLabel(label){const end=phoneNotebookSource.indexOf(label),start=phoneNotebookSource.lastIndexOf('<button',end);assert.ok(start>=0&&end>start,'actual button '+label);return phoneNotebookSource.slice(start,end);}
const constants=region(phoneNotebookSource,'const signature=','export default function');
const component=region(phoneNotebookSource,'export default function PhoneNotebook(','  return <section');
const overview=region(phoneNotebookSource,'<NotebookOverview ','/>');
const title=region(phoneNotebookSource,'<input aria-label="Note title"','/>');
const body=region(phoneNotebookSource,'<textarea ref={editor}','/>');
const create=beforeLabel('New note</button>');
const refresh=beforeLabel('Refresh notebook</button>');
const use=beforeLabel('Use in chat</button>');
const discard=beforeLabel("{dirty?'Discard phone edits'");
const script=constants+'\n'+component.replace('export default function','function')+
 '\nreturn {view,section,draft,saved,conflict,busy,error,notice,dirty,reload,open,save,current,baseline,'+
 'source:item=>('+expression(overview,'onSource')+')(item),'+
 'editTitle:('+expression(title,'onChange')+'),editBody:('+expression(body,'onChange')+'),'+
 'create:('+expression(create,'onClick')+'),createDisabled:('+expression(create,'disabled')+'),'+
 'refresh:('+expression(refresh,'onClick')+'),'+
 'discard:('+expression(discard,'onClick')+'),'+
 'use:('+expression(use,'onClick')+'),useDisabled:draft?('+expression(use,'disabled')+'):true,'+
 'titleDisabled:('+expression(title,'disabled')+'),bodyDisabled:('+expression(body,'disabled')+')};}\nglobalThis.Component=PhoneNotebook;';
const mainProjection=region(mainSource,"    if(method==='notes.view')","    if(method==='conversations.get')");
const saveCase=region(mainSource,"    case 'notes.create':","    case 'notes.cleanup.restore':");
export const turn=()=>new Promise(resolve=>setImmediate(resolve));
const clone=value=>structuredClone(value);
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
const timestamp='2026-11-10T00:00:00.000Z';
export const syntheticNotes=[
 {id:'A',title:'Note A',text:'Alpha 🦊\nKeep the first note.',revision:1,updatedAt:timestamp,allowAI:false},
 {id:'B',title:'Note B',text:'Beta 🔎\nKeep the second note.',revision:1,updatedAt:timestamp,allowAI:false},
 {id:'C',title:'Note C',text:'Gamma\nKeep the third note.',revision:1,updatedAt:timestamp,allowAI:false}
];
export async function phoneNotebookFixture({legacy=false}={}){
 const store={state:{scratchpad:{notes:clone(syntheticNotes),jobs:[],handled:[]}},save:async()=>{}};
 const backend=new Scratchpad({store});
 const dispatchContext=vm.createContext({scratchpad:backend,phoneNotebookView,phoneNotebookNote});
 vm.runInContext('globalThis.invoke=async function(method,payload){switch(method){'+saveCase+'default:throw Error("Unexpected main dispatch: "+method);}};\nglobalThis.dispatch=async function(method,payload){'+mainProjection+'return invoke(method,payload);};',dispatchContext);
 const slots=[],effects=[],calls=[],holds=[],events=new Set(),stateWrites=[],used=[],timers=new Map();
 let cursor=0,dirty=false,output,mounted=true,nextTimer=0;
 const props={remote:null,active:true,online:false,onUse:text=>used.push(text)};
 const context={
  useState(initial){const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return [slots[i],value=>{
   assert.ok(mounted,'no phone notebook state write after unmount');
   slots[i]=typeof value==='function'?value(slots[i]):value;dirty=true;stateWrites.push(i);
  }];},
  useRef(value){const i=cursor++;if(!(i in slots))slots[i]={current:value};return slots[i];},
  useEffect(run,deps){const i=cursor++,old=slots[i];if(!old||!deps||deps.some((value,n)=>!Object.is(value,old.deps?.[n]))){
   effects.push(()=>{old?.cleanup?.();slots[i]={deps,cleanup:run()};});
  }},
  document:{addEventListener(){},removeEventListener(){},visibilityState:'visible'},
  setTimeout(run,delay){const id=++nextTimer;timers.set(id,{run,delay});return id;},
  clearTimeout(id){timers.delete(id);}
 };
 const remote={
  onEvent(listener){events.add(listener);return ()=>events.delete(listener);},
  async invoke(method,payload={}){
   assert.ok(REMOTE_METHODS[method],'real phone allowlist admits '+method);
   const sanitized=REMOTE_METHODS[method](clone(payload));
   const call={method,payload:clone(sanitized)};calls.push(call);
   const index=holds.findIndex(item=>item.method===method&&!item.claimed),hold=index<0?null:holds[index];if(hold)hold.claimed=true;
   let reply,failure;
   try{if(legacy&&['notes.phone.view','notes.get'].includes(method))throw Error('Unknown method: '+method);reply=clone(await dispatchContext.dispatch(method,sanitized));}
   catch(error){failure=error;}
   if(hold){hold.ready.resolve({reply:clone(reply),failure:failure?.message,call:clone(call)});await hold.release.promise;}
   if(failure)throw failure;return reply;
  }
 };
 props.remote=remote;
 vm.createContext(context);vm.runInContext(script,context,{filename:'actual-PhoneNotebook.js'});
 function render(){
  if(!mounted)return output;
  let count=0;
  do{assert.ok(++count<15,'phone notebook hooks settle');dirty=false;cursor=0;output=context.Component(props);while(effects.length)effects.shift()();}while(dirty);
  return output;
 }
 function run(name,...args){const pending=output[name](...args);render();return Promise.resolve(pending).finally(()=>render());}
 render();await run('reload');await turn();render();
 return {
  backend,store,calls,stateWrites,used,remote,props,render,view:()=>render(),
  hold(method){const item={method,claimed:false,ready:deferred(),release:deferred()};holds.push(item);return {ready:item.ready.promise,release:()=>item.release.resolve(),fail:(message='Synthetic read failed')=>item.release.reject(Error(message)),get claimed(){return item.claimed;}};},
  open:(id,item)=>run('source',{noteId:id,quote:item?.quote||'',offset:item?.offset||0,...item}),
  openBeforeRender(id){const pending=output.source({noteId:id,quote:'',offset:0});return Promise.resolve(pending).finally(()=>render());},
  run,
  edit(patch){if('title'in patch){output.editTitle({target:{value:patch.title}});render();}if('text'in patch){output.editBody({target:{value:patch.text}});render();}},
  editBeforeRender(text){output.editBody({target:{value:text}});},
  async settle(){await turn();return render();},
  emit(event){for(const listener of events)listener(event);render();},
  async fireTimers(){const pending=[...timers.values()];timers.clear();for(const item of pending)await item.run();await turn();return render();},
  updateBackend(id,patch){return backend.update({...backend.view().notes.find(item=>item.id===id),...clone(patch)});},
  unmount(){if(!mounted)return;for(const slot of slots)slot?.cleanup?.();mounted=false;},
  dispose(){if(mounted){for(const slot of slots)slot?.cleanup?.();mounted=false;}backend.close();}
 };
}
export function overviewSupportsPendingSelection(){
 const sourceButton=overviewSource.slice(overviewSource.indexOf('<button type="button" className="text-button" onClick={()=>onSource(item)}'));
 assert.ok(sourceButton.startsWith('<button'),'real overview source button remains callable');
 assert.doesNotMatch(sourceButton.slice(0,sourceButton.indexOf('>')),/disabled=/);
}
