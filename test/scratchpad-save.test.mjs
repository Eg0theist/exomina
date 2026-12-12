import test from 'node:test';
import assert from 'node:assert/strict';
import {scratchpadSaveFixture} from './support/scratchpad-save-fixture.mjs';

const signature=note=>JSON.stringify([note.title,note.text,note.allowAI]);
async function fixture(t,options){
 const f=await scratchpadSaveFixture(options);t.after(()=>f.unmount());return f;
}
function saved(f,title,count=1){
 const out=f.output;
 assert.equal(out.draftRef.current.title,title);
 assert.equal(out.draft.title,title,'editor state agrees with the accepted title');
 assert.equal(out.status,'Saved');assert.equal(out.error,'');
 assert.equal(out.saved.current,signature(out.draftRef.current));
 assert.equal(out.pending.current,null);assert.equal(f.saves.length,count);
 assert.ok(f.timerCount<=1,'at most the existing harmless debounce timer remains');
}
for(const [label,title,expected] of [
 ['empty','','Untitled note'],['spaces','   ','Untitled note'],
 ['tabs/newlines','\t\r\n','Untitled note'],
 ['padded','  My idea  ','My idea'],
 ['Unicode whitespace','\u00a0\u2003Café 🌙\ufeff','Café 🌙'],
 ['canonical','My idea','My idea']
]){
 test('autosave converges for '+label+' title with one request',async t=>{
  const f=await fixture(t);f.edit({title});await f.run('flush');saved(f,expected);
  const stored=f.backend.data().notes.find(item=>item.id===f.note.id);
  assert.equal(stored.title,expected);assert.equal(stored.text,'Keep this body');assert.equal(stored.allowAI,false);
  await f.run('flush');f.advance(10000);saved(f,expected);
 });
}

test('unchanged fields and internal title whitespace are preserved',async t=>{
 const f=await fixture(t);const text='  Body with padding\n\nCafé 🌙\n';
 f.edit({title:'  My  idea  ',text,allowAI:true});await f.run('flush');saved(f,'My  idea');
 assert.equal(f.output.draft.text,text);assert.equal(f.output.draft.allowAI,true);
 const stored=f.backend.data().notes.find(item=>item.id===f.note.id);
 assert.equal(stored.text,text);assert.equal(stored.allowAI,true);
});

test('clearing an already Untitled note still settles with a no-op backend reply',async t=>{
 const f=await fixture(t);const original=await f.backend.update({...f.note,title:'Untitled note'});f.adopt(original);
 f.edit({title:''});await f.run('flush');saved(f,'Untitled note');
 assert.equal(f.saves[0].payload.revision,original.revision);assert.equal(f.writes,1,'only the setup rename writes storage');
});

test('the actual debounce saves only after 450ms and then stays idle',async t=>{
 const f=await fixture(t);f.edit({title:'  Debounced  '});
 f.advance(449);assert.equal(f.saves.length,0);
 await f.advance(1);saved(f,'Debounced');
 f.advance(10000);assert.equal(f.saves.length,1);
});

test('title normalization preserves body/sharing edits during the acknowledgment',async t=>{
 const f=await fixture(t);f.edit({title:'  Idea  '});
 const hold=f.holdNextSaveReply(),saving=f.run('flush');await hold.ready;
 f.edit({text:'Newer body\nwith lines',allowAI:true});hold.release();await saving;saved(f,'Idea',2);
 assert.equal(f.saves[1].payload.text,'Newer body\nwith lines');assert.equal(f.saves[1].payload.allowAI,true);
 assert.equal(f.saves[1].payload.title,'Idea');assert.equal(f.saves[1].payload.revision,f.note.revision+1);
 assert.equal(f.backend.data().notes.find(note=>note.id===f.note.id).text,'Newer body\nwith lines');
});

test('an older reply preserves a newer title and saves it with the accepted revision',async t=>{
 const f=await fixture(t);f.edit({title:'  First  '});
 const first=f.holdNextSaveReply(),saving=f.run('flush');await first.ready;
 f.edit({title:'  Newer  ',text:'New body',allowAI:true});
 const second=f.holdNextSaveReply();first.release();
 const next=await second.ready;
 assert.equal(f.output.draft.title,'  Newer  ','first response must not replace newer title');
 assert.equal(next.payload.title,'  Newer  ');assert.equal(next.payload.revision,f.note.revision+1);
 assert.equal(next.payload.text,'New body');assert.equal(next.payload.allowAI,true);
 second.release();await saving;saved(f,'Newer',2);
});

test('newer blank title survives an older normalized response',async t=>{
 const f=await fixture(t);f.edit({title:'  First  '});
 const first=f.holdNextSaveReply(),saving=f.run('flush');await first.ready;
 f.edit({title:''});const second=f.holdNextSaveReply();first.release();await second.ready;
 assert.equal(f.output.draft.title,'');second.release();await saving;saved(f,'Untitled note',2);
});

test('repeated flush callers share an in-flight normalized save',async t=>{
 const f=await fixture(t);f.edit({title:'  Shared  '});const hold=f.holdNextSaveReply();
 const one=f.run('flush');await hold.ready;const two=f.run('flush');
 assert.equal(f.saves.length,1);hold.release();await Promise.all([one,two]);saved(f,'Shared');
});

test('acknowledgment for another note cannot normalize the selected note',async t=>{
 const f=await fixture(t);f.edit({title:'  First  '});
 const hold=f.holdNextSaveReply(),saving=f.run('flush');await hold.ready;
 f.adopt(f.other);hold.release();await saving;
 assert.equal(f.output.draft.id,f.other.id);saved(f,'Other note');
 assert.equal(f.output.revision.current,f.other.revision);
});

test('persistence failure preserves exact input and explicit retry converges',async t=>{
 const f=await fixture(t);f.edit({title:'  Retry  ',text:'Unsaved body',allowAI:true});
 f.failNextStoreSave();await assert.rejects(f.run('flush'),/Synthetic persistence failure/);
 assert.equal(f.output.status,'Not saved');assert.match(f.output.error,/Synthetic persistence failure/);
 assert.equal(f.output.draft.title,'  Retry  ');assert.equal(f.output.draft.text,'Unsaved body');
 assert.equal(f.output.draft.allowAI,true);assert.equal(f.output.pending.current,null);
 assert.equal(f.backend.data().notes.find(note=>note.id===f.note.id).title,'Original');
 // Editing clears the old error, as in the real UI, before retrying.
 f.edit({text:'Unsaved body plus edit'});await f.run('flush');saved(f,'Retry',2);
});

test('revision conflicts keep the input recoverable without recursive retries',async t=>{
 const f=await fixture(t);f.edit({title:'  Local  ',text:'Keep local'});
 await f.backend.update({...f.note,text:'Changed elsewhere'});
 await assert.rejects(f.run('flush'),/changed elsewhere/);
 assert.equal(f.saves.length,1);assert.equal(f.output.draft.title,'  Local  ');
 assert.equal(f.output.draft.text,'Keep local');assert.equal(f.output.status,'Not saved');
 assert.equal(f.backend.data().notes.find(note=>note.id===f.note.id).text,'Changed elsewhere');
});

for(const action of ['close','newNote','chooseNote']){
 test(action+' finishes after a normalized title save',async t=>{
  const f=await fixture(t);f.edit({title:'  Continue  '});
  await f.run(action,...(action==='chooseNote'?[f.other.id]:[]));
  assert.equal(f.output.error,'');assert.equal(f.output.busy,false);assert.equal(f.saves.length,1);
  assert.equal(f.backend.data().notes.find(note=>note.id===f.note.id).title,'Continue');
  if(action==='newNote')assert.notEqual(f.output.draft.id,f.note.id);
  else if(action==='chooseNote')assert.equal(f.output.draft.id,f.other.id);
  else saved(f,'Continue');
 });
}

test('unmount during a normalized save converges without state updates',async t=>{
 const f=await fixture(t);f.edit({title:'  After close  '});
 const hold=f.holdNextSaveReply(),saving=f.run('flush');await hold.ready;
 f.unmount();const updates=f.stateUpdates.length;hold.release();await saving;
 assert.equal(f.stateUpdates.length,updates);assert.equal(f.saves.length,1);
 assert.equal(f.output.draftRef.current.title,'After close');assert.equal(f.output.pending.current,null);
});


test('shared persistence failure settles every caller and a close retry succeeds without editing',async t=>{
 const f=await fixture(t);f.edit({title:'  Retry unchanged  '});const hold=f.holdNextSaveReply();
 const one=f.run('flush');await hold.ready;
 // Fail the next request after the successful first reply needs to drain a newer edit.
 f.edit({text:'Latest body'});f.failNextStoreSave();
 const two=f.run('flush');
 const result=Promise.allSettled([one,two]);hold.release();const outcomes=await result;
 assert.equal(outcomes.every(item=>item.status==='rejected'),true);
 assert.equal(f.output.pending.current,null);assert.equal(f.saves.length,2);
 assert.equal(f.output.draft.text,'Latest body');assert.equal(f.output.status,'Not saved');
 await f.run('close');saved(f,'Retry unchanged',3);
 assert.equal(f.backend.data().notes.find(note=>note.id===f.note.id).text,'Latest body');
});

test('debounce failure is handled once, preserves the draft and permits an unchanged close retry',async t=>{
 const f=await fixture(t);f.edit({title:'  Keep me  ',text:'Exact input'});f.failNextStoreSave();
 await f.advance(450);
 assert.equal(f.output.status,'Not saved');assert.equal(f.output.draft.title,'  Keep me  ');
 assert.equal(f.output.draft.text,'Exact input');assert.equal(f.output.pending.current,null);
 await f.advance(10000);assert.equal(f.saves.length,1,'no automatic failure retry loop');
 await f.run('close');saved(f,'Keep me',2);
});

test('unmount drains newer title/body/sharing edits after an in-flight reply',async t=>{
 const f=await fixture(t);f.edit({title:'  First  '});
 const first=f.holdNextSaveReply(),saving=f.run('flush');await first.ready;
 f.edit({title:'  Last  ',text:'Final body',allowAI:true});const second=f.holdNextSaveReply();
 f.unmount();const updates=f.stateUpdates.length;first.release();const next=await second.ready;
 assert.equal(next.payload.title,'  Last  ');assert.equal(next.payload.text,'Final body');
 assert.equal(next.payload.allowAI,true);assert.equal(next.payload.revision,f.note.revision+1);
 second.release();await saving;assert.equal(f.saves.length,2);assert.equal(f.stateUpdates.length,updates);
 assert.equal(f.output.draftRef.current.title,'Last');assert.equal(f.output.pending.current,null);
 assert.equal(f.backend.data().notes.find(note=>note.id===f.note.id).text,'Final body');
});

test('unmount itself starts the final normalized save and converges',async t=>{
 const f=await fixture(t);f.edit({title:'  Cleanup save  '});const hold=f.holdNextSaveReply();
 f.unmount();const updates=f.stateUpdates.length;await hold.ready;hold.release();
 await f.run('flush');
 assert.equal(f.saves.length,1);assert.equal(f.stateUpdates.length,updates);
 assert.equal(f.output.draftRef.current.title,'Cleanup save');
 assert.equal(f.output.saved.current,signature(f.output.draftRef.current));
});

test('failed cleanup save does not retry or claim success after unmount',async t=>{
 const f=await fixture(t);f.edit({title:'  Unsaved  ',text:'Still only in this draft'});f.failNextStoreSave();
 f.unmount();const updates=f.stateUpdates.length;
 await assert.rejects(f.output.pending.current,/Synthetic persistence failure/);
 assert.equal(f.stateUpdates.length,updates);assert.equal(f.saves.length,1);
 assert.equal(f.output.pending.current,null);assert.equal(f.output.draftRef.current.title,'  Unsaved  ');
 assert.equal(f.backend.data().notes.find(note=>note.id===f.note.id).title,'Original');
 // This intentionally documents a remaining boundary: no durable draft fallback
 // is established by a normalization fix when persistence fails during teardown.
});

test('failed unmounted follow-up keeps newer draft refs without repeated saves',async t=>{
 const f=await fixture(t);f.edit({title:'  Accepted  '});
 const hold=f.holdNextSaveReply(),saving=f.run('flush');await hold.ready;
 f.edit({title:'  Not yet saved  ',text:'Keep newer text'});f.failNextStoreSave();
 f.unmount();const updates=f.stateUpdates.length;
 const rejected=assert.rejects(saving,/Synthetic persistence failure/);hold.release();await rejected;
 assert.equal(f.saves.length,2);assert.equal(f.stateUpdates.length,updates);assert.equal(f.output.pending.current,null);
 assert.equal(f.output.draftRef.current.title,'  Not yet saved  ');assert.equal(f.output.draftRef.current.text,'Keep newer text');
 const stored=f.backend.data().notes.find(note=>note.id===f.note.id);
 assert.equal(stored.title,'Accepted');assert.equal(stored.text,'Keep this body');
});
