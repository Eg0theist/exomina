import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {AsyncLocalStorage} from 'node:async_hooks';
import {syncBuiltinESMExports} from 'node:module';
import {Store} from '../desktop/store.mjs';
import {Workbench} from '../desktop/workbench.mjs';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {AssetStore} from '../desktop/assets.mjs';
import {ModelAssist} from '../desktop/model-assist.mjs';
import {createWorkspaceInputTarget} from '../desktop/workspace-file-input.mjs';
import {readProjectContext} from '../desktop/project-context.mjs';
import {readHelperImages} from '../desktop/helper-images.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lscAAAAASUVORK5CYII=','base64');
const linkType=process.platform==='win32'?'junction':'dir';
async function fixture(t){
 const root=await fs.mkdtemp(path.join(tmpdir(),'exomina-shared-delivery-')),dataDir=path.join(root,'data'),workspace=path.join(root,'project'),other=path.join(root,'other'),toolContext=new AsyncLocalStorage();
 let store,workbench,tools,assets;
 t.after(async()=>{await store?.queue;workbench?.stop();tools?.close();assets?.close();await fs.rm(root,{recursive:true,force:true});});
 for(const dir of [dataDir,workspace,other])await fs.mkdir(dir);
 await fs.writeFile(path.join(workspace,'shared.txt'),'INTENDED_PROJECT_TEXT');await fs.writeFile(path.join(workspace,'icon.png'),png);await fs.writeFile(path.join(other,'shared.txt'),'OTHER_PROJECT_TEXT');await fs.writeFile(path.join(other,'icon.png'),png);
 await fs.symlink(workspace,path.join(workspace,'choice'),linkType);
 store=new Store(dataDir,{workspace,journal:true,journalAgeMs:Infinity,journalBytes:Infinity});await store.init();
 workbench=new Workbench({store,execute:async()=>{throw Error('No background work in this fixture');}});
 const project=await workbench.saveProject({name:'Shared input integration',instructions:'Synthetic input instructions'});project.folder=workspace;project.files=['shared.txt'];
 const chat=store.create('codex');chat.projectId=project.id;await store.save();await store.queue;
 tools=new WorkspaceTools({dataDir,getSettings:()=>({...store.state.settings,workspace:toolContext.getStore()?.workspace||store.state.settings.workspace}),approve:async()=>{throw Error('No extra workspace-tool execution should occur');}});
 assets=new AssetStore(dataDir);await assets.init();const asset=await assets.put(png);
 const scope=()=>{const workspace=workbench.project(chat.projectId)?.folder||store.state.settings.workspace;return createWorkspaceInputTarget({workspaceTools:tools,workspace,getWorkspace:()=>workbench.project(chat.projectId)?.folder||store.state.settings.workspace,run:operation=>toolContext.run({workspace},operation)});};
 const run={message:{id:'synthetic-reply',provider:'codex'}},sent=[],sequence=[];let approved=true;
 const assist=new ModelAssist({getConnections:()=>[{id:'codex',connected:true}],getUsage:()=>({codex:{provider:'codex',fetchStatus:'ready',updatedAt:new Date().toISOString(),windows:[{id:'primary',usedPercent:10}]}}),refreshUsage:async()=>{},getPreferences:()=>({}),getModels:()=>({codex:[{id:'gpt-6-sol',supportsImages:true}]}),getRun:()=>run,getChat:()=>chat,approve:async()=>{sequence.push('approved');return approved;},readImages:async refs=>{sequence.push('read');return readHelperImages(refs,{assets,canReadAsset:id=>id===asset.id,resolveTarget:scope()});},save:()=>store.save(),execute:async request=>{sequence.push('execute');sent.push(request);return {text:'Synthetic local helper result'};}});
 return {root,dataDir,workspace,other,store,workbench,project,chat,tools,assets,asset,scope,assist,sent,sequence,run,decline(){approved=false;}};
}
const request={provider:'codex',model:'gpt-6-sol',task:'Inspect synthetic shared input',image_paths:['choice/icon.png']};

test('saved project files reopen and supply ordered text through the production context reader',async t=>{
 const f=await fixture(t),reopened=new Store(f.dataDir,{workspace:f.workspace,journal:true});await reopened.init();
 const project=reopened.state.projects.find(item=>item.id===f.project.id);assert.deepEqual(project.files,['shared.txt']);assert.equal(project.folder,f.workspace);
 const context=await readProjectContext(project,{resolveTarget:f.scope()});assert.match(context,/INTENDED_PROJECT_TEXT/);assert.doesNotMatch(context,/OTHER_PROJECT_TEXT/);assert.match(context,/Synthetic input instructions/);
});

test('approved helper receives exact workspace pixels and chat assets through the real read chain',async t=>{
 const f=await fixture(t),response=await f.assist.call('model_consult',{...request,image_ids:[f.asset.id]},f.chat.id);
 assert.deepEqual(f.sequence,['approved','read','execute']);assert.equal(f.sent.length,1);assert.equal(f.sent[0].images.length,2);
 assert.ok(f.sent[0].images.every(image=>image.dataBase64===png.toString('base64')&&image.bytes===png.length));
 assert.equal(JSON.parse(response.content[0].text).imageCount,2);assert.equal(f.run.message.helpers[0].status,'complete');assert.equal(f.assist.routes.size,0);
 assert.doesNotMatch(JSON.stringify(f.run.message.helpers),new RegExp(png.toString('base64')));
});

test('helper denial performs no input reads and starts no helper',async t=>{
 const f=await fixture(t);f.decline();await assert.rejects(f.assist.call('model_consult',request,f.chat.id),/declined/);
 assert.deepEqual(f.sequence,['approved']);assert.equal(f.sent.length,0);assert.equal(f.run.message.helpers,undefined);
});

test('a changed helper image target rejects before helper admission or execution',async t=>{
 const f=await fixture(t),original=fs.open;let changed=false;
 t.mock.method(fs,'open',async(file,...rest)=>{
  if(path.basename(String(file))==='icon.png'&&!changed){changed=true;await fs.rm(path.join(f.workspace,'choice'));await fs.symlink(f.other,path.join(f.workspace,'choice'),linkType);}return original(file,...rest);
 });syncBuiltinESMExports();
 try{await assert.rejects(f.assist.call('model_consult',request,f.chat.id),/changed|outside/);}finally{t.mock.restoreAll();syncBuiltinESMExports();}
 assert.equal(changed,true);assert.deepEqual(f.sequence,['approved','read']);assert.equal(f.sent.length,0);assert.equal(f.run.message.helpers,undefined);assert.equal(f.assist.entries.size,0);assert.equal(f.assist.routes.size,0);
});
