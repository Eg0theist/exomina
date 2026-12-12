import test from 'node:test';
import assert from 'node:assert/strict';
import {temporaryDirectory} from './support/temporary-directory.mjs';
import {MemoryStore} from '../desktop/memory.mjs';
import {memoryAddFixture,event} from './support/memory-add-fixture.mjs';

const setup=options=>{const f=memoryAddFixture(options);f.open();f.change('First memory');return f;};
async function accept(f,submission){for(const request of f.requests)request.resolve();await submission.pending;f.render();}
function acceptedOriginal(f){
 assert.deepEqual(f.calls,[{method:'memory.add',payload:{text:'First memory'}}]);
 assert.deepEqual(f.data().memories.map(note=>note.text),['First memory']);
 assert.deepEqual(f.events,[{type:'state.changed'}]);assert.equal(f.refreshes.length,1);
 assert.equal(f.errors.length,0);assert.equal(f.view().busyAction,'');
}

for(const isWeb of [false,true]){
 test('unchanged '+(isWeb?'web':'desktop')+' submission saves the trimmed snapshot and closes',async()=>{
  const f=setup({isWeb});f.change('  First memory  ');f.setSearch('old filter');
  const submission=f.submit();assert.equal(submission.event.prevented,1);
  assert.equal(f.view().saveDisabled,true);assert.equal(f.view().addingMemory,true);
  await accept(f,submission);
  assert.equal(f.view().memoryDraft,'');assert.equal(f.view().addingMemory,false);
  assert.equal(f.view().memoryQuery,'');assert.equal(f.view().memorySearchQuery,'');assert.equal(f.view().memoryResults,null);
  assert.equal(f.notices.at(-1),isWeb?'Memory saved in your private workspace.':'Memory saved on this device.');
  acceptedOriginal(f);
 });
}

for(const [name,text] of [
 ['different text','Newer memory draft'],['intentional clearing',''],['whitespace','  \t  '],
 ['padded submitted text','  First memory  '],['Unicode','Newer café 👋'],
 ['multiline draft','Next line\nKeep editing'],['oversized unsent draft','x'.repeat(600)]
]){
 test('successful save retains newer '+name+' and keeps the editor open',async()=>{
  const f=setup(),submission=f.submit();f.change(text);
  await accept(f,submission);
  assert.equal(f.view().memoryDraft,text);assert.equal(f.view().addingMemory,true);
  assert.equal(f.view().saveDisabled,!text.trim()||Buffer.byteLength(text.replace(/\s*[\r\n]+\s*/g,' ').trim())>512);
  acceptedOriginal(f);
 });
}

test('edited-away-and-back identical text is a newer draft',async()=>{
 const f=setup(),submission=f.submit();f.change('Other memory');f.change('First memory');
 await accept(f,submission);
 assert.equal(f.view().memoryDraft,'First memory');assert.equal(f.view().addingMemory,true);acceptedOriginal(f);
});

test('an edit before rerender is protected from the old completion',async()=>{
 const f=setup(),submission=f.submit();f.change('Newer input before commit',{rerender:false});
 await accept(f,submission);
 assert.equal(f.view().memoryDraft,'Newer input before commit');assert.equal(f.view().addingMemory,true);acceptedOriginal(f);
});

for(const close of ['close','cancel','backdrop']){
 for(const open of ['open','firstOpen']){
  test(close+' then '+open+' protects a newer modal session even without text edits',async()=>{
   const f=setup(),submission=f.submit();f[close]();assert.equal(f.view().addingMemory,false);f[open]();
   await accept(f,submission);
   assert.equal(f.view().memoryDraft,'First memory');assert.equal(f.view().addingMemory,true);acceptedOriginal(f);
  });
 }
}

test('closing during a save preserves the draft and a later memory search',async()=>{
 const f=setup(),submission=f.submit();f.close();f.setSearch('new filter');
 await accept(f,submission);
 assert.equal(f.view().memoryDraft,'First memory');assert.equal(f.view().addingMemory,false);
 assert.equal(f.view().memoryQuery,'new filter');assert.equal(f.view().memorySearchQuery,'new filter');
 assert.equal(f.view().memoryResults[0].text,'new filter');acceptedOriginal(f);
});

test('clicking inside the backdrop content does not change ownership or stop normal completion',async()=>{
 const f=setup(),submission=f.submit();f.backdrop({outside:false});
 await accept(f,submission);
 assert.equal(f.view().memoryDraft,'');assert.equal(f.view().addingMemory,false);acceptedOriginal(f);
});

test('one captured form handler admits only one pending save',async()=>{
 const f=setup(),submit=f.view().submit,e1=event(),e2=event();
 const pending1=submit(e1),pending2=submit(e2),admitted=f.requests.length;
 for(const request of f.requests)request.resolve();
 await Promise.all([pending1,pending2]);f.render();
 assert.equal(admitted,1);assert.equal(e1.prevented,1);assert.equal(e2.prevented,1);acceptedOriginal(f);
});

test('rerenders and newer typing cannot admit a second pending submission',async()=>{
 const f=setup(),first=f.submit();f.change('Next memory');
 const second=f.submit(),admitted=f.requests.length;
 for(const request of f.requests)request.resolve();
 await Promise.all([first.pending,second.pending]);f.render();
 assert.equal(admitted,1);assert.equal(f.view().memoryDraft,'Next memory');assert.equal(f.view().addingMemory,true);
 acceptedOriginal(f);
 const next=f.submit();assert.equal(f.requests.length,2);f.requests[1].resolve();await next.pending;
 assert.deepEqual(f.calls.map(call=>call.payload.text),['First memory','Next memory']);
 assert.deepEqual(f.data().memories.map(note=>note.text),['First memory','Next memory']);
 assert.equal(f.view().memoryDraft,'');assert.equal(f.view().addingMemory,false);
});

test('a failed save keeps the current input and permits an explicit retry',async()=>{
 const f=setup(),submission=f.submit();f.change('Retry this newer input');
 f.requests[0].reject(Error('Synthetic storage failure'));await submission.pending;f.render();
 assert.equal(f.view().memoryDraft,'Retry this newer input');assert.equal(f.view().addingMemory,true);
 assert.equal(f.view().saveDisabled,false);assert.equal(f.calls.length,1);
 assert.deepEqual(f.errors,['Synthetic storage failure']);assert.equal(f.events.length,0);
 assert.equal(f.notices.length,0);assert.equal(f.refreshes.length,0);
 const retry=f.submit();f.requests[1].resolve();await retry.pending;
 assert.deepEqual(f.calls.map(call=>call.payload.text),['First memory','Retry this newer input']);
 assert.deepEqual(f.data().memories.map(note=>note.text),['Retry this newer input']);
 assert.equal(f.view().memoryDraft,'');assert.equal(f.view().addingMemory,false);
});

test('a rejected save cannot close a reopened edited dialog',async()=>{
 const f=setup(),submission=f.submit();f.cancel();f.firstOpen();f.change('New session');
 f.requests[0].reject(Error('Synthetic storage failure'));await submission.pending;
 assert.equal(f.view().memoryDraft,'New session');assert.equal(f.view().addingMemory,true);
 assert.deepEqual(f.errors,['Synthetic storage failure']);assert.equal(f.calls.length,1);
});

for(const text of ['', ' \n\t ', 'x'.repeat(513), 'é'.repeat(257)]){
 test('blank or over-byte-limit input cannot submit ('+Buffer.byteLength(text)+' bytes)',async()=>{
  const f=setup();f.change(text);assert.equal(f.view().saveDisabled,true);
  const submission=f.submit();await submission.pending;
  assert.equal(submission.event.prevented,1);assert.equal(f.calls.length,0);
  assert.equal(f.view().memoryDraft,text);assert.equal(f.view().addingMemory,true);
  assert.equal(f.events.length,0);assert.equal(f.refreshes.length,0);
 });
}

test('exact 512-byte Unicode input still saves',async()=>{
 const f=setup();f.change('é'.repeat(256));assert.equal(f.view().saveDisabled,false);
 const submission=f.submit();await accept(f,submission);
 assert.equal(f.calls[0].payload.text,'é'.repeat(256));assert.equal(f.data().memories[0].text,'é'.repeat(256));
 assert.equal(f.view().memoryDraft,'');assert.equal(f.view().addingMemory,false);
});

test('a reopened editor stays intact while the successful save awaits refresh',async()=>{
 const f=setup(),refresh=f.holdRefresh(),submission=f.submit();f.requests[0].resolve();
 await f.settle();assert.equal(f.view().addingMemory,false);assert.equal(f.refreshes.length,1);
 f.firstOpen();f.change('New input during refresh');
 const blocked=f.submit(),admitted=f.requests.length;
 for(const request of f.requests)request.resolve();
 refresh.release();await Promise.all([submission.pending,blocked.pending]);f.render();
 assert.equal(admitted,1);assert.equal(f.view().memoryDraft,'New input during refresh');
 assert.equal(f.view().addingMemory,true);assert.equal(f.view().saveDisabled,false);acceptedOriginal(f);
});

test('refresh failure after acceptance preserves later edits without an automatic retry',async()=>{
 const f=setup();f.failRefresh();const submission=f.submit();f.change('Keep after refresh failure');
 await accept(f,submission);
 assert.equal(f.view().memoryDraft,'Keep after refresh failure');assert.equal(f.view().addingMemory,true);
 assert.deepEqual(f.data().memories.map(note=>note.text),['First memory']);
 assert.equal(f.calls.length,1);assert.deepEqual(f.errors,['Synthetic refresh failure']);
 assert.equal(f.view().busyAction,'');assert.equal(f.view().saveDisabled,false);
});

test('real MemoryStore persists only each submitted snapshot and retains the later deliberate save',async t=>{
 let memory,reopened;
 const dir=await temporaryDirectory(t,'exomina-memory-add-',{dispose:()=>{try{memory?.close();}finally{reopened?.close();}}});
 memory=new MemoryStore(dir);
 await memory.init();
 const f=setup({memory}),submission=f.submit();f.change('Second memory café 👋');
 await accept(f,submission);
 assert.deepEqual((await memory.list()).map(note=>note.text),['First memory']);
 assert.equal(f.view().memoryDraft,'Second memory café 👋');assert.equal(f.view().addingMemory,true);
 const second=f.submit();f.requests[1].resolve();await second.pending;
 assert.equal(f.view().memoryDraft,'');assert.equal(f.view().addingMemory,false);
 memory.close();reopened=new MemoryStore(dir);await reopened.init();
 assert.deepEqual((await reopened.list()).map(note=>note.text),['Second memory café 👋','First memory']);
 assert.equal(f.calls.length,2);assert.equal(f.events.length,2);

 // A list failure after the actual durable write is an ambiguous response.
 // Existing exact-text backend deduplication also makes an explicit retry safe.
 let failList=true;
 const recovery=setup({memory:{
  note:(...args)=>reopened.note(...args),
  list:()=>{if(failList){failList=false;throw Error('Synthetic list failure after write');}return reopened.list();}
 }});
 recovery.change('Third memory after list failure');
 const ambiguous=recovery.submit();recovery.requests[0].resolve();await ambiguous.pending;
 assert.equal((await reopened.list()).length,3);
 assert.equal(recovery.view().memoryDraft,'Third memory after list failure');
 assert.equal(recovery.view().addingMemory,true);
 assert.deepEqual(recovery.errors,['Synthetic list failure after write']);
 const retry=recovery.submit();recovery.requests[1].resolve();await retry.pending;
 assert.equal((await reopened.list()).length,3,'same-text retry must not duplicate the durable note');
 assert.equal(recovery.view().memoryDraft,'');assert.equal(recovery.view().addingMemory,false);
 assert.equal(recovery.calls.length,2);assert.equal(recovery.events.length,2);
});
