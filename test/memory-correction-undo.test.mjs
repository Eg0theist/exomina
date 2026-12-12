import test from 'node:test';
import assert from 'node:assert/strict';
import {correctionFixture,source} from './support/memory-correction-fixture.mjs';

async function fixture(t){
 const f=await correctionFixture();t.after(()=>f.close());return f;
}
async function chain(f){
 await f.add('a','Juniper relay uses the north endpoint.');
 await f.add('b','First correction: that endpoint is west.');
 await f.add('c','Final correction: that endpoint is east.');
 await f.correct('a','b');await f.correct('b','c');
 f.query('Juniper');await f.load();await f.settle();
}
const pairs=f=>f.links().filter(row=>row.kind==='superseded').map(row=>[row.olderId,row.newerId]);
const mutations=f=>f.calls.filter(call=>call.method==='memory.evidence');

test('a direct correction remains removable and preserves both originals',async t=>{
 const f=await fixture(t);await f.add('a','Birch interval is 10.');await f.add('b','Birch interval is 20.');
 await f.correct('a','b');const before=await f.originals();f.query('Birch');await f.load();
 assert.equal(f.controls('a').length,1);await f.remove('a');await f.settle();
 assert.deepEqual(pairs(f),[]);assert.deepEqual(await f.originals(),before);assert.equal(f.view().busy,false);
});

test('the displayed chain control targets its direct edge rather than the terminal note',async t=>{
 const f=await fixture(t);await chain(f);
 const row=f.view().value.notes.find(note=>note.id==='a');
 assert.equal(row.evidence.supersededBy.id,'c');
 assert.deepEqual(f.controls('a').map(control=>control.target),['b']);
 assert.equal(row.correctionLinks[0].text,'First correction: that endpoint is west.');
});

test('clicking the chain control removes A to B and preserves B to C',async t=>{
 const f=await fixture(t);await chain(f);const before=await f.originals();
 await f.remove('a');await f.settle();
 assert.deepEqual(pairs(f),[['b','c']]);assert.deepEqual(await f.originals(),before);
 const [row]=await f.memory.recall('Juniper');assert.equal(row.evidence.supersededBy,null);
 assert.deepEqual(f.controls('a'),[]);assert.match(f.view().notice,/correction link removed/i);
});

test('a branching source offers both direct edges and removes only the chosen branch',async t=>{
 const f=await fixture(t);for(const id of ['a','b','c'])await f.add(id,'Maple '+id+' endpoint.');
 await f.correct('a','b');await f.correct('a','c');f.query('Maple a');await f.load();
 assert.equal(f.view().value.notes.find(note=>note.id==='a').evidence.supersession.status,'ambiguous');
 assert.deepEqual(new Set(f.controls('a').map(item=>item.target)),new Set(['b','c']));
 await f.remove('a','b');await f.settle();assert.deepEqual(pairs(f),[['a','c']]);
 assert.equal((await f.memory.recall('Maple a')).find(note=>note.id==='a').evidence.supersededBy.id,'c');
});

test('convergent paths preserve the other branch and all downstream links',async t=>{
 const f=await fixture(t);for(const id of ['a','b','c','d'])await f.add(id,'Alder '+id+' endpoint.');
 for(const [a,b]of [['a','b'],['a','c'],['b','d'],['c','d']])await f.correct(a,b);
 f.query('Alder a');await f.load();await f.remove('a','b');await f.settle();
 assert.deepEqual(pairs(f),[['a','c'],['b','d'],['c','d']]);
 assert.equal((await f.memory.recall('Alder a')).find(note=>note.id==='a').evidence.supersededBy.id,'d');
});

test('deleted correction targets stay redacted and their direct link can be removed',async t=>{
 const f=await fixture(t);await f.add('a','Willow interval is 12.');await f.add('gone','Deleted target sentinel.');
 await f.correct('a','gone');await f.memory.remove('gone');const before=await f.originals();
 f.query('Willow');await f.load();assert.doesNotMatch(JSON.stringify(f.view().value),/Deleted target sentinel/);
 assert.deepEqual(f.controls('a').map(item=>item.target),['gone']);
 const link=f.view().value.notes[0].correctionLinks[0];assert.equal(!!link.unavailable,true);assert.ok(!link.text);
 await f.remove('a','gone');await f.settle();assert.deepEqual(pairs(f),[]);
 assert.equal(await f.memory.getNote('gone'),null);assert.deepEqual(await f.originals(),before);
});

test('an unavailable branch does not hide a surviving direct correction',async t=>{
 const f=await fixture(t);for(const id of ['a','b','gone'])await f.add(id,'Cedar '+id+' endpoint.');
 await f.correct('a','b');await f.correct('a','gone');await f.memory.remove('gone');
 f.query('Cedar a');await f.load();assert.equal(f.view().value.notes.find(note=>note.id==='a').evidence.supersession.status,'unresolved');
 assert.deepEqual(new Set(f.controls('a').map(item=>item.target)),new Set(['b','gone']));
 await f.remove('a','gone');await f.settle();assert.deepEqual(pairs(f),[['a','b']]);
});

test('direct-link controls are bounded and retain unshown links without automatic removal',async t=>{
 const f=await fixture(t);await f.add('a','Rowan source endpoint.');
 for(let i=0;i<35;i++){const id='target-'+String(i).padStart(2,'0');await f.add(id,'Independent target '+i);await f.correct('a',id);}
 f.query('Rowan');await f.load();let row=f.view().value.notes[0];
 assert.equal(row.correctionLinks.length,32);assert.equal(row.moreCorrectionLinks,true);
 const shown=new Set(row.correctionLinks.map(link=>link.id));await f.remove('a');await f.settle();
 row=f.view().value.notes[0];assert.equal(row.correctionLinks.length,32);assert.equal(row.moreCorrectionLinks,true);
 assert.ok(row.correctionLinks.some(link=>!shown.has(link.id)));
 assert.equal(pairs(f).length,34);assert.equal(mutations(f).length,1);
 assert.match(source,/More correction links remain/);
});

test('a legacy reverse edge on the same pair survives directed removal',async t=>{
 const f=await fixture(t);await f.add('a','Poplar a.');await f.add('b','Poplar b.');await f.correct('a','b');
 f.memory.db.prepare('INSERT INTO note_relations VALUES(?,?,?,?)').run('b','a','superseded','2026-01-01T00:00:00.000Z');
 f.query('Poplar a');await f.load();assert.equal(f.view().value.notes.find(note=>note.id==='a').evidence.supersession.reason,'cycle');
 await f.remove('a');await f.settle();assert.deepEqual(pairs(f),[['b','a']]);
});

test('a legacy link to a missing target can be removed without creating a note',async t=>{
 const f=await fixture(t);await f.add('a','Hazel original source.');
 f.memory.db.prepare('INSERT INTO note_relations VALUES(?,?,?,?)').run('a','never-created','superseded','2026-01-01T00:00:00.000Z');
 const before=await f.originals();f.query('Hazel');await f.load();await f.remove('a','never-created');await f.settle();
 assert.deepEqual(pairs(f),[]);assert.equal(await f.memory.getNote('never-created'),null);assert.deepEqual(await f.originals(),before);
});

test('a source deleted after review is not restored or used to clear stale links',async t=>{
 const f=await fixture(t);await chain(f);await f.memory.remove('a');const before=pairs(f);
 await f.remove('a');await f.settle();assert.deepEqual(pairs(f),before);
 assert.equal(await f.memory.getNote('a'),null);assert.match(f.view().error,/Memory not found/);assert.equal(f.view().notice,'');
});

test('review-only direct links leave stored originals, metadata and tool recall shape unchanged',async t=>{
 const f=await fixture(t);await chain(f);const before=await f.originals(),meta={...f.memory.meta()},events=f.events.length;
 await f.load();await f.load();assert.deepEqual(await f.originals(),before);assert.deepEqual({...f.memory.meta()},meta);assert.equal(f.events.length,events);
 const recall=await f.memory.recallPage({query:'Juniper'});assert.equal('correctionLinks' in recall.results[0],false);
 assert.equal(f.view().value.notes[0].correctionLinks.length,1);
});

test('the new removal action preserves coexist and reversed relationships',async t=>{
 const f=await fixture(t);for(const id of ['a','b','c','d'])await f.add(id,'Ash '+id+' source.');
 await f.correct('a','b');await f.correct('c','a');
 await f.memory.recordEvidence({id:'a',otherId:'d',action:'coexist'});
 await f.record({id:'a',otherId:'b',action:'clearCorrection'});await f.settle();
 assert.deepEqual(f.links(),[{olderId:'a',newerId:'d',kind:'coexist'},{olderId:'c',newerId:'a',kind:'superseded'}]);
 assert.equal(f.view().error,'');
});

test('a stale control never deletes a relation changed to coexist',async t=>{
 const f=await fixture(t);await f.add('a','Spruce old value.');await f.add('b','Spruce new value.');
 await f.correct('a','b');f.query('Spruce');await f.load();
 await f.memory.recordEvidence({id:'a',otherId:'b',action:'coexist'});
 await f.remove('a');await f.settle();
 assert.deepEqual(f.links(),[{olderId:'a',newerId:'b',kind:'coexist'}]);
 assert.match(f.view().error,/changed|already removed|no longer/i);assert.equal(f.view().notice,'');
});

test('repeated correction, removal, correction and removal does not consume downstream edges',async t=>{
 const f=await fixture(t);await chain(f);const before=await f.originals();
 for(let i=0;i<3;i++){
  if(i){await f.correct('a','b');await f.load();}
  await f.remove('a');await f.settle();assert.deepEqual(pairs(f),[['b','c']]);
 }
 assert.deepEqual(await f.originals(),before);
});

test('stale already-removed links report a conflict rather than successful removal',async t=>{
 const f=await fixture(t);await chain(f);
 await f.memory.recordEvidence({id:'a',otherId:'b',action:'clear'});
 await f.record({id:'a',otherId:'b',action:'clearCorrection'});await f.settle();
 assert.match(f.view().error,/changed|already removed|no longer/i);assert.equal(f.view().notice,'');
 assert.deepEqual(pairs(f),[['b','c']]);
});

test('same-turn duplicate correction callbacks issue one mutation',async t=>{
 const f=await fixture(t);await chain(f);
 const hold=f.hold('memory.evidence',{before:true});
 const first=f.remove('a',undefined,{renderAfter:false}),second=f.remove('a',undefined,{renderAfter:false});
 await hold.ready;assert.equal(mutations(f).length,1);hold.release();
 await Promise.all([first,second]);await f.settle();assert.deepEqual(pairs(f),[['b','c']]);
});

test('a search submitted during removal cannot refresh pre-removal state',async t=>{
 const f=await fixture(t);await chain(f);const hold=f.hold('memory.evidence',{before:true}),before=f.calls.length;
 const pending=f.remove('a');await hold.ready;await f.load();
 assert.equal(f.calls.length,before+1);hold.release();await pending;await f.settle();
 assert.deepEqual(pairs(f),[['b','c']]);
});

test('a rejected mutation retains links and has no success notice or automatic retry',async t=>{
 const f=await fixture(t);await chain(f);const before=pairs(f),hold=f.hold('memory.evidence',{before:true});
 const pending=f.remove('a');await hold.ready;hold.fail('Synthetic write rejected');await pending;await f.settle();
 assert.deepEqual(pairs(f),before);assert.match(f.view().error,/Synthetic write rejected/);
 assert.equal(f.view().notice,'');assert.equal(f.view().busy,false);assert.equal(mutations(f).length,1);
 await f.settle();assert.equal(mutations(f).length,1);
});

test('acknowledged removal remains explicit when its result refresh fails',async t=>{
 const f=await fixture(t);await chain(f);
 const hold=f.hold('memory.quality'),pending=f.remove('a');await hold.ready;
 hold.fail('Synthetic result refresh failed');await pending;await f.settle();
 assert.deepEqual(pairs(f),[['b','c']]);assert.match(f.view().notice,/correction link removed/i);
 assert.match(f.view().error,/saved.*refresh|removed.*refresh/i);assert.equal(f.view().busy,false);
 assert.equal(mutations(f).length,1);await f.load();await f.settle();assert.deepEqual(f.controls('a'),[]);
});

test('direct removal survives closing and reopening the actual SQLite store',async t=>{
 const f=await fixture(t);await chain(f);await f.remove('a');await f.settle();await f.reopen();
 assert.deepEqual(pairs(f),[['b','c']]);assert.equal((await f.memory.recall('Juniper'))[0].evidence.supersededBy,null);
});

test('removal and context invalidation roll back together if the revision write fails',async t=>{
 const f=await fixture(t);await chain(f);const before=pairs(f),revision=f.memory.meta().revision;
 f.memory.db.exec("CREATE TRIGGER synthetic_revision_fault BEFORE UPDATE ON memory_meta BEGIN SELECT RAISE(ABORT,'Synthetic revision fault'); END;");
 await assert.rejects(f.memory.recordEvidence({id:'a',otherId:'b',action:'clearCorrection'}),/Synthetic revision fault/);
 assert.deepEqual(pairs(f),before);assert.equal(f.memory.meta().revision,revision);
 f.memory.db.exec('DROP TRIGGER synthetic_revision_fault');
 await f.memory.recordEvidence({id:'a',otherId:'b',action:'clearCorrection'});assert.deepEqual(pairs(f),[['b','c']]);
 assert.equal(f.memory.meta().revision,revision+1);
});

test('confirmation and direct correction creation still use their original main dispatch',async t=>{
 const f=await fixture(t);await f.add('a','Beech source interval is 11.');await f.add('b','Beech correction interval is 17.');
 await f.record({id:'a',action:'confirm'});await f.settle();
 assert.ok((await f.memory.recall('Beech source'))[0].evidence.confirmedAt);
 await f.record({id:'a',otherId:'b',action:'superseded'});await f.settle();
 assert.deepEqual(pairs(f),[['a','b']]);assert.equal(f.events.length,2);assert.equal(f.view().error,'');
});

test('legacy bidirectional clear remains compatible for existing review callers',async t=>{
 const f=await fixture(t);await f.add('a','Holly a.');await f.add('b','Holly b.');
 await f.correct('a','b');await f.memory.recordEvidence({id:'b',otherId:'a',action:'clear'});
 assert.deepEqual(pairs(f),[]);
});
