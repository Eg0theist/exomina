import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {MemoryStore} from '../desktop/note-store.mjs';
import {sqlitePath} from '../desktop/sqlite-path.mjs';

async function fixture(t){
 const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-premise-snapshot-')),store=new MemoryStore(dir);
 await store.init();t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true});});return {store,dir};
}
const entries=brief=>JSON.parse(brief.relevant.slice(brief.relevant.indexOf('\n')+1));
const link=(store,sourceId,dependentId)=>store.knowledgeOperation({action:'depends',sourceId,dependentId});

test('a second dependent text edit is resent even when all comparison reasons remain identical',async t=>{
 const {store}=await fixture(t);await store.note('A retained premise.',{id:'s'});await store.note('Obsidian initial report.',{id:'r'});await link(store,'s','r');
 await store.applySyncedNote({id:'r',text:'Obsidian middle report.',createdAt:'2026-02-01T00:00:00Z'});
 const before=await store.brief({query:'Obsidian',stableBytes:0,relevantLimit:1});
 await store.applySyncedNote({id:'r',text:'Obsidian final report.',createdAt:'2026-02-01T00:00:00Z'});
 const after=await store.brief({query:'Obsidian',stableBytes:0,relevantLimit:1});
 assert.deepEqual(entries(before)[0].dependencyReview,entries(after)[0].dependencyReview);
 assert.notDeepEqual(after.relevantSeqs,before.relevantSeqs);assert.match(after.relevantDelta(before.relevantSeqs),/Obsidian final report/);
});

test('production brief selection and dependency projection use the same WAL snapshot',async t=>{
 const {store,dir}=await fixture(t);await store.note('Premise first text.',{id:'s'});await store.note('Garnet first report.',{id:'r'});await link(store,'s','r');
 const writer=new DatabaseSync(sqlitePath(path.join(dir,'memory','notes.sqlite'))),select=store.recallRows.bind(store);let calls=0;
 try{
  // Observe the real selection boundary; mutate from a separate connection.
  store.recallRows=(...args)=>{
   const rows=select(...args);calls++;
   writer.exec("BEGIN IMMEDIATE; UPDATE notes SET text='Premise second text.' WHERE id='s'; UPDATE notes SET text='Garnet second report.' WHERE id='r'; COMMIT;");
   return rows;
  };
  const before=entries(await store.brief({query:'Garnet',stableBytes:0,relevantLimit:1}))[0];
  assert.equal(calls,1);assert.equal(before.text,'Garnet first report.');assert.deepEqual(before.dependencyReview.edges[0].reasons,[]);
  store.recallRows=select;
  const after=entries(await store.brief({query:'Garnet',stableBytes:0,relevantLimit:1}))[0];
  assert.equal(after.text,'Garnet second report.');assert.deepEqual(after.dependencyReview.edges[0].reasons,['source-changed','dependent-changed']);
 }finally{store.recallRows=select;writer.close();}
});

test('a correction target deleted during selection remains snapshot-consistent then becomes unresolved',async t=>{
 const {store,dir}=await fixture(t);await store.note('Ametrine legacy port is 18.',{id:'old'});await store.note('Corrected port is 21.',{id:'new'});
 await store.recordEvidence({id:'old',otherId:'new',action:'superseded'});
 const writer=new DatabaseSync(sqlitePath(path.join(dir,'memory','notes.sqlite'))),select=store.recallRows.bind(store);
 try{
  store.recallRows=(...args)=>{const rows=select(...args);writer.exec("UPDATE notes SET deleted=1,text='' WHERE id='new'");return rows;};
  const before=entries(await store.brief({query:'Ametrine',stableBytes:0,relevantLimit:1}))[0];assert.equal(before.id,'new');assert.equal(before.text,'Corrected port is 21.');
  store.recallRows=select;
  const after=entries(await store.brief({query:'Ametrine',stableBytes:0,relevantLimit:1}))[0];assert.equal(after.id,'old');assert.equal(after.correction.status,'unresolved');assert.doesNotMatch(after.text,/Corrected port/);
 }finally{store.recallRows=select;writer.close();}
});

test('recall page rank and deferred review share a WAL snapshot', async t => {
  const {store, dir} = await fixture(t);
  await store.note('Valve initially open.', {id: 'source'});
  await store.note('Saffron log used the valve setting.', {id: 'result'});
  await link(store, 'source', 'result');
  const writer = new DatabaseSync(sqlitePath(path.join(dir, 'memory', 'notes.sqlite')));
  try {
    const rank = store.recallRows.bind(store);
    const selection = t.mock.method(store, 'recallRows', (...args) => {
      const rows = rank(...args);
      writer.prepare('UPDATE notes SET text=? WHERE id=?').run('Valve now closed.', 'source');
      return rows;
    });

    async function review() {
      const response = await store.call('memory_recall', {query: 'saffron', limit: 1});
      assert.equal(response.isError, false);
      return JSON.parse(response.content[0].text).results[0].dependencyReview.edges[0].reasons;
    }

    assert.deepEqual(await review(), []);
    assert.equal(selection.mock.callCount(), 1);
    selection.mock.restore();
    assert.deepEqual(await review(), ['source-changed']);
  } finally {
    writer.close();
  }
});

test('the prompt brief reviews only the notes it assembles', async t => {
  const {store} = await fixture(t);
  for (let i = 0; i < 36; i++) {
    await store.note(`Cobalt sample ${i}.`, {id: 'sample-' + i});
  }
  await store.note('Original basis for a sample.', {id: 'basis'});
  await link(store, 'basis', 'sample-30');
  const review = t.mock.method(store.knowledge, 'reviewSummary');
  const brief = await store.brief({query: 'cobalt', relevantLimit: 2});
  const relevant = entries(brief);

  assert.deepEqual(relevant.map(row => row.id), ['sample-30', 'sample-29']);
  assert.equal(relevant[0].dependencyReview.state, 'unchanged');
  assert.equal(relevant[1].dependencyReview, undefined);
  assert.deepEqual(review.mock.calls.map(call => call.arguments[0]), [
    'basis', 'sample-35', 'sample-34', 'sample-33', 'sample-32', 'sample-31',
    'sample-30', 'sample-29',
  ]);
});

test('compact review handles maximal normal and oversized imported identifiers explicitly',async t=>{
 const {store}=await fixture(t);const root='😀'.repeat(60),source='🧪'.repeat(60);
 await store.note('Large identity source.',{id:source});await store.note('Large identity result.',{id:root});await link(store,source,root);
 let review=(await store.recall('Large identity result')).find(row=>row.id===root).dependencyReview;
 assert.ok(Buffer.byteLength(JSON.stringify(review))<=1800);assert.equal(review.observedEdges,1);assert.equal(review.omittedEdges,1-review.edges.length);
 // Simulate a legacy/imported identifier outside the current recording contract.
 const huge='x'.repeat(4000);await store.note('Oversized legacy root.',{id:huge});store.db.prepare('INSERT INTO memory_dependencies(source_id,dependent_id,recorded_at) VALUES(?,?,?)').run(source,huge,'2025-01-01');
 review=(await store.recall('Oversized legacy root')).find(row=>row.id===huge).dependencyReview;
 assert.ok(Buffer.byteLength(JSON.stringify(review))<=1800);assert.equal(review.rootId,undefined);assert.equal(review.rootIdOmitted,true);assert.equal(review.omittedEdges,1);
});
