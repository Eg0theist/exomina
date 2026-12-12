// Executes actual MemoryEvidence hook bodies and correction JSX callbacks,
// actual main dispatch and real MemoryStore SQLite with synthetic candidate files.
// It does not render React DOM, use native IPC or prove physical durability.
import fs from 'node:fs';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const storeURL=new URL('../../desktop/note-store.mjs',import.meta.url);
let memoryModule=storeURL.href;
if(process.env.EXOMINA_MEMORY_REVIEW_BACKEND){
 const original=fs.readFileSync(process.env.EXOMINA_MEMORY_REVIEW_BACKEND,'utf8');
 const rewritten=original.replace(/from (['"])(\.\.?\/[^'"]+)\1/g,(_,quote,specifier)=>'from '+quote+new URL(specifier,storeURL).href+quote);
 const generated=new URL('../../.rnd-evidence/memory-correction-undo/baseline/backend-under-test.mjs',import.meta.url);
 fs.writeFileSync(generated,rewritten);
 memoryModule=generated.href;
}
const {MemoryStore}=await import(memoryModule);
export const source=fs.readFileSync(process.env.EXOMINA_MEMORY_REVIEW_SOURCE||new URL('../../src/MemoryEvidence.jsx',import.meta.url),'utf8');
const mainSource=fs.readFileSync(new URL('../../desktop/main.mjs',import.meta.url),'utf8');
const clone=value=>structuredClone(value);
function region(text,start,end){
 const a=text.indexOf(start),b=text.indexOf(end,a+start.length);
 assert.ok(a>=0&&b>a,'actual source region: '+start);return text.slice(a,b);
}
function expression(text,attribute){
 const marker=attribute+'={',at=text.indexOf(marker);assert.ok(at>=0,'actual JSX expression: '+attribute);
 let depth=1,quote='',escaped=false;
 for(let i=at+marker.length;i<text.length;i++){
  const char=text[i];
  if(quote){if(escaped)escaped=false;else if(char==='\\')escaped=true;else if(char===quote)quote='';}
  else if(['"', "'", '`'].includes(char))quote=char;
  else if(char==='{')depth++;else if(char==='}'&&--depth===0)return text.slice(at+marker.length,i);
 }
 assert.fail('unclosed JSX expression: '+attribute);
}
const component=region(source,'export default function MemoryEvidence(',' const sources=');
const form=region(source,'<form onSubmit=','</form>');
const input=region(form,'<input aria-label="Memory review topic"','/>');
const buttonLabel=source.includes('>Remove correction link</button>')?'Remove correction link':'Undo correction link';
const buttonEnd=source.indexOf('>'+buttonLabel+'</button>');
assert.ok(buttonEnd>=0,'actual correction control');
const correctionButton=source.slice(source.lastIndexOf('<button',buttonEnd),buttonEnd);
const click=expression(correctionButton,'onClick'),disabled=expression(correctionButton,'disabled');
const mapped=source.includes('note.correctionLinks?.map(link=>');
assert.ok(mapped||source.includes('note.evidence?.supersededBy&&<p>'),'actual correction visibility expression');
const controls=mapped
 ? '(note.correctionLinks?.map(link=>({target:link.id,click:('+click+'),disabled:('+disabled+')}))||[])'
 : '(note.evidence?.supersededBy?[{target:note.evidence.supersededBy.id,click:('+click+'),disabled:('+disabled+')}]:[])';
const status=source.match(/\{([\w$]+)&&<p role="status">\{\1\}<\/p>\}/);
const notesExpression=source.match(/\{(value\.notes\.slice\(0,\d+\))\.map\(note=>/);
assert.ok(notesExpression,'actual visible notes expression');
const script=component.replace('export default function','function')+
 '\nreturn {query,value,busy,error,notice:'+(status?status[1]:"''")+',load,record,'+
 'visibleNotes:value?'+notesExpression[1]+':[],'+
 'submit:('+expression(form,'onSubmit')+'),changeQuery:('+expression(input,'onChange')+'),'+
 'controls:note=>'+controls+'};}\nglobalThis.Component=MemoryEvidence;';
const dispatch=region(mainSource,"    case 'memory.quality':","    case 'memory.reviewAll':");
export const turn=()=>new Promise(resolve=>setImmediate(resolve));
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}

export async function correctionFixture(){
 const root=fileURLToPath(new URL('../../.rnd-evidence/memory-correction-undo/tmp/',import.meta.url));
 await mkdir(root,{recursive:true});const dir=await mkdtemp(path.join(root,'case-'));
 let memory=new MemoryStore(dir);await memory.init();
 const calls=[],events=[],holds=[],slots=[];let cursor=0,output;
 const main=vm.createContext({memory,emit:event=>events.push(clone(event))});
 vm.runInContext('globalThis.dispatch=async function(method,payload){switch(method){'+dispatch+'default:throw Error("Unexpected dispatch "+method);}};',main);
 const context={
  useState(initial){const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return [slots[i],value=>{slots[i]=typeof value==='function'?value(slots[i]):value;}];},
  useRef(initial){const i=cursor++;if(!(i in slots))slots[i]={current:initial};return slots[i];},
  api:{async invoke(method,payload={}){
   assert.ok(['memory.quality','memory.evidence'].includes(method),'only local memory review calls');
   const call={method,payload:clone(payload)};calls.push(call);
   const hold=holds.find(item=>!item.claimed&&item.method===method);if(hold)hold.claimed=true;
   if(hold?.before){hold.ready.resolve(call);await hold.release.promise;}
   const result=clone(await main.dispatch(method,clone(payload)));call.result=result;
   if(hold&&!hold.before){hold.ready.resolve(call);await hold.release.promise;}
   return result;
  }}
 };
 vm.createContext(context);vm.runInContext(script,context,{filename:'actual-MemoryEvidence-hooks-and-correction-controls.js'});
 const render=()=>{cursor=0;output=context.Component({});return output;};
 const invoke=(name,...args)=>{const pending=output[name](...args);render();return Promise.resolve(pending).finally(render);};
 render();
 return {
  dir,calls,events,render,view:()=>render(),get memory(){return memory;},
  add:(id,text)=>memory.note(text,{id}),
  correct:(id,otherId)=>memory.recordEvidence({id,otherId,action:'superseded'}),
  links:()=>clone(memory.db.prepare('SELECT older_id AS olderId,newer_id AS newerId,kind FROM note_relations ORDER BY older_id,newer_id').all()),
  originals:()=>memory.list('',1000),
  query(value){output.changeQuery({target:{value}});render();},
  async load(){await invoke('submit',{preventDefault(){}});await turn();return render();},
  controls(id){const note=render().visibleNotes.find(row=>row.id===id);return note?Array.from(output.controls(note),control=>({...control})):[];},
  remove(id,target,{renderAfter=true}={}){
   const note=output.visibleNotes.find(row=>row.id===id);assert.ok(note,'actual reviewed source note '+id);
   const controls=output.controls(note),control=target===undefined?controls[0]:controls.find(item=>item.target===target);
   assert.ok(control,'visible direct correction control '+id+' -> '+target);
   assert.equal(control.disabled,false,'correction control enabled');
   const result=control.click();if(renderAfter)render();return Promise.resolve(result).finally(render);
  },
  record:args=>invoke('record',args),
  hold(method='memory.quality',{before=false}={}){
   const hold={method,before,claimed:false,ready:deferred(),release:deferred()};holds.push(hold);
   return {ready:hold.ready.promise,release:()=>hold.release.resolve(),fail:(message='Synthetic read failure')=>hold.release.reject(Error(message))};
  },
  async settle(){await turn();return render();},
  async reopen(){memory.close();memory=new MemoryStore(dir);await memory.init();main.memory=memory;},
  async close(){memory.close();assert.equal(path.dirname(dir),path.normalize(root).replace(/[\\/]$/,''));await rm(dir,{recursive:true,force:true});}
 };
}
