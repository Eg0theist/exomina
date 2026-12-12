// QA-only pending-directory fixture. Resume reads existing previews; it never seeds them.
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir,writeFile,readFile,lstat,rename,symlink,unlink,realpath} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import {FeaturePackages} from '../desktop/feature-packages.mjs';
import {FeatureSandbox} from '../desktop/feature-sandbox.mjs';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {createWorkspaceInputTarget} from '../desktop/workspace-file-input.mjs';
import {isFeatureAction,invokeFeatureAction} from '../desktop/feature-actions.mjs';
import {waitingBackend} from './qa-waiting-backend.mjs';

export const COLD_PREVIEW_ID='cold-preview',COLD_PREVIEW_OWNER='content-hit';
export const COLD_INSTALLED_VALUE='Original installed data';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const html=`<!doctype html><meta charset="utf-8"><style>body{background:#151924;color:#edf1ff;font:16px system-ui;padding:16px}input{display:block;padding:8px;margin:12px 0;width:85%}button{padding:8px}pre{white-space:pre-wrap}</style>
<h1>Reviewed folder board</h1><p id="source">Original directory source</p><label>Board text<input id="text"></label><button id="save">Save board</button><button id="read">Read board</button><p id="status">Loading</p><pre id="value"></pre>
<script>
window.coldInput={documentId:crypto.randomUUID(),events:[]};
for(const type of ['pointerdown','click','keydown','input'])document.addEventListener(type,e=>coldInput.events.push({type,id:e.target.id,trusted:e.isTrusted}),true);
(async()=>{await exomina.ready();const text=document.querySelector('#text'),status=document.querySelector('#status'),value=document.querySelector('#value');
const read=async()=>{value.textContent=JSON.stringify(await exomina.storage.get('board'))??'undefined';};
await read();status.textContent='Ready';
document.querySelector('#save').onclick=async()=>{const supplied=text.value;status.textContent='Saving';await exomina.storage.set('board',supplied);await read();status.textContent='Saved '+supplied;};
document.querySelector('#read').onclick=read;
})().catch(e=>document.querySelector('#status').textContent=e.message);
</script>`;
const files=(id,version,name='Reviewed folder board')=>[
 {name:'exomina-feature.json',text:JSON.stringify({id,name,description:'Synthetic pending folder preview across cold processes.',version,apiVersion:2,app:{page:{file:'page.html',title:name},panel:{file:'page.html',title:name}}})},
 {name:'page.html',text:html}
];
export async function featurePreviewColdBackend({root,resume=false,emit=()=>{}}){
 const marker=path.join(root,'cold-fixture.json'),workspace=path.join(root,'workspace'),packageRoot=path.join(root,'features');
 let seed,seedCalls=0,sandbox,servers=[];
 if(resume){
  seed=JSON.parse(await readFile(marker,'utf8'));assert.equal(seed.version,1);assert.match(seed.seedId,/^[a-f0-9-]{36}$/);
 }else{
  await mkdir(root,{recursive:true});await assert.rejects(lstat(marker),{code:'ENOENT'});
 }
 const approvals=[];
 const packages=await new FeaturePackages({root:packageRoot,approve:async request=>{approvals.push({title:request.title,kind:request.action.kind,target:request.action.target,detail:request.detail});return true;},
  getServers:()=>servers,saveServers:async value=>{servers=value;},external:{status:[],async disconnect(){},async refresh(){throw Error('No workers allowed');}},
  changed:event=>{sandbox?.sync();emit({type:'state.changed'});if(event)emit(event);}
 }).init();
 sandbox=new FeatureSandbox({packages,emit,askAI:async()=>{throw Error('No model requests allowed');}});
 await mkdir(path.join(root,'private'),{recursive:true});
 const tools=new WorkspaceTools({dataDir:path.join(root,'private'),getSettings:()=>({workspace}),approve:async()=>true});
 packages.exclude=file=>tools.excludePrivate(file);
 const resolveTarget=createWorkspaceInputTarget({workspaceTools:tools,workspace,getWorkspace:()=>workspace});
 async function put(folder,input){await mkdir(folder,{recursive:true});for(const file of input)await writeFile(path.join(folder,file.name),file.text);}
 if(!resume){
  await mkdir(workspace,{recursive:true});
  seedCalls++;const installed=packages.prepare(files(COLD_PREVIEW_ID,'1.0.0'),COLD_PREVIEW_OWNER);
  await packages.activate(installed.previewId,COLD_PREVIEW_OWNER);
  const mount=await sandbox.mount({id:COLD_PREVIEW_ID,placement:'page'});
  try{await sandbox.call(mount.token,'storage.set',{key:'board',value:COLD_INSTALLED_VALUE});}finally{sandbox.unmount(mount.token);}
  seed={version:1,seedId:randomUUID(),originalGeneration:packages.record(COLD_PREVIEW_ID).generation,previews:{}};
  for(const [kind,id,name]of [['stable',COLD_PREVIEW_ID,'Reviewed folder board'],['changed','changed-preview','Changed folder board'],['missing','missing-preview','Missing folder board']]){
   const source=path.join(workspace,kind),input=files(id,'1.1.0',name);await put(source,input);
   let selected=source;
   if(kind==='stable'){selected=path.join(workspace,'selected');await symlink(source,selected,process.platform==='win32'?'junction':'dir');await put(path.join(workspace,'decoy'),input.map(file=>({...file,text:file.text.replaceAll('Original directory source','Decoy directory source')})));}
   seedCalls++;const result=JSON.parse((await packages.call({action:'preview',path:selected},COLD_PREVIEW_OWNER,{resolveTarget})).content[0].text);
   const candidate=packages.candidate(result.previewId,COLD_PREVIEW_OWNER);
   seed.previews[kind]={previewId:result.previewId,digest:result.sha256,root:await realpath(source),files:input.map(file=>({name:file.name,sha256:digest(file.text)})),expires:candidate.expires};
  }
  await packages.previewSaves;await writeFile(marker,JSON.stringify(seed),{flag:'wx'});
 }
 const shell=await waitingBackend({profile:path.join(root,'app-data'),emit,resume,observe:event=>{
  if(event.kind==='dispatch'||event.kind==='ipc'&&(event.method==='chat.send'||event.method.startsWith('connections.')))throw Error('No real work allowed');
 }});
 shell.store.state.settings.interfaceView='advanced';
 const context={packages,sandbox,getConversations:()=>shell.store.state.conversations,isPrivate:id=>shell.store.state.conversations.some(chat=>chat.id===id&&chat.private)};
 const qa={packages,sandbox,shell,seedCalls,seed,approvals,
  async receipt(){
   const previews={};
   for(const [kind,expected]of Object.entries(seed.previews)){
    if(!packages.previews.has(expected.previewId)){previews[kind]=null;continue;}
    const c=packages.candidate(expected.previewId,COLD_PREVIEW_OWNER);
    previews[kind]={previewId:c.previewId,digest:c.digest,root:c.root,expires:c.expires,inline:c.inline,owner:c.owner,files:c.files.map(file=>({name:file.name,sha256:digest(file.data)}))};
   }
   const board=JSON.parse(await readFile(sandbox.storeFile(COLD_PREVIEW_ID),'utf8'));
   return {seedId:seed.seedId,seedCalls,previews,generation:packages.record(COLD_PREVIEW_ID)?.generation,version:packages.record(COLD_PREVIEW_ID)?.manifest.version,board:board.board,approvals};
  },
  async durable(){
   const out={};for(const [key,file]of Object.entries({marker,registry:path.join(packageRoot,'registry.json'),board:sandbox.storeFile(COLD_PREVIEW_ID),stable:packages.previewFile(seed.previews.stable.previewId)})){
    try{const bytes=await readFile(file);out[key]={bytes:bytes.length,sha256:digest(bytes)};}catch(error){if(error.code!=='ENOENT')throw error;out[key]=null;}
   }return out;
  },
  async alterForCold(){
   await writeFile(path.join(workspace,'changed','page.html'),html.replaceAll('Original directory source','Changed while closed'));
   await rename(path.join(workspace,'missing'),path.join(workspace,'missing-retained'));
   await unlink(path.join(workspace,'selected'));await symlink(path.join(workspace,'decoy'),path.join(workspace,'selected'),process.platform==='win32'?'junction':'dir');
   return {changed:true,missing:true,aliasRedirected:true,canonicalStable:await realpath(path.join(workspace,'stable'))};
  },
  async assertRejected(retired){
   for(const kind of ['changed','missing'])await assert.rejects(invokeFeatureAction('features.mount',{previewId:seed.previews[kind].previewId,conversationId:COLD_PREVIEW_OWNER,placement:'page'},context),/expired|belongs/);
   await assert.rejects(invokeFeatureAction('features.mount',{previewId:seed.previews.stable.previewId,conversationId:'title-hit',placement:'page'},context),/expired|belongs/);
   await assert.rejects(sandbox.call(retired,'storage.set',{key:'board',value:'retired write'}),/closed or replaced/);
   return {changedRejected:true,missingRejected:true,otherOwnerRejected:true,retiredRejected:true};
  },
  async installedSource(){const source=await packages.source({id:COLD_PREVIEW_ID},COLD_PREVIEW_OWNER);return {digest:source.sha256,files:source.files.map(file=>({name:file.name,sha256:digest(file.text)}))};},
  async invoke(method,payload={}){
   if(isFeatureAction(method))return invokeFeatureAction(method,payload,context);
   if(method.startsWith('features.'))throw Error('Unexpected preview fixture feature action: '+method);
   return shell.invoke(null,method,payload);
  },
  async close(){await Promise.all([...sandbox.saves.values()]);await packages.queue;await packages.persistence;await packages.previewSaves;await shell.close();}
 };
 return qa;
}
