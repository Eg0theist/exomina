import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {MemoryStore} from '../desktop/note-store.mjs';
import {sqlitePath} from '../desktop/sqlite-path.mjs';
import {collect} from './support/memory-read-pages.mjs';

async function fixture(t){
 const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-premise-context-')),store=new MemoryStore(dir);
 await store.init();t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true});});return {store,dir};
}
const link=(store,sourceId,dependentId)=>store.knowledgeOperation({action:'depends',sourceId,dependentId});

test('one SQLite snapshot keeps root text and dependency comparisons coherent during an external write',async t=>{
 const {store,dir}=await fixture(t);await store.note('Source first text.',{id:'s'});await store.note('Root first text.',{id:'r'});await link(store,'s','r');
 const writer=new DatabaseSync(sqlitePath(path.join(dir,'memory','notes.sqlite')));
 try{store.knowledge.read(()=>{
  assert.equal(store.db.prepare("SELECT text FROM notes WHERE id='r'").get().text,'Root first text.');
  writer.exec("BEGIN IMMEDIATE; UPDATE notes SET text='Source second text.' WHERE id='s'; UPDATE notes SET text='Root second text.' WHERE id='r'; COMMIT;");
  const view=store.knowledge.inspect({noteId:'r'});
  assert.equal(view.note.text,'Root first text.');assert.deepEqual(view.dependencyReview.edges[0].reasons,[]);
 });
 const view=store.knowledge.inspect({noteId:'r'});assert.equal(view.note.text,'Root second text.');assert.deepEqual(view.dependencyReview.edges[0].reasons,['source-changed','dependent-changed']);
 }finally{writer.close();}
});

test('large ancestry has a compact honest prompt projection and explicit full-graph recovery',async t=>{
 const {store}=await fixture(t);
 for(let i=0;i<64;i++)await store.note(i===63?'Hematite result uses the recorded chain.':'Synthetic chain premise '+i,{id:'n'+i});
 for(let i=0;i<63;i++)await link(store,'n'+i,'n'+(i+1));
 await store.applySyncedNote({id:'n0',text:'The oldest retained premise changed.',createdAt:'2026-02-01T00:00:00Z'});
 const [row]=await store.recall('Hematite');assert.equal(row.id,'n63');assert.equal(row.dependencyReview.state,'review-needed');assert.equal(row.dependencyReview.coverage,'complete');assert.equal(row.dependencyReview.reasonCounts['source-changed'],1);assert.equal(row.dependencyReview.observedEdges,63);assert.equal(row.dependencyReview.edges.length,4);assert.equal(row.dependencyReview.omittedEdges,59);assert.ok(Buffer.byteLength(JSON.stringify(row.dependencyReview))<=1800);
 const {joined:full, fragments}=await collect(store,'memory_knowledge',{noteId:row.dependencyReview.rootId});
 assert.ok(fragments.has('dependencyReview'));assert.equal(full.dependencyReview.edges.length,63);assert.equal(full.dependencyReview.edges.at(-1).sourceId,'n0');assert.deepEqual(full.dependencyReview.edges.at(-1).reasons,['source-changed']);
 const brief=await store.brief({query:'Hematite',stableBytes:0,relevantLimit:1});assert.match(brief.relevant,/Hematite result/);assert.match(brief.relevant,/"omittedEdges":59/);assert.match(brief.relevant,/source-changed/);
});

test('empty-query recall retains its prior order and adds no inferred or unrelated dependencies',async t=>{
 const {store}=await fixture(t);await store.note('Original source.',{id:'a'});await store.note('Retained result.',{id:'r'});await store.note('Independent retained note.',{id:'u'});await link(store,'a','r');
 const before=await store.list(),rows=await store.recall('');
 assert.deepEqual(rows.map(row=>row.id),before.map(row=>row.id));assert.ok(rows.find(row=>row.id==='r').dependencyReview);assert.equal(rows.find(row=>row.id==='u').dependencyReview,undefined);assert.equal(rows.find(row=>row.id==='a').dependencyReview,undefined);
 assert.deepEqual(await store.list(),before);
});

test('exact stored text is pinned without Unicode normalization and review is independent of historical asOf',async t=>{
 const {store}=await fixture(t);await store.note('Café source.',{id:'s'});await store.note('Unicode result.',{id:'r'});await link(store,'s','r');
 await store.applySyncedNote({id:'s',text:'Cafe\u0301 source.',createdAt:'2026-02-01T00:00:00Z'});
 const view=await store.knowledgeOperation({noteId:'r',asOf:'2020-01-01'});assert.deepEqual(view.dependencyReview.edges[0].reasons,['source-changed']);assert.match(view.dependencyReview.notice,/independent of asOf/);
 await link(store,'s','r');assert.equal((await store.knowledgeOperation({noteId:'r'})).dependencyReview.state,'unchanged');
});

test('one batch compares distinct historical pins for a shared current ancestor independently',async t=>{
 const {store}=await fixture(t);await store.note('Shared source version one.',{id:'s'});await store.note('Tourmaline first result.',{id:'a'});await store.note('Tourmaline second result.',{id:'b'});
 await link(store,'s','a');await store.applySyncedNote({id:'s',text:'Shared source version two.',createdAt:'2026-02-01T00:00:00Z'});await link(store,'s','b');
 const rows=await store.recall('Tourmaline');assert.deepEqual(rows.find(row=>row.id==='a').dependencyReview.edges[0].reasons,['source-changed']);assert.deepEqual(rows.find(row=>row.id==='b').dependencyReview.edges[0].reasons,[]);
 await store.applySyncedNote({id:'s',text:'Shared source version three.',createdAt:'2026-03-01T00:00:00Z'});
 assert.ok((await store.recall('Tourmaline')).every(row=>row.dependencyReview.edges[0].reasons.includes('source-changed')));
});
