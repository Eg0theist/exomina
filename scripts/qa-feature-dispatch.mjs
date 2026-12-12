// Bounded renderer-to-production-action checks, using an isolated QA backend.
// The production top-level IPC admission and full main lifecycle are not tested.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';

// Created in the backend module's Node context, not in Playwright's eval VM.
export function featureDispatchObserver(sandbox){
 let probe;
 return {
  async begin(id){
   assert.equal(probe,undefined,'Only one dispatch observation may be active');
   const fingerprint=async()=>{
    const rows={};for(const [name,file]of Object.entries({host:sandbox.hostFile(id),data:sandbox.storeFile(id)})){
     try{rows[name]=createHash('sha256').update(await readFile(file)).digest('hex');}
     catch(error){if(error.code==='ENOENT')rows[name]=null;else throw error;}
    }return rows;
   };
   const before=await fingerprint(),mount=sandbox.mount,call=sandbox.call;
   probe={mount,call,fingerprint,before,mounts:[],bridges:[]};
   sandbox.mount=function(args){probe.mounts.push(args);return mount.call(this,args);};
   sandbox.call=function(token,method,args,options){probe.bridges.push({token,method,options});return call.call(this,token,method,args,options);};
  },
  snapshot(){return {mountCalls:probe.mounts.length,bridge:probe.bridges.at(-1)};},
  async durable(){return {before:probe.before,after:await probe.fingerprint()};},
  restore(){if(probe){sandbox.mount=probe.mount;sandbox.call=probe.call;probe=undefined;}}
 };
}

export async function probeFeatureDispatch({app,page,id}){
 const report={scope:'Production non-dialog feature actions through real preload with synthetic outer IPC admission',rejections:[]};
 await app.evaluate(async(_electron,id)=>qa.dispatchProbe.begin(id),id);
 let token;
 try{
  for(const [name,method,payload,expected]of [
   ['installedCard','features.mount',{id,placement:'card'},'Installed features appear as a page or panel.'],
   ['logicFromUi','features.mount',{id,placement:'logic'},'Choose where the feature appears.'],
   ['missingId','features.mount',{placement:'page'},'Choose an installed feature.'],
   ['unknownViewOwner','features.view',{conversationId:'qa-dispatch-unsaved'},'Open a saved chat'],
   ['unknownPreviewOwner','features.mount',{previewId:'qa-dispatch-preview',placement:'card',conversationId:'qa-dispatch-unsaved'},'Open a saved chat']
  ]){
   const before=await app.evaluate(()=>qa.dispatchProbe.snapshot().mountCalls);
   const result=await page.evaluate(async({method,payload})=>{try{await studio.invoke(method,payload);return {rejected:false};}catch(error){return {rejected:true,message:error.message};}},{method,payload});
   assert.equal(result.rejected,true,name+' must reject through the preload');assert.ok(result.message.includes(expected),result.message);
   assert.equal(await app.evaluate(()=>qa.dispatchProbe.snapshot().mountCalls),before,name+' must not reach sandbox.mount');
   report.rejections.push({name,rejected:true,sandboxMountCalls:0});
  }
  const mount=await page.evaluate(async id=>studio.invoke('features.mount',{id,placement:'page'}),id);token=mount.token;
  const stored=await page.evaluate(async token=>studio.invoke('features.bridge',{token,method:'storage.get',args:{key:'board'},source:'logic'}),token);
  const bridge=await app.evaluate(()=>qa.dispatchProbe.snapshot().bridge);
  assert.deepEqual(bridge,{token,method:'storage.get',options:{source:'ui'}});
  report.positive={pageMounted:true,bridgeSource:'ui',method:'storage.get',valueType:stored===null?'null':typeof stored};
  assert.equal(await page.evaluate(async token=>studio.invoke('features.unmount',{token}),token),true);token=undefined;
  const durable=await app.evaluate(()=>qa.dispatchProbe.durable());
  assert.deepEqual(durable.after,durable.before,'Dispatch probes must preserve host and own-data bytes');
  report.durableUnchanged=true;report.durableScope='Final host/data bytes for the probed feature only; no general side-effect claim';report.passed=true;
  return report;
 }finally{
  await app.evaluate((_electron,token)=>{try{if(token)qa.sandbox.unmount(token);}finally{qa.dispatchProbe.restore();}},token);
 }
}
