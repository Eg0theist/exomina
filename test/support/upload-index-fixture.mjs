// Real production modules, with only scoped filesystem fault boundaries controlled.
// All scratch is a newly owned system-temporary fixture; no source extraction.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fixture as baseFixture,png,textUpload as baseTextUpload,deferred} from './upload-disposal-fixture.mjs';
export {png,deferred};
export const textUpload=(name='next.txt',body='SYNTHETIC_NEXT')=>baseTextUpload(name,body);
export const turn=()=>new Promise(resolve=>setImmediate(resolve));

export async function fixture(t){
 const base=await baseFixture(t),{root,dataDir,workspace,file,uploads,put}=base;
 const events=[],faults=[];let emulateDirectory=true;
 const at=target=>path.resolve(String(target));
 const temporary=target=>path.dirname(at(target))===dataDir&&/^state\.[0-9a-f-]+\.tmp$/i.test(path.basename(at(target)));
 async function hit(point,partial){
  events.push(point);const index=faults.findIndex(entry=>entry.point===point);if(index<0)return;
  const fault=faults.splice(index,1)[0];await fault.action?.();if(fault.partial)await partial?.();if(fault.error)throw fault.error;
 }
 base.hook('open',async(real,target,flags,...rest)=>{
  if(at(target)===dataDir){
   await hit('directory-open');
   if(emulateDirectory)return {sync:()=>hit('directory-sync'),close:()=>hit('directory-close')};
  }
  const isTemp=temporary(target);if(isTemp)await hit('index-open');
  const handle=await real(target,flags,...rest);
  if(isTemp){
   const write=handle.writeFile.bind(handle),sync=handle.sync.bind(handle),close=handle.close.bind(handle);let didClose=false;
   handle.writeFile=async(contents,...args)=>{await hit('index-write',()=>write(String(contents).slice(0,23),...args));return write(contents,...args);};
   handle.sync=async()=>{await hit('index-sync');return sync();};
   handle.close=async()=>{if(didClose)return;didClose=true;try{await hit('index-close');}finally{await close();}};
  }
  return handle;
 });
 base.hook('rename',async(real,from,to)=>{
  if(at(to)===file)await hit('index-rename');const result=await real(from,to);if(at(to)===file)events.push('index-replaced');return result;
 });
 return {...base,events,
  fault(point,{error=Object.assign(Error('Synthetic '+point+' fault'),{code:'EIO'}),partial=false,action}={}){faults.push({point,error,partial,action});return error;},
  nativeDirectory(){emulateDirectory=false;},
  async seed(){
   const text=await put(textUpload('saved.txt','SYNTHETIC_SAVED'));
   const image=await put({name:'saved.png',mimeType:'image/png',dataBase64:png});events.length=0;return {text,image,bytes:await base.bytes()};
  },
  temporaryFiles:async()=> (await fs.readdir(dataDir)).filter(name=>/^state\..*\.tmp$/.test(name)),
  async checkSaved(seed,backend=uploads){
   const records=backend.resolve([seed.text.uploadId,seed.image.uploadId]);assert.equal(records.length,2);
   const input=await backend.input(records);assert.match(input.context,/SYNTHETIC_SAVED/);assert.equal(input.images[0].dataBase64,png);
   for(const item of [seed.text,seed.image])assert.equal((await fs.readFile(path.join(workspace,item.relativePath))).toString('base64'),item.kind==='image'?png:Buffer.from('SYNTHETIC_SAVED').toString('base64'));
  }
 };
}
