import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {MemoryStore} from '../desktop/note-store.mjs';
import {planSharedContext,rememberSharedContext} from '../desktop/shared-context.mjs';

// Frozen old production brief wire form, recorded before this repair. Not an evaluated source snapshot.
const oldWire='Shared memory notes matching this request (ranked; flagged ones are followed by their newer source):\n[{"seq":1,"id":"target","date":"2026-01-01","text":"Quartz record format alpha."}]\n';

test('an actual old wire hash and numeric marker refresh an unchanged entry once on upgrade',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-entry-migration-')),s=new MemoryStore(dir);t.after(async()=>{s.close();await rm(dir,{recursive:true,force:true});});
 await s.note('Quartz record format alpha.',{id:'target',createdAt:'2026-01-01T12:00:00Z'});
 const c={contextSent:{synthetic:{session:'same',hashes:{memoryRelevant:createHash('sha256').update(oldWire).digest('hex')},versions:{memoryRelevant:[1]},turns:1}}};
 const previous=structuredClone(c.contextSent),b=await s.brief({query:'Quartz',stableBytes:0}),plan=()=>planSharedContext(c,'synthetic','same',{memoryRelevant:b.relevant},{versions:{memoryRelevant:b.relevantSeqs},delta:(_name,tokens)=>b.relevantDelta(tokens)});
 let p=plan();assert.equal(p.current,true);assert.deepEqual(p.partial,['memoryRelevant']);assert.deepEqual(p.skipped,[]);assert.match(p.text,/Quartz record format alpha/);assert.match(p.text,/omitted fields clear earlier metadata/);assert.deepEqual(c.contextSent,previous);
 // A failed first delivery does not persist the new snapshot. Upgrade still refreshes.
 assert.match(plan().text,/Quartz record format alpha/);rememberSharedContext(c,'synthetic',p,{selection:{provider:'synthetic'},sessionId:'same'},false);
 assert.deepEqual(c.contextSent.synthetic.versions.memoryRelevant,b.relevantSeqs);p=plan();assert.deepEqual(p.skipped,['memoryRelevant']);assert.doesNotMatch(p.text,/Quartz record format alpha/);
});
