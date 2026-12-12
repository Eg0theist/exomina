import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {AsyncLocalStorage} from 'node:async_hooks';
import {Store} from '../desktop/store.mjs';
import {Workbench} from '../desktop/workbench.mjs';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {FeaturePackages} from '../desktop/feature-packages.mjs';
import {createWorkspaceInputTarget} from '../desktop/workspace-file-input.mjs';

const gate=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};
async function fixture(t){
 const root=await fs.mkdtemp(path.join(tmpdir(),'exomina-directory-delivery-')),dataDir=path.join(root,'data'),scope=new AsyncLocalStorage();
 await fs.mkdir(dataDir);let store,workbench,packages;
 t.after(async()=>{await packages?.previewSaves;await packages?.persistence;workbench?.stop();await store?.queue;await fs.rm(root,{recursive:true,force:true});});
 store=new Store(dataDir,{workspace:root,journal:true});await store.init();
 workbench=new Workbench({store,execute:async()=>{throw Error('No background execution in directory fixture');}});
 const projects=[],chats=[];
 for(let i=0;i<2;i++){
  const project=await workbench.saveProject({name:'Directory fixture '+i,instructions:'Synthetic project context'});project.folder=path.join(root,'project-'+i);
  await fs.mkdir(path.join(project.folder,'feature'),{recursive:true});
  await fs.writeFile(path.join(project.folder,'feature','exomina-feature.json'),JSON.stringify({id:'source-check',name:'Source check',description:'Synthetic preview source',version:'1.0.0',apiVersion:1,panel:'panel.html'}));
  await fs.writeFile(path.join(project.folder,'feature','panel.html'),'<p>PROJECT_'+i+'</p>');
  const chat=store.create('codex');chat.projectId=project.id;projects.push(project);chats.push(chat);
 }
 await store.save();await store.queue;
 const workspace=chat=>workbench.project(chat.projectId)?.folder||store.state.settings.workspace;
 const tools=new WorkspaceTools({dataDir,getSettings:()=>({...store.state.settings,workspace:scope.getStore()?.workspace||store.state.settings.workspace}),approve:async()=>true});
 const target=chat=>{const captured=workspace(chat);return createWorkspaceInputTarget({workspaceTools:tools,workspace:captured,getWorkspace:()=>workspace(chat),run:operation=>scope.run({workspace:captured},operation)});};
 packages=await new FeaturePackages({root:path.join(dataDir,'features'),exclude:file=>tools.excludePrivate(file),approve:async()=>true,getServers:()=>[],saveServers:async()=>{},external:{}}).init();
 return {root,dataDir,store,workbench,projects,chats,packages,target};
}
const changed=/changed|outside|verified|regular|identity/i;

test('concurrent preview approvals preserve each project and owner when UI workspace changes',async t=>{
 const f=await fixture(t),opened=[gate(),gate()],grant=[gate(),gate()];
 f.packages.approve=async request=>{const i=f.chats.findIndex(chat=>chat.id===request.conversationId);opened[i].resolve();return grant[i].promise;};
 const pending=f.chats.map(chat=>f.packages.call({action:'preview',path:'feature'},chat.id,{resolveTarget:f.target(chat)}));
 await Promise.all(opened.map(item=>item.promise));f.store.state.settings.workspace=f.projects[1].folder;
 grant[1].resolve(true);grant[0].resolve(true);
 const responses=await Promise.all(pending);
 for(let i=0;i<2;i++){
  const preview=JSON.parse(responses[i].content[0].text),source=await f.packages.source({previewId:preview.previewId},f.chats[i].id);
  assert.equal(source.files.find(file=>file.name==='panel.html').text,'<p>PROJECT_'+i+'</p>');
  await assert.rejects(f.packages.source({previewId:preview.previewId},f.chats[1-i].id),/belongs/);
 }
});

test('a saved project folder changed during preview approval admits no preview',async t=>{
 const f=await fixture(t),chat=f.chats[0];f.packages.approve=async()=>{f.projects[0].folder=f.projects[1].folder;return true;};
 await assert.rejects(f.packages.call({action:'preview',path:'feature'},chat.id,{resolveTarget:f.target(chat)}),changed);
 assert.equal(f.packages.previews.size,0);
});

test('reassigning a chat during preview approval cannot deliver another project source',async t=>{
 const f=await fixture(t),chat=f.chats[0];f.packages.approve=async()=>{chat.projectId=f.projects[1].id;return true;};
 await assert.rejects(f.packages.call({action:'preview',path:'feature'},chat.id,{resolveTarget:f.target(chat)}),changed);
 assert.equal(f.packages.previews.size,0);
});

test('replacing the configured project directory at the same pathname is rejected',async t=>{
 const f=await fixture(t),chat=f.chats[0],folder=f.projects[0].folder;
 f.packages.approve=async()=>{await fs.rename(folder,folder+'-old');await fs.cp(f.projects[1].folder,folder,{recursive:true});return true;};
 await assert.rejects(f.packages.call({action:'preview',path:'feature'},chat.id,{resolveTarget:f.target(chat)}),changed);
 assert.equal(f.packages.previews.size,0);
});
