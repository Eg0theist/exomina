import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {featurePreviewOwner,isFeatureAction,invokeFeatureAction} from '../desktop/feature-actions.mjs';
import {FeatureSandbox} from '../desktop/feature-sandbox.mjs';
import {featureInputBackend} from '../scripts/qa-feature-input-backend.mjs';

const ownership={getConversations:()=>[{id:'saved'},{id:'private',private:true}],isPrivate:id=>id==='private'};
function recording(){
 const calls=[];
 const record=name=>(...args)=>{calls.push({name,args});return {ok:name};};
 const packages={warning:'Registry warning',view:async()=>[{id:'board',kind:'sandboxed'},{id:'driver',kind:'mcp'},{id:'theme',kind:'theme'}],previewsFor:record('previewsFor'),record:id=>id==='board'?{}:null};
 for(const name of ['activate','discard','change','settings'])packages[name]=record(name);
 const sandbox={};for(const name of ['mount','unmount','call','hostView','setAccess','setLimits','setPlacement','setAutomation'])sandbox[name]=record(name);
 return {calls,packages,sandbox,context:{...ownership,packages,sandbox,getCurrentTheme:()=> 'theme-a'}};
}

test('preview ownership preserves global scope and rejects invalid, unknown and private chats',()=>{
 for(const id of [undefined,null])assert.equal(featurePreviewOwner(id,ownership),undefined);
 assert.equal(featurePreviewOwner('saved',ownership),'saved');
 for(const id of ['',123,{},'missing','private'])assert.throws(()=>featurePreviewOwner(id,ownership),/Open a saved chat/);
});

test('owner-scoped changes reject before package mutation; global and saved owners remain distinct',async()=>{
 for(const method of ['features.activate','features.discard','features.change']){
  const {context,calls}=recording();
  for(const conversationId of ['missing','private',17])await assert.rejects(invokeFeatureAction(method,{id:'board',previewId:'preview',action:'disable',conversationId},context),/Open a saved chat/);
  assert.deepEqual(calls,[]);
  await invokeFeatureAction(method,{id:'board',previewId:'preview',action:'disable',conversationId:'saved'},context);
  assert.equal(calls[0].args.at(-1),'saved');
  await invokeFeatureAction(method,{id:'board',previewId:'preview',action:'disable'},context);
  assert.equal(calls[1].args.at(-1),undefined);
 }
});

test('feature listing preserves content selection, owner isolation, warning and chosen theme',async()=>{
 const {context,calls,packages}=recording();let selection;
 packages.view=async options=>{selection=options;return ['package'];};
 assert.deepEqual(await invokeFeatureAction('features.view',{conversationId:'saved',content:false},context),{packages:['package'],previews:{ok:'previewsFor'},warning:'Registry warning',currentTheme:'theme-a'});
 assert.deepEqual(selection,{content:false});assert.deepEqual(calls[0],{name:'previewsFor',args:['saved',{content:false}]});
 await assert.rejects(invokeFeatureAction('features.view',{conversationId:'private'},context),/Open a saved chat/);
 assert.equal(calls.length,1,'Rejected owner cannot inspect previews');
 packages.warning='';context.getCurrentTheme=()=>'';
 const value=await invokeFeatureAction('features.view',{},context);assert.equal(value.warning,null);assert.equal(value.currentTheme,null);
});

test('UI mount rejects logic, invalid placements, missing ids and installed cards before sandbox entry',async()=>{
 const {context,calls}=recording();
 for(const payload of [{id:'board',placement:'logic'},{id:'board',placement:'unknown'},{id:'board'},{id:7,placement:'page'},{placement:'panel'},{id:'board',placement:'card'},{previewId:'preview',placement:'card',conversationId:'private'}])await assert.rejects(invokeFeatureAction('features.mount',payload,context));
 assert.deepEqual(calls,[]);
 for(const placement of ['page','panel'])await invokeFeatureAction('features.mount',{id:'board',placement,owner:'forged',previewId:'',extra:'discard'},context);
 assert.deepEqual(calls.map(call=>call.args),[[{id:'board',placement:'page'}],[{id:'board',placement:'panel'}]]);
});

test('preview cards/pages/panels use validated owner and production preview id coercion',async()=>{
 const {context,calls}=recording();
 for(const placement of ['card','page','panel'])await invokeFeatureAction('features.mount',{previewId:42,placement,conversationId:'saved',id:'ignored',owner:'forged'},context);
 assert.deepEqual(calls.map(call=>call.args[0]),['card','page','panel'].map(placement=>({previewId:'42',owner:'saved',placement})));
 await invokeFeatureAction('features.mount',{previewId:'global',placement:'card',conversationId:null},context);
 assert.equal(calls.at(-1).args[0].owner,undefined);
});

test('owner rejection happens before preview id conversion can run',async()=>{
 const {context,calls}=recording();let converted=0;
 const previewId={toString(){converted++;return 'preview';}};
 await assert.rejects(invokeFeatureAction('features.mount',{previewId,placement:'card',conversationId:'private'},context),/Open a saved chat/);
 assert.equal(converted,0);assert.deepEqual(calls,[]);
 await invokeFeatureAction('features.mount',{previewId,placement:'card',conversationId:'saved'},context);
 assert.equal(converted,1);assert.equal(calls[0].args[0].previewId,'preview');
});

test('listing reads the current theme after asynchronous package enumeration',async()=>{
 const {context,packages}=recording();let theme='earlier',release;
 packages.view=()=>new Promise(resolve=>{release=resolve;});context.getCurrentTheme=()=>theme;
 const pending=invokeFeatureAction('features.view',{},context);
 theme='current';release([]);
 assert.equal((await pending).currentTheme,'current');
});

test('bridge enforces UI provenance and preserves args with production method coercion',async()=>{
 const {context,calls}=recording(),args={key:'board',source:'logic'};
 await invokeFeatureAction('features.bridge',{token:'token',method:12,args,source:'logic'},context);
 await invokeFeatureAction('features.bridge',{token:'token',method:0,args},context);
 assert.deepEqual(calls,[{name:'call',args:['token','12',args,{source:'ui'}]},{name:'call',args:['token','',args,{source:'ui'}]}]);
 assert.equal(calls[0].args[2],args);
});

test('hosts excludes non-sandboxed packages before loading host controls',async()=>{
 const {context,calls}=recording();
 assert.deepEqual(await invokeFeatureAction('features.hosts',{},context),{board:{ok:'hostView'}});
 assert.deepEqual(calls,[{name:'hostView',args:['board']}]);
});

test('control routes accept only their own fields and preserve automation coercion',async()=>{
 const {context,calls}=recording(),payload={id:'board',page:false,panel:true,aiPerDay:3,tasksPerDay:2,key:'chats',on:false,autoTasks:true,automation:17,action:'stop',off:{chats:false},extra:'ignored'};
 for(const method of ['features.placement','features.limits','features.access','features.automation'])await invokeFeatureAction(method,payload,context);
 assert.deepEqual(calls,[{name:'setPlacement',args:['board',{page:false,panel:true}]},{name:'setLimits',args:['board',{aiPerDay:3,tasksPerDay:2}]},{name:'setAccess',args:['board',{key:'chats',on:false,autoTasks:true}]},{name:'setAutomation',args:['board','17','stop']}]);
 await assert.rejects(invokeFeatureAction('features.placement',{id:'missing',page:true},context),/Choose an installed feature/);assert.equal(calls.length,4);
});

test('unknown and main-only methods fail without package, sandbox or native side effects',async()=>{
 const {context,calls}=recording();
 for(const method of ['features.unknown','features.choose','features.import','features.export','features.useTheme','themes.live','toString','__proto__']){
  assert.equal(isFeatureAction(method),false);
  await assert.rejects(invokeFeatureAction(method,{},context),/Unknown feature action/);
 }
 assert.equal(isFeatureAction('features.mount'),true);assert.deepEqual(calls,[]);
});

test('package and sandbox failures propagate unchanged instead of acknowledging success',async()=>{
 const {context,packages,sandbox}=recording(),failure=Error('Synthetic failed write');
 packages.change=()=>{throw failure;};sandbox.setLimits=async()=>{throw failure;};
 await assert.rejects(invokeFeatureAction('features.change',{id:'board',action:'disable'},context),error=>error===failure);
 await assert.rejects(invokeFeatureAction('features.limits',{id:'board',aiPerDay:4},context),error=>error===failure);
});

test('real input backend rejects formerly admitted requests and preserves durable controls and preview ownership',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'exomina-feature-actions-'));let fixture;
 try{
  fixture=await featureInputBackend({root});
  const invoke=(method,payload)=>fixture.invoke(method,payload),id='input-board';
  const preview=await fixture.preview();
  const peer=await invoke('features.view',{conversationId:'title-hit'});
  assert.equal(peer.previews.some(row=>row.previewId===preview.previewId),false);
  assert.equal((await invoke('features.view',{conversationId:'content-hit'})).previews.some(row=>row.previewId===preview.previewId),true);
  for(const method of ['features.mount','features.activate','features.discard'])await assert.rejects(invoke(method,{previewId:preview.previewId,placement:'card',conversationId:'title-hit'}));
  assert.ok(fixture.packages.candidate(preview.previewId,'content-hit'),'Rejected peer requests must retain the owner preview');
  assert.equal(fixture.sandbox.mounts.size,0);
  for(const placement of ['card','page','panel']){
   const mounted=await invoke('features.mount',{previewId:preview.previewId,placement,conversationId:'content-hit'});
   await invoke('features.bridge',{token:mounted.token,method:'storage.set',args:{key:'board',value:'preview only'}});
   await invoke('features.unmount',{token:mounted.token});
  }
  assert.equal(await fixture.fresh(),null,'Preview own data must not enter installed storage');
  const before=fixture.sandbox.mounts.size;
  for(const payload of [{id,placement:'card'},{id,placement:'logic'},{previewId:preview.previewId,placement:'card',conversationId:'not-saved'}])await assert.rejects(invoke('features.mount',payload));
  await assert.rejects(invoke('features.view',{conversationId:'not-saved'}),/Open a saved chat/);
  assert.equal(fixture.sandbox.mounts.size,before);
  await invoke('features.limits',{id,aiPerDay:7,tasksPerDay:4});
  await invoke('features.placement',{id,page:false,panel:true});
  const file=fixture.sandbox.hostFile(id),bytes=await readFile(file);
  await assert.rejects(invoke('features.limits',{id,aiPerDay:-1,tasksPerDay:4}));
  await assert.rejects(invoke('features.placement',{id:'missing',page:true}));
  assert.deepEqual(await readFile(file),bytes);
  const reopened=new FeatureSandbox({packages:fixture.packages}),host=await reopened.hostView(id);
  assert.deepEqual(host.limits,{aiPerDay:7,tasksPerDay:4});assert.deepEqual(host.placements,{page:false,panel:true});
 }finally{if(fixture){for(const token of [...fixture.sandbox.mounts.keys()])fixture.sandbox.unmount(token);await fixture.close();}await rm(root,{recursive:true,force:true});}
});
