import test from 'node:test';
import assert from 'node:assert/strict';
import {entityFixture} from './support/memory-entity-fixture.mjs';

async function fixture(t){const f=await entityFixture();t.after(()=>f.close());return f;}
const entity=(f,id)=>f.entities().find(item=>item.id===id);
const editor=f=>{const {selected,name,type,aliases}=f.view();return {selected,name,type,aliases};};
const definitions=f=>f.calls.filter(call=>call.payload.action==='define');

test('unchanged entity update retains its selected ID and writes validated fields',async t=>{
 const f=await fixture(t);f.choose(f.a.id);f.change('name',' Alpha updated ');f.change('aliases',' Alias one , Alias two ');
 await f.submit();await f.settle();
 assert.equal(f.view().selected,f.a.id);assert.equal(entity(f,f.a.id).name,'Alpha updated');
 assert.deepEqual(entity(f,f.a.id).aliases,['Alias one','Alias two']);assert.equal(f.entities().length,2);
 assert.equal(f.events.length,1);assert.equal(f.view().busy,false);assert.equal(f.view().error,'');
});

test('delayed update cannot retarget newer Beta fields; next explicit save updates Beta only',async t=>{
 const f=await fixture(t);f.choose(f.a.id);f.change('name','Alpha acknowledged');
 const hold=f.hold('define'),pending=f.submit();await f.settle();
 f.choose(f.b.id);f.change('name','Beta newer');f.change('aliases','Beta current alias');const newer=editor(f);
 hold.release();await pending;await f.settle();assert.deepEqual(editor(f),newer);
 await f.submit();await f.settle();
 assert.equal(entity(f,f.a.id).name,'Alpha acknowledged');assert.equal(entity(f,f.b.id).name,'Beta newer');
 assert.deepEqual(entity(f,f.b.id).aliases,['Beta current alias']);
});

test('delayed update preserves a replacement New entity editor',async t=>{
 const f=await fixture(t);f.choose(f.a.id);const hold=f.hold('define'),pending=f.submit();await f.settle();
 f.choose('');f.change('name','Replacement new');f.change('type','place');const newer=editor(f);
 hold.release();await pending;await f.settle();assert.deepEqual(editor(f),newer);
 await f.submit();await f.settle();assert.equal(f.entities().length,3);assert.notEqual(f.view().selected,f.a.id);
});

test('update round-trip selection remains owned by the later editor session',async t=>{
 const f=await fixture(t);f.choose(f.a.id);f.change('name','First version');
 const hold=f.hold('define'),pending=f.submit();await f.settle();
 f.choose(f.b.id);f.choose(f.a.id);f.change('name','Round-trip draft');const newer=editor(f);
 hold.release();await pending;await f.settle();assert.deepEqual(editor(f),newer);assert.equal(f.view().notice,'');
});

for(const [field,value] of [['name','Newer local title'],['type','place'],['aliases','Newer alias']]){
 test('create adopts acknowledged ID while preserving newer '+field,async t=>{
  const f=await fixture(t);f.choose('');f.change('name','Submitted create');
  const hold=f.hold('define'),pending=f.submit();await f.settle();f.change(field,value);const before=editor(f);
  hold.release();await pending;await f.settle();const id=f.view().selected;
  assert.ok(id&&id!==f.a.id&&id!==f.b.id);assert.deepEqual({...editor(f),selected:''},before);
  assert.equal(entity(f,id).name,'Submitted create');assert.match(f.view().notice,/submitted version/i);
  await f.submit();await f.settle();assert.equal(f.entities().length,3);assert.equal(f.view().selected,id);
  const saved=entity(f,id);if(field==='aliases')assert.deepEqual(saved.aliases,[value]);else assert.equal(saved[field],value);
 });
}

for(const destination of ['other','new-round-trip']){
 test('create acknowledgement preserves '+destination+' replacement session',async t=>{
  const f=await fixture(t);f.choose('');f.change('name','First new entity');
  const hold=f.hold('define'),pending=f.submit();await f.settle();
  f.choose(f.b.id);if(destination==='new-round-trip')f.choose('');
  f.change('name','Replacement fields');const newer=editor(f);
  hold.release();await pending;await f.settle();assert.deepEqual(editor(f),newer);assert.equal(f.view().notice,'');
  assert.equal(f.entities().length,3);
 });
}

test('unchanged removal clears editor and leaves original notes intact',async t=>{
 const f=await fixture(t);f.db.prepare('INSERT INTO notes VALUES(1,?,?,?,?,?)').run('source','Synthetic original','2026-01-01',0,1);
 f.choose(f.a.id);await f.forget();await f.settle();
 assert.deepEqual(editor(f),{selected:'',name:'',type:'project',aliases:''});assert.equal(entity(f,f.a.id),undefined);
 assert.equal(f.db.prepare('SELECT text FROM notes WHERE id=?').get('source').text,'Synthetic original');
});

test('removal cannot clear newer Beta selection or any Beta fields',async t=>{
 const f=await fixture(t);f.choose(f.a.id);
 const hold=f.hold('forget'),pending=f.forget();await f.settle();
 f.choose(f.b.id);f.change('name','Beta retained');f.change('aliases','Retained alias');const newer=editor(f);
 hold.release();await pending;await f.settle();assert.deepEqual(editor(f),newer);
 await f.submit();await f.settle();assert.equal(entity(f,f.b.id).name,'Beta retained');assert.equal(f.entities().length,1);
});

test('removal preserves a replacement New entity draft',async t=>{
 const f=await fixture(t);f.choose(f.a.id);
 const hold=f.hold('forget'),pending=f.forget();await f.settle();
 f.choose('');f.change('name','Independent new');const newer=editor(f);
 hold.release();await pending;await f.settle();assert.deepEqual(editor(f),newer);
});

for(const [field,value] of [['name','Retained removed draft'],['type','place'],['aliases','Surviving alias']]){
 test('removal detaches identity but preserves newer '+field,async t=>{
  const f=await fixture(t);f.choose(f.a.id);
  const hold=f.hold('forget'),pending=f.forget();await f.settle();f.change(field,value);const newer=editor(f);
  hold.release();await pending;await f.settle();assert.deepEqual(editor(f),{...newer,selected:''});
  assert.match(f.view().notice,/new entity/i);assert.equal(entity(f,f.a.id),undefined);
  await f.submit();await f.settle();assert.equal(f.entities().length,2);assert.notEqual(f.view().selected,f.a.id);
  const saved=entity(f,f.view().selected);if(field==='aliases')assert.deepEqual(saved.aliases,[value]);else assert.equal(saved[field],value);
 });
}

test('A to B to A during removal retains fields as a new entity, even without a later edit',async t=>{
 const f=await fixture(t);f.choose(f.a.id);
 const hold=f.hold('forget'),pending=f.forget();await f.settle();
 f.choose(f.b.id);f.choose(f.a.id);const newer=editor(f);
 hold.release();await pending;await f.settle();assert.deepEqual(editor(f),{...newer,selected:''});
 await f.submit();await f.settle();assert.notEqual(f.view().selected,f.a.id);assert.equal(f.entities().length,2);
});

test('same-session acknowledged create has its identity before a delayed refresh',async t=>{
 const f=await fixture(t);f.choose('');f.change('name','New with delayed index');
 const hold=f.hold('inspect'),pending=f.submit();await f.settle();
 assert.equal(hold.call()?.payload.action,'inspect');assert.ok(f.view().selected);assert.equal(f.view().busy,true);
 f.change('name','Later before refresh');hold.release();await pending;await f.settle();
 assert.equal(f.view().name,'Later before refresh');await f.submit();await f.settle();assert.equal(f.entities().length,3);
});

test('create acknowledgement survives failed refresh and explicit update does not create twice',async t=>{
 const f=await fixture(t);f.choose('');f.change('name','Created before refresh failure');
 const hold=f.hold('inspect'),pending=f.submit();await f.settle();
 hold.reject(Error('Synthetic index failure'));await pending;await f.settle();
 const id=f.view().selected;assert.ok(id);assert.equal(entity(f,id).name,'Created before refresh failure');
 assert.match(f.view().error,/saved.*index|index.*saved/i);f.change('name','Explicit acknowledged update');
 await f.submit();await f.settle();assert.equal(f.entities().length,3);assert.equal(entity(f,id).name,'Explicit acknowledged update');
});

test('removal acknowledgement survives failed index refresh without targeting deleted ID',async t=>{
 const f=await fixture(t);f.choose(f.a.id);const hold=f.hold('inspect'),pending=f.forget();await f.settle();
 assert.equal(f.view().selected,'');hold.reject(Error('Synthetic index failure'));await pending;await f.settle();
 assert.equal(entity(f,f.a.id),undefined);assert.equal(f.view().selected,'');assert.match(f.view().error,/saved.*index|index.*saved/i);
});

test('validation failure leaves exact editor recoverable with no automatic retry',async t=>{
 const f=await fixture(t);f.choose(f.a.id);f.change('name','');const before=editor(f),calls=definitions(f).length;
 await f.submit();await f.settle();assert.deepEqual(editor(f),before);assert.match(f.view().error,/valid entity name/);
 await f.settle();await f.settle();assert.equal(definitions(f).length,calls+1);assert.equal(f.view().busy,false);
 f.change('name','Corrected explicit retry');await f.submit();await f.settle();assert.equal(entity(f,f.a.id).name,'Corrected explicit retry');
});

test('failed mutation after choosing Beta preserves its current editor',async t=>{
 const f=await fixture(t);f.choose(f.a.id);const hold=f.hold('define',{before:true}),pending=f.submit();await f.settle();
 f.choose(f.b.id);f.change('name','Beta after failure');const newer=editor(f);
 hold.reject(Error('Synthetic save failure'));await pending;await f.settle();assert.deepEqual(editor(f),newer);assert.equal(f.view().busy,false);
 assert.equal(entity(f,f.a.id).name,'Synthetic Alpha');
});

for(const action of ['define','forget']){
 test('synchronous overlapping '+action+' callbacks issue one mutation',async t=>{
  const f=await fixture(t);f.choose(action==='define'?'':f.a.id);if(action==='define')f.change('name','One creation only');
  const hold=f.hold(action),first=action==='define'?f.submit():f.forget(),second=action==='define'?f.submit():f.forget();
  await f.settle();assert.equal(f.calls.filter(call=>call.payload.action===action).length,1);
  hold.release();await Promise.all([first,second]);await f.settle();assert.equal(f.events.length,1);
  assert.equal(f.entities().length,action==='define'?3:1);
 });
}

for(const phase of ['mutation','refresh']){
 test('unmount during '+phase+' prevents later state updates and further reads',async t=>{
  const f=await fixture(t);f.choose('');f.change('name','Saved without mounted editor');
  const hold=f.hold(phase==='mutation'?'define':'inspect'),pending=f.submit();await f.settle();
  f.unmount();const count=f.calls.length;hold.release();await pending;
  assert.equal(f.lateSetters(),0);assert.equal(f.calls.length,count);assert.equal(f.entities().length,3);
 });
}

test('read-only inspect retains backend notification boundary',async t=>{
 const f=await fixture(t);const count=f.events.length;await f.operation({action:'inspect',query:'Alpha alias'});await f.settle();
 assert.equal(f.view().value.entities[0].id,f.a.id);assert.equal(f.events.length,count);assert.equal(f.view().busy,false);
});

test('acknowledged selected identity remains an offered option after refresh fails or filters it out',async t=>{
 const f=await fixture(t);f.choose('');f.change('name','Created outside current index');
 const hold=f.hold('inspect'),pending=f.submit();await f.settle();const id=f.view().selected;
 assert.ok(f.view().offeredIds.includes(id));hold.reject(Error('Synthetic index failure'));
 await pending;await f.settle();assert.ok(f.view().offeredIds.includes(id));
 await f.operation({action:'inspect',query:'Beta alias'});await f.settle();
 assert.equal(f.view().selected,id);assert.ok(f.view().offeredIds.includes(id));assert.equal(f.view().name,'Created outside current index');
 f.choose(f.b.id);assert.equal(f.view().selected,f.b.id);assert.equal(f.view().name,'Synthetic Beta');
});

test('a later failed save clears an older successful editor notice',async t=>{
 const f=await fixture(t);f.choose(f.a.id);await f.submit();await f.settle();assert.match(f.view().notice,/saved/i);
 const hold=f.hold('define',{before:true}),pending=f.submit();await f.settle();
 hold.reject(Error('Synthetic second save failure'));await pending;await f.settle();
 assert.equal(f.view().notice,'');assert.match(f.view().error,/second save failure/);
});

for(const failed of [false,true]){
 test('reselection after acknowledged update uses saved fields through '+(failed?'failed':'delayed')+' refresh',async t=>{
  const f=await fixture(t);f.choose(f.a.id);f.change('name','Alpha acknowledged latest');f.change('aliases','Latest acknowledged alias');
  const hold=f.hold('inspect'),pending=f.submit();await f.settle();
  if(failed){hold.reject(Error('Synthetic later index failure'));await pending;await f.settle();}
  f.choose(f.b.id);f.choose(f.a.id);
  assert.equal(f.view().name,'Alpha acknowledged latest');assert.equal(f.view().aliases,'Latest acknowledged alias');
  if(!failed){hold.release();await pending;await f.settle();}
  await f.submit();await f.settle();assert.equal(entity(f,f.a.id).name,'Alpha acknowledged latest');
  assert.deepEqual(entity(f,f.a.id).aliases,['Latest acknowledged alias']);
 });
}
