import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../desktop/store.mjs';
import {FollowupQueue} from '../desktop/followup-queue.mjs';

const payload=(id,extra={})=>({conversationId:id,text:'Synthetic waiting input 🌙',provider:'fixture',model:'sample-model',effort:'high',speed:'normal',attachments:['file-one'],queueId:'synthetic-q1',...extra});
async function fixture(t,{journal=false}={}){
  const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-queue-restart-'));
  const store=new Store(dir,{workspace:path.join(dir,'workspace'),journal});await store.init();
  const chat=store.create('fixture');await store.save();
  const sent=[],events=[],files={'file-one':{uploadId:'file-one',name:'sample.txt',kind:'file',bytes:12}};
  let active=true;
  const queueFor=current=>new FollowupQueue({getChat:id=>current.conversation(id),save:()=>current.save({recent:true}),send:async value=>{sent.push(value);},isActive:()=>active,emit:event=>events.push(event),attachment:id=>files[id]||null});
  const queue=queueFor(store);
  t.after(async()=>{await store.queue.catch(()=>{});await rm(dir,{recursive:true,force:true});});
  return {dir,store,chat,queue,sent,events,files,queueFor,setActive:value=>{active=value;},reopen:async()=>{
    await store.queue.catch(()=>{});
    const next=new Store(dir,{workspace:path.join(dir,'workspace'),journal});await next.init();
    const recovered=queueFor(next);recovered.restore(next.state.conversations);return {store:next,queue:recovered};
  }};
}

test('same-session queued input waits for the active reply and drains once',async t=>{
  const f=await fixture(t);await f.queue.enqueue(payload(f.chat.id));
  await f.queue.drain(f.chat.id);assert.equal(f.sent.length,0);
  f.setActive(false);await f.queue.drain(f.chat.id);
  assert.equal(f.sent.length,1);assert.equal(f.sent[0].text,payload(f.chat.id).text);
  assert.equal(f.queue.view(f.chat.id).length,0);
});

for(const journal of [false,true])test('reopen retains queued input for explicit review, journal='+journal,async t=>{
  const f=await fixture(t,{journal}),input=payload(f.chat.id);
  await f.queue.enqueue(input);
  const next=await f.reopen(),rows=next.queue.view(f.chat.id);
  assert.equal(rows.length,1,'acknowledged queued input must survive reopening');
  assert.equal(rows[0].text,input.text);assert.equal(rows[0].recovered,true);
  assert.deepEqual(rows[0].attachments,[f.files['file-one']]);
  f.setActive(false);await next.queue.drain(f.chat.id);assert.equal(f.sent.length,0,'boot recovery must not send');
});

test('missing recovered attachment references are disclosed without removing the queued input',async t=>{
  const f=await fixture(t);await f.queue.enqueue(payload(f.chat.id));
  delete f.files['file-one'];
  const next=await f.reopen(),row=next.queue.view(f.chat.id)[0];
  assert.ok(row,'recovery entry remains');
  assert.deepEqual(row.missingAttachments,['file-one']);assert.deepEqual(row.attachments,[]);
});

test('duplicate admission IDs represent one queued attempt',async t=>{
  const f=await fixture(t),input=payload(f.chat.id);
  const a=await f.queue.enqueue(input),b=await f.queue.enqueue(input);
  assert.equal(a.queued,b.queued);assert.equal(f.queue.view(f.chat.id).length,1);
});

test('temporary queued input remains absent from saved library generations',async t=>{
  const f=await fixture(t),chat=f.store.create('fixture',{isPrivate:true});
  await f.queue.enqueue(payload(chat.id));
  const next=await f.reopen();
  assert.equal(next.store.state.conversations.some(item=>item.id===chat.id),false);
  assert.deepEqual(next.queue.view(chat.id),[]);
});

test('explicit removal remains removed after reopening',async t=>{
  const f=await fixture(t);await f.queue.enqueue(payload(f.chat.id));
  assert.equal((await f.queue.remove(f.chat.id,'synthetic-q1')).removed,true);
  const next=await f.reopen();assert.deepEqual(next.queue.view(f.chat.id),[]);
});
