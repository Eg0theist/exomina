import test from 'node:test';
import assert from 'node:assert/strict';
import {phoneNotebookFixture,overviewSupportsPendingSelection} from './support/phone-notebook-fixture.mjs';

function sameNote(view,id,text){assert.equal(view.draft?.id,id,'chosen note remains selected');if(text!==undefined)assert.equal(view.draft.text,text,'current full text remains');}
function sameState(actual,expected){for(const key of ['draft','saved','conflict','busy','error','notice','section'])assert.ok(JSON.stringify(actual[key])===JSON.stringify(expected[key]),key+' retains its accepted value');}
function snapshot(view){return structuredClone(Object.fromEntries(['draft','saved','conflict','busy','error','notice','section'].map(key=>[key,view[key]])));}
async function fixture(t,options){const f=await phoneNotebookFixture(options);t.after(()=>f.dispose());return f;}

test('overview source links really allow a newer selection while a read is pending',()=>{
 overviewSupportsPendingSelection();
});

test('newest overview selection wins when two note reads finish in reverse order',async t=>{
 const f=await fixture(t),a=f.hold('notes.get'),pa=f.open('A');await a.ready;
 const b=f.hold('notes.get'),pb=f.open('B');await b.ready;
 b.release();await pb;sameNote(f.view(),'B');const accepted=snapshot(f.view());
 a.release();await pa;sameState(f.view(),accepted);
});

test('late first open cannot erase edits made after the newer open finishes',async t=>{
 const f=await fixture(t),a=f.hold('notes.get'),pa=f.open('A');await a.ready;
 await f.open('B');
 f.edit({title:'New B title',text:'New B body 🦊\n'+ 'x'.repeat(12000)});const accepted=snapshot(f.view());
 assert.equal(f.view().dirty,true);
 a.release();await pa;sameState(f.view(),accepted);
 assert.equal(f.store.state.scratchpad.notes.find(note=>note.id==='B').title,'Note B','unsaved edit is still local');
});

test('an older open completing first cannot release the latest open busy state or expose the wrong note',async t=>{
 const f=await fixture(t);await f.open('C');
 const a=f.hold('notes.get'),pa=f.open('A');await a.ready;
 const b=f.hold('notes.get'),pb=f.open('B');await b.ready;
 a.release();await pa;
 sameNote(f.view(),'C');assert.equal(f.view().busy,true,'newer open still owns busy');
 assert.equal(f.view().bodyDisabled,true);assert.equal(f.view().titleDisabled,true);
 b.release();await pb;sameNote(f.view(),'B');assert.equal(f.view().busy,false);
});

for(const finishLatestFirst of [false,true])test('obsolete open failure is isolated; latestFirst='+finishLatestFirst,async t=>{
 const f=await fixture(t),a=f.hold('notes.get'),pa=f.open('A');await a.ready;
 const b=f.hold('notes.get'),pb=f.open('B');await b.ready;
 if(finishLatestFirst){b.release();await pb;}
 a.fail('Obsolete A failure');await pa;
 assert.equal(f.view().error,'');assert.equal(f.view().busy,!finishLatestFirst);
 if(!finishLatestFirst){b.release();await pb;}
 sameNote(f.view(),'B');assert.equal(f.view().error,'');
});

test('same-id reopening retires its earlier snapshot, including newer title and revision',async t=>{
 const f=await fixture(t),old=f.hold('notes.get'),first=f.open('A');await old.ready;
 await f.updateBackend('A',{title:'Latest A title',text:'Latest A body'});
 await f.open('A');const accepted=snapshot(f.view());
 assert.equal(f.view().draft.revision,2);
 old.release();await first;sameState(f.view(),accepted);
});

test('same-turn overview clicks still give ownership to the last request',async t=>{
 const f=await fixture(t),a=f.hold('notes.get'),b=f.hold('notes.get');
 const pa=f.openBeforeRender('A'),pb=f.openBeforeRender('B');f.render();await Promise.all([a.ready,b.ready]);
 b.release();await pb;a.release();await pa;
 sameNote(f.view(),'B');
});

test('a refresh detail from an earlier visit cannot replace a freshly reopened note',async t=>{
 const f=await fixture(t);await f.open('A');
 await f.updateBackend('A',{text:'Intermediate computer version'});
 const stale=f.hold('notes.get'),refresh=f.run('reload');await stale.ready;
 await f.updateBackend('A',{title:'Current computer title',text:'Current computer version 🦊'});
 await f.open('B');await f.open('A');const accepted=snapshot(f.view());
 stale.release();await refresh;sameState(f.view(),accepted);
});

test('stale refresh failure cannot surface on the newly selected note',async t=>{
 const f=await fixture(t);await f.open('A');
 await f.updateBackend('A',{text:'Updated computer A'});
 const stale=f.hold('notes.get');
 f.emit({type:'notes.changed'});const pending=f.fireTimers();await stale.ready;
 await f.open('B');f.edit({text:'B unsaved work'});const accepted=snapshot(f.view());
 stale.fail('Obsolete refresh failure');await pending;sameState(f.view(),accepted);
});

test('failed newer open stays recoverable and an older successful read cannot hide that failure',async t=>{
 const f=await fixture(t);await f.open('C');
 const old=f.hold('notes.get'),pa=f.open('A');await old.ready;
 const latest=f.hold('notes.get'),pb=f.open('B');await latest.ready;
 latest.fail('Current B read failed');await pb;
 assert.equal(f.view().error,'Current B read failed');sameNote(f.view(),'C');
 const accepted=snapshot(f.view());old.release();await pa;sameState(f.view(),accepted);
 await f.open('B');sameNote(f.view(),'B');assert.equal(f.view().error,'');assert.equal(f.view().busy,false);
});

test('unmount retires open success and busy cleanup without state writes',async t=>{
 const f=await fixture(t),gate=f.hold('notes.get'),pending=f.open('A');await gate.ready;
 const writes=f.stateWrites.length;f.unmount();gate.release();await pending;
 assert.equal(f.stateWrites.length,writes);
});

test('unmount retires open failures without state writes',async t=>{
 const f=await fixture(t),gate=f.hold('notes.get'),pending=f.open('A');await gate.ready;
 const writes=f.stateWrites.length;f.unmount();gate.fail();await pending;
 assert.equal(f.stateWrites.length,writes);
});

test('current open failure preserves the previous note and explicit retry succeeds',async t=>{
 const f=await fixture(t);await f.open('A');const original=structuredClone(f.view().draft);
 const gate=f.hold('notes.get'),pending=f.open('B');await gate.ready;gate.fail('Current read failed');await pending;
 assert.equal(f.view().error,'Current read failed');assert.equal(f.view().busy,false);
 assert.deepEqual(JSON.parse(JSON.stringify(f.view().draft)),original);
 await f.open('B');sameNote(f.view(),'B');assert.equal(f.view().error,'');
});

test('dirty current input still blocks another source selection and remains available for use in chat',async t=>{
 const f=await fixture(t);await f.open('A');
 f.edit({title:'Local title',text:'Local text 🦊\nKeep every line.'});
 const calls=f.calls.length;await f.open('B');
 assert.equal(f.calls.length,calls);sameNote(f.view(),'A','Local text 🦊\nKeep every line.');
 assert.match(f.view().error,/Save or discard/);
 assert.equal(f.view().useDisabled,false);await f.run('use');
 assert.deepEqual(f.used,['Note: Local title\n\nLocal text 🦊\nKeep every line.']);
});

test('current unchanged refresh adopts newer computer text',async t=>{
 const f=await fixture(t);await f.open('A');
 await f.updateBackend('A',{title:'Computer title',text:'Computer content'});
 await f.run('reload');
 sameNote(f.view(),'A','Computer content');assert.equal(f.view().draft.title,'Computer title');assert.equal(f.view().dirty,false);
 assert.equal(f.view().notice,'Up to date with your computer.');
});

test('current dirty refresh keeps edits and reports genuine computer conflict',async t=>{
 const f=await fixture(t);await f.open('A');f.edit({text:'Local unsaved content'});
 await f.updateBackend('A',{text:'Conflicting computer content'});await f.run('reload');
 sameNote(f.view(),'A','Local unsaved content');
 assert.equal(f.view().conflict.text,'Conflicting computer content');assert.equal(f.view().dirty,true);
});

test('metadata-only revision change rebases dirty input without losing it',async t=>{
 const f=await fixture(t);await f.open('A');f.edit({title:'Local title',text:'Local edits'});
 await f.updateBackend('A',{allowAI:true});await f.run('reload');
 sameNote(f.view(),'A','Local edits');assert.equal(f.view().draft.title,'Local title');
 assert.equal(f.view().draft.revision,2);assert.equal(f.view().conflict,null);assert.equal(f.view().dirty,true);
});

test('real phone save keeps sharing unchanged and accepts canonical title',async t=>{
 const f=await fixture(t);await f.open('A');f.edit({title:'   ',text:'Saved local content 🦊'});
 await f.run('save');
 sameNote(f.view(),'A','Saved local content 🦊');
 assert.equal(f.view().draft.title,'Untitled note');assert.equal(f.view().dirty,false);
 assert.equal(f.view().notice,'Saved on your computer.');
 const stored=f.store.state.scratchpad.notes.find(note=>note.id==='A');
 assert.equal(stored.allowAI,false);assert.equal(stored.text,'Saved local content 🦊');
});

test('a refused save retains edits and a later refresh exposes the revision conflict',async t=>{
 const f=await fixture(t);await f.open('A');f.edit({text:'Retain my phone edits'});
 await f.updateBackend('A',{text:'Computer edit first'});await f.run('save');
 sameNote(f.view(),'A','Retain my phone edits');assert.equal(f.view().dirty,true);
 assert.match(f.view().error,/changed elsewhere/);assert.equal(f.view().conflict.text,'Computer edit first');
});

test('legacy desktop fallback still opens complete notes and preserves modern request ownership',async t=>{
 const f=await fixture(t,{legacy:true});
 assert.ok(f.calls.some(call=>call.method==='notes.view'));
 const old=f.hold('notes.view'),pa=f.open('A');await old.ready;
 await f.updateBackend('A',{text:'Latest legacy A'});await f.open('B');const accepted=snapshot(f.view());
 old.release();await pa;sameState(f.view(),accepted);
});

test('background metadata reads during an explicit open cannot starve that selection',async t=>{
 const f=await fixture(t);await f.open('A');
 const gate=f.hold('notes.get'),pending=f.open('B');await gate.ready;
 await f.run('reload');await f.run('reload');
 assert.equal(f.view().busy,true);sameNote(f.view(),'A');
 gate.release();await pending;sameNote(f.view(),'B');assert.equal(f.view().busy,false);
});

test('an explicit open supersedes a pending manual refresh and retains its busy ownership',async t=>{
 const f=await fixture(t);await f.open('A');
 const refreshGate=f.hold('notes.phone.view'),refresh=f.run('refresh');await refreshGate.ready;
 const openGate=f.hold('notes.get'),open=f.open('B');await openGate.ready;
 refreshGate.release();await refresh;assert.equal(f.view().busy,true);sameNote(f.view(),'A');
 openGate.release();await open;sameNote(f.view(),'B');assert.equal(f.view().busy,false);
});

test('newer draft edits retire a background detail read without creating a stale conflict',async t=>{
 const f=await fixture(t);await f.open('A');
 await f.updateBackend('A',{text:'Earlier computer edit'});
 const gate=f.hold('notes.get'),pending=f.run('reload');await gate.ready;
 f.edit({title:'Newer phone title',text:'Newer phone body'});const accepted=snapshot(f.view());
 gate.release();await pending;sameState(f.view(),accepted);
 await f.run('refresh');assert.equal(f.view().conflict.text,'Earlier computer edit','a new explicit read can report the genuine conflict');
});

test('dirty input updates ownership before a rerender, so a stale source callback cannot discard it',async t=>{
 const f=await fixture(t);await f.open('A');const calls=f.calls.length;
 f.editBeforeRender('Keep this immediate edit');await f.openBeforeRender('B');f.render();
 sameNote(f.view(),'A','Keep this immediate edit');assert.equal(f.calls.length,calls);
 assert.match(f.view().error,/Save or discard/);
});

test('pending save is single-flight and overview links cannot displace the mutation',async t=>{
 const f=await fixture(t);await f.open('A');f.edit({title:'Saved title',text:'Saved content'});
 const gate=f.hold('notes.save'),pending=f.run('save');await gate.ready;
 await f.open('B');await f.run('save');
 const saveCalls=f.calls.filter(call=>call.method==='notes.save').length,selected=f.view().draft.id,stillBusy=f.view().busy;
 gate.release();await pending;
 assert.equal(saveCalls,1);assert.equal(selected,'A');assert.equal(stillBusy,true);
 sameNote(f.view(),'A','Saved content');assert.equal(f.view().dirty,false);assert.equal(f.view().draft.title,'Saved title');
});

test('pending create is single-flight and its result cannot race another overview selection',async t=>{
 const f=await fixture(t),gate=f.hold('notes.create'),pending=f.run('create');await gate.ready;
 await f.open('A');await f.run('create');
 const creates=f.calls.filter(call=>call.method==='notes.create').length;
 gate.release();await pending;
 assert.equal(creates,1);assert.equal(f.store.state.scratchpad.notes.length,4);
 assert.equal(f.view().draft.title,'Untitled note');assert.equal(f.view().draft.text,'');
 assert.equal(f.view().busy,false);
});

test('discard owns its pending read and cannot overlap another discard or source open',async t=>{
 const f=await fixture(t);await f.open('A');f.edit({text:'Discard this phone edit'});
 const count=f.calls.length,gate=f.hold('notes.get'),pending=f.run('discard');await gate.ready;
 await f.run('discard');await f.open('B');const requests=f.calls.length-count;
 gate.release();await pending;
 assert.equal(requests,1);sameNote(f.view(),'A','Alpha 🦊\nKeep the first note.');assert.equal(f.view().dirty,false);
 assert.equal(f.view().notice,'Phone edits discarded. Showing the computer version.');
});

test('a pending foreground open blocks stale mutation callbacks before dispatch',async t=>{
 const f=await fixture(t);await f.open('A');
 const gate=f.hold('notes.get'),pending=f.open('B');await gate.ready;
 const calls=f.calls.length;await f.run('create');await f.run('save');const mutations=f.calls.slice(calls).filter(call=>['notes.create','notes.save'].includes(call.method));
 gate.release();await pending;
 assert.equal(mutations.length,0);sameNote(f.view(),'B');assert.equal(f.store.state.scratchpad.notes.length,3);
});

test('current list failure is visible and explicit refresh clears it on success',async t=>{
 const f=await fixture(t),gate=f.hold('notes.phone.view'),pending=f.run('refresh');await gate.ready;
 gate.fail('Current metadata failed');await pending;assert.equal(f.view().error,'Current metadata failed');assert.equal(f.view().busy,false);
 await f.run('refresh');assert.equal(f.view().error,'');assert.equal(f.view().view.notes.length,3);
});

test('latest-started list refresh retains newer note metadata after reverse completion',async t=>{
 const f=await fixture(t),gate=f.hold('notes.phone.view'),old=f.run('reload');await gate.ready;
 await f.updateBackend('A',{title:'New metadata title'});await f.run('reload');
 gate.release();await old;
 assert.equal(f.view().view.notes.find(note=>note.id==='A').title,'New metadata title');
});

test('legacy desktop save and explicit discard retain their original behavior',async t=>{
 const f=await fixture(t,{legacy:true});await f.open('A');f.edit({title:'Legacy edited title',text:'Legacy saved body'});
 await f.run('save');sameNote(f.view(),'A','Legacy saved body');assert.equal(f.view().dirty,false);
 f.edit({text:'Temporary phone edit'});await f.run('discard');sameNote(f.view(),'A','Legacy saved body');assert.equal(f.view().dirty,false);
});

test('unmount retires a save completion and its post-save refresh',async t=>{
 const f=await fixture(t);await f.open('A');f.edit({text:'Accepted before unmount'});
 const gate=f.hold('notes.save'),pending=f.run('save');await gate.ready;
 const writes=f.stateWrites.length,calls=f.calls.length;f.unmount();gate.release();await pending;
 assert.equal(f.stateWrites.length,writes);assert.equal(f.calls.length,calls);
 assert.equal(f.store.state.scratchpad.notes.find(note=>note.id==='A').text,'Accepted before unmount','accepted backend mutation is retained');
});
