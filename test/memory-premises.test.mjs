import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,mkdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {MemoryStore} from '../desktop/note-store.mjs';
import {sqlitePath} from '../desktop/sqlite-path.mjs';
import {collect} from './support/memory-read-pages.mjs';
import {planSharedContext,rememberSharedContext} from '../desktop/shared-context.mjs';
import {memoryPremiseCases,setupMemoryPremiseCase} from './support/memory-premise-cases.mjs';

async function fixture(t) {
 const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-premises-test-')),store=new MemoryStore(dir);
 await store.init();t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true});});return store;
}
const inspect=async(store,id)=>(await collect(store,'memory_knowledge',{noteId:id})).joined;
const triples=review=>review?.edges.map(edge=>[edge.sourceId,edge.dependentId,edge.reasons])||[];
const briefEntries=brief=>brief.relevant.startsWith('Shared memory')?JSON.parse(brief.relevant.slice(brief.relevant.indexOf('\n')+1)):[];
const depends=(store,sourceId,dependentId,remove=false)=>store.knowledgeOperation({action:'depends',sourceId,dependentId,remove});

for(const item of memoryPremiseCases)test('recorded premise corpus: '+item.id,async t=>{
 const store=await fixture(t);await setupMemoryPremiseCase(store,item);
 const originals=await store.list(),revision=store.meta().revision;
 const result=await inspect(store,item.root);
 const row=(await store.recall(item.needle)).find(row=>row.id===item.root);
 const page=JSON.parse((await store.call('memory_recall',{query:item.needle})).content[0].text);
 const dispatched=page.results.find(row=>row.id===item.root);
 const brief=await store.brief({query:item.needle,stableBytes:0,relevantLimit:1});
 const entry=briefEntries(brief).find(row=>row.id===item.root);
 assert.ok(row,'ranked recall retains target');assert.ok(entry,'brief retains target');
 assert.deepEqual(triples(result.dependencyReview),item.expected);
 assert.deepEqual(triples(row.dependencyReview),item.expected);
 assert.deepEqual(triples(dispatched?.dependencyReview),item.expected);
 assert.deepEqual(triples(entry.dependencyReview),item.expected);
 if(item.expected.length){
  assert.equal(result.dependencyReview.coverage,'complete');
  assert.equal(result.dependencyReview.state,item.expected.some(edge=>edge[2].length)?'review-needed':'unchanged');
  assert.match(result.dependencyReview.notice,/not truth/);
  assert.deepEqual(new Set(result.dependencyReview.nodes.map(node=>node.id)),new Set([item.root,...item.expected.flatMap(edge=>edge.slice(0,2))]));
  assert.ok(result.dependencyReview.edges.every(edge=>edge.recordedAt));
 }else{assert.equal(result.dependencyReview,null);assert.equal(row.dependencyReview,undefined);}
 assert.equal(store.meta().revision,revision,'reads never pin or mutate');
 assert.deepEqual(await store.list(),originals,'original text, dates and source provenance preserved');
});

test('legacy three-column dependencies migrate unpinned and explicit re-record persists exact pins',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-premise-legacy-'));
 await mkdir(path.join(dir,'memory'));
 const db=new DatabaseSync(sqlitePath(path.join(dir,'memory','notes.sqlite')));
 db.exec("CREATE TABLE memory_dependencies(source_id TEXT NOT NULL,dependent_id TEXT NOT NULL,recorded_at TEXT NOT NULL,PRIMARY KEY(source_id,dependent_id)); INSERT INTO memory_dependencies VALUES('s','r','2025-01-01T00:00:00.000Z');");db.close();
 let store=new MemoryStore(dir);t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true});});await store.init();
 await store.note('Legacy source.',{id:'s'});await store.note('Legacy root.',{id:'r'});
 assert.deepEqual((await inspect(store,'r')).dependencyReview.edges[0].reasons,['unpinned']);
 assert.equal(store.db.prepare('SELECT recorded_at FROM memory_dependencies').get().recorded_at,'2025-01-01T00:00:00.000Z');
 await depends(store,'s','r');const pinned=store.db.prepare('SELECT * FROM memory_dependency_pins').get();assert.match(pinned.source_hash,/^[a-f0-9]{64}$/);assert.match(pinned.dependent_hash,/^[a-f0-9]{64}$/);
 assert.notEqual(pinned.recorded_at,'2025-01-01T00:00:00.000Z');store.close();
 store=new MemoryStore(dir);await store.init();assert.equal((await inspect(store,'r')).dependencyReview.state,'unchanged');assert.deepEqual({...store.db.prepare('SELECT * FROM memory_dependency_pins').get()},{...pinned});
 assert.throws(()=>store.db.prepare("UPDATE memory_dependency_pins SET source_hash=NULL").run(),/NOT NULL/);
 assert.throws(()=>store.db.prepare("UPDATE memory_dependency_pins SET source_hash='INVALID',dependent_hash='INVALID'").run(),/CHECK constraint/);
});

test('tools cannot record pins by smuggling mutation fields',async t=>{
 const store=await fixture(t);await store.note('Source.',{id:'s'});await store.note('Root.',{id:'r'});
 const revision=store.meta().revision,result=await store.call('memory_knowledge',{noteId:'r',action:'depends',sourceId:'s',dependentId:'r'});
 assert.equal(result.isError,false);assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM memory_dependencies').get().n,0);assert.equal(store.meta().revision,revision);
});

test('cycle refusal rolls back pins and revision; self and missing endpoints are refused',async t=>{
 const store=await fixture(t);for(const id of ['a','b','c'])await store.note('Synthetic '+id,{id});
 await depends(store,'a','b');await depends(store,'b','c');const revision=store.meta().revision;
 await assert.rejects(()=>depends(store,'c','a'),/cycle/);await assert.rejects(()=>depends(store,'a','a'),/different/);await assert.rejects(()=>depends(store,'gone','c'),/existing/);
 assert.equal(store.meta().revision,revision);assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM memory_dependencies').get().n,2);
});

test('corrupt imported cycle is reported without looping or mistaking a diamond for a cycle',async t=>{
 const store=await fixture(t);for(const id of ['a','b','c'])await store.note('Cycle fixture '+id,{id});
 for(const [sourceId,dependentId]of [['a','b'],['b','c'],['c','a']])store.db.prepare('INSERT INTO memory_dependencies(source_id,dependent_id,recorded_at) VALUES(?,?,?)').run(sourceId,dependentId,'2026-01-01');
 const review=(await inspect(store,'c')).dependencyReview;
 assert.equal(review.coverage,'complete');assert.equal(review.state,'review-needed');assert.deepEqual(review.reasons,['cycle']);assert.equal(review.edges.length,3);assert.equal(review.nodes.length,3);
});

test('node limit includes root and exact boundary remains complete',async t=>{
 const store=await fixture(t);for(let i=0;i<65;i++)await store.note('Bounded chain '+i,{id:'n'+String(i).padStart(2,'0')});
 for(let i=0;i<63;i++)await depends(store,'n'+String(i).padStart(2,'0'),'n'+String(i+1).padStart(2,'0'));
 let review=(await inspect(store,'n63')).dependencyReview;assert.equal(review.nodes.length,64);assert.equal(review.edges.length,63);assert.equal(review.coverage,'complete');
 await depends(store,'n64','n00');review=(await inspect(store,'n63')).dependencyReview;assert.equal(review.nodes.length,64);assert.equal(review.edges.length,63);assert.equal(review.coverage,'incomplete');assert.deepEqual(review.reasons,['node-limit']);
 assert.ok(review.edges.every(edge=>review.nodes.some(node=>node.id===edge.sourceId)&&review.nodes.some(node=>node.id===edge.dependentId)));
});

test('edge limit is distinct from node limit and deterministic at exact boundary',async t=>{
 const store=await fixture(t);for(let i=0;i<18;i++)await store.note('Dense DAG '+i,{id:'n'+String(i).padStart(2,'0')});
 const pairs=[];for(let dependent=17;dependent>0;dependent--)for(let source=0;source<dependent;source++)pairs.push(['n'+String(source).padStart(2,'0'),'n'+String(dependent).padStart(2,'0')]);
 for(const pair of pairs.slice(0,128))await depends(store,...pair);
 let review=(await inspect(store,'n17')).dependencyReview;assert.equal(review.coverage,'complete');assert.equal(review.edges.length,128);
 await depends(store,...pairs[128]);review=(await inspect(store,'n17')).dependencyReview;assert.equal(review.coverage,'incomplete');assert.deepEqual(review.reasons,['edge-limit']);assert.equal(review.edges.length,128);
 assert.deepEqual((await inspect(store,'n17')).dependencyReview,review);
});

test('deletion and chat deletion purge pins without retaining erased IDs or text',async t=>{
 const store=await fixture(t);await store.note('Private erased premise.',{id:'secret-source',conversationId:'private-synthetic'});await store.note('Harmless retained result.',{id:'r'});await depends(store,'secret-source','r');
 await store.deleteChatNotes('private-synthetic');let result=await inspect(store,'r');assert.equal(result.dependencyReview,null);assert.doesNotMatch(JSON.stringify(result),/secret-source|Private erased/);assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM memory_dependencies').get().n,0);
 await store.note('Another erased premise.',{id:'other'});await depends(store,'other','r');await store.remove('other');assert.equal((await inspect(store,'r')).dependencyReview,null);
 await store.clear();assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM memory_dependencies').get().n,0);
});

test('resumed shared context replaces changed dependency metadata and clears the last removed edge',async t=>{
 const store=await fixture(t);await store.note('The reusable source is v1.',{id:'s'});await store.note('Zircon report uses that source.',{id:'r'});await depends(store,'s','r');
 const c={},brief=await store.brief({query:'Zircon',stableBytes:0,relevantLimit:1});
 const plan=(b)=>planSharedContext(c,'synthetic','session',{memoryRelevant:b.relevant},{versions:{memoryRelevant:b.relevantSeqs},delta:(_name,previous)=>b.relevantDelta(previous)});
 let p=plan(brief);rememberSharedContext(c,'synthetic',p,{selection:{provider:'synthetic'},sessionId:'session'},false);
 assert.deepEqual(plan(brief).skipped,['memoryRelevant']);
 const seq=(await store.list()).find(row=>row.id==='r').seq;
 await store.applySyncedNote({id:'s',text:'The reusable source is v2.',createdAt:'2026-02-01T00:00:00Z'});
 let b=await store.brief({query:'Zircon',stableBytes:0,relevantLimit:1});p=plan(b);assert.match(p.text,/source-changed/);assert.deepEqual(p.partial,['memoryRelevant']);assert.equal((await store.list()).find(row=>row.id==='r').seq,seq);
 rememberSharedContext(c,'synthetic',p,{selection:{provider:'synthetic'},sessionId:'session'},false);
 await depends(store,'s','r',true);b=await store.brief({query:'Zircon',stableBytes:0,relevantLimit:1});p=plan(b);assert.match(p.text,/"dependencyReview":null/);
 rememberSharedContext(c,'synthetic',p,{selection:{provider:'synthetic'},sessionId:'session'},false);assert.deepEqual(plan(b).skipped,['memoryRelevant']);
});

test('same-connection read snapshot cannot silently swallow rollback errors',async t=>{
 const store=await fixture(t);assert.throws(()=>store.knowledge.read(()=>{throw Error('synthetic read error');}),/synthetic read error/);await store.note('Still writable after rollback.',{id:'r'});assert.equal((await inspect(store,'r')).dependencyReview,null);
});
