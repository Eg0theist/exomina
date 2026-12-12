import test from 'node:test';
import assert from 'node:assert/strict';
import {branchFixture,file,turn} from './support/branch-draft-fixture.mjs';

const plain=value=>JSON.parse(JSON.stringify(value));
const originalDrafts={origin:'Origin follow-up',other:'Unrelated thought',new:'New chat idea'};
const originalAttachments={origin:[file('origin')],other:[file('other')]};
const setup=options=>branchFixture({drafts:originalDrafts,attachments:originalAttachments,...options});
function untouched(f){
 assert.equal(f.store.get('origin'),originalDrafts.origin);
 assert.equal(f.store.get('other'),originalDrafts.other);
 assert.equal(f.store.get('new'),originalDrafts.new);
 assert.deepEqual(f.attachments().origin,originalAttachments.origin);
 assert.deepEqual(f.attachments().other,originalAttachments.other);
 assert.deepEqual(plain(f.backend.conversation('origin')),f.beforeOrigin);
 assert.ok(f.calls.every(call=>['conversations.branch','bootstrap','conversations.get'].includes(call.method)),'no send or retry');
}

test('edited branch is initialized before its composer becomes selected',async()=>{
 const f=setup(),pending=f.start();
 f.releaseReply();f.releaseRefresh();await turn();
 assert.deepEqual(f.selectedSnapshots,[{id:'child',text:'Edited branch prompt',attachments:[file('earlier')]}]);
 assert.equal(f.store.get('child'),'Edited branch prompt');
 assert.deepEqual(f.attachments().child,[file('earlier')]);
 f.releaseGet();await pending;
 assert.equal(f.store.get('child'),'Edited branch prompt');
 assert.deepEqual(f.attachments().child,[file('earlier')]);
 assert.deepEqual(f.calls.map(call=>call.method),['conversations.branch','bootstrap','conversations.get']);
 assert.deepEqual(f.result().conversation.messages.map(message=>message.content),['First question','First answer']);
 assert.deepEqual(f.result().conversation.sessions,{});
 assert.equal(f.errors.length,0);assert.equal(f.busy(),'');untouched(f);
});

for(const scenario of [
 {name:'text edits',text:'Newer typing\n\nCafé 🌙'},
 {name:'attachment replacement',attachments:[file('newer')]},
 {name:'text and attachment edits',text:'Newer combined input',attachments:[file('newer')]},
 {name:'intentional text clearing',text:''},
 {name:'intentional attachment removal',attachments:[]},
 {name:'clearing the entire composer',text:'',attachments:[]}
]){
 test('branch completion preserves '+scenario.name+' during the detail read',async()=>{
  const f=setup(),pending=f.start();f.releaseReply();f.releaseRefresh();await turn();
  assert.equal(f.selected(),'child');
  if(Object.hasOwn(scenario,'text'))f.edit('child',scenario.text);
  if(Object.hasOwn(scenario,'attachments'))f.attach('child',scenario.attachments);
  const text=f.store.get('child'),attachments=f.attachments().child||[];
  f.releaseGet();await pending;
  assert.equal(f.store.get('child'),text);
  assert.deepEqual(f.attachments().child||[],attachments);
  untouched(f);
 });
}

test('failed detail read keeps newer input and reports the error without retrying',async()=>{
 const f=setup({getFailure:true}),pending=f.start();
 f.releaseReply();f.releaseRefresh();await turn();
 f.edit('child','Keep this after read failure');f.attach('child',[file('newer')]);
 f.releaseGet();await pending;
 assert.equal(f.store.get('child'),'Keep this after read failure');
 assert.deepEqual(f.attachments().child,[file('newer')]);
 assert.deepEqual(f.errors,['Synthetic get failure']);assert.equal(f.busy(),'');untouched(f);
});

test('failed branch creation leaves drafts and attachments unchanged',async()=>{
 const f=setup({branchFailure:true});await f.start();
 assert.equal(f.selected(),'origin');assert.equal(f.store.get('child'),'');
 assert.equal(f.attachments().child,undefined);assert.deepEqual(f.errors,['Synthetic branch failure']);
 assert.deepEqual(f.calls.map(call=>call.method),['conversations.branch']);
 assert.equal(f.busy(),'');assert.equal(f.branchEditStates.length,0);untouched(f);
});

test('edits to the origin while branch creation waits stay with their origin',async()=>{
 const f=setup(),pending=f.start();
 f.edit('origin','Origin typing during creation');f.attach('origin',[file('origin-new')]);
 f.releaseReply();f.releaseRefresh();await turn();
 assert.equal(f.store.get('origin'),'Origin typing during creation');
 assert.deepEqual(f.attachments().origin,[file('origin-new')]);
 f.releaseGet();await pending;
 assert.equal(f.store.get('origin'),'Origin typing during creation');
 assert.deepEqual(f.attachments().origin,[file('origin-new')]);
 assert.equal(f.store.get('child'),'Edited branch prompt');
 assert.deepEqual(f.attachments().child,[file('earlier')]);
 assert.equal(f.store.get('other'),originalDrafts.other);
});

test('an already populated child retains both texts and deduplicates attachments',async()=>{
 const f=setup({drafts:{...originalDrafts,child:'Child work already present'},
  attachments:{...originalAttachments,child:[file('newer'),file('earlier')]}}),pending=f.start();
 f.releaseReply();f.releaseRefresh();await turn();f.releaseGet();await pending;
 assert.equal(f.store.get('child'),'Edited branch prompt\n\nChild work already present');
 assert.deepEqual(f.attachments().child,[file('newer'),file('earlier')]);
 untouched(f);
});

test('identical child prefill is not duplicated',async()=>{
 const f=setup({drafts:{...originalDrafts,child:'Edited branch prompt'},
  attachments:{...originalAttachments,child:[file('earlier')]}}),pending=f.start();
 f.releaseReply();f.releaseRefresh();await turn();f.releaseGet();await pending;
 assert.equal(f.store.get('child'),'Edited branch prompt');
 assert.deepEqual(f.attachments().child,[file('earlier')]);untouched(f);
});

test('edits made during refresh survive subsequent selection and detail loading',async()=>{
 const f=setup(),pending=f.start();f.releaseReply();await turn();
 assert.ok(f.calls.some(call=>call.method==='bootstrap'));
 f.edit('child','Changed while refresh waits');f.attach('child',[file('refresh-new')]);
 f.releaseRefresh();await turn();
 assert.equal(f.selected(),'child');
 f.releaseGet();await pending;
 assert.equal(f.store.get('child'),'Changed while refresh waits');
 assert.deepEqual(f.attachments().child,[file('refresh-new')]);untouched(f);
});

test('branch after a reply seeds nothing and leaves later input intact',async()=>{
 const f=setup(),pending=f.branchAfterReply();f.releaseReply();f.releaseRefresh();await turn();
 assert.deepEqual(f.selectedSnapshots,[{id:'child',text:'',attachments:[]}]);
 f.edit('child','New question after the fork');f.attach('child',[file('newer')]);
 f.releaseGet();await pending;
 assert.equal(f.store.get('child'),'New question after the fork');
 assert.deepEqual(f.attachments().child,[file('newer')]);
 assert.equal(f.result().conversation.messages.length,4);untouched(f);
});

test('branch after a reply preserves already present child work',async()=>{
 const f=setup({drafts:{...originalDrafts,child:'Existing question'},
  attachments:{...originalAttachments,child:[file('existing')]}}),pending=f.branchAfterReply();
 f.releaseReply();f.releaseRefresh();await turn();f.releaseGet();await pending;
 assert.equal(f.store.get('child'),'Existing question');
 assert.deepEqual(f.attachments().child,[file('existing')]);untouched(f);
});

test('edited text without original attachments preserves new attachment changes',async()=>{
 const f=setup();f.backend.conversation('origin').messages[2].attachments=[];
 const pending=f.start('  Alternative text\nwith lines  ');
 f.releaseReply();f.releaseRefresh();await turn();
 f.attach('child',[file('newer')]);
 f.releaseGet();await pending;
 assert.equal(f.store.get('child'),'Alternative text\nwith lines');
 assert.deepEqual(f.attachments().child,[file('newer')]);
 assert.equal(f.errors.length,0);
});
