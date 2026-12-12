import test from 'node:test';
import assert from 'node:assert/strict';
import {branchFixture,file,turn} from './support/branch-draft-fixture.mjs';

const drafts={origin:'Origin work',other:'Other work',new:'New chat work'};
const attachments={origin:[file('origin')],other:[file('other')],new:[file('new')]};
const setup=options=>branchFixture({drafts,attachments,...options});
const plain=value=>JSON.parse(JSON.stringify(value));
const destinations=[
 {name:'another chat',run:f=>f.navigate('other')},
 {name:'Settings',run:f=>f.go('settings')},
 {name:'Connections',run:f=>f.go('connections')},
 {name:'new chat',run:f=>f.newChat(false)},
 {name:'private new chat',run:f=>f.newChat(true)},
 {name:'chat away/back round trip',run:async f=>{await f.navigate('other');await f.navigate('origin');}},
 {name:'page away/back round trip',run:f=>{f.go('tools');f.go('chat');}},
 {name:'explicitly reopening the origin',run:f=>f.navigate('origin')}
];
function current(f){return {selected:f.selected(),page:f.page(),private:f.privateDraft()};}
function isolated(f){
 assert.deepEqual(plain(f.backend.conversation('origin')),f.beforeOrigin);
 for(const key of ['origin','other','new']){
  assert.equal(f.store.get(key),drafts[key]);
  assert.deepEqual(f.attachments()[key],attachments[key]);
 }
 assert.equal(f.busy(),'');
 assert.equal(f.calls.filter(call=>call.method==='conversations.branch').length,1);
 assert.equal(f.calls.filter(call=>call.method==='bootstrap').length,1);
 assert.ok(f.calls.every(call=>['conversations.branch','bootstrap','conversations.get'].includes(call.method)),'no send or retry');
}
for(const stage of ['creation','refresh']){
 for(const destination of destinations){
  test('navigation to '+destination.name+' during '+stage+' wins over branch completion',async()=>{
   const f=setup(),pending=f.start();
   if(stage==='refresh'){f.releaseReply();await turn();assert.ok(f.calls.some(c=>c.method==='bootstrap'));}
   await destination.run(f);const chosen=current(f);
   const selectionsBefore=f.selectedSnapshots.length;
   f.releaseReply();f.releaseRefresh();f.releaseGet();await pending;
   assert.deepEqual(current(f),chosen,'completion cannot change the chosen view');
   assert.equal(f.selectedSnapshots.length,selectionsBefore,'no hidden child selection');
   assert.ok(f.data().conversations.some(chat=>chat.id==='child'),'saved branch remains in library');
   assert.equal(f.store.get('child'),'Edited branch prompt');
   assert.deepEqual(f.attachments().child,[file('earlier')]);
   isolated(f);
   await f.navigate('child');
   assert.equal(f.selected(),'child');
   assert.equal(f.page(),'chat');
   assert.equal(f.store.get('child'),'Edited branch prompt','manual opening recovers prefill');
   assert.deepEqual(f.attachments().child,[file('earlier')]);
  });
 }
}
test('normal reply branching selects its child and preserves the complete fork history',async()=>{
 const f=setup(),pending=f.branchAfterReply();f.releaseReply();f.releaseRefresh();f.releaseGet();await pending;
 assert.deepEqual(current(f),{selected:'child',page:'chat',private:false});
 assert.equal(f.store.get('child'),'');assert.equal(f.result().conversation.messages.length,4);
 isolated(f);
});
test('reply branch remains accessible after navigation without creating a prompt or sending',async()=>{
 const f=setup(),pending=f.branchAfterReply();await f.navigate('other');
 f.releaseReply();f.releaseRefresh();f.releaseGet();await pending;
 assert.equal(f.selected(),'other');assert.ok(f.data().conversations.some(chat=>chat.id==='child'));
 assert.equal(f.store.get('child'),'');assert.equal(f.attachments().child,undefined);
 assert.equal(f.result().conversation.messages.length,4);isolated(f);
});
test('navigation during the child detail request remains authoritative',async()=>{
 const f=setup(),pending=f.start();f.releaseReply();f.releaseRefresh();await turn();
 assert.equal(f.selected(),'child');await f.navigate('other');
 f.edit('other','Newer input 🌙\nwith lines');f.attach('other',[file('later')]);
 f.releaseGet();await pending;
 assert.equal(f.selected(),'other');assert.equal(f.page(),'chat');
 assert.equal(f.store.get('other'),'Newer input 🌙\nwith lines');
 assert.deepEqual(f.attachments().other,[file('later')]);
 assert.equal(f.store.get('child'),'Edited branch prompt');
 assert.deepEqual(plain(f.backend.conversation('origin')),f.beforeOrigin);
});
test('typing without navigation still permits normal branch opening',async()=>{
 const f=setup(),pending=f.start();f.edit('origin','Typing while creating');f.attach('origin',[file('later')]);
 f.releaseReply();await turn();f.edit('origin','More typing while refreshing');
 f.releaseRefresh();f.releaseGet();await pending;
 assert.equal(f.selected(),'child');assert.equal(f.store.get('origin'),'More typing while refreshing');
 assert.deepEqual(f.attachments().origin,[file('later')]);
 assert.equal(f.store.get('child'),'Edited branch prompt');
 assert.deepEqual(plain(f.backend.conversation('origin')),f.beforeOrigin);
});
test('failed creation leaves the latest navigation and all drafts intact without retry',async()=>{
 const f=setup({branchFailure:true}),pending=f.start();await f.navigate('other');await pending;
 assert.equal(f.selected(),'other');assert.equal(f.store.get('child'),'');
 assert.equal(f.backend.state.conversations.some(chat=>chat.id==='child'),false);
 assert.deepEqual(f.errors,['Synthetic branch failure']);
 assert.equal(f.calls.filter(call=>call.method==='conversations.branch').length,1);
});
test('failed refresh retains the prepared child and latest view without retry',async()=>{
 const f=setup({refreshFailure:true}),pending=f.start();f.releaseReply();await turn();f.go('settings');
 f.releaseRefresh();await pending;
 assert.deepEqual(current(f),{selected:'origin',page:'settings',private:false});
 assert.equal(f.store.get('child'),'Edited branch prompt');
 assert.deepEqual(f.attachments().child,[file('earlier')]);
 assert.deepEqual(f.errors,['Synthetic refresh failure']);isolated(f);
});
