import test from 'node:test';
import assert from 'node:assert/strict';
import {FollowupQueue} from '../desktop/followup-queue.mjs';
import {returnQueuedFollowup,queuedFollowupStatus} from '../src/queued-followups.js';
import {createDraftStore,updateDraft} from '../src/chat-drafts.js';

const file=id=>({uploadId:id,name:id+'.txt',kind:'file',bytes:12});
const turn=()=>new Promise(setImmediate);
async function fixture({drafts={},held=false,failure=null,files={'one':file('one')}}={}){
  const chats=new Map(['origin','other'].map(id=>[id,{id,messages:[]}]));
  const store=createDraftStore(),events=[],calls=[],sent=[],errors=[],responses=[];
  let attachments={},active=true;
  store.update({...drafts});
  const queue=new FollowupQueue({getChat:id=>{const chat=chats.get(id);if(!chat)throw Error('Chat not found');return chat;},save:async()=>{},isActive:()=>active,send:async payload=>sent.push(payload),emit:event=>events.push(event),attachment:id=>files[id]||null});
  await queue.enqueue({conversationId:'origin',queueId:'q1',text:'Queued text',provider:'fixture',attachments:['one']});
  async function invoke(method,payload){
    calls.push({method,...payload});
    if(failure)throw Error(failure);
    const result=method==='chat.queue.copy'?await queue.copy(payload.conversationId,payload.id):method==='chat.queue.discard'?await queue.remove(payload.conversationId,payload.id,{heldOnly:true}):await queue.returnToDraft(payload.conversationId,payload.id);
    if(!held||method==='chat.queue.discard')return result;
    return new Promise((resolve,reject)=>responses.push({result,resolve:()=>resolve(result),reject}));
  }
  const render=(id='origin')=>item=>returnQueuedFollowup({invoke,conversationId:id,item,setDrafts:store.update,setAttachments:change=>{attachments=change(attachments);}}).catch(error=>errors.push(error.message));
  return {queue,store,events,calls,sent,errors,responses,files,render,item:()=>queue.view('origin')[0],
    attachments:()=>attachments,setAttachments:value=>{attachments=value;},
    edit:(id,text)=>store.update(previous=>updateDraft(previous,id,text)),
    drain:async()=>{active=false;await queue.drain('origin');}};
}

test('queue service removes only the named item, preserving other chats and repeat acknowledgements',async()=>{
  const f=await fixture();
  await f.queue.enqueue({conversationId:'origin',queueId:'q2',text:'Second',provider:'fixture'});
  await f.queue.enqueue({conversationId:'other',queueId:'q1',text:'Other',provider:'fixture'});
  assert.equal((await f.queue.remove('origin','missing')).removed,false);
  assert.equal((await f.queue.remove('origin','q1')).removed,true);
  assert.deepEqual(f.queue.view('origin').map(item=>item.id),['q2']);
  assert.equal(f.queue.view('other')[0].text,'Other');
  assert.equal((await f.queue.remove('origin','q1')).removed,false);
  await f.queue.remove('origin','q2');assert.equal(f.queue.has('origin'),false);
});

test('returning a waiting follow-up preserves newer text and attachments and never sends',async()=>{
  const f=await fixture({drafts:{origin:'Newer draft',other:'Elsewhere'}});
  f.setAttachments({origin:[file('two')],other:[file('other')]});
  await f.render()(f.item());
  assert.equal(f.store.get('origin'),'Queued text\n\nNewer draft');
  assert.equal(f.store.get('other'),'Elsewhere');
  assert.deepEqual(f.attachments(),{origin:[file('two'),file('one')],other:[file('other')]});
  // Safely in the draft, so the held copy is cleared.
  assert.equal(f.sent.length,0);assert.equal(f.queue.view('origin').length,0);
});

test('empty, whitespace and identical draft returns keep established merge rules',async()=>{
  for(const text of ['', ' \n ', 'Queued text']){
    const f=await fixture({drafts:{origin:text}});await f.render()(f.item());
    assert.equal(f.store.get('origin'),'Queued text');
  }
});

test('typing and attachment changes during removal acknowledgement belong to the origin after navigation',async()=>{
  const f=await fixture({held:true,drafts:{origin:'Before',other:'Elsewhere'}});
  const promise=f.render()(f.item());await turn();assert.equal(f.responses.length,1);
  f.edit('origin','Typed while waiting');f.edit('other','Destination draft');
  f.setAttachments({origin:[file('two')],other:[file('destination')]});
  f.responses[0].resolve();await promise;
  assert.equal(f.store.get('origin'),'Queued text\n\nTyped while waiting');
  assert.equal(f.store.get('other'),'Destination draft');
  assert.deepEqual(f.attachments(),{origin:[file('two'),file('one')],other:[file('destination')]});
});

test('attachment-only return preserves existing text and deduplicates attachments',async()=>{
  const f=await fixture({drafts:{origin:'Existing'}});
  await f.queue.remove('origin','q1');
  await f.queue.enqueue({conversationId:'origin',queueId:'only-file',text:'',provider:'fixture',attachments:['one']});
  f.setAttachments({origin:[file('one')]});
  await f.render()(f.item());
  assert.equal(f.store.get('origin'),'Existing');assert.deepEqual(f.attachments().origin,[file('one')]);
});

test('already claimed and missing queue items never reappear in the draft',async()=>{
  const f=await fixture({drafts:{origin:'Current'}}),item=f.item();
  await f.drain();await f.render()(item);await f.render()(item);
  assert.equal(f.sent.length,1);assert.equal(f.store.get('origin'),'Current');
  assert.deepEqual(f.attachments(),{});
});

test('concurrent repeated removals restore once in either response order',async()=>{
  for(const order of [[0,1],[1,0]]){
    const f=await fixture({held:true,drafts:{origin:'Newer'}}),item=f.item(),remove=f.render();
    const first=remove(item),second=remove(item);await turn();
    assert.deepEqual(f.responses.map(response=>response.result.removed),[true,false]);
    f.responses[order[0]].resolve();f.responses[order[1]].resolve();await Promise.all([first,second]);
    assert.equal(f.store.get('origin'),'Queued text\n\nNewer');
    assert.deepEqual(f.attachments().origin,[file('one')]);assert.equal(f.sent.length,0);
  }
});

test('rejected removals retain queue and drafts without retries',async()=>{
  const f=await fixture({failure:'Synthetic failure',drafts:{origin:'Draft'}});
  await f.render()(f.item());
  assert.equal(f.store.get('origin'),'Draft');assert.deepEqual(f.attachments(),{});
  assert.equal(f.queue.view('origin').length,1);assert.deepEqual(f.errors,['Synthetic failure']);assert.equal(f.calls.length,1);
});

test('lost removal reply does not guess or automatically resend',async()=>{
  const f=await fixture({held:true,drafts:{origin:'Draft'}});
  const promise=f.render()(f.item());await turn();
  f.responses[0].reject(Error('Synthetic lost reply'));await promise;
  assert.equal(f.store.get('origin'),'Draft');assert.deepEqual(f.attachments(),{});
  assert.equal(f.queue.view('origin').length,1);assert.equal(f.queue.view('origin')[0].recovered,true);assert.equal(f.sent.length,0);assert.equal(f.calls.length,1);
});

test('recovered copy remains held through lost replies and preserves newer drafts after navigation',async()=>{
  const f=await fixture({held:true,drafts:{origin:'Draft',other:'Other'}});
  await f.queue.stop('origin');const item=f.item(),copy=f.render();
  let promise=copy(item);await turn();f.responses[0].reject(Error('Lost copy reply'));await promise;
  assert.equal(f.queue.view('origin').length,1);assert.equal(f.store.get('origin'),'Draft');
  promise=copy(item);await turn();f.edit('origin','New draft');f.edit('other','New destination');
  f.responses[1].resolve();await promise;
  assert.equal(f.store.get('origin'),'Queued text\n\nNew draft');assert.equal(f.store.get('other'),'New destination');
  assert.equal(f.queue.view('origin').length,1);assert.equal(f.sent.length,0);
  await f.drain();assert.equal(f.sent.length,0);
});

test('unavailable attachment IDs survive copying and can never be silently dropped',async()=>{
  const f=await fixture();await f.queue.stop('origin');delete f.files.one;
  await f.render()(f.item());
  assert.equal(f.attachments().origin[0].uploadId,'one');
  assert.equal(f.attachments().origin[0].unavailable,true);
  assert.equal(f.queue.view('origin')[0].missingAttachments.length,1);
});

test('older host acknowledgements preserve exact Unicode input and do not send',async()=>{
  const text=' \n🔎 line one\nline two\u0000\uD800 ',store=createDraftStore();store.update({origin:'d'.repeat(100001)});
  let attachments={};
  await returnQueuedFollowup({invoke:async()=>({queue:[]}),conversationId:'origin',item:{id:'old',text,attachments:[file('one')]},setDrafts:store.update,setAttachments:change=>{attachments=change(attachments);}});
  assert.equal(store.get('origin'),text+'\n\n'+'d'.repeat(100001));assert.deepEqual(attachments.origin,[file('one')]);
});

test('queue status distinguishes normal waiting, held recovery and ambiguous starts',()=>{
  assert.match(queuedFollowupStatus({}),/sends when/);
  assert.match(queuedFollowupStatus({recovered:true}),/will not send automatically/);
  assert.match(queuedFollowupStatus({recovered:true,uncertain:true}),/may already have started/);
});

test('returning an ordinary waiting follow-up fills the draft and clears its held copy',async()=>{
  const f=await fixture();
  await f.render()(f.item());await turn();
  assert.deepEqual(f.errors,[]);
  assert.equal(f.store.get('origin'),'Queued text');assert.equal(f.attachments().origin.length,1);
  assert.deepEqual(f.calls.map(call=>call.method),['chat.unqueue','chat.queue.discard']);
  assert.equal(f.queue.view('origin').length,0);
  await f.drain();assert.equal(f.sent.length,0);
});

test('a recovered follow-up copy is not discarded automatically',async()=>{
  const f=await fixture();await f.queue.stop('origin');
  await f.render()(f.item());await turn();
  assert.deepEqual(f.calls.map(call=>call.method),['chat.queue.copy']);
  assert.equal(f.queue.view('origin').length,1);
});

test('a lost return reply keeps the held copy for review',async()=>{
  const f=await fixture({held:true});
  const pending=f.render()(f.item());await turn();
  f.responses[0].reject(Error('reply lost'));await pending;
  assert.deepEqual(f.calls.map(call=>call.method),['chat.unqueue']);
  assert.equal(f.queue.view('origin').length,1);assert.equal(f.queue.view('origin')[0].recovered,true);
});
