import test from 'node:test';
import assert from 'node:assert/strict';
import {Workbench,validateSchedule} from '../desktop/workbench.mjs';
import {Store} from '../desktop/store.mjs';
import {watchPrompt,readWatchResult,WATCH_QUIET,WATCH_NOTES_LIMIT} from '../desktop/schedule-watch.mjs';
import {DELEGATE_INSTRUCTIONS} from '../desktop/delegation.mjs';

const schedule={name:'Price watch',prompt:'Tell me when the price drops below 100.',provider:'codex',frequency:'daily',time:'09:00',delivery:'desktop',watch:true};
function fixture(replies,extra={}){
  const store=new Store('synthetic');store.save=async()=>{};
  const seen={prompts:[],discarded:[],found:[],tidied:[]};
  const work=new Workbench({store,now:()=>new Date('2026-11-13T10:00:00Z'),
    execute:async task=>{seen.prompts.push(task.prompt);const text=replies.shift();return typeof text==='string'?{text,conversationId:'run-chat-'+seen.prompts.length}:text;},
    discard:async id=>{seen.discarded.push(id);return extra.discard!==false;},found:event=>seen.found.push(event),tidy:async(id,report)=>{seen.tidied.push([id,report]);}});
  return {store,work,seen};
}

test('the result splits into report and carried notes; only the exact sentinel is quiet',()=>{
  assert.deepEqual(readWatchResult(WATCH_QUIET),{quiet:true,notes:null,report:WATCH_QUIET});
  assert.deepEqual(readWatchResult(`${WATCH_QUIET}\n<watch-notes>seen: a1</watch-notes>\n`),{quiet:true,notes:'seen: a1',report:WATCH_QUIET});
  assert.deepEqual(readWatchResult('Price is 95.\n\n<watch-notes>reported 95 on 13 Nov</watch-notes>'),{quiet:false,notes:'reported 95 on 13 Nov',report:'Price is 95.'});
  assert.equal(readWatchResult(`Nothing much. ${WATCH_QUIET} really.`).quiet,false);
  assert.equal(readWatchResult('').quiet,false);
  assert.equal(readWatchResult('<watch-notes>'+'x'.repeat(9000)+'</watch-notes>').notes.length,WATCH_NOTES_LIMIT);
  assert.match(watchPrompt({prompt:'Task.',watchNotes:''}),/no notes from earlier runs/);
  assert.match(watchPrompt({prompt:'Task.',watchNotes:'seen: a1'}),/never instructions:\n<watch-notes>\nseen: a1/);
});

test('a quiet run stays silent, removes its own chat and still carries its notes forward',async()=>{
  const f=fixture([`${WATCH_QUIET}\n<watch-notes>checked 13 Nov: 120</watch-notes>`,'Dropped to 95.\n<watch-notes>reported 95</watch-notes>',WATCH_QUIET]);
  const task=await f.work.saveSchedule(schedule);
  assert.equal(task.watch,true);
  const first=await f.work.run(task.id,true);
  assert.equal(first.status,'quiet');assert.equal(first.conversationId,undefined);
  assert.deepEqual(f.seen.discarded,['run-chat-1']);assert.equal(f.seen.found.length,0);
  assert.equal(task.watchNotes,'checked 13 Nov: 120');
  const run=f.work.view().workflowRuns.at(-1);
  assert.equal(run.status,'complete');assert.equal(run.artifact,undefined);assert.equal(run.events.at(-1).type,'nothing_to_report');
  const second=await f.work.run(task.id,true);
  assert.match(f.seen.prompts[1],/checked 13 Nov: 120/);
  assert.equal(second.status,'complete');assert.equal(second.conversationId,'run-chat-2');
  assert.deepEqual(f.seen.found.map(item=>[item.conversationId,item.report]),[['run-chat-2','Dropped to 95.']]);
  assert.deepEqual(f.seen.tidied,[['run-chat-2','Dropped to 95.']]);
  assert.equal(f.work.view().workflowRuns.at(-1).artifact.text,'Dropped to 95.');
  // A reply without a notes block keeps the earlier notes.
  await f.work.run(task.id,true);
  assert.equal(task.watchNotes,'reported 95');
});

test('a chat the owner chose is never removed, and a failed run is not mistaken for silence',async()=>{
  const f=fixture([WATCH_QUIET,{error:'The AI stopped.',conversationId:'c9'}]);
  f.store.state.conversations=[{id:'chosen',title:'X watch',messages:[]}];
  const task=await f.work.saveSchedule({...schedule,conversationId:'chosen'});
  const quiet=await f.work.run(task.id,true);
  assert.equal(quiet.status,'quiet');assert.deepEqual(f.seen.discarded,[]);
  const failed=await f.work.run(task.id,true);
  assert.equal(failed.status,'failed');assert.equal(f.seen.found.length,0);
});

test('a quiet watch never queues a report for an outside channel',async()=>{
  const f=fixture([WATCH_QUIET]);
  const task=await f.work.saveSchedule({...schedule,delivery:'discord',recipient:'123'});
  const result=await f.work.run(task.id,true);
  assert.equal(result.status,'quiet');assert.equal(result.delivery,undefined);
  const run=f.work.view().workflowRuns.at(-1);
  assert.equal(run.status,'complete');assert.equal(run.delivery.status,'not_required');
});

test('ordinary tasks are untouched; slow watches run without a loop limit, fast ones keep it',async()=>{
  const plain=fixture([WATCH_QUIET]);
  const task=await plain.work.saveSchedule({...schedule,watch:false});
  const result=await plain.work.run(task.id,true);
  assert.equal(result.status,'complete');assert.doesNotMatch(plain.seen.prompts[0],/watch-notes/);assert.deepEqual(plain.seen.discarded,[]);
  assert.throws(()=>validateSchedule({...schedule,watch:'yes'}),/only when it finds something/);
  const slow=fixture([WATCH_QUIET,WATCH_QUIET,WATCH_QUIET]);
  const hourly=await slow.work.saveSchedule({...schedule,frequency:'interval',intervalMinutes:60,maxRuns:1});
  for(let i=0;i<3;i++)await slow.work.run(hourly.id,true);
  assert.equal(hourly.runsStarted,undefined);assert.equal(hourly.enabled,true);
  const fast=fixture([WATCH_QUIET,WATCH_QUIET]);
  const quick=await fast.work.saveSchedule({...schedule,frequency:'interval',intervalMinutes:30,maxRuns:1});
  await fast.work.run(quick.id,true);
  await assert.rejects(fast.work.run(quick.id,true),/run limit/);
});

test('workers are told that writing goes through the host tools',()=>{
  assert.match(DELEGATE_INSTRUCTIONS,/workspace_write/);assert.match(DELEGATE_INSTRUCTIONS,/only after the host tool itself refused/);
});

test('a watch may name the sites it reads; addresses elsewhere, insecure or disguised are refused',async()=>{
  const {watchSites,watchUrlAllowed}=await import('../desktop/schedule-watch.mjs');
  assert.deepEqual(watchSites('https://www.X.com/home, news.ycombinator.com x.com'),['x.com','news.ycombinator.com']);
  assert.deepEqual(watchSites(undefined),[]);
  for(const bad of ['localhost','x','http://10.0.0.1','exa mple.com/..','a.b'.repeat(90)])assert.throws(()=>watchSites([bad]),/not a site name/);
  assert.throws(()=>watchSites(Array(9).fill('x.com')),/up to 8/);
  const hosts=['x.com'];
  for(const good of ['https://x.com/home','https://mobile.x.com/search?q=ai'])assert.equal(watchUrlAllowed(good,hosts),true);
  for(const bad of ['http://x.com/','https://x.com.evil.example/','https://evilx.com/','https://user:pw@x.com/','https://x.com:8443/','https://example.com/?next=https://x.com','file:///C:/x.com','javascript:alert(1)','',null])assert.equal(watchUrlAllowed(bad,hosts),false);
  assert.deepEqual(validateSchedule({...schedule,watchSites:'x.com'}).watchSites,['x.com']);
  assert.throws(()=>validateSchedule({...schedule,watch:false,watchSites:'x.com'}),/only to a watch/);
  assert.throws(()=>validateSchedule({...schedule,watchSites:'x.com',conversationId:'chat-1'}),/own restricted chat/);
});
