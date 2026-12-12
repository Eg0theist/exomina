// Executes Scratchpad's actual pre-JSX hooks and handlers with its real backend.
// Synthetic hooks/transport exercise save ownership and convergence, not React/DOM rendering.
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {Scratchpad} from '../../desktop/scratchpad.mjs';

export const scratchpadSource=readFileSync(process.env.EXOMINA_NOTEBOOK_VIEW_SOURCE || new URL('../../src/Scratchpad.jsx',import.meta.url),'utf8');
const constants=scratchpadSource.slice(scratchpadSource.indexOf('const signature='),scratchpadSource.indexOf('\nfunction NoteClarification('));
const start=scratchpadSource.indexOf('export default function Scratchpad('),end=scratchpadSource.indexOf(' const panel=<aside',start);
assert.ok(start>=0&&end>start,'Scratchpad pre-JSX boundary exists');
const deleteEnd=scratchpadSource.indexOf('}>Delete note</button>'),deleteStart=scratchpadSource.lastIndexOf('onClick={',deleteEnd)+'onClick={'.length;
assert.ok(deleteEnd>deleteStart,'actual Delete note handler exists');
const deleteHandler=scratchpadSource.slice(deleteStart,deleteEnd);
// Evaluate the actual save row's visibility/attributes/callback, without a JSX
// renderer. Missing retry markup is a valid baseline result, never a fake button.
function expression(source,marker){
 const at=source.indexOf(marker);assert.ok(at>=0,'actual save feedback expression: '+marker);
 let depth=1,quote='',escaped=false;
 for(let i=at+marker.length;i<source.length;i++){
  const char=source[i];
  if(quote){if(escaped)escaped=false;else if(char==='\\')escaped=true;else if(char===quote)quote='';}
  else if(['"',"'",'`'].includes(char))quote=char;
  else if(char==='{')depth++;
  else if(char==='}'&&--depth===0)return source.slice(at+marker.length,i);
 }
 assert.fail('unclosed save feedback expression: '+marker);
}
const saveRowStart=scratchpadSource.indexOf('<div className="scratchpad-save">');
assert.ok(saveRowStart>=0,'actual save feedback row exists');
const saveRow=scratchpadSource.slice(saveRowStart,scratchpadSource.indexOf('</div>',saveRowStart));
const retryEnd=saveRow.indexOf('>Retry save</button>'),retryStart=saveRow.lastIndexOf('<button',retryEnd);
let retryExpression='null';
if(retryEnd>=0){
 const button=saveRow.slice(retryStart,retryEnd),condition=saveRow.slice(0,retryStart).match(/\{([^{}]+)&&\s*$/);
 assert.ok(retryStart>=0&&condition,'actual Retry save visibility expression exists');
 assert.match(button,/type="button"/,'Retry save is a native non-submit button');
 const disabled=button.includes(' disabled={')?expression(button,' disabled={'):'false';
 const ariaDisabled=button.includes(' aria-disabled={')?expression(button,' aria-disabled={'):'false';
 retryExpression='('+condition[1]+') ? {tag:"button",type:"button",label:"Retry save",disabled:('+disabled+'),ariaDisabled:('+ariaDisabled+'),click:('+expression(button,'onClick={')+')} : null';
}
const feedbackExpression='{status:('+expression(saveRow,'role="status">{')+'),retry:('+retryExpression+')}';
const script=constants+'\n'+scratchpadSource.slice(start,end).replace('export default function','function')+
 '\nreturn {adopt,edit,flush,close,newNote,chooseNote,load,workAction,draftRef,revision,saved,pending,mounted,status,error,busy,view,draft,settings,hydrated,openSource,editor,saveFeedback:'+feedbackExpression+',removeNote:('+deleteHandler+')};}\nglobalThis.Component=Scratchpad;';
const clone=value=>structuredClone(value);
function deferred(){let resolve,reject;const promise=new Promise((done,fail)=>{resolve=done;reject=fail;});return {promise,resolve,reject};}

export async function scratchpadSaveFixture({maxSaves=8,service=null,initialNote=undefined,closeBackend=true}={}){
 let writes=0,storeFailure=null,storeHold=null;
 const store={state:{},save:async()=>{if(storeHold){const hold=storeHold;storeHold=null;hold.ready.resolve();await hold.release.promise;}if(storeFailure){const error=storeFailure;storeFailure=null;throw error;}writes++;}};
 const backend=service?.backend||new Scratchpad({store});
 const first=service?null:clone(await backend.create());
 const note=service?clone(service.note):clone(await backend.update({...first,title:'Original',text:'Keep this body'}));
 const second=service?null:clone(await backend.create());
 const other=service?clone(service.other):clone(await backend.update({...second,title:'Other note',text:'Other body'}));
 writes=0;
 let cursor=0,dirty=false,output,mounted=true,clock=0,nextTimer=0,hold=null;
 const slots=[],effects=[],timers=new Map(),calls=[],statuses=[],stateUpdates=[],viewHolds=[],listeners=new Set();
 const props={disabled:true,embedded:true};
 const context={
  api:{
   async invoke(method,payload={}){
    const call={method,payload:clone(payload)};calls.push(call);
    if(method==='notes.save'&&calls.filter(item=>item.method===method).length>maxSaves)throw Error('Synthetic stop: autosave did not converge');
    const replyHold=method==='notes.save'?hold:method==='notes.view'?viewHolds.shift():null;if(method==='notes.save'&&replyHold)hold=null;
    let result;
    if(method==='notes.save')result=await backend.update(clone(payload));
    else if(method==='notes.view')result=backend.view();
    else if(method==='notes.create')result=await backend.create();
    else if(method==='notes.remove')result=await backend.remove(payload.id);
    else throw Error('Unexpected fixture method: '+method);
    const reply=clone(result);
    if(replyHold){replyHold.ready.resolve({payload:clone(payload),reply:clone(reply)});await replyHold.release.promise;}
    return reply;
   },
   onEvent(listener){listeners.add(listener);return ()=>listeners.delete(listener);}
  },
  notebookNoteGroups:()=>[],
  document:{body:{},activeElement:null,querySelector:()=>null},
  setTimeout(run,delay){const id=++nextTimer;timers.set(id,{run,at:clock+delay});return id;},
  clearTimeout(id){timers.delete(id);},
  useState(initial){
   const i=cursor++;if(!(i in slots))slots[i]=initial;
   return [slots[i],value=>{
    assert.ok(mounted,'no state update after unmount');
    slots[i]=typeof value==='function'?value(slots[i]):value;
    stateUpdates.push(slots[i]);if(typeof slots[i]==='string')statuses.push(slots[i]);dirty=true;
   }];
  },
  useRef(value){const i=cursor++;return slots[i]||=( {current:value} );},
  useCallback(fn,deps){
   const i=cursor++,previous=slots[i];
   if(!previous||deps.some((dep,n)=>!Object.is(dep,previous.deps[n])))slots[i]={fn,deps};
   return slots[i].fn;
  },
  useEffect(run,deps){effect(run,deps);},
  useLayoutEffect(run,deps){effect(run,deps);}
 };
 function effect(run,deps){
  const i=cursor++,previous=slots[i];
  if(!previous||!deps||deps.some((dep,n)=>!Object.is(dep,previous.deps?.[n]))){
   effects.push(()=>{previous?.cleanup?.();slots[i]={deps,cleanup:run()};});
  }
 }
 vm.createContext(context);vm.runInContext(script,context);
 function render(){
  if(!mounted)return output;
  let count=0;
  do{
   assert.ok(++count<15,'hook state stabilizes');dirty=false;cursor=0;output=context.Component(props);
   while(effects.length)effects.shift()();
  }while(dirty);
  return output;
 }
 render();if(initialNote!==null)output.adopt(clone(initialNote===undefined?note:initialNote));render();
 const fixture={
  backend,note,other,calls,statuses,stateUpdates,
  async reopen(){const next=await scratchpadSaveFixture({maxSaves,service:{backend,note,other},initialNote:null,closeBackend:false});next.show();await next.settle();await next.run('chooseNote',note.id);await next.settle();return next;},
  get output(){return render();},
  get saves(){return calls.filter(call=>call.method==='notes.save');},
  get writes(){return writes;},
  get timerCount(){return timers.size;},
  edit(patch){output.edit(clone(patch));render();},
  adopt(next){output.adopt(clone(next));render();},
  failNextStoreSave(error=Error('Synthetic persistence failure')){storeFailure=error;},
  holdNextStoreSave(){
   assert.equal(storeHold,null);const item={ready:deferred(),release:deferred()};storeHold=item;
   return {ready:item.ready.promise,release:()=>item.release.resolve()};
  },
  holdNextSaveReply(){
   assert.equal(hold,null);const item={ready:deferred(),release:deferred()};hold=item;
   return {ready:item.ready.promise,release:()=>item.release.resolve()};
  },
  holdNextViewReply(){
   const item={ready:deferred(),release:deferred()};viewHolds.push(item);
   return {ready:item.ready.promise,release:()=>item.release.resolve(),reject:error=>item.release.reject(error)};
  },
  show(){props.disabled=false;render();},
  emitNotesChanged(){for(const listener of listeners)listener({type:'notes.changed'});render();},
  async settle(){for(let i=0;i<3;i++){await new Promise(resolve=>setImmediate(resolve));render();}},
  run(name,...args){
   const result=output[name](...args);render();
   return Promise.resolve(result).finally(()=>render());
  },
  retrySave(){
   const button=render().saveFeedback.retry;
   assert.ok(button,'Retry save is available');assert.equal(button.disabled,false,'Retry save is natively focusable');assert.equal(button.ariaDisabled,false,'Retry save is available to activate');
   const result=button.click();render();return Promise.resolve(result).finally(()=>render());
  },
  advance(ms){
   const until=clock+ms,work=[];
   for(;;){
    const due=[...timers].filter(([,item])=>item.at<=until).sort((a,b)=>a[1].at-b[1].at)[0];
    if(!due)break;clock=due[1].at;timers.delete(due[0]);work.push(due[1].run());render();
   }
   clock=until;return Promise.all(work).finally(()=>render());
  },
  unmount(){
   if(!mounted)return;
   for(const slot of slots)slot?.cleanup?.();
   mounted=false;if(closeBackend)backend.close();
  }
 };
 return fixture;
}
