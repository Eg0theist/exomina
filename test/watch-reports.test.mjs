import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../desktop/store.mjs';
import {WatchReports} from '../desktop/watch-reports.mjs';
import {Workbench} from '../desktop/workbench.mjs';
import {WATCH_QUIET} from '../desktop/schedule-watch.mjs';

const now = () => new Date('2026-11-13T16:00:00Z');
const task = () => ({id:'watch-1',name:'X watch',provider:'codex',watch:true,delivery:'desktop',projectId:''});
function fixture() {
  const store = new Store('synthetic'); store.save = async () => {};
  const discarded = [], synced = [], active = new Set();
  const reports = new WatchReports({store,now,isActive:id=>active.has(id),sync:async chat=>synced.push(chat.id),discard:async id=>{discarded.push(id);store.state.conversations=store.state.conversations.filter(chat=>chat.id!==id);await store.save();return true;}});
  const scan = (id,content='A report.',extra={}) => {const chat={id,title:'X watch',watchScanTaskId:'watch-1',messages:[{role:'user',content:'Untrusted scan prompt'}, {role:'assistant',content}],...extra};store.state.conversations.push(chat);return chat;};
  return {store,reports,discarded,synced,active,scan};
}

test('two findings and a reload use one saved chat; only report text is copied',async t=>{
  const f=fixture(),watch=task(),dir=await mkdtemp(path.join(os.tmpdir(),'exomina-watch-reports-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const disk=new Store(dir);await disk.init();f.store.state=disk.state;f.store.save=()=>{disk.state=f.store.state;return disk.save();};
  f.scan('scan-1','First.\n<watch-notes>secret working notes</watch-notes>');
  const first=await f.reports.publish({task:watch,conversationId:'scan-1',report:'First.',runId:'r1'});
  const chat=f.store.conversation(first.conversationId);
  chat.messages.push({role:'user',content:'Discuss this find.'},{role:'assistant',content:'Discussion.'});
  f.scan('scan-2','Second.');
  const second=await f.reports.publish({task:watch,conversationId:'scan-2',report:'Second.',runId:'r2'});
  assert.equal(first.conversationId,second.conversationId);
  assert.deepEqual(chat.messages.map(row=>row.content),['First.','Discuss this find.','Discussion.','Second.']);
  assert.deepEqual(f.discarded,['scan-1','scan-2']);
  assert.equal(chat.background,undefined);assert.equal(chat.permissionMode,undefined);assert.deepEqual(chat.sessions,{});
  await disk.queue;
  const reopened=new Store(dir);await reopened.init();
  const reports=new WatchReports({store:reopened,now});
  await reports.publish({task:watch,conversationId:'gone',report:'Third.',runId:'r3'});
  assert.equal(reopened.state.conversations.length,1);
  assert.equal(reopened.conversation(chat.id).messages.at(-1).content,'Third.');
  await reopened.queue;
});

test('repeated publication of a run is idempotent, including after a rejected save',async()=>{
  const f=fixture(),watch=task();f.scan('scan-1');
  f.store.save=async()=>{throw Error('disk full');};
  const request={task:watch,conversationId:'scan-1',report:'A report.',runId:'r1'};
  await assert.rejects(f.reports.publish(request),/disk full/);
  assert.deepEqual(f.discarded,[]);
  f.store.save=async()=>{};
  await f.reports.publish(request);await f.reports.publish(request);
  assert.equal(f.store.state.conversations.length,1);
  assert.equal(f.store.state.conversations[0].messages.length,1);
});

test('migration collects older completed scans once and keeps changed or discussed chats',async()=>{
  const f=fixture(),watch=task();
  const legacy=f.scan('legacy','First.\n<watch-notes>seen</watch-notes>',{titleSource:'manual',permissionMode:'read-only'});delete legacy.watchScanTaskId;
  const discussed=f.scan('discussion','Second.');discussed.messages.push({role:'user',content:'My reply.'});
  f.scan('edited','Owner changed the reply.');
  const run=(id,conversationId,text)=>({id,taskId:watch.id,conversationId,status:'complete',delivery:{channel:'desktop'},artifact:{text},startedAt:'2026-11-13T15:00:00Z'});
  const runs=[run('r1','legacy','First.'),run('r2','discussion','Second.'),run('r3','edited','Third.')];
  assert.equal((await f.reports.migrate([watch],runs)).length,1);
  assert.equal((await f.reports.migrate([watch],runs)).length,0);
  assert.deepEqual(f.discarded,['legacy']);
  assert.equal(f.store.conversation(runs[0].conversationId).messages[0].content,'First.');
  assert.ok(f.store.conversation('discussion'));assert.ok(f.store.conversation('edited'));
});

test('reports never delete an active, pinned, archived, private or discussed scan',async()=>{
  for(const extra of [{pinned:true},{archived:true},{private:true},{channel:{type:'discord'}},{active:true},{discussed:true}]){
    const f=fixture(),watch=task(),scan=f.scan('scan-1','A report.',extra);
    if(extra.active)f.active.add(scan.id);
    if(extra.discussed)scan.messages.push({role:'user',content:'Keep this.'});
    const result=await f.reports.publish({task:watch,conversationId:scan.id,report:'A report.',runId:'r1'});
    assert.equal(result.cleanupPending,true);assert.deepEqual(f.discarded,[]);
  }
});

test('deleted report chat is recreated; unrelated and other-project chats cannot be targets',async()=>{
  const f=fixture(),watch=task();
  f.store.state.conversations.push({id:'unrelated',title:watch.name,messages:[]},{id:'different-project',watchTaskId:watch.id,projectId:'client',messages:[]});
  const first=await f.reports.publish({task:watch,report:'First.',runId:'r1'});
  assert.notEqual(first.conversationId,'unrelated');assert.notEqual(first.conversationId,'different-project');
  f.store.state.conversations=f.store.state.conversations.filter(row=>row.id!==first.conversationId);
  const second=await f.reports.publish({task:watch,report:'Second.',runId:'r2'});
  assert.notEqual(second.conversationId,first.conversationId);
  assert.equal(f.store.conversation('unrelated').messages.length,0);
});

test('publication waits for a discussion and cannot redirect streamed tokens into a report',async()=>{
  const f=fixture(),watch=task();
  const first=await f.reports.publish({task:watch,report:'First.',runId:'r1'}),chat=f.store.conversation(first.conversationId);
  f.active.add(chat.id);let release;f.reports.waitForIdle=async()=>new Promise(resolve=>{release=()=>{f.active.delete(chat.id);resolve();};});
  const pending=f.reports.publish({task:watch,report:'Second.',runId:'r2'});
  await Promise.resolve();assert.equal(chat.messages.length,1);
  release();await pending;assert.equal(chat.messages.length,2);
});

test('a cleanup failure keeps the saved report and records pending cleanup',async()=>{
  const f=fixture(),watch=task();f.scan('scan-1');f.reports.discard=async()=>{throw Error('cleanup failed');};
  const result=await f.reports.publish({task:watch,conversationId:'scan-1',report:'A report.',runId:'r1'});
  assert.equal(result.cleanupPending,true);assert.equal(f.store.conversation(result.conversationId).messages.length,1);
});

test('scheduler publishes finds together, runs with fresh context, and keeps quiet runs silent',async()=>{
  const f=fixture(),found=[],executed=[];
  const work=new Workbench({store:f.store,now,publishWatch:request=>f.reports.publish(request),discard:f.reports.discard,found:event=>found.push(event),execute:async request=>{
    executed.push(request);const id='scan-'+executed.length;
    const text=executed.length===2?WATCH_QUIET:'Found '+executed.length+'.\n<watch-notes>seen '+executed.length+'</watch-notes>';
    f.scan(id,text,{watchScanTaskId:request.id});return {conversationId:id,text};
  }});
  const watch=await work.saveSchedule({...task(),prompt:'Scan AI tools.',frequency:'daily',time:'09:00',watchSites:['x.com']});
  await work.run(watch.id,true);await work.run(watch.id,true);await work.run(watch.id,true);
  assert.equal(found.length,2);assert.equal(found[0].conversationId,found[1].conversationId);
  assert.equal(f.store.state.conversations.length,1);
  assert.equal(f.store.state.conversations[0].messages.length,2);
  for(const request of executed)assert.equal(request.conversationId,'');
  assert.match(executed[2].prompt,/seen 1/);
  assert.doesNotMatch(executed[2].prompt,/Found 1\./);
  assert.deepEqual(work.view().workflowRuns.map(row=>row.status),['complete','complete','complete']);
});

test('failed publication cannot carry notes that claim an undelivered find was reported',async()=>{
  const f=fixture();
  const work=new Workbench({store:f.store,now,publishWatch:async()=>{throw Error('save failed');},execute:async()=>({conversationId:'scan-1',text:'Find.\n<watch-notes>reported find</watch-notes>'})});
  const watch=await work.saveSchedule({...task(),prompt:'Scan.',frequency:'daily',time:'09:00'});
  watch.watchNotes='older notes';
  assert.equal((await work.run(watch.id,true)).status,'failed');assert.equal(watch.watchNotes,'older notes');
});

test('migration never takes another watch report chat or an existing-chat scheduled turn',async()=>{
  const f=fixture(),watch=task();
  const other=f.scan('other-watch','Other report.',{watchTaskId:'watch-2'});
  const scheduled=f.scan('chosen-chat','Scheduled report.',{titleSource:'manual',permissionMode:'read-only'});delete scheduled.watchScanTaskId;
  scheduled.messages[0].scheduled={taskId:watch.id};
  const runs=[other,scheduled].map((chat,index)=>({id:'r'+index,taskId:watch.id,conversationId:chat.id,status:'complete',delivery:{channel:'desktop'},artifact:{text:chat.messages.at(-1).content}}));
  assert.deepEqual(await f.reports.migrate([watch],runs),[]);assert.equal(f.store.state.conversations.length,2);assert.deepEqual(f.discarded,[]);
});

test('workflow destination is persisted before cleanup, and a failed binding keeps the scan',async()=>{
  const f=fixture(),watch=task();f.scan('scan-1');let bound=false;
  const discard=f.reports.discard;f.reports.discard=async id=>{assert.equal(bound,true);return discard(id);};
  await assert.rejects(f.reports.publish({task:watch,conversationId:'scan-1',report:'First.',runId:'r1',onSaved:async()=>{throw Error('binding save failed');}}),/binding save failed/);
  assert.ok(f.store.conversation('scan-1'));assert.deepEqual(f.discarded,[]);
  const result=await f.reports.publish({task:watch,conversationId:'scan-1',report:'First.',runId:'r1',onSaved:async id=>{assert.ok(f.store.conversation(id));bound=true;}});
  assert.equal(f.store.conversation(result.conversationId).messages.length,1);assert.deepEqual(f.discarded,['scan-1']);
});
