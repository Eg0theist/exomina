import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Store} from '../desktop/store.mjs';
import {FollowupQueue} from '../desktop/followup-queue.mjs';
import {crashCheckpoint,journalCrashFixture} from './support/journal-crash-fixture.mjs';

const fixture=fileURLToPath(new URL('./support/followup-queue-child.mjs',import.meta.url));
for(const stage of ['admission-saved','claim-saved','message-saved','cleanup-saved'])test('hard termination after '+stage+' reopens the actual journal without automatic delivery',async t=>{
  const { dir, launch } = await journalCrashFixture(t, 'exomina-queue-crash-');
  const worker = launch(fixture, [dir, stage]);
  const checkpoint = await crashCheckpoint(worker, 'stage', stage);
  assert.equal(worker.child.kill('SIGKILL'), true);
  const { code, signal, error } = await worker.closed;
  assert.ifError(error);
  assert.ok(signal || code !== 0, 'termination was not a clean application exit');
  const store=new Store(dir,{workspace:path.join(dir,'workspace'),journal:true});await store.init();
  let deliveries=0;
  const queue=new FollowupQueue({getChat:id=>store.conversation(id),save:()=>store.save({recent:true}),isActive:()=>false,send:async()=>{deliveries++;}});
  assert.deepEqual(queue.restore(store.state.conversations),[]);
  const chat=store.conversation(checkpoint.conversationId),rows=queue.view(chat.id);
  assert.equal(rows.length,stage==='cleanup-saved'?0:1);
  assert.equal(chat.messages.filter(message=>message.followupQueueId==='crash-attempt').length,['message-saved','cleanup-saved'].includes(stage)?1:0);
  if(rows.length){
    assert.equal(rows[0].text,'Synthetic subprocess input 🌙');assert.equal(rows[0].recovered,true);
    assert.equal(rows[0].uncertain,stage!=='admission-saved');
  }
  await queue.drain(chat.id);assert.equal(deliveries,0);
  await store.queue;
});
