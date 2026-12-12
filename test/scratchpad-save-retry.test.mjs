import test from 'node:test';
import assert from 'node:assert/strict';
import {scratchpadSaveFixture} from './support/scratchpad-save-fixture.mjs';

// Controlled hooks + actual JSX expressions and backend; not a DOM render.
const current=f=>f.backend.data().notes.find(note=>note.id===f.note.id);
const fields=note=>({title:note.title,text:note.text,allowAI:note.allowAI});
const input={title:'  Keep this idea  ',text:'Unsaved text\n\nCafé 🌙\n',allowAI:true};
async function fixture(t){const f=await scratchpadSaveFixture();t.after(()=>f.unmount());return f;}
async function failed(t,patch=input){
 const f=await fixture(t);f.edit(patch);f.failNextStoreSave(Error('Synthetic disk write failed'));await f.advance(450);return f;
}
function retry(f){
 const out=f.output,control=out.saveFeedback.retry;
 assert.equal(out.saveFeedback.status,'Not saved');
 assert.ok(control,'failed save offers an explicit Retry save control');
 assert.equal(control.tag,'button');assert.equal(control.type,'button');assert.equal(control.label,'Retry save');
 assert.equal(control.disabled,false);assert.equal(control.ariaDisabled,false);return control;
}
function saved(f){
 const out=f.output;assert.equal(out.saveFeedback.status,'Saved');assert.equal(out.saveFeedback.retry,null);
 assert.equal(out.error,'');assert.equal(out.busy,false);assert.equal(out.pending.current,null);
 assert.deepEqual(fields(out.draft),fields(current(f)));
}

test('failed autosave retains exact input and offers a native Retry save button',async t=>{
 const f=await failed(t);retry(f);
 assert.deepEqual(fields(f.output.draft),input);assert.deepEqual(fields(f.output.draftRef.current),input);
 assert.match(f.output.error,/Synthetic disk write failed/);
 assert.equal(f.output.saved.current,JSON.stringify([f.note.title,f.note.text,f.note.allowAI]));
 assert.deepEqual(fields(current(f)),fields(f.note));assert.equal(f.writes,0);
 await f.advance(10000);assert.equal(f.saves.length,1,'failure does not schedule automatic retries');
});

test('the actual Retry save callback saves unchanged input and clears failure feedback',async t=>{
 const f=await failed(t);retry(f);const methods=f.calls.length;
 await f.retrySave();saved(f);
 assert.equal(f.saves.length,2);assert.equal(f.writes,1);
 assert.deepEqual(f.saves[1].payload,{...f.saves[0].payload},'retry submits the unchanged draft and revision');
 assert.deepEqual(fields(current(f)),{...input,title:'Keep this idea'});
 assert.equal(f.calls.length,methods+1,'retry only saves, without loading, deleting or sending');
 await f.advance(10000);assert.equal(f.saves.length,2);
});

test('repeated Retry save failure remains recoverable without an automatic retry loop',async t=>{
 const f=await failed(t);retry(f);f.failNextStoreSave(Error('Synthetic repeated disk failure'));
 await f.retrySave();retry(f);
 assert.match(f.output.error,/repeated disk failure/);assert.equal(f.output.busy,false);
 assert.deepEqual(fields(f.output.draft),input);assert.deepEqual(fields(current(f)),fields(f.note));
 await f.advance(10000);assert.equal(f.saves.length,2);assert.equal(f.writes,0);
 await f.retrySave();saved(f);assert.equal(f.saves.length,3);assert.equal(f.writes,1);
});

test('rapid callbacks before a commit share one pending retry',async t=>{
 const f=await failed(t),button=retry(f),hold=f.holdNextSaveReply();
 const one=button.click(),two=button.click();await hold.ready;
 assert.equal(f.saves.length,2);assert.equal(f.output.busy,true);
 assert.equal(f.output.saveFeedback.status,'Saving…');assert.ok(f.output.saveFeedback.retry,'control stays present while retrying');
 assert.equal(f.output.saveFeedback.retry.disabled,false,'native disabling must not drop keyboard focus');
 assert.equal(f.output.saveFeedback.retry.ariaDisabled,true,'pending retry is unavailable to activate');
 assert.equal(f.output.saveFeedback.retry.click(),undefined,'a second activation is ignored synchronously');
 hold.release();await Promise.all([one,two]);await f.settle();saved(f);
 assert.equal(f.saves.length,2);assert.equal(f.writes,1);
});

test('a delayed rejected retry retains a focusable control through pending and failure',async t=>{
 const f=await failed(t);retry(f);const hold=f.holdNextStoreSave(),saving=f.retrySave();await hold.ready;
 const pending=f.output.saveFeedback.retry;
 assert.ok(pending,'same JSX button stays included while request waits');assert.equal(pending.disabled,false);
 assert.equal(pending.ariaDisabled,true);assert.equal(pending.click(),undefined);assert.equal(f.saves.length,2);
 f.failNextStoreSave(Error('Synthetic delayed retry failure'));hold.release();await saving;retry(f);
 assert.match(f.output.error,/delayed retry failure/);assert.deepEqual(fields(f.output.draft),input);
 assert.deepEqual(fields(current(f)),fields(f.note));assert.equal(f.writes,0);
 await f.advance(10000);assert.equal(f.saves.length,2);
 await f.retrySave();saved(f);assert.equal(f.writes,1);assert.equal(f.saves.length,3);
});

test('a delayed retry rejection after unmount never updates disposed state',async t=>{
 const f=await failed(t);retry(f);const hold=f.holdNextStoreSave(),saving=f.retrySave();await hold.ready;
 f.failNextStoreSave();f.unmount();const updates=f.stateUpdates.length;hold.release();await saving;
 assert.equal(f.stateUpdates.length,updates);assert.equal(f.saves.length,2);assert.equal(f.writes,0);
 assert.equal(f.output.pending.current,null);assert.deepEqual(fields(current(f)),fields(f.note));
});

test('editing after a failed save removes stale retry feedback and debounces latest input',async t=>{
 const f=await failed(t);retry(f);const latest={title:'Later title',text:'Newer body',allowAI:false};
 f.edit(latest);assert.equal(f.output.saveFeedback.retry,null);assert.equal(f.output.error,'');
 assert.equal(f.output.saveFeedback.status,'Unsaved changes');
 await f.advance(449);assert.equal(f.saves.length,1);
 await f.advance(1);saved(f);assert.deepEqual(fields(current(f)),latest);assert.equal(f.saves.length,2);
});

test('a retry failure after editing keeps the latest draft for a later explicit retry',async t=>{
 const f=await failed(t);retry(f);f.edit({text:'Latest unsaved input'});f.failNextStoreSave(Error('Synthetic latest failure'));
 await f.advance(450);retry(f);assert.equal(f.output.draft.text,'Latest unsaved input');
 await f.retrySave();saved(f);assert.equal(current(f).text,'Latest unsaved input');assert.equal(f.saves.length,3);
});

for(const title of ['', '   ', '  Padded title  ']){
 test('unchanged retry converges for '+JSON.stringify(title)+' title',async t=>{
  const f=await failed(t,{...input,title});retry(f);await f.retrySave();saved(f);
  assert.equal(current(f).title,title.trim()||'Untitled note');assert.equal(f.saves.length,2);
 });
}

test('Retry save preserves a conflicting external revision and local edits',async t=>{
 const f=await fixture(t);f.edit(input);
 const external=await f.backend.update({...f.note,title:'External title',text:'External body'});
 await f.advance(450);retry(f);assert.match(f.output.error,/changed elsewhere/);
 await f.retrySave();retry(f);
 assert.match(f.output.error,/Copy your edits before reloading/);
 assert.deepEqual(fields(f.output.draft),input);assert.deepEqual(fields(current(f)),fields(external));
 assert.equal(f.saves.length,2);assert.equal(f.calls.some(call=>call.method==='notes.view'),false);
 await f.advance(10000);assert.equal(f.saves.length,2,'conflict does not retry automatically or force overwrite');
});

test('background refresh after failure preserves the draft and its Retry save control',async t=>{
 const f=await failed(t);retry(f);await f.run('load');retry(f);
 assert.deepEqual(fields(f.output.draft),input);assert.match(f.output.error,/disk write failed/);
 await f.retrySave();saved(f);
});

test('newer programmatic edits during a retry acknowledgment drain using the accepted revision',async t=>{
 const f=await failed(t);retry(f);const hold=f.holdNextSaveReply(),saving=f.retrySave();await hold.ready;
 f.edit({title:'Latest title',text:'Latest body',allowAI:false});hold.release();await saving;saved(f);
 assert.deepEqual(fields(current(f)),{title:'Latest title',text:'Latest body',allowAI:false});
 assert.equal(f.saves.length,3);assert.equal(f.saves[2].payload.revision,f.note.revision+1);
});

test('unmount during Retry save finishes without updating disposed component state',async t=>{
 const f=await failed(t);retry(f);const hold=f.holdNextSaveReply(),saving=f.retrySave();await hold.ready;
 f.unmount();const updates=f.stateUpdates.length;hold.release();await saving;
 assert.equal(f.stateUpdates.length,updates);assert.equal(f.saves.length,2);assert.equal(f.writes,1);
 assert.equal(f.output.pending.current,null);assert.equal(current(f).text,input.text);
});

test('clean, dirty and normally saved states never offer a redundant retry',async t=>{
 const f=await fixture(t);
 assert.equal(f.output.saveFeedback.retry,null);assert.equal(f.output.saveFeedback.status,'Saved');
 f.edit({text:'Ordinary edit'});assert.equal(f.output.saveFeedback.retry,null);
 await f.advance(450);saved(f);assert.equal(f.saves.length,1);
});

test('a current notebook read error does not offer a save retry',async t=>{
 const f=await fixture(t),hold=f.holdNextViewReply(),reading=f.run('load');await hold.ready;
 hold.reject(Error('Synthetic notebook read failure'));await reading;
 assert.match(f.output.error,/notebook read failure/);assert.equal(f.output.saveFeedback.status,'Saved');
 assert.equal(f.output.saveFeedback.retry,null);assert.equal(f.saves.length,0);
});
