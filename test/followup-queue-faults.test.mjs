import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,readdir} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {Store} from '../desktop/store.mjs';
import {durableReplace} from '../desktop/durable-state.mjs';
import {FollowupQueue,queuedMessageFields,QUEUED_DELIVERY,persistTurnStart,assertQueuedDelivery} from '../desktop/followup-queue.mjs';
import {deleteSavedConversation,ChatDeletionCoordinator} from '../desktop/delete-conversation.mjs';
import {portablePayload} from '../desktop/cloud-client.mjs';
import {trimBootstrap} from '../desktop/remote-bridge.mjs';

const deferred=()=>{let resolve;const promise=new Promise(yes=>{resolve=yes;});return {promise,resolve};};
const turn=()=>new Promise(setImmediate);
const input=(id,extra={})=>({conversationId:id,queueId:'attempt-one',text:'Synthetic waiting input',provider:'fixture',model:'sample',effort:'high',attachments:[],...extra});
async function fixture(t){
  const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-queue-fault-'));
  let writeCount=0,fault=null,hold=null,active=true,startFailure=null,startHold=null,sendCalls=0,providerCalls=0;
  const write=async(file,data)=>{
    const phase=++writeCount;
    if(hold?.at===phase){hold.started.resolve();await hold.release.promise;}
    if(fault?.at===phase&&fault.when==='before')throw Error('Synthetic before replacement');
    await durableReplace(file,data);
    if(fault?.at===phase&&fault.when==='after')throw Error('Synthetic after replacement');
  };
  const store=new Store(dir,{workspace:path.join(dir,'workspace'),writeState:write});await store.init();
  const chat=store.create('fixture');await store.save();
  const events=[];
  const queueFor=current=>new FollowupQueue({getChat:id=>current.conversation(id),save:()=>current.save(),isActive:()=>active,emit:event=>events.push(event),
    send:async payload=>{
      sendCalls++;
      if(startFailure==='before')throw Error('Synthetic start rejected');
      const c=current.conversation(payload.conversationId);
      c.messages.push({role:'user',content:payload.text,...queuedMessageFields(payload)},{role:'assistant',content:''});
      await persistTurnStart(payload,{save:()=>current.save(),sync:async()=>{if(startHold){startHold.started.resolve();await startHold.release.promise;}}});
      if(startFailure==='after')throw Error('Synthetic start acknowledgement lost');
      assertQueuedDelivery(payload);providerCalls++;
    }});
  const queue=queueFor(store);
  const reopened=[];
  t.after(async()=>{hold?.release.resolve();startHold?.release.resolve();await store.queue.catch(()=>{});for(const next of reopened)await next.queue.catch(()=>{});await rm(dir,{recursive:true,force:true});});
  return {dir,store,chat,queue,events,queueFor,
    counts:()=>({writes:writeCount,sendCalls,providerCalls}),
    setActive:value=>{active=value;},
    failWrite:(ahead,when)=>{fault={at:writeCount+ahead,when};},
    holdWrite:(ahead=1)=>{hold={at:writeCount+ahead,started:deferred(),release:deferred()};return hold;},
    failStart:value=>{startFailure=value;},
    holdStart:()=>{startHold={started:deferred(),release:deferred()};return startHold;},
    reopen:async()=>{
      const next=new Store(dir,{workspace:path.join(dir,'workspace')});await next.init();reopened.push(next);
      const queue=queueFor(next);queue.restore(next.state.conversations);return {store:next,queue};
    }};
}

test('held admission never acknowledges, starts or overlaps a second operation before durability',async t=>{
  const f=await fixture(t),gate=f.holdWrite();let acknowledged=false;
  const first=f.queue.enqueue(input(f.chat.id)).then(()=>{acknowledged=true;});
  await gate.started.promise;f.setActive(false);
  const drain=f.queue.drain(f.chat.id),second=f.queue.enqueue(input(f.chat.id,{queueId:'attempt-two',text:'Second'}));
  await turn();
  assert.equal(acknowledged,false);assert.equal(f.counts().sendCalls,0);assert.ok(f.queue.blockingCount>0);
  const before=await f.reopen();assert.equal(before.queue.view(f.chat.id).length,0,'unacknowledged input is not assumed saved');
  gate.release.resolve();await Promise.all([first,drain,second]);
  assert.equal(acknowledged,true);assert.equal(f.counts().providerCalls,1);
  assert.deepEqual(f.queue.view(f.chat.id).map(item=>item.id),['attempt-two']);
});

for(const when of ['before','after'])test('admission rejection '+when+' replacement holds the original and never retries',async t=>{
  const f=await fixture(t);f.failWrite(1,when);
  await assert.rejects(f.queue.enqueue(input(f.chat.id)),/replacement/);
  const row=f.queue.view(f.chat.id)[0];assert.equal(row.recovered,true);assert.equal(row.recoveryReason,'save-uncertain');
  f.setActive(false);await f.queue.drain(f.chat.id);
  const count=f.counts();assert.deepEqual([count.sendCalls,count.providerCalls,count.writes],[0,0,2]);
  await assert.rejects(f.queue.enqueue(input(f.chat.id)),/not confirmed/);
  assert.equal(f.counts().writes,2,'the service never retries uncertain persistence');
  const next=await f.reopen();
  assert.equal(next.queue.view(f.chat.id).length,when==='after'?1:0);
  await next.queue.drain(f.chat.id);assert.equal(f.counts().sendCalls,0);
});

for(const when of ['before','after'])test('claim rejection '+when+' replacement excludes sending in this process and after reopen',async t=>{
  const f=await fixture(t);await f.queue.enqueue(input(f.chat.id));
  f.failWrite(1,when);f.setActive(false);
  await assert.rejects(f.queue.drain(f.chat.id),/replacement/);
  assert.equal(f.queue.view(f.chat.id)[0].uncertain,true);
  await f.queue.drain(f.chat.id);assert.equal(f.counts().sendCalls,0);
  const next=await f.reopen();assert.equal(next.queue.view(f.chat.id).length,1);
  await next.queue.drain(f.chat.id);assert.equal(f.counts().providerCalls,0);
});

for(const when of ['before','after'])test('a failed start '+when+' message persistence stays held with accurate linkage',async t=>{
  const f=await fixture(t);await f.queue.enqueue(input(f.chat.id));
  f.setActive(false);f.failStart(when);
  await assert.rejects(f.queue.drain(f.chat.id),/Synthetic start/);
  assert.equal(f.counts().sendCalls,1);assert.equal(f.counts().providerCalls,0);
  const next=await f.reopen(),row=next.queue.view(f.chat.id)[0];
  assert.equal(row.uncertain,true);assert.equal(row.messageSaved,when==='after');
  await next.queue.drain(f.chat.id);assert.equal(f.counts().sendCalls,1);
});

test('interruption between saved message and provider scheduling retains review-only input with message linkage',async t=>{
  const f=await fixture(t);await f.queue.enqueue(input(f.chat.id));
  const gate=f.holdStart();f.setActive(false);const drain=f.queue.drain(f.chat.id);
  await gate.started.promise;
  const next=await f.reopen(),row=next.queue.view(f.chat.id)[0];
  assert.equal(row.uncertain,true);assert.equal(row.messageSaved,true);
  await next.queue.drain(f.chat.id);assert.equal(f.counts().providerCalls,0);
  gate.release.resolve();await drain;assert.equal(f.counts().providerCalls,1);
});

for(const when of ['before','after'])test('cleanup rejection '+when+' replacement never starts the accepted message again',async t=>{
  const f=await fixture(t);await f.queue.enqueue(input(f.chat.id));
  // claim, user-message save, then queue-marker cleanup
  f.failWrite(3,when);f.setActive(false);
  await assert.rejects(f.queue.drain(f.chat.id),/replacement/);
  const row=f.queue.view(f.chat.id)[0];assert.equal(row.recovered,true);assert.equal(row.messageSaved,true);
  assert.equal(f.counts().providerCalls,1);
  await f.queue.drain(f.chat.id);assert.equal(f.counts().providerCalls,1);
  const next=await f.reopen();assert.equal(next.queue.view(f.chat.id).length,when==='before'?1:0);
  await next.queue.drain(f.chat.id);assert.equal(f.counts().providerCalls,1);
});

for(const when of ['before','after'])test('failed explicit removal '+when+' replacement retains a held local recovery',async t=>{
  const f=await fixture(t);await f.queue.enqueue(input(f.chat.id));f.failWrite(1,when);
  await assert.rejects(f.queue.remove(f.chat.id,'attempt-one'),/replacement/);
  assert.equal(f.queue.view(f.chat.id)[0].recovered,true);f.setActive(false);
  await f.queue.drain(f.chat.id);assert.equal(f.counts().sendCalls,0);
  const next=await f.reopen();assert.equal(next.queue.view(f.chat.id).length,when==='before'?1:0);
});

test('stopping during admission holds it after acknowledgement and survives reopening',async t=>{
  const f=await fixture(t),gate=f.holdWrite();
  const enqueue=f.queue.enqueue(input(f.chat.id));await gate.started.promise;
  const stopped=f.queue.stop(f.chat.id);gate.release.resolve();await Promise.all([enqueue,stopped]);
  assert.equal(f.queue.view(f.chat.id)[0].recovered,true);assert.equal(f.queue.blockingCount,0);
  f.setActive(false);await f.queue.drain(f.chat.id);assert.equal(f.counts().sendCalls,0);
  const next=await f.reopen();assert.equal(next.queue.view(f.chat.id).length,1);
});

test('stopping during a held claim prevents provider start after the writer finishes',async t=>{
  const f=await fixture(t);await f.queue.enqueue(input(f.chat.id));f.setActive(false);
  const gate=f.holdWrite(),drain=f.queue.drain(f.chat.id);await gate.started.promise;
  const stop=f.queue.stop(f.chat.id);gate.release.resolve();await Promise.all([drain,stop]);
  assert.equal(f.counts().sendCalls,0);assert.equal(f.queue.view(f.chat.id)[0].recovered,true);
});

test('copying recovered input never removes it; discard is explicit and durable',async t=>{
  const f=await fixture(t);await f.queue.enqueue(input(f.chat.id));
  const next=await f.reopen();const copy=await next.queue.copy(f.chat.id,'attempt-one');
  assert.equal(copy.retained,true);assert.equal(copy.text,input(f.chat.id).text);
  assert.equal(next.queue.view(f.chat.id).length,1);
  assert.equal((await next.queue.remove(f.chat.id,'attempt-one',{heldOnly:true})).removed,true);
  const again=await f.reopen();assert.deepEqual(again.queue.view(f.chat.id),[]);
});

test('a direct payload cannot forge the internal queue-to-message link',()=>{
  assert.deepEqual(queuedMessageFields({queueId:'forged',queueScope:'queued follow-up delivery'}),{});
  assert.deepEqual(queuedMessageFields({queueId:'actual',queueScope:QUEUED_DELIVERY}),{followupQueueId:'actual'});
});

test('saved queues preserve options, cap admission, reject changed same-ID input, and drain same-session FIFO',async t=>{
  const f=await fixture(t);
  for(let i=0;i<10;i++)await f.queue.enqueue(input(f.chat.id,{queueId:'attempt-'+i,text:'Input '+i}));
  await assert.rejects(f.queue.enqueue(input(f.chat.id,{queueId:'overflow'})),/Up to 10/);
  await assert.rejects(f.queue.enqueue(input(f.chat.id,{queueId:'attempt-0',text:'Different'})),/different input/);
  const next=await f.reopen();assert.deepEqual(next.queue.view(f.chat.id).map(item=>[item.model,item.effort]),Array.from({length:10},()=>['sample','high']));
  f.setActive(false);
  for(let i=0;i<10;i++)await f.queue.drain(f.chat.id);
  assert.equal(f.counts().providerCalls,10);
  assert.deepEqual(f.chat.messages.filter(message=>message.role==='user').map(message=>message.content),Array.from({length:10},(_,i)=>'Input '+i));
  await f.queue.enqueue(input(f.chat.id,{queueId:'attempt-0',text:'Input 0'}));
  assert.equal(f.queue.view(f.chat.id).length,0,'a previously saved stable attempt does not get queued again');
});

test('private queues cannot enter snapshots, backups or portable sync payloads',async t=>{
  const f=await fixture(t),chat=f.store.create('fixture',{isPrivate:true});
  await f.queue.enqueue(input(chat.id,{text:'SYNTHETIC_TEMPORARY_QUEUED_INPUT'}));
  f.chat.title='Unrelated edit';await f.store.save();
  for(const name of await readdir(f.dir))if(name.startsWith('state'))assert.doesNotMatch(await readFile(path.join(f.dir,name),'utf8'),/SYNTHETIC_TEMPORARY_QUEUED_INPUT/);
  assert.equal(Object.hasOwn(chat,'queuedFollowups'),false);
  await f.queue.enqueue(input(f.chat.id));
  assert.equal(Object.hasOwn(portablePayload('chat',f.chat),'queuedFollowups'),false);
});

test('deleting a saved chat retires its queue and reopening cannot resurrect it',async t=>{
  const f=await fixture(t);await f.queue.enqueue(input(f.chat.id));
  const coordinator=new ChatDeletionCoordinator();
  const result=await deleteSavedConversation({store:f.store,id:f.chat.id,coordinator,afterCommit:async id=>f.queue.forget(id)});
  assert.equal(result.deleted,true);assert.equal(f.queue.blockingCount,0);assert.equal(f.queue.has(f.chat.id),false);
  const next=await f.reopen();assert.equal(next.store.state.conversations.length,0);assert.deepEqual([...next.queue.entries()],[]);
});

test('unknown queue schemas stay untouched and cannot be overwritten by a new admission',async t=>{
  const f=await fixture(t);f.chat.queuedFollowups={version:999,items:[{text:'Unknown representation'}]};await f.store.save();
  assert.deepEqual(f.queue.restore(f.store.state.conversations),[f.chat.id]);
  await assert.rejects(f.queue.enqueue(input(f.chat.id)),/original library data/);
  assert.equal(f.chat.queuedFollowups.version,999);
});

test('phone projection carries held and uncertain state without expanding the remote method surface',()=>{
  const shown=trimBootstrap({conversations:[{id:'one',messages:[]}],queues:{one:[{id:'q',text:'Synthetic',provider:'fixture',recovered:true,uncertain:true}]}});
  assert.equal(shown.queues.one[0].recovered,true);assert.equal(shown.queues.one[0].uncertain,true);
});
