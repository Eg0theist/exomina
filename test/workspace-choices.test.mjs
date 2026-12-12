import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {AsyncLocalStorage} from 'node:async_hooks';
import {Store} from '../desktop/store.mjs';
import {Workbench} from '../desktop/workbench.mjs';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {WorkspaceChoices} from '../desktop/workspace-choices.mjs';
import {isNativeProvider} from '../desktop/provider-catalog.mjs';
import {samePath} from '../desktop/app-paths.mjs';

const latch=()=>{let resolve;const promise=new Promise(yes=>resolve=yes);return {promise,resolve};};
async function fixture(t,{journal=true}={}) {
  const root=await mkdtemp(path.join(tmpdir(),'exomina-workspace-choice-'));
  const data=path.join(root,'data'),first=path.join(root,'first'),second=path.join(root,'second'),third=path.join(root,'third');
  let store,workbench,tools;const waits=[];
  t.after(async()=>{for(const wait of waits)wait.resolve();await store?.queue;workbench?.stop();tools?.close();await rm(root,{recursive:true,force:true,maxRetries:0});});
  for(const folder of [data,first,second,third])await mkdir(folder);
  for(const folder of [first,second,third])for(const name of ['one.txt','two.txt'])await writeFile(path.join(folder,name),'Synthetic '+name);
  store=new Store(data,{workspace:first,journal,journalAgeMs:Infinity,journalBytes:Infinity});await store.init();
  const events=[];workbench=new Workbench({store,emit:event=>events.push(event),execute:async()=>{throw Error('No providers in this fixture');}});
  const project=await workbench.saveProject({name:'Synthetic project',instructions:'Synthetic instructions'});project.folder=first;project.files=['one.txt'];
  const chat=store.create('codex');chat.projectId=project.id;chat.sessions={'codex:auto':'native','api:model':'api'};chat.codexToolFingerprint='keep-until-change';
  await store.save();await store.queue;
  const active=new Map(),terminals={busy:false,hasRunning:()=>false},providers={workspace:first},toolContext=new AsyncLocalStorage();
  tools=new WorkspaceTools({dataDir:data,getSettings:()=>({...store.state.settings,workspace:toolContext.getStore()?.workspace||store.state.settings.workspace}),approve:async()=>{throw Error('Folder validation must not request tool execution');}});
  const opens=[],confirms=[],calls=[];let stopped=0,saves=0;const save=store.save.bind(store);store.save=(...args)=>{saves++;return save(...args);};
  const dialog={showOpenDialog:async(_window,options)=>{calls.push(['open',options]);return await opens.shift();},showMessageBox:async(_window,options)=>{calls.push(['trust',options]);return await confirms.shift();}};
  const choices=new WorkspaceChoices({store,workbench,providers,dialog,getWindow:()=>null,active,getTerminals:()=>terminals,workspaceTools:tools,toolContext,stopVoice:()=>stopped++,isNativeProvider,samePath,emit:event=>events.push(event)});
  function pause(queue) {const wait=latch();waits.push(wait);queue.push(wait.promise);return wait;}
  async function reopen(){await store.queue;const reopened=new Store(data,{workspace:first,journal});await reopened.init();return reopened.state;}
  return {root,data,first,second,third,store,workbench,project,chat,active,terminals,providers,tools,choices,toolContext,opens,confirms,calls,events,pause,saves:()=>saves,stopped:()=>stopped,reopen};
}
const chosen=folder=>({canceled:false,filePaths:[folder]});
const cancel={canceled:true,filePaths:[]};
const trust={response:1};
const nextTurn=()=>new Promise(resolve=>setImmediate(resolve));
const bounded=async promise=>{let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Synthetic latch did not reach its expected boundary')),5000);})]);}finally{clearTimeout(timer);}};
const stale=/changed|no longer|not found/i;

for(const journal of [false,true])test('ordinary workspace change clears only native sessions and reopens exactly (journal '+journal+')',async t=>{
 const f=await fixture(t,{journal});f.opens.push(chosen(f.second));f.confirms.push(trust);
 assert.equal(await f.choices.chooseWorkspace(),f.second);assert.equal(f.providers.workspace,f.second);
 assert.deepEqual(f.chat.sessions,{'api:model':'api'});assert.equal(f.chat.codexToolFingerprint,undefined);
 const disk=await f.reopen();assert.equal(disk.settings.workspace,f.second);assert.deepEqual(disk.conversations[0].sessions,f.chat.sessions);assert.equal(f.stopped(),1);
});
for(const action of ['chooseWorkspace','chooseProjectFolder','chooseProjectFiles'])for(const at of action==='chooseProjectFiles'?['open']:['open','trust'])test(action+' cancellation at '+at+' performs no save or session clearing',async t=>{
 const f=await fixture(t),before=structuredClone(f.store.state);f.opens.push(at==='open'?cancel:chosen(f.second));if(at==='trust')f.confirms.push({response:0});
 await f.choices[action](f.project.id);assert.deepEqual(f.store.state,before);assert.equal(f.saves(),0);
});
for(const action of ['chooseWorkspace','chooseProjectFolder'])for(const at of ['open','trust'])test(action+' refuses a reply that starts during '+at,async t=>{
 const f=await fixture(t),before=structuredClone(f.store.state);let wait;
 if(at==='open'){wait=f.pause(f.opens);f.confirms.push(trust);}else{f.opens.push(chosen(f.second));wait=f.pause(f.confirms);}
 const pending=f.choices[action](f.project.id);const rejected=assert.rejects(pending,/active|finish|stop/i);await nextTurn();f.active.set(f.chat.id,{});wait.resolve(at==='open'?chosen(f.second):trust);await rejected;
 assert.deepEqual(f.store.state,before);assert.equal(f.providers.workspace,f.first);assert.equal(f.saves(),0);
});
for(const at of ['open','trust'])test('workspace refuses terminal work that starts during '+at,async t=>{
 const f=await fixture(t),before=structuredClone(f.store.state);let wait;
 if(at==='open'){wait=f.pause(f.opens);f.confirms.push(trust);}else{f.opens.push(chosen(f.second));wait=f.pause(f.confirms);}
 const pending=f.choices.chooseWorkspace();const rejected=assert.rejects(pending,/terminal|stop/i);await nextTurn();f.terminals.busy=true;wait.resolve(at==='open'?chosen(f.second):trust);await rejected;
 assert.deepEqual(f.store.state,before);assert.equal(f.saves(),0);
});
test('already active global work never opens a dialog or stops voice',async t=>{
 const f=await fixture(t);for(const kind of ['reply','terminal']){f.active.clear();f.terminals.busy=kind==='terminal';if(kind==='reply')f.active.set(f.chat.id,{});await assert.rejects(f.choices.chooseWorkspace(),/Stop/);}
 assert.deepEqual(f.calls,[]);assert.equal(f.stopped(),0);assert.equal(f.saves(),0);
});
test('work that has finished before commit does not block a safe workspace change',async t=>{
 const f=await fixture(t),wait=f.pause(f.opens);f.confirms.push(trust);const pending=f.choices.chooseWorkspace();f.active.set(f.chat.id,{});f.active.clear();wait.resolve(chosen(f.second));assert.equal(await pending,f.second);
});
test('ordinary project folder change clears its files and sessions only, then reopens',async t=>{
 const f=await fixture(t),other=f.store.create('codex');other.sessions={codex:'other'};f.opens.push(chosen(f.second));f.confirms.push(trust);
 assert.equal((await f.choices.chooseProjectFolder(f.project.id)).folder,f.second);assert.deepEqual(f.chat.sessions,{});assert.deepEqual(other.sessions,{codex:'other'});assert.deepEqual(f.project.files,[]);
 const disk=await f.reopen();assert.equal(disk.projects[0].folder,f.second);assert.deepEqual(disk.projects[0].files,[]);
});
for(const action of ['chooseProjectFolder','chooseProjectFiles'])for(const mutation of ['remove','replace'])test(action+' rejects a '+mutation+'d project while the chooser is open',async t=>{
 const f=await fixture(t),wait=f.pause(f.opens);if(action==='chooseProjectFolder')f.confirms.push(trust);
 const pending=f.choices[action](f.project.id);const rejected=assert.rejects(pending,stale);await nextTurn();
 if(mutation==='remove')await f.workbench.remove('projects',f.project.id);else await f.workbench.saveProject({id:f.project.id,name:'New metadata',instructions:'New instructions'});
 const before=structuredClone(f.store.state),saves=f.saves();wait.resolve(chosen(action==='chooseProjectFolder'?f.second:path.join(f.first,'two.txt')));await rejected;
 assert.deepEqual(f.store.state,before);assert.equal(f.saves(),saves);assert.equal(f.project.folder,f.first);
});
for(const action of ['chooseWorkspace','chooseProjectFolder'])for(const equal of [false,true])test(action+' first accepted overlapping choice wins including equal-folder '+equal,async t=>{
 const f=await fixture(t),wait=f.pause(f.opens);f.confirms.push(trust,trust);
 const pending=f.choices[action](f.project.id),rejected=assert.rejects(pending,stale);await nextTurn();
 const winner=equal?f.first:f.third;f.opens.push(chosen(winner));await f.choices[action](f.project.id);const before=structuredClone(f.store.state),saves=f.saves();
 wait.resolve(chosen(f.second));await rejected;assert.deepEqual(f.store.state,before);assert.equal(f.saves(),saves);
});
for(const action of ['chooseWorkspace','chooseProjectFolder'])test(action+' rejects an older choice after A to B to A commits',async t=>{
 const f=await fixture(t),wait=f.pause(f.opens);f.confirms.push(trust,trust,trust);const pending=f.choices[action](f.project.id),rejected=assert.rejects(pending,stale);await nextTurn();
 for(const folder of [f.second,f.first]){f.opens.push(chosen(folder));await f.choices[action](f.project.id);}
 const before=structuredClone(f.store.state),saves=f.saves();wait.resolve(chosen(f.third));await rejected;assert.deepEqual(f.store.state,before);assert.equal(f.saves(),saves);
});
test('a cancelled competing chooser does not invalidate the pending choice',async t=>{
 const f=await fixture(t),wait=f.pause(f.opens);f.confirms.push(trust);const pending=f.choices.chooseProjectFolder(f.project.id);f.opens.push(cancel);await f.choices.chooseProjectFolder(f.project.id);wait.resolve(chosen(f.second));assert.equal((await pending).folder,f.second);
});
test('ordinary shared-file selection deduplicates, bounds membership and survives reopen',async t=>{
 const f=await fixture(t);f.opens.push({canceled:false,filePaths:[path.join(f.first,'one.txt'),path.join(f.first,'two.txt'),path.join(f.first,'two.txt')]});
 assert.deepEqual((await f.choices.chooseProjectFiles(f.project.id)).files,['one.txt','two.txt']);assert.deepEqual((await f.reopen()).projects[0].files,['one.txt','two.txt']);
 f.project.files=Array.from({length:30},(_,i)=>'prior-'+i);f.opens.push(chosen(path.join(f.first,'two.txt')));await f.choices.chooseProjectFiles(f.project.id);assert.equal(f.project.files.length,30);
});
for(const mutation of ['folder','removeFile','replace'])test('shared files reject '+mutation+' change during real validation without stale writes',async t=>{
 const f=await fixture(t),target=f.tools.target.bind(f.tools),entered=latch(),release=latch();let calls=0;
 f.tools.target=async(...args)=>{const file=await target(...args);if(++calls===1){entered.resolve();await release.promise;}return file;};
 f.opens.push({canceled:false,filePaths:[path.join(f.first,'one.txt'),path.join(f.first,'two.txt')]});
 const pending=f.choices.chooseProjectFiles(f.project.id),rejected=assert.rejects(pending,stale);
 try{await bounded(entered.promise);
 if(mutation==='folder'){f.opens.push(chosen(f.second));f.confirms.push(trust);await f.choices.chooseProjectFolder(f.project.id);}
 else if(mutation==='removeFile')await f.choices.removeProjectFile(f.project.id,'one.txt');
 else await f.workbench.saveProject({id:f.project.id,name:'Replacement',instructions:'New'});
 const before=structuredClone(f.store.state),saves=f.saves();release.resolve();await rejected;assert.deepEqual(f.store.state,before);assert.equal(f.saves(),saves);
 }finally{release.resolve();await pending.catch(()=>{});}
});
test('shared-file validation excludes outside and private files and saves no partial list',async t=>{
 const f=await fixture(t);const secret=path.join(f.data,'private.txt');await writeFile(secret,'Synthetic private');
 for(const outside of [path.join(f.second,'two.txt'),secret]){f.opens.push({canceled:false,filePaths:[path.join(f.first,'two.txt'),outside]});await assert.rejects(f.choices.chooseProjectFiles(f.project.id),/outside|workspace|account/i);assert.deepEqual(f.project.files,['one.txt']);assert.equal(f.saves(),0);}
 f.opens.push(chosen(f.data));await assert.rejects(f.choices.chooseProjectFolder(f.project.id),/outside|account/i);assert.equal(f.project.folder,f.first);assert.equal(f.saves(),0);
});
test('validation failure does not invalidate another pending valid folder choice',async t=>{
 const f=await fixture(t),wait=f.pause(f.opens);f.confirms.push(trust);const pending=f.choices.chooseProjectFolder(f.project.id);f.opens.push(chosen(f.data));await assert.rejects(f.choices.chooseProjectFolder(f.project.id),/outside|account/i);wait.resolve(chosen(f.second));assert.equal((await pending).folder,f.second);
});

for(const stage of ['resolveFolder','excludePrivate'])test('project activity starting during '+stage+' is checked before another dialog or mutation',async t=>{
 const f=await fixture(t),entered=latch(),release=latch(),before=structuredClone(f.store.state);
 const target=stage==='resolveFolder'?f.choices:f.tools,key=stage;const original=target[key].bind(target);
 target[key]=async(...args)=>{const result=await original(...args);entered.resolve();await release.promise;return result;};
 f.opens.push(chosen(f.second));f.confirms.push(trust);const pending=f.choices.chooseProjectFolder(f.project.id),rejected=assert.rejects(pending,/finish/i);
 try{await bounded(entered.promise);f.active.set(f.chat.id,{});release.resolve();await rejected;assert.deepEqual(f.store.state,before);assert.equal(f.saves(),0);assert.equal(f.calls.filter(call=>call[0]==='trust').length,0);}
 finally{release.resolve();await pending.catch(()=>{});}
});
for(const at of ['before','trust'])test('project terminal sessions block its folder change '+at,async t=>{
 const f=await fixture(t),before=structuredClone(f.store.state);f.terminals.hasRunning=id=>id===f.chat.id;
 if(at==='before'){await assert.rejects(f.choices.chooseProjectFolder(f.project.id),/terminal/i);assert.deepEqual(f.calls,[]);}
 else {f.terminals.hasRunning=()=>false;f.opens.push(chosen(f.second));const wait=f.pause(f.confirms);const pending=f.choices.chooseProjectFolder(f.project.id),rejected=assert.rejects(pending,/terminal/i);await nextTurn();f.terminals.hasRunning=id=>id===f.chat.id;wait.resolve(trust);await rejected;}
 assert.deepEqual(f.store.state,before);assert.equal(f.saves(),0);
});
test('unrelated project activity does not block a project folder change',async t=>{
 const f=await fixture(t),other=f.store.create('codex');f.active.set(other.id,{});f.terminals.hasRunning=id=>id===other.id;f.opens.push(chosen(f.second));f.confirms.push(trust);assert.equal((await f.choices.chooseProjectFolder(f.project.id)).folder,f.second);
});
test('project removal and same-ID recreation cannot acquire a pending choice',async t=>{
 const f=await fixture(t),wait=f.pause(f.opens);f.confirms.push(trust);const pending=f.choices.chooseProjectFolder(f.project.id),rejected=assert.rejects(pending,stale);
 await f.workbench.remove('projects',f.project.id);f.store.state.projects.push({...f.project});await f.store.save();const before=structuredClone(f.store.state),saves=f.saves();wait.resolve(chosen(f.second));await rejected;assert.deepEqual(f.store.state,before);assert.equal(f.saves(),saves);
});
test('shared-file removal followed by identical re-add still invalidates an older selection',async t=>{
 const f=await fixture(t),wait=f.pause(f.opens);const pending=f.choices.chooseProjectFiles(f.project.id),rejected=assert.rejects(pending,stale);
 await f.choices.removeProjectFile(f.project.id,'one.txt');f.opens.push(chosen(path.join(f.first,'one.txt')));await f.choices.chooseProjectFiles(f.project.id);
 assert.deepEqual(f.project.files,['one.txt']);const before=structuredClone(f.store.state),saves=f.saves();wait.resolve(chosen(path.join(f.first,'two.txt')));await rejected;assert.deepEqual(f.store.state,before);assert.equal(f.saves(),saves);
});
test('identical shared-file commits invalidate older selections but cancelled selections do not',async t=>{
 const f=await fixture(t),wait=f.pause(f.opens);const pending=f.choices.chooseProjectFiles(f.project.id),rejected=assert.rejects(pending,stale);
 f.opens.push(chosen(path.join(f.first,'one.txt')));await f.choices.chooseProjectFiles(f.project.id);wait.resolve(chosen(path.join(f.first,'two.txt')));await rejected;assert.deepEqual(f.project.files,['one.txt']);
 const wait2=f.pause(f.opens),accepted=f.choices.chooseProjectFiles(f.project.id);f.opens.push(cancel);await f.choices.chooseProjectFiles(f.project.id);wait2.resolve(chosen(path.join(f.first,'two.txt')));assert.deepEqual((await accepted).files,['one.txt','two.txt']);
});
for(const action of ['chooseWorkspace','chooseProjectFolder'])test(action+' failed persistence remains rejected and cannot grant an older pending choice',async t=>{
 const f=await fixture(t),wait=f.pause(f.opens);f.confirms.push(trust,trust);const pending=f.choices[action](f.project.id),rejected=assert.rejects(pending,stale);
 const save=f.store.save.bind(f.store);f.store.save=async()=>{throw Error('Synthetic disk failure');};f.opens.push(chosen(f.third));await assert.rejects(f.choices[action](f.project.id),/Synthetic disk failure/);f.store.save=save;
 const before=structuredClone(f.store.state),saves=f.saves();wait.resolve(chosen(f.second));await rejected;assert.deepEqual(f.store.state,before);assert.equal(f.saves(),saves);
});
for(const journal of [false,true])test('two accepted workspace changes during a delayed real durable write reopen to the newer state (journal '+journal+')',async t=>{
 const f=await fixture(t,{journal}),writeState=f.store.writeState.bind(f.store),entered=latch(),release=latch();let intercepted=false;
 f.store.writeState=async(...args)=>{if(!intercepted){intercepted=true;entered.resolve();await release.promise;}return writeState(...args);};
 if(journal)f.store.needsSnapshot=true;
 f.opens.push(chosen(f.second));f.confirms.push(trust);const first=f.choices.chooseWorkspace();
 try{await bounded(entered.promise);f.opens.push(chosen(f.third));f.confirms.push(trust);const second=f.choices.chooseWorkspace();await nextTurn();release.resolve();await Promise.all([first,second]);assert.equal((await f.reopen()).settings.workspace,f.third);assert.equal(f.providers.workspace,f.third);}
 finally{release.resolve();await first.catch(()=>{});}
});

for(const action of ['chooseWorkspace','chooseProjectFolder','chooseProjectFiles','removeProjectFile'])test(action+' failed save publishes current live state and keeps failure visible',async t=>{
 const f=await fixture(t),events=f.events.length,save=f.store.save.bind(f.store);f.store.save=async()=>{throw Error('Synthetic disk failure');};
 f.opens.push(chosen(action==='chooseProjectFiles'?path.join(f.first,'two.txt'):f.second));f.confirms.push(trust);
 await assert.rejects(f.choices[action](f.project.id,'one.txt'),error=>/Saving was not confirmed/.test(error.message)&&/may still be active/.test(error.message)&&error.cause.message==='Synthetic disk failure');
 assert.deepEqual(f.events.slice(events),[{type:'state.changed'}]);
 if(action==='chooseWorkspace'){assert.equal(f.store.state.settings.workspace,f.second);assert.equal(f.providers.workspace,f.second);}
 if(action==='chooseProjectFolder')assert.equal(f.project.folder,f.second);
 if(action==='chooseProjectFiles')assert.deepEqual(f.project.files,['one.txt','two.txt']);
 if(action==='removeProjectFile')assert.deepEqual(f.project.files,[]);
 f.store.save=save;await f.store.save();const disk=await f.reopen();assert.equal(disk.settings.workspace,f.store.state.settings.workspace);assert.deepEqual(disk.projects[0],f.project);
});

test('setProjectFolder validates directories, excludes private data, clears shared files, and respects active chats and terminals',async t=>{
  const f=await fixture(t);
  await assert.rejects(f.choices.setProjectFolder(f.project.id,f.data),/outside|account/i);
  assert.equal(f.project.folder,f.first);
  await assert.rejects(f.choices.setProjectFolder(f.project.id,path.join(f.first,'one.txt')),/not a directory/i);
  f.active.set(f.chat.id,{});
  await assert.rejects(f.choices.setProjectFolder(f.project.id,f.second),/finish/i);
  // Allowing the originating active chat still blocks if a terminal is running in the project.
  f.terminals.hasRunning=id=>id===f.chat.id;
  await assert.rejects(f.choices.setProjectFolder(f.project.id,f.second,{allowConversationId:f.chat.id}),/terminal/i);
  f.terminals.hasRunning=()=>false;
  const updated=await f.choices.setProjectFolder(f.project.id,f.second,{allowConversationId:f.chat.id});
  assert.equal(updated.folder,f.second);assert.deepEqual(updated.files,[]);
  const cleared=await f.choices.setProjectFolder(f.project.id,null,{allowConversationId:f.chat.id});
  assert.equal(cleared.folder,'');assert.equal((await f.reopen()).projects[0].folder,'');
});
