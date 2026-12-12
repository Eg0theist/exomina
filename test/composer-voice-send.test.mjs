import test from 'node:test';
import assert from 'node:assert/strict';
import {composerFixture,file} from './support/composer-send-fixture.mjs';

function setup(options={}){
 const f=composerFixture(options),key=options.id===null?'new':options.id||'origin';
 f.text(key,'  Submitted message  ');
 f.attach(key,[file('submitted')]);
 return {...f,key};
}

test('Send consumes its snapshot before voice shutdown and dispatches only after it',async()=>{
 const f=setup(),pending=f.render().send();
 assert.equal(f.store.get(f.key),'','submitted draft is consumed synchronously');
 assert.deepEqual(f.attachments()[f.key],[]);
 assert.equal(f.sends().length,0,'voice must stop before dispatch');
 f.shutdown.resolve();await pending;
 assert.equal(f.sends().length,1);
 assert.equal(f.sends()[0].text,'Submitted message');
 assert.deepEqual(f.sends()[0].attachments,['submitted']);
 assert.equal(f.calls[0].method,'voice.stop');
});

for(const options of [{id:'origin'},{id:'origin',running:true},{id:null}]){
 const label=options.id===null?'new':options.running?'running':'existing';
 test(label+' chat retains text and attachments added during voice shutdown',async()=>{
  const f=setup(options),pending=f.render().send();
  // New-chat sends select a pending chat synchronously, as ordinary sends do.
  const editingKey=f.selected()||'new';
  f.text(editingKey,'Newer typing');f.attach(editingKey,[file('newer')]);
  f.shutdown.resolve();await pending;
  const destination=options.id===null?'created':'origin';
  assert.equal(f.store.get(destination),'Newer typing');
  assert.deepEqual(f.attachments()[destination],[file('newer')]);
  assert.equal(f.sends().length,1);
  assert.equal(f.sends()[0].text,'Submitted message');
  assert.deepEqual(f.sends()[0].attachments,['submitted']);
 });
}

test('navigation during voice shutdown is not replaced by the earlier Send',async()=>{
 for(const id of ['origin',null]){
  const f=setup({id}),pending=f.render().send();
  f.navigate('other');f.text('other','Elsewhere');f.attach('other',[file('elsewhere')]);
  f.shutdown.resolve();await pending;
  assert.equal(f.selected(),'other');
  assert.equal(f.store.get('other'),'Elsewhere');
  assert.deepEqual(f.attachments().other,[file('elsewhere')]);
  assert.equal(f.sends().length,1);
  assert.equal(f.sends()[0].conversationId,id||undefined);
 }
});

test('returning to a newer new-chat draft during shutdown preserves selection and work',async()=>{
 const f=setup({id:null}),pending=f.render().send();
 f.navigate(null);f.text('new','Different new task');f.attach('new',[file('different')]);
 f.shutdown.resolve();await pending;
 assert.equal(f.selected(),null);
 assert.equal(f.store.get('new'),'Different new task');
 assert.deepEqual(f.attachments().new,[file('different')]);
 assert.equal(f.sends().length,1);
});

test('an unchanged repeated Send during shutdown cannot resubmit the consumed draft',async()=>{
 const f=setup({running:true}),first=f.render().send(),second=f.render().send();
 f.shutdown.resolve();await Promise.all([first,second]);
 assert.equal(f.sends().length,1);
 assert.equal(f.calls.filter(item=>item.method==='voice.stop').length,1);
});

test('a rejected send restores the submitted snapshot beside edits made during shutdown',async()=>{
 for(const options of [{id:'origin'},{id:'origin',running:true},{id:null}]){
  const f=setup({...options,sendFailure:'Synthetic send failure'}),pending=f.render().send();
  const editingKey=f.selected()||'new';
  f.text(editingKey,'Newer typing');f.attach(editingKey,[file('newer')]);
  f.shutdown.resolve();await pending;
  assert.equal(f.store.get(f.key),'Submitted message\n\nNewer typing');
  assert.deepEqual(f.attachments()[f.key],[file('submitted'),file('newer')]);
  assert.equal(f.sends().length,1);
  assert.ok(f.errors.includes('Synthetic send failure'));
 }
});

test('a shutdown rejection is handled as a failed send and preserves the draft',async()=>{
 const f=setup(),render=f.render();
 render.context.voice.stop=()=>Promise.reject(Error('Synthetic shutdown failure'));
 await render.send();
 assert.equal(f.sends().length,0);
 assert.equal(f.store.get('origin'),'Submitted message');
 assert.deepEqual(f.attachments().origin,[file('submitted')]);
 assert.ok(f.errors.includes('Synthetic shutdown failure'));
});

test('ordinary sends keep existing behavior without a voice shutdown',async()=>{
 for(const options of [{id:'origin'},{id:'origin',running:true},{id:null}]){
  const f=setup({...options,voiceActive:false});
  await f.render({active:false}).send();
  assert.equal(f.sends().length,1);assert.equal(f.calls.length,1);
  assert.equal(f.store.get(f.key),'');
  assert.equal(f.sends()[0].text,'Submitted message');
 }
});

test('dictated sends bypass shutdown and use their explicit text',async()=>{
 const f=setup(),render=f.render({dictated:'  Spoken message  '});
 await render.send();
 assert.equal(f.calls.length,1);assert.equal(f.sends().length,1);
 assert.equal(f.sends()[0].text,'Spoken message');
});

test('later edits while chat.send itself is pending remain separate from the snapshot',async()=>{
 const f=setup({holdSend:true}),pending=f.render().send();
 f.shutdown.resolve();
 await new Promise(resolve=>setImmediate(resolve));
 f.text('origin','Typed after shutdown');f.attach('origin',[file('later')]);
 assert.equal(f.sends().length,1);
 f.response.resolve({conversationId:'origin'});await pending;
 assert.equal(f.store.get('origin'),'Typed after shutdown');
 assert.deepEqual(f.attachments().origin,[file('later')]);
});


test('attachment-only Send across rerenders consumes the original files once',async()=>{
 const f=setup({running:true});f.text('origin','');
 const first=f.render().send(),second=f.render().send();
 f.attach('origin',[file('newer')]);
 f.shutdown.resolve();await Promise.all([first,second]);
 assert.equal(f.sends().length,1);
 assert.equal(f.sends()[0].text,'');
 assert.deepEqual(f.sends()[0].attachments,['submitted']);
 assert.deepEqual(f.attachments().origin,[file('newer')]);
});

test('text-only repeated Send from one render cannot resend the consumed text',async()=>{
 const f=setup({running:true});f.attach('origin',[]);
 const send=f.render().send,first=send(),second=send();
 f.shutdown.resolve();await Promise.all([first,second]);
 assert.equal(f.sends().length,1);
 assert.equal(f.sends()[0].text,'Submitted message');
});

test('new-chat failure merges pending and new-chat work without changing newer navigation',async()=>{
 const f=setup({id:null,sendFailure:'Synthetic new-chat failure'}),pending=f.render().send();
 const pendingKey=f.selected();
 f.text(pendingKey,'Pending follow-up');f.attach(pendingKey,[file('pending'),file('shared')]);
 f.navigate(null);f.text('new','Different new task');f.attach('new',[file('shared'),file('new')]);
 f.text('other','Unrelated');f.attach('other',[file('other')]);
 f.shutdown.resolve();await pending;
 assert.equal(f.selected(),null);
 assert.equal(f.store.get('new'),'Submitted message\n\nPending follow-up\n\nDifferent new task');
 assert.equal(f.store.get(pendingKey),'');
 assert.equal(f.store.get('other'),'Unrelated');
 assert.deepEqual(f.attachments().new,[file('submitted'),file('pending'),file('shared'),file('new')]);
 assert.equal(f.attachments()[pendingKey],undefined);
 assert.deepEqual(f.attachments().other,[file('other')]);
 assert.ok(!f.data().conversations.some(chat=>chat.id===pendingKey));
});

test('confirmed-chat migration preserves already present destination drafts',async()=>{
 const f=setup({id:null}),pending=f.render().send(),key=f.selected();
 f.text(key,'Pending thought');f.attach(key,[file('pending')]);
 f.text('created','Destination thought');f.attach('created',[file('destination')]);
 f.shutdown.resolve();await pending;
 assert.equal(f.selected(),'created');
 assert.equal(f.store.get('created'),'Pending thought\n\nDestination thought');
 assert.equal(f.store.get(key),'');
 assert.deepEqual(f.attachments().created,[file('destination'),file('pending')]);
 assert.equal(f.attachments()[key],undefined);
});

test('real VoiceSession.stop ignores transcripts from the stopped session during the wait',async()=>{
 const f=setup(),pending=f.render().send();
 f.text('origin','Newer typing');
 f.session.receive({type:'voice.event',sessionId:'synthetic-voice',event:{type:'transcript',text:'Late recognition'}});
 assert.equal(f.session.mode,'');
 assert.equal(f.store.get('origin'),'Newer typing');
 f.shutdown.resolve();await pending;
 assert.equal(f.sends()[0].text,'Submitted message');
 assert.equal(f.store.get('origin'),'Newer typing');
});

test('a shutdown callback that appends text cannot change the consumed outgoing payload',async()=>{
 const f=setup(),render=f.render();
 const stop=render.context.voice.stop;
 render.context.voice.stop=async()=>{f.text('origin','Final callback text');await stop();};
 const pending=render.send();
 f.shutdown.resolve();await pending;
 assert.equal(f.sends()[0].text,'Submitted message');
 assert.equal(f.store.get('origin'),'Final callback text');
});

test('failed sends preserve selection made while shutdown was pending',async()=>{
 for(const options of [{id:'origin'},{id:'origin',running:true},{id:null}]){
  const f=setup({...options,sendFailure:'Synthetic failure'}),pending=f.render().send();
  f.navigate('other');f.text('other','New location');
  f.shutdown.resolve();await pending;
  assert.equal(f.selected(),'other');
  assert.equal(f.store.get('other'),'New location');
  assert.equal(f.store.get(f.key),'Submitted message');
  assert.deepEqual(f.attachments()[f.key],[file('submitted')]);
 }
});
