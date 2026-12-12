import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../desktop/store.mjs';
import {durableReplace} from '../desktop/durable-state.mjs';
import {FollowupQueue,queuedMessageFields,persistTurnStart,assertQueuedDelivery} from '../desktop/followup-queue.mjs';

const deferred=()=>{let resolve;const promise=new Promise(yes=>{resolve=yes;});return {promise,resolve};};
const input=(id,extra={})=>({conversationId:id,queueId:'one',text:'Synthetic original',provider:'fixture',attachments:[],...extra});
async function fixture(t,{journal=false}={}){
  const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-queue-stop-'));let active=true,phase=0,fault=null,hold=null,syncHold=null,saveAckFault=null,savePhase=0,providers=0;
  const saveState=async(file,data)=>{
    const at=++phase;
    if(hold?.at===at){hold.started.resolve();await hold.release.promise;}
    if(fault?.at===at&&fault.when==='before')throw Error('Synthetic write rejected');
    await durableReplace(file,data);
    if(fault?.at===at&&fault.when==='after')throw Error('Synthetic write rejected');
  };
  const store=new Store(dir,{workspace:path.join(dir,'workspace'),writeState:saveState,journal});await store.init();
  const chat=store.create('fixture');await store.save();
  const save=async current=>{
    const at=++savePhase;
    if(saveAckFault?.at===at&&saveAckFault.when==='before')throw Error('Synthetic save acknowledgement');
    await current.save({recent:true});
    if(saveAckFault?.at===at&&saveAckFault.when==='after')throw Error('Synthetic save acknowledgement');
  };
  const queueFor=current=>new FollowupQueue({getChat:id=>current.conversation(id),save:()=>save(current),isActive:()=>active,
    send:async payload=>{
      const c=current.conversation(payload.conversationId);
      c.messages.push({role:'user',content:payload.text,...queuedMessageFields(payload)},{role:'assistant',content:''});
      await persistTurnStart(payload,{save:()=>save(current),sync:async()=>{if(syncHold){syncHold.started.resolve();await syncHold.release.promise;}}});
      assertQueuedDelivery(payload);providers++;
    }});
  const queue=queueFor(store);
  t.after(async()=>{hold?.release.resolve();syncHold?.release.resolve();await store.queue.catch(()=>{});await rm(dir,{recursive:true,force:true});});
  return {store,chat,queue,providers:()=>providers,
    idle:()=>{active=false;},
    holdWrite:(ahead=1)=>{hold={at:phase+ahead,started:deferred(),release:deferred()};return hold;},
    failWrite:(ahead,when)=>{fault={at:phase+ahead,when};},
    failSave:(ahead,when)=>{saveAckFault={at:savePhase+ahead,when};},
    holdSync:()=>{syncHold={started:deferred(),release:deferred()};return syncHold;},
    reopen:async()=>{
      await store.queue.catch(()=>{});
      const next=new Store(dir,{workspace:path.join(dir,'workspace'),journal});await next.init();
      const recovered=queueFor(next);recovered.restore(next.state.conversations);return {store:next,queue:recovered};
    }};
}

for(const when of ['before','after'])test('Stop preserves unconfirmed admission after '+when+'-replacement rejection',async t=>{
  const f=await fixture(t),gate=f.holdWrite();f.failWrite(1,when);
  const admitted=assert.rejects(f.queue.enqueue(input(f.chat.id)),/write rejected/);
  await gate.started.promise;const stopped=f.queue.stop(f.chat.id);gate.release.resolve();
  await Promise.all([admitted,stopped]);
  const row=f.queue.view(f.chat.id)[0];assert.equal(row.saveUnconfirmed,true);assert.equal(row.recoveryReason,'save-uncertain');
  await assert.rejects(f.queue.enqueue(input(f.chat.id)),/not confirmed/);
  f.idle();await f.queue.drain(f.chat.id);assert.equal(f.providers(),0);
});

for(const boundary of ['message save','memory sync'])test('Stop during '+boundary+' prevents provider scheduling in the production start boundary',async t=>{
  const f=await fixture(t);await f.queue.enqueue(input(f.chat.id));f.idle();
  const gate=boundary==='message save'?f.holdWrite(2):f.holdSync();
  const drained=assert.rejects(f.queue.drain(f.chat.id),/Stopped before/);
  await gate.started.promise;const stopped=f.queue.stop(f.chat.id);gate.release.resolve();
  await Promise.all([drained,stopped]);assert.equal(f.providers(),0);
  const next=await f.reopen(),row=next.queue.view(f.chat.id)[0];
  assert.equal(row.recovered,true);assert.equal(row.messageSaved,true);assert.equal(row.uncertain,true);
  await next.queue.drain(f.chat.id);assert.equal(f.providers(),0);
});

for(const when of [null,'before','after'])test('return-to-draft and Stop retain recovery through '+(when||'successful')+' persistence',async t=>{
  const f=await fixture(t);await f.queue.enqueue(input(f.chat.id));const gate=f.holdWrite();
  if(when)f.failWrite(1,when);
  const handoff=when?assert.rejects(f.queue.returnToDraft(f.chat.id,'one'),/write rejected/):f.queue.returnToDraft(f.chat.id,'one');
  await gate.started.promise;const stopped=f.queue.stop(f.chat.id);gate.release.resolve();await Promise.all([handoff,stopped]);
  assert.equal(f.queue.view(f.chat.id)[0].recovered,true);f.idle();await f.queue.drain(f.chat.id);assert.equal(f.providers(),0);
  const next=await f.reopen();assert.equal(next.queue.view(f.chat.id).length,1);await next.queue.drain(f.chat.id);assert.equal(f.providers(),0);
});

test('a stale waiting-item return after Stop retains a durable recovery and does not discard it',async t=>{
  const f=await fixture(t);await f.queue.enqueue(input(f.chat.id));
  const stale=f.queue.view(f.chat.id)[0];assert.equal(stale.recovered,false);
  await f.queue.stop(f.chat.id);
  const result=await f.queue.returnToDraft(f.chat.id,stale.id);assert.equal(result.retained,true);
  const next=await f.reopen();assert.equal(next.queue.view(f.chat.id).length,1);
  f.idle();await next.queue.drain(f.chat.id);assert.equal(f.providers(),0);
});

for(const when of ['before','after'])test('uncertain cleanup '+when+' replacement stays reviewable through later admission, delivery and saves',async t=>{
  const f=await fixture(t);await f.queue.enqueue(input(f.chat.id));f.idle();f.failWrite(3,when);
  await assert.rejects(f.queue.drain(f.chat.id),/write rejected/);assert.equal(f.providers(),1);
  await f.queue.enqueue(input(f.chat.id,{queueId:'two',text:'Synthetic newer input'}));await f.queue.drain(f.chat.id);
  assert.equal(f.providers(),2);await f.store.save();
  const next=await f.reopen(),rows=next.queue.view(f.chat.id);
  assert.deepEqual(rows.map(row=>row.id),['one']);assert.equal(rows[0].messageSaved,true);assert.equal(rows[0].uncertain,true);
  await next.queue.drain(f.chat.id);assert.equal(f.providers(),2);
  assert.equal(next.store.conversation(f.chat.id).messages.filter(message=>message.followupQueueId==='one').length,1);
});

for(const operation of ['admission','claim','return'])for(const when of ['before','after'])test('journal '+operation+' '+when+' save acknowledgement never rearms recovered input',async t=>{
  const f=await fixture(t,{journal:true});
  if(operation!=='admission')await f.queue.enqueue(input(f.chat.id));
  f.failSave(1,when);f.idle();
  const action=operation==='admission'?f.queue.enqueue(input(f.chat.id)):operation==='claim'?f.queue.drain(f.chat.id):f.queue.returnToDraft(f.chat.id,'one');
  await assert.rejects(action,/save acknowledgement/);
  await f.queue.drain(f.chat.id);assert.equal(f.providers(),0);
  const next=await f.reopen();
  assert.equal(next.queue.view(f.chat.id).length,operation==='admission'&&when==='before'?0:1);
  await next.queue.drain(f.chat.id);assert.equal(f.providers(),0);
});
