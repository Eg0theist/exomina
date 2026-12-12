import test from 'node:test';
import assert from 'node:assert/strict';
import {taskPromptFixture,turn} from './support/task-prompt-fixture.mjs';

function setup(){
 const f=taskPromptFixture();f.open();f.change('name','Reusable review');
 f.change('shortcut','review-work');f.change('text','Submitted procedure');return f;
}
async function finish(f,pending,index=0){f.resolve(index);await pending;await f.settle();}
const hasUnsavedStatus=f=>assert.match(f.view().status,/earlier version saved.*newer changes.*not saved/i);
const idOf=f=>f.records()[0].id;

test('an unchanged successful save closes and persists the submitted prompt once',async()=>{
 const f=setup(),pending=f.submit();
 assert.equal(f.view().saving,true);assert.equal(f.view().saveDisabled,true);assert.equal(f.view().closeDisabled,true);
 assert.deepEqual(f.calls[0].payload,{name:'Reusable review',shortcut:'review-work',text:'Submitted procedure'});
 await finish(f,pending);
 assert.equal(f.view().form,null);assert.equal(f.view().saving,false);
 assert.deepEqual(f.modal,[true,false]);assert.equal(f.records().length,1);
 assert.equal(f.records()[0].text,'Submitted procedure');assert.equal(f.writes.length,1);
});

for(const [field,value] of [['name','Newer name'],['shortcut','newer-review'],['text','Newer procedure'],['source','1']]){
 test('a newer '+field+' edit survives success with an acknowledged identity and clear feedback',async()=>{
  const f=setup(),pending=f.submit();
  f.change(field,value);const expected=structuredClone(f.view().form);
  await finish(f,pending);
  assert.ok(f.view().form,'newer editable form stays open');
  for(const key of ['name','shortcut','text','source'])assert.equal(f.view().form[key],expected[key]);
  assert.equal(f.view().form.id,idOf(f));assert.deepEqual(f.modal,[true]);
  assert.equal(f.view().saving,false);assert.equal(f.view().saveDisabled,false);hasUnsavedStatus(f);
  assert.equal(f.records()[0].text,'Submitted procedure');assert.equal(f.calls.length,1,'never autosave newer work');
 });
}

test('editing away and back is still a newer revision',async()=>{
 const f=setup(),pending=f.submit();f.change('text','Temporary edit');f.change('text','Submitted procedure');
 await finish(f,pending);
 assert.ok(f.view().form);assert.equal(f.view().form.text,'Submitted procedure');hasUnsavedStatus(f);
});

test('a second explicit save updates the same backend prompt and leaves exactly one record',async()=>{
 const f=setup(),pending=f.submit();f.change('text','Newer procedure');f.change('name','Newer name');
 await finish(f,pending);const id=idOf(f);
 const second=f.submit();assert.equal(f.calls[1].payload.id,id);
 assert.equal(f.calls[1].payload.text,'Newer procedure');
 await finish(f,second,1);
 assert.equal(f.records().length,1);assert.equal(f.records()[0].id,id);
 assert.equal(f.records()[0].name,'Newer name');assert.equal(f.records()[0].text,'Newer procedure');
 assert.equal(f.view().form,null);assert.equal(f.writes.length,2);assert.deepEqual(f.modal,[true,false]);
});

test('later field and source edits keep the saved id across successive partial saves',async()=>{
 const f=setup(),first=f.submit();f.change('text','Second version');await finish(f,first);
 const id=idOf(f);
 f.change('name','Renamed');f.change('shortcut','changed-shortcut');f.change('source','template');
 assert.equal(f.view().form.id,id);
 const second=f.submit();f.change('text','Third version');await finish(f,second,1);
 assert.equal(f.view().form.id,id);hasUnsavedStatus(f);
 const third=f.submit();assert.equal(f.calls[2].payload.id,id);
 await finish(f,third,2);
 assert.equal(f.records().length,1);assert.equal(f.records()[0].id,id);
 assert.equal(f.records()[0].shortcut,'changed-shortcut');assert.equal(f.records()[0].text,'Third version');
});

test('edits made while the post-save App refresh waits are also retained',async()=>{
 const f=setup(),releaseRefresh=f.holdRefresh(),pending=f.submit();
 f.resolve();await turn();assert.equal(f.records().length,1);assert.equal(f.refreshes.length,1);
 f.change('text','Edited during refresh');releaseRefresh();await pending;await f.settle();
 assert.equal(f.view().form.text,'Edited during refresh');assert.equal(f.view().form.id,idOf(f));hasUnsavedStatus(f);
});

test('edits made before the next render are not discarded by success',async()=>{
 const f=setup(),pending=f.submit();
 f.change('name','Synchronous name',{rerender:false});f.change('text','Synchronous text',{rerender:false});
 f.resolve();await pending;await f.settle();
 assert.equal(f.view().form.name,'Synchronous name');assert.equal(f.view().form.text,'Synchronous text');hasUnsavedStatus(f);
});

for(const rerender of [false,true])test('repeated submits '+(rerender?'while pending':'before rerender')+' dispatch only once',async()=>{
 const f=setup(),first=f.submit({rerender}),second=f.submit({rerender});
 const count=f.calls.length;for(let i=0;i<f.requests.length;i++)f.resolve(i);
 await Promise.all([first,second]);await f.settle();assert.equal(count,1);
 assert.equal(f.records().length,1);assert.equal(f.writes.length,1);
});

test('close, Escape and reopening cannot replace the form during a pending save',async()=>{
 const f=setup(),pending=f.submit({rerender:false});
 f.close();f.open();f.escape();
 assert.equal(f.view().form.text,'Submitted procedure');
 assert.deepEqual(f.modal,[true]);
 await finish(f,pending);assert.equal(f.view().form,null);
});

test('failed save retains current fields, reports failure and permits an explicit retry',async()=>{
 const f=setup(),pending=f.submit();f.change('name','Unsaved name');f.change('text','Unsaved procedure');
 f.reject();await pending;await f.settle();
 assert.equal(f.view().form.name,'Unsaved name');assert.equal(f.view().form.text,'Unsaved procedure');
 assert.match(f.view().error,/Synthetic prompt save failure/);assert.equal(f.view().status,'');
 assert.equal(f.view().saving,false);assert.equal(f.records().length,0);assert.deepEqual(f.modal,[true]);
 const retry=f.submit();assert.equal(f.calls[1].payload.text,'Unsaved procedure');await finish(f,retry,1);
 assert.equal(f.records().length,1);assert.equal(f.view().form,null);
});

test('failed second save retains the acknowledged id and leaves the earlier backend version intact',async()=>{
 const f=setup(),first=f.submit();f.change('text','Second version');await finish(f,first);const id=idOf(f);
 const second=f.submit();f.change('text','Third version');f.reject(1,'Second save failed');await second;await f.settle();
 assert.equal(f.view().form.id,id);assert.equal(f.view().form.text,'Third version');
 assert.equal(f.records().length,1);assert.equal(f.records()[0].text,'Submitted procedure');
 const retry=f.submit();assert.equal(f.calls[2].payload.id,id);await finish(f,retry,2);
 assert.equal(f.records().length,1);assert.equal(f.records()[0].text,'Third version');
});

test('real backend validation failures preserve edits without retrying automatically',async()=>{
 const f=setup();f.change('shortcut','invalid shortcut');
 const pending=f.submit();f.change('text','Kept after validation');await finish(f,pending);
 assert.match(f.view().error,/short name/);assert.equal(f.view().form.text,'Kept after validation');
 assert.equal(f.records().length,0);assert.equal(f.calls.length,1);assert.equal(f.view().saving,false);
});

test('a synchronous onSave throw releases the guard and preserves the form',async()=>{
 const f=setup();const save=f.props.onSave;f.props.onSave=()=>{throw Error('Immediate failure');};f.render();
 await f.submit();await f.settle();
 assert.match(f.view().error,/Immediate failure/);assert.equal(f.view().form.text,'Submitted procedure');assert.equal(f.view().saving,false);
 f.props.onSave=save;f.render();const retry=f.submit();await finish(f,retry);
 assert.equal(f.view().form,null);
});

for(const success of [true,false])test('unmounted '+(success?'success':'failure')+' cannot close a newer modal or update local state',async()=>{
 const f=setup(),pending=f.submit();f.unmount();
 if(success)f.resolve();else f.reject();await pending;await turn();
 assert.deepEqual(f.modal,[true]);assert.equal(f.lateSetters(),0);
 assert.equal(f.records().length,success?1:0);
});

test('closing a retained edit and reopening starts a separate new-prompt session',async()=>{
 const f=setup(),first=f.submit();f.change('text','Newer procedure');await finish(f,first);
 f.close();assert.equal(f.view().form,null);f.open();
 assert.equal(f.view().form.id,undefined);assert.equal(f.view().form.name,'');assert.equal(f.view().status,'');
});

test('editing to a duplicate shortcut retains both the saved identity and existing prompts',async()=>{
 const f=setup();await f.backend.savePrompt({name:'Other prompt',shortcut:'other-review',text:'Other procedure'});
 const first=f.submit();f.change('shortcut','other-review');await finish(f,first);const id=f.view().form.id;
 const second=f.submit();await finish(f,second,1);
 assert.match(f.view().error,/already in use/);assert.equal(f.view().form.id,id);assert.equal(f.view().form.shortcut,'other-review');
 assert.equal(f.records().length,2);assert.equal(f.records().find(prompt=>prompt.id===id).text,'Submitted procedure');
});

test('initial passive-effect setup cannot invalidate a save already waiting for its reply',async()=>{
 const f=taskPromptFixture({deferEffects:true});f.open();f.change('name','Review');f.change('shortcut','review-work');f.change('text','Procedure');
 const pending=f.submit();f.flushEffects();await finish(f,pending);
 assert.equal(f.view().form,null);assert.equal(f.view().saving,false);assert.deepEqual(f.modal,[true,false]);
});

test('effect cleanup and setup replay before interaction keeps normal saves usable',async()=>{
 const f=setup();f.replayEffects();const pending=f.submit();f.change('text','Later procedure');
 await finish(f,pending);assert.equal(f.view().form.text,'Later procedure');hasUnsavedStatus(f);
 const second=f.submit();await finish(f,second,1);assert.equal(f.view().form,null);
});
