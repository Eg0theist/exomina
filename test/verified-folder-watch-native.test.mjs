import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rename,rm,symlink,readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {AgentTriggers} from '../desktop/agent-triggers.mjs';
import {VerifiedFolderWatch} from '../desktop/verified-folder-watch.mjs';
import {Store} from '../desktop/store.mjs';
import {deferred,settle,folderFixture} from './support/folder-watch-fixture.mjs';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const until=async probe=>{for(let i=0;i<150;i++){if(await probe())return;await delay(10);}assert.fail('Synthetic native condition did not complete within1500ms');};

for(const kind of ['control','child-edit','delete-pending','rename-pending','replace-pending','recreate-silent','root-to-file','alias-retarget'])test('native directory lifecycle: '+kind,{timeout:10000},async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-folder-native-')),rootA=path.join(dir,'a'),rootB=path.join(dir,'b'),moved=path.join(dir,'old'),alias=path.join(dir,'selected');await mkdir(rootA);await mkdir(rootB);
 const folder=kind==='alias-retarget'?alias:rootA;if(kind==='alias-retarget')await symlink(rootA,alias,process.platform==='win32'?'junction':'dir');
 const store={state:{settings:{agent:{enabled:true,dailyBudget:10}},schedules:[{id:'task'}],agentTriggers:[],agentInbox:[]},save:async()=>{}};
 const jobs=new Map(),runs=[],wrappers=[];let job=0,asks=0;
 const agent=new AgentTriggers({store,runTask:async(id,prompt)=>{runs.push({id,prompt});return {status:'complete'};},decisions:()=>({ask:async()=>{asks++;return {abstained:true};}}),
  watch:(p,o,cb)=>{const w=new VerifiedFolderWatch(p,o,cb,{limits:{healthMs:80,eventMs:30,probeMs:2000}});wrappers.push(w);return w;},
  setTimer:fn=>{const key=++job;jobs.set(key,fn);return key;},clearTimer:key=>jobs.delete(key)});
 t.after(async()=>{agent.stop();await rm(dir,{recursive:true,force:true});});
 const trigger=await agent.saveTrigger({name:'Synthetic native root',folder,taskId:'task',filter:'*.txt'});await wrappers[0].ready;assert.equal(wrappers[0].active,true);
 const relative=kind==='child-edit'?path.join('child','report.txt'):'pending.txt';if(kind==='child-edit')await mkdir(path.join(folder,'child'));await writeFile(path.join(folder,relative),'synthetic original');
 await until(()=>agent.watchers.get(trigger.id)?.files.has(relative));
 if(kind==='delete-pending'||kind==='recreate-silent')await rm(folder,{recursive:true});
 if(['rename-pending','replace-pending','root-to-file'].includes(kind))await rename(folder,moved);
 if(['replace-pending','recreate-silent'].includes(kind))await mkdir(folder);
 if(kind==='root-to-file')await writeFile(folder,'synthetic replacement');
 if(kind==='recreate-silent')await writeFile(path.join(folder,'replacement.txt'),'new root');
 if(kind==='alias-retarget'){await rm(alias);await symlink(rootB,alias,process.platform==='win32'?'junction':'dir');}
 if(!['control','child-edit'].includes(kind))await until(()=>!trigger.enabled);
 for(const [key,fn] of [...jobs]){jobs.delete(key);await fn();}await until(()=>kind==='control'||kind==='child-edit'?runs.length===1:agent.inbox().length===1);
 if(['control','child-edit'].includes(kind)){assert.equal(runs.length,1);assert.equal(asks,1);assert.equal(agent.runsToday(),1);assert.deepEqual(agent.inbox()[0].files,[relative]);assert.equal(trigger.enabled,true);}
 else{assert.equal(runs.length,0);assert.equal(asks,0);assert.equal(agent.runsToday(),0);assert.equal(agent.view().watching.length,0);assert.equal(agent.inbox()[0].observation.rootUnverified,true);assert.deepEqual(agent.inbox()[0].files,['pending.txt']);assert.equal(jobs.size,0);}
 t.diagnostic(JSON.stringify({platform:process.platform,case:kind,enabled:trigger.enabled,runs:runs.length,asks,budget:agent.runsToday(),notices:agent.inbox().filter(x=>x.observation).length}));
});

test('root failure and a cancelled spent claim survive real Store reopen',{timeout:10000},async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-folder-store-'));const store=new Store(dir,{journal:false});await store.init();store.state.settings.agent={enabled:true,dailyBudget:10};store.state.schedules=[{id:'task'}];
 const folder=path.join(dir,'watched');await mkdir(folder);const gate=deferred(),entered=deferred();let hold=false,runs=0;const save=store.save.bind(store);
 store.save=async()=>{if(hold){hold=false;entered.resolve();await gate.promise;}return save();};
 const agent=new AgentTriggers({store,runTask:async()=>{runs++;return {status:'complete'};}});t.after(async()=>{gate.resolve();agent.stop();await store.queue.catch(()=>{});await rm(dir,{recursive:true,force:true});});
 const trigger=await agent.saveTrigger({name:'Synthetic persistent root',folder,taskId:'task',filter:'*.txt'});await agent.watchers.get(trigger.id).watcher.ready;
 hold=true;const pending=agent.handle(trigger,['claimed.txt']);await entered.promise;await rename(folder,path.join(dir,'old'));await mkdir(folder);gate.resolve();await pending;await store.queue;assert.equal(runs,0);
 const reopened=new Store(dir,{journal:false});await reopened.init();assert.equal(reopened.state.agentTriggers[0].enabled,false);assert.equal(reopened.state.agentInbox.find(x=>x.runStarted).status,'cancelled');assert.equal(reopened.state.agentUsage.started,1);assert.equal(reopened.state.agentInbox.filter(x=>x.observation?.rootUnverified).length,1);
 const restarts=[];const fresh=new AgentTriggers({store:reopened,runTask:async()=>assert.fail('no restart run'),watch:()=>{restarts.push(1);return {on(){},close(){}};}});t.after(()=>fresh.stop());fresh.start();assert.equal(restarts.length,0);
});

test('reenable during a delayed diagnostic save keeps the new version live',async t=>{
 const f=await folderFixture(t),gate=deferred(),entered=deferred();let hold=true;f.setSave(async()=>{if(hold){hold=false;entered.resolve();await gate.promise;}});
 f.changeRoot();const pending=f.agent.handle(f.trigger,['old.txt']);await entered.promise;
 const enabled=await f.agent.saveTrigger({...f.trigger,enabled:true});await f.wrappers.at(-1).ready;gate.resolve();await pending;await settle();assert.equal(enabled.enabled,true);assert.deepEqual(f.agent.view().watching,[enabled.id]);assert.equal(f.agent.inbox().length,1);assert.equal(f.runs.length,0);
});
