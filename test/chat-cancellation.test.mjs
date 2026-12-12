import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../desktop/store.mjs';
import {FollowupQueue,queuedMessageFields,persistTurnStart} from '../desktop/followup-queue.mjs';
import {cancelChat} from '../desktop/chat-cancellation.mjs';

const deferred=()=>{let resolve;const promise=new Promise(yes=>{resolve=yes;});return {promise,resolve};};
const run=()=>({toolController:new AbortController(),cancelled:false});
const input=id=>({conversationId:id,queueId:'synthetic-attempt',text:'Synthetic deferred input',provider:'fixture',attachments:[]});

async function fixture(t,journal){
  const root=await mkdtemp(path.join(os.tmpdir(),'exomina-chat-cancellation-'));
  const store=new Store(root,{workspace:path.join(root,'workspace'),journal});await store.init();
  const origin=store.create('fixture'),other=store.create('fixture');await store.save();
  const active=new Map([[origin.id,run()],[other.id,run()]]),events=[],cancelled=[],dispatched=[];
  let saveGate=null,syncGate=null;
  const queueFor=current=>new FollowupQueue({
    getChat:id=>current.conversation(id),isActive:id=>active.has(id),emit:event=>events.push(event),
    save:async()=>{if(saveGate){saveGate.entered.resolve();await saveGate.release.promise;}await current.save({recent:true});},
    send:async payload=>{
      const chat=current.conversation(payload.conversationId);
      chat.messages.push({role:'user',content:payload.text,...queuedMessageFields(payload)},{role:'assistant',content:''});
      active.set(chat.id,run());
      await persistTurnStart(payload,{save:()=>current.save({recent:true}),sync:async()=>{if(syncGate){syncGate.entered.resolve();await syncGate.release.promise;}}});
      dispatched.push(payload.conversationId);
    },
  });
  const queues=queueFor(store);
  const context={queues,active,emit:event=>events.push(event),updater:{merge:{}},approvals:new Map(),providers:{cancel:id=>cancelled.push(id)}};
  t.after(async()=>{saveGate?.release.resolve();syncGate?.release.resolve();await Promise.allSettled([...queues.operations.values()]);await store.queue.catch(()=>{});await rm(root,{recursive:true,force:true});});
  return {store,origin,other,active,events,cancelled,dispatched,queues,context,
    hold:phase=>{const gate={entered:deferred(),release:deferred()};if(phase==='save')saveGate=gate;else syncGate=gate;return gate;},
    reopen:async()=>{
      const next=new Store(root,{workspace:path.join(root,'workspace'),journal});await next.init();
      const recovered=queueFor(next);recovered.restore(next.state.conversations);return recovered;
    },
  };
}

for(const journal of [false,true]){
  test('chat cancellation aborts the reply immediately during queue admission and retains held input; journal='+journal,async t=>{
    const f=await fixture(t,journal);
    await f.queues.enqueue(input(f.other.id));
    const gate=f.hold('save'),admission=f.queues.enqueue(input(f.origin.id));
    await gate.entered.promise;
    const current=f.active.get(f.origin.id),other=f.active.get(f.other.id);
    cancelChat(f.origin.id,f.context);
    assert.equal(current.toolController.signal.aborted,true);
    assert.equal(current.cancelled,true);
    assert.deepEqual(f.cancelled,[f.origin.id]);
    assert.equal(other.toolController.signal.aborted,false);
    assert.equal(other.cancelled,false);
    gate.release.resolve();await admission;await f.queues.operations.get(f.origin.id);
    assert.equal(f.queues.view(f.origin.id)[0].recovered,true);
    assert.equal(f.queues.view(f.other.id)[0].recovered,false);
    f.active.delete(f.origin.id);await f.queues.drain(f.origin.id);
    const recovered=await f.reopen();assert.equal(recovered.view(f.origin.id).length,1);
    await recovered.drain(f.origin.id);assert.deepEqual(f.dispatched,[]);
    assert.equal(f.events.some(event=>event.type==='chat.queue.error'),false);
  });

  test('chat cancellation during turn synchronization fences queued provider dispatch and preserves saved-message linkage; journal='+journal,async t=>{
    const f=await fixture(t,journal);await f.queues.enqueue(input(f.origin.id));
    f.active.delete(f.origin.id);
    const gate=f.hold('sync'),draining=assert.rejects(f.queues.drain(f.origin.id),/Stopped before/);
    await gate.entered.promise;
    const current=f.active.get(f.origin.id);
    cancelChat(f.origin.id,f.context);
    assert.equal(current.toolController.signal.aborted,true);assert.equal(current.cancelled,true);
    gate.release.resolve();await draining;await f.queues.operations.get(f.origin.id);
    f.active.delete(f.origin.id);
    const recovered=await f.reopen(),item=recovered.view(f.origin.id)[0];
    assert.equal(item.recovered,true);assert.equal(item.uncertain,true);assert.equal(item.messageSaved,true);
    await recovered.drain(f.origin.id);assert.deepEqual(f.dispatched,[]);
    assert.equal(f.active.get(f.other.id).toolController.signal.aborted,false);
  });
}
