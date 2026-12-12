import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {FollowupQueue} from '../desktop/followup-queue.mjs';
import {UpdateRestartGuard,updateRestartBlockers} from '../desktop/update-restart-guard.mjs';

const turn=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(){
  const chat={id:'synthetic',messages:[]};let replies=1,launches=0,finishes=0;
  const restart=()=>{if(guard.idle)guard.run(chat.id);};
  const queue=new FollowupQueue({getChat:()=>chat,save:async()=>{},isActive:()=>replies>0,
    send:async()=>{replies++;},settled:restart});
  const guard=new UpdateRestartGuard({blockers:()=>updateRestartBlockers({replies,queued:queue.blockingCount}),
    launch:async()=>{launches++;},finish:()=>{finishes++;}});
  return {chat,queue,guard,restart,finishReply:()=>{replies--;},counts:()=>({launches,finishes})};
}

test('approved restart retries after the final reply drains an empty queue',async()=>{
  const f=fixture();f.finishReply();
  const drain=f.queue.drain(f.chat.id);
  f.restart(); // Production ordering: drain starts before the idle check.
  assert.deepEqual(f.guard.status().blockers.map(item=>item.kind),['queued']);
  assert.equal(f.counts().launches,0);
  await drain;await turn();
  assert.deepEqual(f.counts(),{launches:1,finishes:1});
});

test('queue settlement does not interrupt a queued reply that has just started',async()=>{
  const f=fixture();await f.queue.enqueue({conversationId:f.chat.id,text:'User follow-up',provider:'fixture',attachments:[]});
  f.finishReply();const drain=f.queue.drain(f.chat.id);f.restart();
  await drain;await turn();
  assert.equal(f.counts().launches,0);
  assert.deepEqual(f.guard.status().blockers.map(item=>item.kind),['replies']);
  f.finishReply();await f.queue.drain(f.chat.id);await turn();
  assert.deepEqual(f.counts(),{launches:1,finishes:1});
});

test('only the last serialized queue operation releases the gate',async()=>{
  const f=fixture();let finish;
  f.finishReply();const pending=new Promise(resolve=>{finish=resolve;});
  const first=f.queue.serialize(f.chat.id,()=>pending);
  const last=f.queue.drain(f.chat.id);f.restart();
  await turn();assert.equal(f.counts().launches,0);
  finish();await first;await last;await turn();
  assert.deepEqual(f.counts(),{launches:1,finishes:1});
});

test('a failed queue operation releases its reservation and notifies the restart gate',async()=>{
  const f=fixture();f.finishReply();
  await assert.rejects(f.queue.serialize(f.chat.id,()=>{throw Error('synthetic queue failure');}),/synthetic queue failure/);
  await turn();assert.deepEqual(f.counts(),{launches:1,finishes:1});
});

test('the desktop wires queue settlement to the approved restart check',async()=>{
  const main=await readFile(new URL('../desktop/main.mjs',import.meta.url),'utf8');
  assert.match(main,/new FollowupQueue\(\{[\s\S]*?settled:restartWhenIdle/);
});
