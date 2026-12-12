// Executes actual QuickAsk hooks/JSX handlers and the main quick.submit dispatch.
// Controlled hook slots and synthetic window/send boundaries: not a React render,
// native shortcut/IME test, Electron launch, provider request or durability check.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {isComposingKey} from '../../src/keyboard-input.js';

export const quickSource = readFileSync(process.env.EXOMINA_QUICK_ASK_SOURCE || new URL('../../src/QuickAsk.jsx',import.meta.url),'utf8');
const mainSource = readFileSync(new URL('../../desktop/main.mjs',import.meta.url),'utf8');
function region(source,from,to) {
 const start=source.indexOf(from),end=source.indexOf(to,start+from.length);
 assert.ok(start>=0&&end>start,'actual source region: '+from);
 return source.slice(start,end);
}
function expression(source,attribute) {
 const marker=attribute+'={',at=source.indexOf(marker);
 assert.ok(at>=0,'actual JSX property: '+attribute);
 let depth=1,quote='',escaped=false;
 for(let i=at+marker.length;i<source.length;i++){
  const char=source[i];
  if(quote){
   if(escaped)escaped=false;
   else if(char==='\\')escaped=true;
   else if(char===quote)quote='';
  }else if(['"',"'",'`'].includes(char))quote=char;
  else if(char==='{')depth++;
  else if(char==='}'&&--depth===0)return source.slice(at+marker.length,i);
 }
 assert.fail('unclosed JSX property: '+attribute);
}
const component=quickSource.slice(quickSource.indexOf('export default function QuickAsk('));
const boundary=component.indexOf('  return <');
assert.ok(boundary>0,'actual pre-JSX QuickAsk body');
const markup=component.slice(boundary),textarea=region(markup,'<textarea ','/>');
const providerSelect=region(markup,'<select ','</select>');
const form=region(markup,'<form ','<textarea '),root=region(markup,'<div className="quick-ask"','<div className="quick-heading"');
const script=component.slice(0,boundary).replace('export default function','function')+
 '\nreturn {text,provider,busy,error,providerChange:('+expression(providerSelect,'onChange')+'),change:('+expression(textarea,'onChange')+'),key:('+expression(textarea,'onKeyDown')+'),rootKey:('+expression(root,'onKeyDown')+'),submit:('+expression(form,'onSubmit')+')};}\nglobalThis.Component=QuickAsk;';
const dispatch=region(mainSource,"    case 'quick.submit':{","    case 'quick.dismiss':").trim();
const dispatchBody=dispatch.slice(dispatch.indexOf('{')+1,dispatch.lastIndexOf('}'));
const clone=value=>structuredClone(value);
function deferred(){
 let resolve,reject;
 const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
 return {promise,resolve,reject};
}
export function keyboard(key='',options={}){
 return {key,shiftKey:false,nativeEvent:{isComposing:false},prevented:0,preventDefault(){this.prevented++;},...options};
}

export async function quickAskFixture(){
 const slots=[],effects=[],listeners=new Set(),requests=[],calls=[],windows=[],events=[];
 let cursor=0,output;
 const mainContext={
  store:{state:{settings:{modelPreferences:{}}}},providerModels:{},
  normalizeModelPreferences:value=>value,preferredModel:()=> 'synthetic-model',
  quickWindow:{hide:()=>windows.push('quick.hide')},
  window:{show:()=>windows.push('main.show'),focus:()=>windows.push('main.focus')},
  emit:event=>events.push(clone(event)),
  send:payload=>{
   const gate=deferred(),request={payload:clone(payload),resolve:gate.resolve,reject:gate.reject};
   requests.push(request);return gate.promise;
  }
 };
 vm.createContext(mainContext);
 vm.runInContext('globalThis.submit=async function(payload){'+dispatchBody+'};',mainContext);
 const context={
  isComposingKey,
  useState(initial){
   const i=cursor++;if(!(i in slots))slots[i]=initial;
   return [slots[i],value=>{slots[i]=typeof value==='function'?value(slots[i]):value;}];
  },
  useRef(value){const i=cursor++;if(!(i in slots))slots[i]={current:value};return slots[i];},
  useEffect(run,deps){
   const i=cursor++,previous=slots[i];
   if(!previous||!deps||deps.some((item,n)=>!Object.is(item,previous.deps?.[n]))){
    effects.push(()=>{previous?.cleanup?.();slots[i]={deps,cleanup:run()};});
   }
  },
  applyAppearance:()=>{},
  api:{
   invoke(method,payload){
    calls.push({method,...(payload?{payload:clone(payload)}:{})});
    if(method==='quick.state')return Promise.resolve({connections:[{id:'synthetic',name:'Test AI'},{id:'other',name:'Other AI'}],provider:'synthetic',appearance:{}});
    if(method==='quick.submit')return mainContext.submit(payload);
    if(method==='quick.dismiss'){windows.push('quick.dismiss');return Promise.resolve({});}
    throw Error('Unexpected method: '+method);
   },
   onEvent(listener){listeners.add(listener);return ()=>listeners.delete(listener);}
  }
 };
 vm.createContext(context);vm.runInContext(script,context);
 function render(){cursor=0;output=context.Component();while(effects.length)effects.shift()();return output;}
 async function settle(){await new Promise(resolve=>setImmediate(resolve));return render();}
 render();await settle();
 return {
  calls,requests,windows,events,render,settle,
  view:()=>output,
  change(value,{rerender=true}={}){output.change({target:{value}});if(rerender)render();},
  chooseProvider(value){output.providerChange({target:{value}});render();},
  submit(event=keyboard()){return output.submit(event);},
  key(event){output.key(event);output.rootKey(event);return event;},
  focus(){for(const listener of listeners)listener({type:'quick.focus'});},
  resolve(index=0,id='accepted-chat'){requests[index].resolve({conversationId:id});},
  reject(index=0,message='Synthetic submit failure'){requests[index].reject(Error(message));}
 };
}
