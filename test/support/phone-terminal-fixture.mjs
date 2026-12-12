// Controlled hooks execute the actual PhoneWork component and its JSX read
// callback/disabled/output visibility expressions. This is not a React DOM render.
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {phoneTerminalSnapshot} from '../../desktop/phone-terminals.mjs';
import {REMOTE_METHODS} from '../../desktop/remote-bridge.mjs';
import {assertFeature} from '../../desktop/features.mjs';

export const phoneWorkSource=readFileSync(process.env.EXOMINA_PHONE_WORK_SOURCE||new URL('../../src/PhoneWork.jsx',import.meta.url),'utf8');
const main=readFileSync(new URL('../../desktop/main.mjs',import.meta.url),'utf8');
const dispatchLine=main.split('\n').find(line=>line.includes("case 'phone.work':"));
assert.ok(dispatchLine,'actual main phone.work case exists');
function expression(source,name){
 const marker=name+'={',at=source.indexOf(marker);assert.ok(at>=0,'actual JSX '+name);
 let depth=1,quote='',escaped=false;
 for(let i=at+marker.length;i<source.length;i++){
  const char=source[i];
  if(quote){if(escaped)escaped=false;else if(char==='\\')escaped=true;else if(char===quote)quote='';}
  else if(['"', "'", '`'].includes(char))quote=char;
  else if(char==='{')depth++;
  else if(char==='}'&&--depth===0)return source.slice(at+marker.length,i);
 }
 assert.fail('unclosed expression '+name);
}
const buttonEnd=phoneWorkSource.indexOf('>Read recent output</button>');
const button=phoneWorkSource.slice(phoneWorkSource.lastIndexOf('<button',buttonEnd),buttonEnd);
assert.ok(button.startsWith('<button'),'actual read button exists');
const details=phoneWorkSource.match(/\}\{([^{}]*?)&&<details open>/);
assert.ok(details,'actual output visibility expression exists');
const start=phoneWorkSource.indexOf('export default function PhoneWork('),end=phoneWorkSource.indexOf('  return <section',start);
assert.ok(start>=0&&end>start,'actual component boundary exists');
const constantStart=phoneWorkSource.indexOf('\nconst sharedSession=');
const constants=constantStart<0?'':phoneWorkSource.slice(constantStart,start);
const inspect="globalThis.inspect=()=>({value,error,output,busy,statusError:typeof statusError==='undefined'?'':statusError});";
const component=phoneWorkSource.slice(start,end).replace('export default function','function').replace('if(!active)return null;',inspect+'if(!active)return null;');
const script=constants+component+inspect+ '\nreturn {value,error,output,busy,click:session=>('+expression(button,'onClick')+')(),disabled:session=>('+expression(button,'disabled')+'),outputVisible:!!('+details[1]+')};}\nglobalThis.Component=PhoneWork;';
export const turn=()=>new Promise(resolve=>setImmediate(resolve));
const clone=value=>structuredClone(value);
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
export async function phoneTerminalFixture(){
 const chats=[{id:'chat-a'},{id:'chat-b'},{id:'chat-private',private:true},{id:'chat-background',background:true},{id:'chat-channel',channel:'synthetic'}];
 const sessions=new Map([
  {id:'term-a',conversationId:'chat-a',title:'Terminal A',status:'running',owner:'agent',baseCursor:0,nextCursor:12000},
  {id:'term-b',conversationId:'chat-b',title:'Terminal B',status:'exited',owner:'agent',baseCursor:0,nextCursor:20,keepAlive:true},
  {id:'term-user',conversationId:'chat-a',title:'User terminal',owner:'user'},
  {id:'term-private',conversationId:'chat-private',title:'Private fixture',owner:'agent'},
  {id:'term-background',conversationId:'chat-background',title:'Background fixture',owner:'agent'},
  {id:'term-channel',conversationId:'chat-channel',title:'Channel fixture',owner:'agent'}
 ].map(session=>[session.id,session]));
 const store={state:{conversations:chats,settings:{}}},calls=[],terminalReads=[],stateWrites=[],holds=[];
 let allowed=true,body='Synthetic output A 🦉',cursor=0,dirty=false,output,mounted=true,readHold=null;
 const terminalPty={sessions,async read(args,options){
  terminalReads.push(clone({args,options}));
  const response={text:body,status:sessions.get(args.id)?.status||'exited'};
  const gate=readHold;readHold=null;if(gate){gate.ready.resolve(clone(response));await gate.release.promise;}
  return response;
 }};
 const dispatch=vm.createContext({store,terminalPty,phoneTerminalSnapshot,assertFeature,remoteAccess:{status:()=>({terminalOutput:allowed})}});
 vm.runInContext('globalThis.invoke=async function(method,payload){switch(method){'+dispatchLine+'default:throw Error("Unexpected method "+method);}};',dispatch);
 const makeRemote=()=>({
  record:{deviceId:'synthetic-device'},
  async invoke(method,payload={}){
   assert.ok(REMOTE_METHODS[method],'actual allowlist admits '+method);
   const sanitized=REMOTE_METHODS[method](clone(payload)),kind=sanitized.id?'output':'list';
   calls.push({method,payload:clone(sanitized),remote:this});
   const gate=holds.find(item=>item.kind===kind&&!item.claimed);if(gate)gate.claimed=true;
   let reply,failure;
   try{reply=clone(await dispatch.invoke(method,sanitized));}catch(error){failure=error;}
   if(gate){gate.ready.resolve({reply:clone(reply),failure:failure?.message});await gate.release.promise;}
   if(failure)throw failure;return reply;
  }
 });
 const props={remote:makeRemote(),active:true,online:true,refreshKey:0};
 const slots=[],effects=new Map(),layouts=new Map();
 function effect(queue,run,deps){const i=cursor++,old=slots[i];if(!old||deps.some((dep,n)=>!Object.is(dep,old.deps?.[n])))queue.set(i,()=>{old?.cleanup?.();slots[i]={deps,run,cleanup:run()};});}
 function flushEffects(queue){for(const [i,run] of queue){queue.delete(i);run();}}
 const context={
  useState(initial){const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return [slots[i],value=>{stateWrites.push({slot:i,afterUnmount:!mounted});const next=typeof value==='function'?value(slots[i]):value;if(!Object.is(next,slots[i])){slots[i]=next;dirty=true;}}];},
  useRef(initial){const i=cursor++;return slots[i]||=( {current:initial} );},
  useEffect(run,deps){effect(effects,run,deps);},
  useLayoutEffect(run,deps){effect(layouts,run,deps);}
 };
 vm.createContext(context);vm.runInContext(script,context,{filename:'actual-PhoneWork.js'});
 function render({deferPassive=false}={}){
  if(!mounted)return output;
  let count=0;do{assert.ok(++count<20,'phone terminal hooks settle');cursor=0;dirty=false;output=context.Component(props);flushEffects(layouts);if(!deferPassive)flushEffects(effects);}while(dirty);
  return output;
 }
 render();await turn();render();
 const fixture={
  props,chats,sessions,store,calls,terminalReads,stateWrites,
  view:()=>render(),state:()=>context.inspect(),
  set(patch,options){Object.assign(props,patch);return render(options);},
  refresh(){props.refreshKey++;return render();},
  async settle(){await turn();return render();},
  setAllowed(value){allowed=value;},setBody(value){body=value;},makeRemote,
  hold(kind){const item={kind,claimed:false,ready:deferred(),release:deferred()};holds.push(item);return {ready:item.ready.promise,release:()=>item.release.resolve(),fail:(message='Synthetic reply failure')=>item.release.reject(Error(message))};},
  holdTerminalRead(){assert.equal(readHold,null);const item={ready:deferred(),release:deferred()};readHold=item;return {ready:item.ready.promise,release:()=>item.release.resolve()};},
  read(id,{renderAfter=true,checkDisabled=true}={}){
   const view=output,session=view.value.sessions.find(item=>item.id===id);assert.ok(session,'visible session '+id);
   if(checkDisabled)assert.equal(view.disabled(session),false,'actual read button is enabled');
   const pending=view.click(session);if(renderAfter)render();
   return Promise.resolve(pending).finally(()=>render());
  },
  replayEffects(){for(const slot of slots)slot?.cleanup?.();for(const slot of slots)if(slot?.run)slot.cleanup=slot.run();render();},
  unmount(){if(!mounted)return;for(const slot of slots)slot?.cleanup?.();mounted=false;},
  dispose(){fixture.unmount();}
 };
 return fixture;
}
