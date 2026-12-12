import test from 'node:test';
import assert from 'node:assert/strict';
import {scratchpadSaveFixture} from './support/scratchpad-save-fixture.mjs';

const content=note=>({title:note.title,text:note.text,allowAI:note.allowAI});
async function fixture(t){const f=await scratchpadSaveFixture();t.after(()=>f.unmount());return f;}
const current=f=>f.backend.data().notes.find(note=>note.id===f.note.id);
function agrees(f,expected){
 const out=f.output;
 assert.deepEqual(content(out.draftRef.current),content(expected),'current note retains authoritative content and revision');
 assert.deepEqual(content(out.draft),content(expected),'editor agrees with current note');
 assert.equal(out.revision.current,expected.revision);
 assert.deepEqual(content(out.view.notes.find(note=>note.id===expected.id)),content(expected),'notebook view agrees');
 assert.equal(out.view.notes.find(note=>note.id===expected.id).revision,expected.revision,'notebook list has the accepted revision');
 assert.equal(out.status,'Saved');assert.equal(out.error,'');
}

test('an older view cannot undo a newer completed read of external title/body/sharing changes',async t=>{
 const f=await fixture(t),older=f.holdNextViewReply(),one=f.run('load');await older.ready;
 const latest=await f.backend.update({...current(f),title:'New title 🌙',text:'New body\nwith lines',allowAI:true});
 await f.run('load');agrees(f,latest);older.release();await one;agrees(f,latest);
 assert.equal(f.saves.length,0,'reads never save or retry');
});

test('an older read stays obsolete even when it resolves before the latest-started read',async t=>{
 const f=await fixture(t),old=f.holdNextViewReply(),one=f.run('load');await old.ready;
 const latest=await f.backend.update({...current(f),text:'Latest external content'});
 const fresh=f.holdNextViewReply(),two=f.run('load');await fresh.ready;
 old.release();const stale=await one;
 assert.equal(stale,null,'a stale read returns no actionable snapshot');
 fresh.release();await two;agrees(f,latest);assert.equal(f.saves.length,0);
});

test('a delayed view cannot undo a completed local normalized save',async t=>{
 const f=await fixture(t);await f.run('load');const held=f.holdNextViewReply(),reading=f.run('load');await held.ready;
 f.edit({title:'  Local title  ',text:'Local saved body',allowAI:true});await f.run('flush');
 const latest=structuredClone(current(f));held.release();await reading;agrees(f,latest);
 assert.equal(f.saves.length,1);
 f.edit({text:'Another local edit'});await f.run('flush');
 assert.equal(current(f).text,'Another local edit','next edit uses the accepted revision without conflict');
});

test('a delayed read preserves newer local input while metadata can still refresh',async t=>{
 const f=await fixture(t);await f.run('load');
 const held=f.holdNextViewReply(),reading=f.run('load');await held.ready;
 f.edit({title:'Unsent title',text:'Unsaved local body',allowAI:true});
 held.release();await reading;
 assert.equal(f.output.hydrated.current,true,'typing must not starve initial metadata hydration');
 assert.equal(f.output.view.notes.length,2);
 assert.equal(f.output.draft.text,'Unsaved local body');assert.equal(f.output.draft.allowAI,true);
 assert.equal(f.output.status,'Unsaved changes');assert.equal(f.saves.length,0);
 await f.run('flush');assert.equal(current(f).text,'Unsaved local body');
});

test('a delayed external view cannot replace a newer explicit note selection',async t=>{
 const f=await fixture(t),held=f.holdNextViewReply(),reading=f.run('load');await held.ready;
 const latestOther=await f.backend.update({...f.other,title:'Updated other',text:'Updated other body',allowAI:true});
 f.adopt(latestOther);held.release();const stale=await reading;
 assert.equal(stale,null);
 assert.equal(f.output.draft.id,f.other.id);assert.equal(f.output.draft.text,latestOther.text);
 assert.equal(f.output.revision.current,latestOther.revision);assert.equal(f.saves.length,0);
});

test('a stale view cannot resurrect a note removed before a newer view',async t=>{
 const f=await fixture(t),held=f.holdNextViewReply(),reading=f.run('load');await held.ready;
 f.backend.data().notes=f.backend.data().notes.filter(note=>note.id!==f.note.id);
 await f.run('load');assert.equal(f.output.draft,null);
 held.release();await reading;
 assert.equal(f.output.draft,null);assert.equal(f.output.draftRef.current,null);
 assert.equal(f.output.view.notes.some(note=>note.id===f.note.id),false);
 assert.equal(f.saves.length,0);
});

test('latest-started failure remains visible and an older success cannot replace its view',async t=>{
 const f=await fixture(t);await f.run('load');f.show();await f.settle();
 const before=structuredClone(f.output.view);
 const old=f.holdNextViewReply();f.emitNotesChanged();await old.ready;
 await f.backend.update({...current(f),text:'Later external content'});
 const latest=f.holdNextViewReply();f.emitNotesChanged();await latest.ready;
 latest.reject(Error('Synthetic latest read failed'));await f.settle();
 assert.match(f.output.error,/latest read failed/);
 old.release();await f.settle();
 assert.deepEqual(structuredClone(f.output.view),before);assert.match(f.output.error,/latest read failed/);
 assert.equal(f.calls.filter(call=>call.method==='notes.view').length,4,'no automatic retry');
});

test('an obsolete read failure cannot replace the state/error of a newer successful read',async t=>{
 const f=await fixture(t);f.show();await f.settle();
 const old=f.holdNextViewReply();f.emitNotesChanged();await old.ready;
 const latest=await f.backend.update({...current(f),title:'Newest external',text:'Read succeeded',allowAI:true});
 f.emitNotesChanged();await f.settle();agrees(f,latest);
 old.reject(Error('Synthetic obsolete read failed'));await f.settle();agrees(f,latest);
});

test('an obsolete initial load cannot initialize an editor from an older snapshot',async t=>{
 const f=await fixture(t);f.adopt(null);
 const old=f.holdNextViewReply();f.show();await old.ready;
 f.backend.data().notes=[];
 f.emitNotesChanged();await f.settle();
 old.release();await f.settle();
 assert.equal(f.output.draft,null);assert.equal(f.output.draftRef.current,null);
 assert.equal(f.output.view.notes.length,0);assert.equal(f.saves.length,0);
});

test('an obsolete initial load failure cannot set an error after a newer success',async t=>{
 const f=await fixture(t),old=f.holdNextViewReply();f.show();await old.ready;
 f.emitNotesChanged();await f.settle();assert.equal(f.output.error,'');
 old.reject(Error('Synthetic obsolete initial failure'));await f.settle();
 assert.equal(f.output.error,'');assert.equal(f.saves.length,0);
});

test('a view started before unmount returns no actionable snapshot and never sets state',async t=>{
 const f=await fixture(t),held=f.holdNextViewReply(),reading=f.run('load');await held.ready;
 f.unmount();const updates=f.stateUpdates.length;held.release();
 assert.equal(await reading,null);assert.equal(f.stateUpdates.length,updates);
});

test('initial read completion after unmount cannot adopt a note or set state',async t=>{
 const f=await fixture(t);f.adopt(null);const held=f.holdNextViewReply();f.show();await held.ready;
 f.unmount();const updates=f.stateUpdates.length;held.release();await f.settle();
 assert.equal(f.stateUpdates.length,updates);assert.equal(f.output.draftRef.current,null);
});

test('latest view still adopts clean external changes and preserves genuinely dirty input',async t=>{
 const f=await fixture(t);const latest=await f.backend.update({...current(f),text:'Clean external update',allowAI:true});
 await f.run('load');agrees(f,latest);
 f.edit({title:'Local draft',text:'Local input'});
 await f.backend.update({...current(f),text:'Conflicting external update'});await f.run('load');
 assert.equal(f.output.draft.text,'Local input');assert.equal(f.output.draft.title,'Local draft');
 assert.equal(f.output.status,'Unsaved changes');assert.equal(f.saves.length,0);
 await assert.rejects(f.run('flush'),/changed elsewhere/);
 assert.equal(current(f).text,'Conflicting external update');assert.equal(f.saves.length,1);
});

test('background refresh fulfills an explicit selection using the newest view',async t=>{
 const f=await fixture(t);f.show();await f.settle();
 const old=f.holdNextViewReply(),choosing=f.run('chooseNote',f.other.id);await old.ready;
 const latest=await f.backend.update({...f.other,title:'Latest chosen note',text:'Latest chosen body'});
 f.emitNotesChanged();await f.settle();
 assert.equal(f.output.draft.id,f.other.id);assert.equal(f.output.draft.text,latest.text);
 old.release();await choosing;
 assert.equal(f.output.draft.text,latest.text);assert.equal(f.output.revision.current,latest.revision);
 assert.equal(f.output.busy,false);assert.equal(f.saves.length,0);
});

test('background refresh fulfills source navigation without re-adopting its older view',async t=>{
 const f=await fixture(t);f.show();await f.settle();
 const old=f.holdNextViewReply(),opening=f.run('openSource',{noteId:f.other.id,quote:'Latest',offset:0});await old.ready;
 const latest=await f.backend.update({...f.other,text:'Latest source text'});
 f.emitNotesChanged();await f.settle();
 assert.equal(f.output.draft.id,f.other.id);assert.equal(f.output.draft.text,latest.text);
 old.release();await opening;
 assert.equal(f.output.draft.text,latest.text);assert.equal(f.output.revision.current,latest.revision);
 assert.equal(f.saves.length,0);
});

test('the latest explicit selection supersedes an older selection',async t=>{
 const f=await fixture(t),old=f.holdNextViewReply(),first=f.run('chooseNote',f.other.id);await old.ready;
 const second=f.run('chooseNote',f.note.id);await second;
 assert.equal(f.output.draft.id,f.note.id);
 old.release();await first;
 assert.equal(f.output.draft.id,f.note.id);assert.equal(f.output.error,'');assert.equal(f.saves.length,0);
});

test('a local edit during initial load does not prevent settings hydration or replace input',async t=>{
 const f=await fixture(t);f.backend.data().settings={provider:'synthetic-provider',instructions:'Synthetic current settings'};
 const held=f.holdNextViewReply();f.show();await held.ready;
 f.edit({text:'Keep editing during load'});held.release();await f.settle();
 assert.equal(f.output.draft.text,'Keep editing during load');assert.equal(f.output.status,'Unsaved changes');
 assert.equal(f.output.settings.instructions,'Synthetic current settings');assert.equal(f.output.hydrated.current,true);
 assert.equal(f.saves.length,0);
});

test('a read started during a save cannot publish an older view after its acknowledgment',async t=>{
 const f=await fixture(t);await f.run('load');f.edit({title:'  Accepted locally  ',text:'Accepted local body',allowAI:true});
 const savingHold=f.holdNextSaveReply(),saving=f.run('flush');await savingHold.ready;
 const viewHold=f.holdNextViewReply(),reading=f.run('load');await viewHold.ready;
 savingHold.release();await saving;
 const latest=structuredClone(current(f));viewHold.release();await reading;agrees(f,latest);
 assert.equal(f.saves.length,1);
});

test('current read failure is visible and a later successful refresh clears only its error',async t=>{
 const f=await fixture(t);f.show();await f.settle();
 const held=f.holdNextViewReply();f.emitNotesChanged();await held.ready;
 held.reject(Error('Synthetic read outage'));await f.settle();assert.match(f.output.error,/read outage/);
 f.emitNotesChanged();await f.settle();assert.equal(f.output.error,'');assert.equal(f.saves.length,0);
});

test('refresh success preserves an unrelated save failure and the unsaved input',async t=>{
 const f=await fixture(t);f.edit({text:'Keep failing draft'});f.failNextStoreSave();
 await assert.rejects(f.run('flush'),/Synthetic persistence failure/);
 await f.run('load');
 assert.match(f.output.error,/Synthetic persistence failure/);assert.equal(f.output.status,'Not saved');
 assert.equal(f.output.draft.text,'Keep failing draft');assert.equal(f.saves.length,1);
});

test('a failed current selection preserves the editor and a later refresh does not navigate unexpectedly',async t=>{
 const f=await fixture(t),held=f.holdNextViewReply(),choosing=f.run('chooseNote',f.other.id);await held.ready;
 held.reject(Error('Synthetic selection read failed'));await choosing;
 assert.equal(f.output.draft.id,f.note.id);assert.match(f.output.error,/selection read failed/);
 await f.run('load');assert.equal(f.output.draft.id,f.note.id);assert.equal(f.output.error,'');
 assert.equal(f.saves.length,0);
});

test('unmount during selection prevents later adoption and state updates',async t=>{
 const f=await fixture(t),held=f.holdNextViewReply(),choosing=f.run('chooseNote',f.other.id);await held.ready;
 f.unmount();const updates=f.stateUpdates.length;held.release();await choosing;
 assert.equal(f.stateUpdates.length,updates);assert.equal(f.output.draftRef.current.id,f.note.id);
});

test('initial-read failure after unmount never displays an error',async t=>{
 const f=await fixture(t),held=f.holdNextViewReply();f.show();await held.ready;
 f.unmount();const updates=f.stateUpdates.length;held.reject(Error('Synthetic unmounted read failure'));await f.settle();
 assert.equal(f.stateUpdates.length,updates);
});

test('an old selection read resolving first leaves the intent for the already-started replacement',async t=>{
 const f=await fixture(t);f.show();await f.settle();
 const old=f.holdNextViewReply(),choosing=f.run('chooseNote',f.other.id);await old.ready;
 const latest=await f.backend.update({...f.other,text:'Latest replacement selection'});
 const fresh=f.holdNextViewReply();f.emitNotesChanged();await fresh.ready;
 old.release();await choosing;
 fresh.release();await f.settle();
 assert.equal(f.output.draft.id,f.other.id);assert.equal(f.output.draft.text,latest.text);
 assert.equal(f.output.revision.current,latest.revision);assert.equal(f.saves.length,0);
});

test('an edited note stays recoverable when an external refresh removes it',async t=>{
 const f=await fixture(t);f.edit({title:'Do not discard',text:'Unpersisted body',allowAI:true});
 f.backend.data().notes=f.backend.data().notes.filter(note=>note.id!==f.note.id);
 await f.run('load');
 assert.equal(f.output.draft.id,f.note.id);assert.equal(f.output.draft.text,'Unpersisted body');
 assert.equal(f.output.status,'Unsaved changes');assert.equal(f.output.view.notes.some(note=>note.id===f.note.id),false);
 assert.equal(f.saves.length,0);
});

test('delete chooses the first note from the accepted replacement view',async t=>{
 const f=await fixture(t);f.show();await f.settle();
 const old=f.holdNextViewReply(),removing=f.run('removeNote');await old.ready;
 const latest=await f.backend.update({...f.other,text:'Newest surviving note'});
 f.emitNotesChanged();await f.settle();
 assert.equal(f.output.draft.id,f.other.id);assert.equal(f.output.draft.text,latest.text);
 old.release();await removing;
 assert.equal(f.output.draft.text,latest.text);assert.equal(f.output.error,'');
 assert.equal(f.calls.filter(call=>call.method==='notes.remove').length,1);
});

test('delete with no remaining notes keeps an empty editor across older snapshots',async t=>{
 const f=await fixture(t);f.backend.data().notes=f.backend.data().notes.filter(note=>note.id===f.note.id);
 const old=f.holdNextViewReply(),reading=f.run('load');await old.ready;
 await f.run('removeNote');old.release();await reading;
 assert.equal(f.output.draft,null);assert.equal(f.output.draftRef.current,null);assert.equal(f.output.view.notes.length,0);
});

test('source focus and selection run for the accepted source note',async t=>{
 const f=await fixture(t),focus=[],ranges=[];
 f.output.editor.current={value:'Other body',focus(){focus.push('focused');},setSelectionRange(...args){ranges.push(args);}};
 await f.run('openSource',{noteId:f.other.id,quote:'body',offset:0});await f.advance(0);
 assert.equal(focus.length,1);assert.deepEqual(ranges,[[6,10]]);
});

test('delayed source focus does not claim newer edits, selection or an unmounted editor',async t=>{
 for(const transition of ['edit','selection','unmount']){
  const f=await fixture(t),focus=[];
  f.output.editor.current={value:'Other body',focus(){focus.push('focused');},setSelectionRange(){focus.push('selected');}};
  await f.run('openSource',{noteId:f.other.id,quote:'body',offset:0});
  if(transition==='edit')f.edit({text:'Newer local typing'});
  else if(transition==='selection')await f.run('chooseNote',f.note.id);
  else f.unmount();
  await f.advance(0);assert.deepEqual(focus,[],transition+' keeps focus ownership');
 }
});

test('a save acknowledgment preserves useful metadata from its in-flight notes.changed refresh',async t=>{
 const f=await fixture(t);await f.run('load');f.edit({text:'Fresh saved body'});
 const saveHold=f.holdNextSaveReply(),saving=f.run('flush');await saveHold.ready;
 f.backend.data().lastScan={message:'Current notebook work status'};
 const readHold=f.holdNextViewReply(),reading=f.run('load');await readHold.ready;
 saveHold.release();await saving;readHold.release();await reading;
 assert.equal(f.output.view.lastScan.message,'Current notebook work status');
 assert.equal(f.output.view.notes.find(note=>note.id===f.note.id).text,'Fresh saved body');
 assert.equal(f.output.draft.text,'Fresh saved body');assert.equal(f.output.status,'Saved');
 assert.equal(f.saves.length,1);
});
