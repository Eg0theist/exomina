// QA-only cold-resume fixture. Real registry, controls, SDK storage and logic host.
// Resume validates existing files; it never prepares packages or repairs controls.
import assert from 'node:assert/strict';
import path from 'node:path';
import {readFile,writeFile,mkdir,lstat} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {FeaturePackages} from '../desktop/feature-packages.mjs';
import {FeatureSandbox,automationDue} from '../desktop/feature-sandbox.mjs';
import {waitingBackend} from './qa-waiting-backend.mjs';
import {liveFeatureScript,attachLiveFeatureLogic} from './qa-feature-live-logic.mjs';

export const RELAUNCH_ID='broken-controls',UNREADABLE_ID='relaunch-unreadable';
export const damagedRelaunchText='{"off":{"chats":true}';
export const repairedRelaunchControls={placements:{page:true,panel:false},off:{chats:true},limits:{aiPerDay:2,tasksPerDay:1}};
const page=`<!doctype html><meta charset="utf-8"><style>body{background:#151924;color:#edf1ff;font:18px system-ui;padding:20px}input{display:block;padding:8px;margin:16px 0}button{padding:10px}pre{white-space:pre-wrap}</style>
<h1>Restart board</h1><label>Board text<input id="text"></label><button id="save">Save board</button><p id="status">Loading</p><pre id="value"></pre>
<script>
window.relaunchInput=[];
for(const type of ['pointerdown','click','keydown','input'])document.addEventListener(type,e=>relaunchInput.push({type,id:e.target.id,trusted:e.isTrusted}),true);
(async()=>{await exomina.ready();const value=document.querySelector('#value'),status=document.querySelector('#status'),text=document.querySelector('#text');value.textContent=JSON.stringify(await exomina.storage.get('board'));status.textContent='Ready';document.querySelector('#save').onclick=async()=>{const supplied=text.value;status.textContent='Saving';await exomina.storage.set('board',supplied);value.textContent=JSON.stringify(await exomina.storage.get('board'));status.textContent='Saved '+supplied;};})().catch(e=>document.querySelector('#status').textContent=e.message);
</script>`;
const files=(id,name)=>[
 {name:'exomina-feature.json',text:JSON.stringify({id,name,description:'Synthetic cross-process feature qualification.',version:'1.0.0',apiVersion:2,permissions:{chats:true,notes:true,memory:true,tasks:true,ai:true},app:{page:{file:'page.html',title:name},panel:{file:'page.html',title:name},script:'logic.js',automations:[{id:'poll',title:'Poll',every:15}]}})},
 {name:'page.html',text:page},
 {name:'logic.js',text:liveFeatureScript}
];
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
export function controlReceipt(host){
 return {placements:host.placements,limits:host.limits,access:host.access,autoTasks:host.autoTasks,automation:{enabled:host.automations.poll.enabled,lastStatus:host.automations.poll.lastStatus}};
}
export function assertRelaunchReceipt(actual,expected){
 assert.deepEqual(actual.controls,expected.controls,'Cold controls must equal the acknowledged controls');
 assert.equal(actual.board,expected.board,'Cold own data must equal the acknowledged board');
 assert.deepEqual(actual.generations,expected.generations,'Package generations must survive without reseeding');
 assert.equal(actual.seedId,expected.seedId,'Original fixture identity must survive');
 return true;
}
export async function featureRelaunchBackend({root,emit=()=>{},resume=false,runtimeRoot,liveLogic=false}){
 const marker=path.join(root,'relaunch-fixture.json'),packageRoot=path.join(root,'features');
 let persisted;
 if(resume){
  persisted=JSON.parse(await readFile(marker,'utf8'));
  assert.equal(persisted.version,1);assert.equal(typeof persisted.seedId,'string');
  assert.deepEqual(Object.keys(persisted.generations||{}).sort(),[RELAUNCH_ID,UNREADABLE_ID].sort(),'Both original package identities are required');
  const registry=JSON.parse(await readFile(path.join(packageRoot,'registry.json'),'utf8'));
  for(const [id,generation]of Object.entries(persisted.generations))assert.equal(registry?.[id]?.generation,generation,'Cold registry must contain the original packages');
 }else{
  await mkdir(root,{recursive:true});
  await assert.rejects(lstat(marker),{code:'ENOENT'},'A seed must never overwrite a fixture');
 }
 let servers=[],seedCalls=0,sandbox;
 const packages=await new FeaturePackages({root:packageRoot,approve:async()=>true,getServers:()=>servers,saveServers:async value=>{servers=value;},external:{status:[],async disconnect(){},async refresh(){}},changed:event=>{sandbox?.sync();emit({type:'state.changed'});if(event)emit(event);}}).init();
 if(!resume){
  for(const [id,name] of [[RELAUNCH_ID,'Restart board'],[UNREADABLE_ID,'Unreadable at restart']]){
   seedCalls++;const preview=packages.prepare(files(id,name),'content-hit');await packages.activate(preview.previewId,'content-hit');
  }
 }
 const make=()=>new FeatureSandbox({packages,emit,engine:{allowed:()=>true,listChats:()=>[]},askAI:async()=>{throw Error('No model calls allowed in relaunch QA');}});
 sandbox=make();
 const hostFile=sandbox.hostFile(RELAUNCH_ID),damagedFile=sandbox.hostFile(UNREADABLE_ID);
 if(!resume){
  await mkdir(path.dirname(damagedFile),{recursive:true});await writeFile(damagedFile,damagedRelaunchText);
  persisted={version:1,seedId:randomUUID(),generations:Object.fromEntries([RELAUNCH_ID,UNREADABLE_ID].map(id=>[id,packages.record(id).generation]))};
  await writeFile(marker,JSON.stringify(persisted),{flag:'wx'});
 }
 for(const [id,generation] of Object.entries(persisted.generations)){
  assert.equal(packages.record(id)?.generation,generation,'A persisted package must exist unchanged');
  await packages.packageFiles({id});
 }
 const shell=await waitingBackend({profile:path.join(root,'app-data'),emit,resume,observe:event=>{
  if(event.kind==='dispatch'||event.kind==='ipc'&&(event.method==='chat.send'||event.method.startsWith('connections.')))throw Error('No real work allowed in relaunch QA');
 }});
 shell.store.state.settings.interfaceView='advanced';
 let fail=false;const failedControlWrites=[],atomic=sandbox.atomic.bind(sandbox);
 sandbox.atomic=async(...args)=>{if(fail&&args[0]===hostFile){fail=false;failedControlWrites.push({controlChange:typeof args[2]==='function'});throw Error('Synthetic relaunch control write failed.');}return atomic(...args);};
 const qa={sandbox,packages,shell,failedControlWrites,seedCalls,seedId:persisted.seedId,
  hostFile,damagedFile,
  failNextControlWrite(){fail=true;},
  controlSnapshot:()=>sandbox.hostView(RELAUNCH_ID),
  controlsReopen:()=>make().hostView(RELAUNCH_ID),
  async restoreUnreadable(){await writeFile(damagedFile,JSON.stringify(repairedRelaunchControls));},
  async receipt(){
   const host=await sandbox.hostView(RELAUNCH_ID),stored=JSON.parse(await readFile(sandbox.storeFile(RELAUNCH_ID),'utf8').catch(error=>{if(error.code==='ENOENT')return '{}';throw error;}));
   return {seedId:persisted.seedId,generations:Object.fromEntries(Object.keys(persisted.generations).map(id=>[id,packages.record(id).generation])),controls:controlReceipt(host),board:stored.board??null};
  },
  async durable(){
   const contents={};
   for(const [key,file]of Object.entries({marker,registry:path.join(packageRoot,'registry.json'),host:hostFile,board:sandbox.storeFile(RELAUNCH_ID),unreadable:damagedFile})){
    try{const bytes=await readFile(file);contents[key]={bytes:bytes.length,sha256:digest(bytes),...(key==='host'||key==='board'?{value:JSON.parse(bytes)}:{})};}
    catch(error){if(error.code==='ENOENT')contents[key]=null;else throw error;}
   }return contents;
  },
  async tickDisabled(){
   const host=await sandbox.hostView(RELAUNCH_ID),auto=packages.record(RELAUNCH_ID).manifest.app.automations[0];
   assert.equal(host.automations.poll.enabled,false);assert.equal(packages.record(RELAUNCH_ID).enabled,true);
   const eligibleAt=Math.max(Date.now(),host.automations.poll.lastRun||0)+16*60_000,now=sandbox.now;
   assert.equal(automationDue(auto,host.automations.poll.lastRun,eligibleAt),true);
   let launches=0;const invoke=sandbox.logic?.invoke?.bind(sandbox.logic);
   sandbox.now=()=>eligibleAt;
   if(sandbox.logic)sandbox.logic.invoke=(...args)=>{launches++;return invoke(...args);};
   try{await sandbox.tick();assert.equal(launches,0);assert.equal(sandbox.running.size,0);return {passed:true,otherwiseDue:true,launches};}
   finally{sandbox.now=now;if(sandbox.logic)sandbox.logic.invoke=invoke;}
  },
  async tokenProbe(retired){
   const fresh=await sandbox.mount({id:RELAUNCH_ID,placement:'page'});
   try{
    const value=await sandbox.call(fresh.token,'storage.get',{key:'board'});
    await assert.rejects(sandbox.call(retired,'storage.get',{key:'board'}),/closed or replaced/);
    return {passed:true,retiredRejected:true,freshToken:fresh.token,value};
   }finally{sandbox.unmount(fresh.token);}
  },
  async invoke(method,payload={}){
   if(method==='features.view')return {packages:await packages.view({content:payload.content!==false}),previews:[],warning:packages.warning};
   if(method==='features.hosts')return Object.fromEntries(await Promise.all((await packages.view({content:false})).map(async row=>[row.id,await sandbox.hostView(row.id)])));
   if(method==='features.mount')return sandbox.mount({...payload,owner:payload.conversationId});
   if(method==='features.unmount')return sandbox.unmount(payload.token);
   if(method==='features.bridge')return sandbox.call(payload.token,payload.method,payload.args);
   if(method==='features.access')return sandbox.setAccess(payload.id,payload);
   if(method==='features.placement')return sandbox.setPlacement(payload.id,payload);
   if(method==='features.limits')return sandbox.setLimits(payload.id,payload);
   if(method==='features.automation')return sandbox.setAutomation(payload.id,payload.automation,payload.action);
   if(method.startsWith('features.'))throw Error('Unexpected relaunch feature method: '+method);
   return shell.invoke(null,method,payload);
  },
  async close(){
   for(const run of sandbox.running.values())run.controller.abort();
   for(const token of [...sandbox.mounts.keys()])sandbox.unmount(token);
   await Promise.all([...sandbox.saves.values()]);await packages.queue;await packages.persistence;await packages.previewSaves;await shell.close();
  }
 };
 if(liveLogic)await attachLiveFeatureLogic(qa,{runtimeRoot});
 return qa;
}
