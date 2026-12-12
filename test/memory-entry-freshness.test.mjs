import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {MemoryStore} from '../desktop/note-store.mjs';
import {memoryFreshnessCases,runMemoryFreshnessCase,deliveredEntries,meaningfulEntry} from './support/memory-freshness-cases.mjs';
import {planSharedContext,rememberSharedContext,CONTEXT_REFRESH_TURNS} from '../desktop/shared-context.mjs';

for(const card of memoryFreshnessCases)test('selected memory delivery: '+card.id,async()=>{
 const result=await runMemoryFreshnessCase(card);
 assert.equal(result.valid,true,'current projection meets frozen declared expectation');
 assert.equal(result.preserved,true,'reads and planning preserve all original and annotation rows');
 assert.equal(result.passed,true,JSON.stringify({id:card.id,expected:result.after.entries,actual:result.delivered}));
 if(!card.unchanged)assert.match(result.delivered.text,/Each entry replaces earlier text and review metadata for the same note ID; omitted fields clear earlier metadata/);
});

async function fixture(t){const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-entry-freshness-test-')),store=new MemoryStore(dir);await store.init();t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true});});return store;}
function planner(store,c={}){return {c,brief:()=>store.brief({query:'Quartz',stableBytes:0}),plan:(b,session='one')=>planSharedContext(c,'synthetic',session,{memoryRelevant:b.relevant},{versions:{memoryRelevant:b.relevantSeqs},delta:(_name,previous)=>b.relevantDelta(previous)}),remember:p=>rememberSharedContext(c,'synthetic',p,{selection:{provider:'synthetic'},sessionId:'one'},false)};}

test('observation time alone keeps a reference; crossing an existing validity boundary sends the changed fact',async t=>{
 const s=await fixture(t);t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-01-02T12:00:00Z')});
 await s.note('Quartz current format.',{id:'r'});const entity=await s.knowledgeOperation({action:'define',type:'project',name:'Quartz',aliases:[]});
 await s.knowledgeOperation({action:'link',noteId:'r',entityId:entity.id,predicate:'format',validTo:'2026-01-03'});
 const p=planner(s),before=await p.brief();assert.equal(deliveredEntries(before.relevant)[0].knowledge[0].applicable,true);p.remember(p.plan(before));
 t.mock.timers.setTime(Date.parse('2026-01-02T13:00:00Z'));const observed=await p.brief();
 assert.notEqual(deliveredEntries(observed.relevant)[0].knowledge[0].at,deliveredEntries(before.relevant)[0].knowledge[0].at);
 assert.deepEqual(observed.relevantSeqs,before.relevantSeqs);const reference=p.plan(observed);assert.equal(deliveredEntries(reference.text).length,0);assert.match(reference.text,/#1/);p.remember(reference);
 t.mock.timers.setTime(Date.parse('2026-01-03T00:00:00Z'));const expired=await p.brief(),delivery=p.plan(expired),entry=deliveredEntries(delivery.text)[0];
 assert.notDeepEqual(expired.relevantSeqs,observed.relevantSeqs);assert.equal(entry.knowledge[0].applicable,false);assert.equal(entry.knowledge[0].at,'2026-01-03T00:00:00.000Z');
 assert.deepEqual(meaningfulEntry(entry),meaningfulEntry(deliveredEntries(expired.relevant)[0]));
});

test('A to B to A replaces the latest marker rather than suppressing a previously seen version',async t=>{
 const s=await fixture(t);await s.note('Quartz version A.',{id:'r',createdAt:'2026-01-01T12:00:00Z'});const p=planner(s);const a=await p.brief();p.remember(p.plan(a));
 await s.applySyncedNote({id:'r',text:'Quartz version B.',createdAt:'2026-01-01T12:00:00Z'});const b=await p.brief(),pb=p.plan(b);assert.match(pb.text,/version B/);p.remember(pb);
 await s.applySyncedNote({id:'r',text:'Quartz version A.',createdAt:'2026-01-01T12:00:00Z'});const again=await p.brief(),pa=p.plan(again);assert.deepEqual(again.relevantSeqs,a.relevantSeqs);assert.match(pa.text,/version A/);p.remember(pa);
 assert.deepEqual(p.plan(await p.brief()).skipped,['memoryRelevant']);
});

test('an uncommitted delivery is not remembered; scheduled refresh, reset and new sessions retain full delivery',async t=>{
 const s=await fixture(t);await s.note('Quartz first version.',{id:'r'});const p=planner(s);p.remember(p.plan(await p.brief()));const previous=structuredClone(p.c.contextSent);
 await s.applySyncedNote({id:'r',text:'Quartz replacement version.',createdAt:'2026-01-02T12:00:00Z'});const b=await p.brief(),failed=p.plan(b);assert.match(failed.text,/replacement version/);assert.deepEqual(p.c.contextSent,previous);
 // No remember after a failed dispatch. The same replacement must still be delivered.
 assert.match(p.plan(b).text,/replacement version/);p.remember(p.plan(b));assert.deepEqual(p.plan(b).skipped,['memoryRelevant']);
 p.c.contextSent.synthetic.turns=CONTEXT_REFRESH_TURNS;let full=p.plan(b);assert.equal(full.current,false);assert.equal(full.text,b.relevant);assert.deepEqual(full.partial,[]);
 assert.equal(p.plan(b,'different-session').text,b.relevant);
 rememberSharedContext(p.c,'synthetic',full,{selection:{provider:'synthetic'},sessionId:'one'},true);assert.equal(p.c.contextSent.synthetic,undefined);assert.equal(p.plan(b).text,b.relevant);
});

test('an entry omitted by the existing byte budget gains no marker and is sent when selected again',async t=>{
 const s=await fixture(t);await s.note('Quartz recoverable record.',{id:'r'});const p=planner(s);const omitted=await s.brief({query:'Quartz',stableBytes:0,relevantBytes:1});
 assert.deepEqual(omitted.relevantSeqs,[]);assert.equal(deliveredEntries(omitted.relevant).length,0);p.remember(p.plan(omitted));
 const restored=await p.brief();assert.match(p.plan(restored).text,/Quartz recoverable record/);assert.equal(restored.relevantSeqs.length,1);
});
