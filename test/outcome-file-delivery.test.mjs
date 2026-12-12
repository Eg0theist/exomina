import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {AsyncLocalStorage} from 'node:async_hooks';
import {syncBuiltinESMExports} from 'node:module';
import {createHash} from 'node:crypto';
import {Store} from '../desktop/store.mjs';
import {Workbench} from '../desktop/workbench.mjs';
import {OutcomeJournal} from '../desktop/outcome-journal.mjs';
import {OutcomeMarks} from '../desktop/outcome-marks.mjs';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {createWorkspaceInputTarget} from '../desktop/workspace-file-input.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
async function fixture(t){
 const root=await fs.mkdtemp(path.join(tmpdir(),'exomina-outcome-delivery-')),dataDir=path.join(root,'data'),workspace=path.join(root,'project'),other=path.join(root,'other'),context=new AsyncLocalStorage();
 let store,workbench,journal;
 t.after(async()=>{await store?.queue;workbench?.stop();journal?.close();await fs.rm(root,{recursive:true,force:true});});
 for(const dir of [dataDir,workspace,other])await fs.mkdir(dir);
 await fs.writeFile(path.join(workspace,'result.bin'),'PROJECT_ARTIFACT');await fs.writeFile(path.join(other,'result.bin'),'DIFFERENT_PROJECT');
 store=new Store(dataDir,{workspace:other,journal:true,journalAgeMs:Infinity,journalBytes:Infinity});await store.init();
 workbench=new Workbench({store,execute:async()=>{throw Error('No task execution in this fixture');}});
 const project=await workbench.saveProject({name:'Synthetic receipt project',instructions:'Synthetic artifact receipt checks.'});project.folder=workspace;
 const chat=store.create('codex');chat.projectId=project.id;await store.save();await store.queue;
 journal=await new OutcomeJournal({dir:path.join(dataDir,'outcome-archive')}).init();
 const tools=new WorkspaceTools({dataDir,getSettings:()=>({...store.state.settings,workspace:context.getStore()?.workspace||store.state.settings.workspace}),approve:async()=>{throw Error('No new approval or terminal execution');}});
 const chatWorkspace=chat=>workbench.project(chat.projectId)?.folder||store.state.settings.workspace;
 // Same production composition as main.fileInputTarget: one initiating scope,
 // fresh workspace authorization on each read, independent of global/UI focus.
 const targetFor=id=>{const current=store.conversation(id),workspace=chatWorkspace(current);return createWorkspaceInputTarget({workspaceTools:tools,workspace,getWorkspace:()=>chatWorkspace(current),run:operation=>context.run({workspace},operation)});};
 const service=new OutcomeMarks({store,archive:journal,fileTargetFor:targetFor,evaluate:()=>({decision:'allow'})});
 const call=args=>service.call({action:'check',kind:'file',path:'result.bin',...args},chat.id);
 return {root,dataDir,workspace,other,context,store,workbench,project,chat,journal,service,targetFor,call};
}

test('a project-scoped artifact receipt survives real Store and archive reopen',async t=>{
 const f=await fixture(t),result=await f.context.run({workspace:f.other},()=>f.call({sha256:hash('PROJECT_ARTIFACT'),minBytes:16}));
 assert.equal(result.mark.status,'verified');assert.equal(result.mark.observed.bytes,16);assert.equal(result.mark.observed.sha256,hash('PROJECT_ARTIFACT'));assert.equal(result.archive.sequence,1);
 const reopened=new Store(f.dataDir,{workspace:f.other,journal:true});await reopened.init();
 assert.deepEqual(reopened.conversation(f.chat.id).outcomeMarks,[result.mark]);
 f.journal.close();const archive=await new OutcomeJournal({dir:path.join(f.dataDir,'outcome-archive')}).init();
 try{assert.deepEqual(archive.get(f.chat.id,null,result.mark.id),result.mark);assert.equal(archive.verify(f.chat.id,null).status,'consistent');}finally{archive.close();}
});

test('a project selection changed during read persists only an unavailable receipt',async t=>{
 const f=await fixture(t),original=fs.open;let reached=false;
 t.mock.method(fs,'open',async(location,...rest)=>{
  const handle=await original(location,...rest);
  if(String(location)===path.join(f.workspace,'result.bin')){const read=handle.read.bind(handle);handle.read=async(...args)=>{const value=await read(...args);reached=true;f.project.folder=f.other;return value;};}return handle;
 });syncBuiltinESMExports();
 let result;try{result=await f.call({sha256:hash('PROJECT_ARTIFACT')});}finally{t.mock.restoreAll();syncBuiltinESMExports();}
 assert.equal(reached,true);assert.equal(result.mark.status,'unavailable');assert.equal(result.mark.observed,undefined);
 const reopened=new Store(f.dataDir,{workspace:f.other,journal:true});await reopened.init();
 assert.equal(reopened.conversation(f.chat.id).outcomeMarks[0].status,'unavailable');assert.equal(reopened.conversation(f.chat.id).outcomeMarks[0].observed,undefined);
 assert.equal(f.journal.get(f.chat.id,null,result.mark.id).observed,undefined);
});

test('concurrent chats keep their own project resolver when global focus differs',async t=>{
 const f=await fixture(t),second=f.store.create('codex');await f.store.save();
 const results=await Promise.all([
  f.context.run({workspace:f.other},()=>f.call({sha256:hash('PROJECT_ARTIFACT')})),
  f.context.run({workspace:f.workspace},()=>f.service.call({action:'check',kind:'file',path:'result.bin',sha256:hash('DIFFERENT_PROJECT')},second.id))
 ]);
 assert.ok(results.every(result=>result.mark.status==='verified'));
 assert.equal(f.chat.outcomeMarks[0].observed.sha256,hash('PROJECT_ARTIFACT'));assert.equal(second.outcomeMarks[0].observed.sha256,hash('DIFFERENT_PROJECT'));
 assert.equal(f.journal.view(f.chat.id,null).total,1);assert.equal(f.journal.view(second.id,null).total,1);
});

test('a detected replacement records no verified hash in a fresh archive view',async t=>{
 const f=await fixture(t),original=fs.open;let reached=false;
 t.mock.method(fs,'open',async(location,...rest)=>{if(String(location)===path.join(f.workspace,'result.bin')&&!reached){reached=true;await fs.rename(location,String(location)+'.original');await fs.writeFile(location,'REPLACED');}return original(location,...rest);});syncBuiltinESMExports();
 let result;try{result=await f.call({sha256:hash('REPLACED')});}finally{t.mock.restoreAll();syncBuiltinESMExports();}
 assert.equal(reached,true);assert.equal(result.mark.status,'unavailable');assert.equal(result.mark.observed,undefined);
 const page=await f.service.call({action:'view',export:true},f.chat.id);assert.equal(page.marks[0].status,'unavailable');assert.equal(page.marks[0].observed,undefined);assert.equal(page.archive.integrity.status,'consistent');
});
