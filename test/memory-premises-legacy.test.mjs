import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {MemoryStore} from '../desktop/note-store.mjs';

async function fixture(t){
 const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-premise-legacy-writer-')),store=new MemoryStore(dir);
 await store.init();t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true});});
 for(const id of ['s','r','u'])await store.note('Synthetic '+id,{id});
 return store;
}
const record=store=>store.knowledgeOperation({action:'depends',sourceId:'s',dependentId:'r'});
const view=store=>store.knowledgeOperation({noteId:'r'});

test('legacy three-value insert and ignore remain usable after recording new pins',async t=>{
 const store=await fixture(t);await record(store);
 const pins=store.db.prepare('SELECT * FROM memory_dependency_pins').get();
 store.db.prepare('INSERT OR IGNORE INTO memory_dependencies VALUES(?,?,?)').run('s','r','legacy-ignored');
 assert.deepEqual({...store.db.prepare('SELECT * FROM memory_dependency_pins').get()},{...pins});
 store.db.prepare('INSERT OR IGNORE INTO memory_dependencies VALUES(?,?,?)').run('u','r','legacy-added');
 const edges=(await view(store)).dependencyReview.edges;assert.deepEqual(edges.find(edge=>edge.sourceId==='s').reasons,[]);assert.deepEqual(edges.find(edge=>edge.sourceId==='u').reasons,['unpinned']);
 await store.remove('s');assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM memory_dependency_pins').get().n,0);
});

test('edge timestamp updates and replacements invalidate pins without requiring recursive triggers',async t=>{
 const store=await fixture(t);await record(store);
 store.db.exec("UPDATE memory_dependencies SET recorded_at='legacy-new-time' WHERE source_id='s' AND dependent_id='r'");
 assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM memory_dependency_pins').get().n,0);assert.deepEqual((await view(store)).dependencyReview.edges[0].reasons,['unpinned']);
 await record(store);store.db.exec('PRAGMA recursive_triggers=OFF');
 store.db.prepare('INSERT OR REPLACE INTO memory_dependencies VALUES(?,?,?)').run('s','r','legacy-replace');
 assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM memory_dependency_pins').get().n,0);assert.deepEqual((await view(store)).dependencyReview.edges[0].reasons,['unpinned']);
});

test('pin-write failure rolls back edge timestamp, pins and revision together',async t=>{
 const store=await fixture(t);await record(store);const before={edge:store.db.prepare('SELECT * FROM memory_dependencies').get(),pins:store.db.prepare('SELECT * FROM memory_dependency_pins').get(),revision:store.meta().revision};
 store.db.exec("CREATE TRIGGER fail_pin BEFORE INSERT ON memory_dependency_pins BEGIN SELECT RAISE(ABORT,'synthetic pin-write failure'); END;");
 await assert.rejects(()=>record(store),/synthetic pin-write failure/);
 assert.deepEqual({...store.db.prepare('SELECT * FROM memory_dependencies').get()},{...before.edge});assert.deepEqual({...store.db.prepare('SELECT * FROM memory_dependency_pins').get()},{...before.pins});assert.equal(store.meta().revision,before.revision);
});

test('pin rows disappear with explicitly removed edges and cleared originals',async t=>{
 const store=await fixture(t);await record(store);await store.knowledgeOperation({action:'depends',sourceId:'s',dependentId:'r',remove:true});
 assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM memory_dependency_pins').get().n,0);
 await record(store);await store.clear();assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM memory_dependency_pins').get().n,0);
});
