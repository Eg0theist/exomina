// Executes actual MemoryKnowledge hooks and JSX callbacks, main dispatch,
// MemoryStore.knowledgeOperation and MemoryKnowledge SQL against synthetic
// in-memory SQLite. This is not React DOM, native IPC or disk qualification.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {MemoryStore} from '../../desktop/note-store.mjs';
import {MemoryKnowledge} from '../../desktop/memory-knowledge.mjs';

export const source=fs.readFileSync(process.env.EXOMINA_MEMORY_ENTITY_SOURCE||new URL('../../src/MemoryKnowledge.jsx',import.meta.url),'utf8');
const mainSource=fs.readFileSync(new URL('../../desktop/main.mjs',import.meta.url),'utf8');
const clone=value=>structuredClone(value);
export const turn=()=>new Promise(resolve=>setImmediate(resolve));
function region(text,start,end){
 const a=text.indexOf(start),b=text.indexOf(end,a+start.length);
 assert.ok(a>=0&&b>a,'actual source region: '+start);return text.slice(a,b);
}
function expression(text,attribute){
 const marker=attribute+'={',at=text.indexOf(marker);assert.ok(at>=0,'actual JSX expression: '+attribute);
 let depth=1,quote='',escaped=false;
 for(let i=at+marker.length;i<text.length;i++){
  const c=text[i];
  if(quote){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c===quote)quote='';}
  else if(['"', "'", '`'].includes(c))quote=c;
  else if(c==='{')depth++;else if(c==='}'&&--depth===0)return text.slice(at+marker.length,i);
 }
 assert.fail('unclosed JSX expression: '+attribute);
}
const prelude=region(source,'export default function MemoryKnowledge(','  return <details');
const editorAt=source.indexOf('<select aria-label="Memory entity"');
const editorForm=source.slice(source.lastIndexOf('<form ',editorAt),editorAt);
const noticeMatch=source.match(/\{([a-zA-Z_$][\w$]*)&&<p role="status">\{\1\}<\/p>\}/);
const forgetEnd=source.indexOf('>Remove entity annotations</button>');
assert.ok(forgetEnd>=0,'actual remove entity button');
const forgetButton=source.slice(source.lastIndexOf('<button',forgetEnd),forgetEnd);
const fields={selected:'<select aria-label="Memory entity"',name:'<input aria-label="Entity name"',type:'<select aria-label="Entity type"',aliases:'<input aria-label="Entity aliases"'};
const entitySelect=region(source,fields.selected,'</select>');
const optionsMatch=entitySelect.match(/\{([\w$.]+)\.map\(entity=>/);
assert.ok(optionsMatch,'actual entity options array');
const events=Object.fromEntries(Object.entries(fields).map(([key,marker])=>{
 const tag=region(source,marker,marker.startsWith('<select')?'</select>':'/>');
 assert.doesNotMatch(tag,/\bdisabled[=\s>]/,'entity editor remains available: '+key);
 return [key,expression(tag,'onChange')];
}));
const dispatch=region(mainSource,"    case 'memory.knowledge':","    case 'memory.evidence':").replace("    case 'memory.knowledge':",'');
const script=prelude.replace('export default function','function')+
 '\nreturn {value,error,busy,query,asOf,selected,name,type,aliases,operation,choose,offeredIds:value?('+optionsMatch[1]+').map(entity=>entity.id):[],entityNotice:'+(noticeMatch?noticeMatch[1]:"''")+','+
 'submit:('+expression(editorForm,'onSubmit')+'),forget:('+expression(forgetButton,'onClick')+'),'+
 Object.entries(events).map(([key,value])=>key+'Change:('+value+')').join(',')+
 '};}\nglobalThis.Component=MemoryKnowledge;';
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}

export async function entityFixture(){
 const db=new DatabaseSync(':memory:');
 db.exec('CREATE TABLE memory_meta(id INTEGER PRIMARY KEY,revision INTEGER); INSERT INTO memory_meta VALUES(1,0); CREATE TABLE notes(seq INTEGER PRIMARY KEY,id TEXT UNIQUE,text TEXT,created_at TEXT,deleted INTEGER,reviewed INTEGER);');
 const memory=new MemoryStore('synthetic-constructor-only');
 memory.db=db;memory.knowledge=new MemoryKnowledge(db);memory.knowledge.install();
 const events=[],calls=[],holds=[],slots=[],effects=[];
 const main=vm.createContext({memory,emit:event=>events.push(clone(event))});
 vm.runInContext('globalThis.dispatch=async function(payload){'+dispatch+'};',main);
 let cursor=0,output,mounted=true,lateSetters=0;
 const invoke=async(method,payload)=>{
  assert.equal(method,'memory.knowledge','no AI, resend or unrelated operation');
  const call={method,payload:clone(payload)};calls.push(call);
  const index=holds.findIndex(item=>item.action===(payload.action||'inspect'));
  const hold=index<0?null:holds.splice(index,1)[0];if(hold)hold.call=call;
  if(hold?.before)await hold.promise;
  const result=await main.dispatch(clone(payload));call.result=clone(result);
  if(hold&&!hold.before)await hold.promise;
  return clone(result);
 };
 const context={
  api:{invoke},useState(initial){
   const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;
   return [slots[i],value=>{if(!mounted)lateSetters++;slots[i]=typeof value==='function'?value(slots[i]):value;}];
  },
  useRef(initial){const i=cursor++;if(!(i in slots))slots[i]={current:initial};return slots[i];},
  useEffect(fn,deps){
   const i=cursor++,previous=slots[i],changed=!previous||!deps||deps.some((item,n)=>!Object.is(item,previous.deps[n]));
   if(changed){previous?.cleanup?.();slots[i]={deps,cleanup:null};effects.push(()=>{slots[i].cleanup=fn();});}
  }
 };
 vm.createContext(context);vm.runInContext(script,context,{filename:'actual-memory-entity-component.js'});
 const render=()=>{cursor=0;output=context.Component({invoke});while(effects.length)effects.shift()();return output;};
 const invokeEvent=(name,...args)=>{const result=output[name](...args);render();return result;};
 render();
 const a=await memory.knowledgeOperation({action:'define',type:'project',name:'Synthetic Alpha',aliases:['Alpha alias']});
 const b=await memory.knowledgeOperation({action:'define',type:'system',name:'Synthetic Beta',aliases:['Beta alias']});
 await output.operation({action:'inspect'});render();
 return {
  a,b,memory,db,calls,events,render,view:()=>clone({value:output.value,error:output.error,busy:output.busy,query:output.query,asOf:output.asOf,selected:output.selected,name:output.name,type:output.type,aliases:output.aliases,notice:output.entityNotice,offeredIds:output.offeredIds}),
  choose:id=>invokeEvent('selectedChange',{target:{value:id}}),
  change:(key,value)=>invokeEvent(key+'Change',{target:{value}}),
  submit:()=>invokeEvent('submit',{preventDefault(){}}),
  forget:()=>invokeEvent('forget'),
  operation:input=>invokeEvent('operation',input),
  hold(action,{before=false}={}){
   const gate=deferred(),hold={action,before,...gate,call:null};holds.push(hold);
   return {release:gate.resolve,reject:gate.reject,call:()=>hold.call};
  },
  async settle(){await turn();return render();},
  unmount(){for(const slot of slots)slot?.cleanup?.();mounted=false;},
  lateSetters:()=>lateSetters,
  entities:()=>clone(memory.knowledge.entities()),
  close(){db.close();memory.db=null;}
 };
}
