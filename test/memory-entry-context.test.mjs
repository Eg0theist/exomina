import test from 'node:test';
import assert from 'node:assert/strict';
import {memoryEntryVersion,memoryEntryDelta,MEMORY_ENTRY_HEADER} from '../desktop/memory-entry-context.mjs';
const entry={seq:7,id:'source-a',date:'2026-01-01',text:'Exact original text.'};
const parse=text=>JSON.parse(text.split('\n')[1]);

test('all delivered fields and source identities participate; only knowledge observation at is excluded',()=>{
 const token=memoryEntryVersion(entry);assert.match(token,/^entry:v1:7:[a-f0-9]{64}$/);
 for(const change of [{id:'source-b'},{text:'Exact original text. '},{date:'2026-01-02'},{check:'reported'},{later:'later cue'},{correction:{sourceText:'other'}},{newSemanticField:'future'}])assert.notEqual(memoryEntryVersion({...entry,...change}),token);
 const fact={entity:{id:'entity-a',name:'Quartz',aliases:[]},predicate:'format',validFrom:null,validTo:'2026-01-03',applicable:true,stale:false,recordedAt:'2026-01-01',at:'2026-01-02T00:00:00Z'};
 const annotated={...entry,knowledge:[fact]};const annotatedToken=memoryEntryVersion(annotated);
 assert.equal(memoryEntryVersion({...annotated,knowledge:[{...fact,at:'2026-01-02T01:00:00Z'}]}),annotatedToken);
 for(const change of [{applicable:false},{stale:true},{validTo:'2026-01-04'},{recordedAt:'2026-01-02'},{entity:{...fact.entity,at:'semantic nested field'}}])assert.notEqual(memoryEntryVersion({...annotated,knowledge:[{...fact,...change}]}),annotatedToken);
 assert.notEqual(memoryEntryVersion({...annotated,at:'meaningful top-level field'}),annotatedToken);
});

for(const [name,markers] of [
 ['numeric',[7]],['premise',['premise:7:'+'a'.repeat(64)]],['unknown',['entry:v2:7:'+'a'.repeat(64)]],['malformed',[null,{},'entry:v1:7:invalid']],['identity mismatch',[memoryEntryVersion({...entry,id:'source-b'})]],['mixed legacy',[7,'premise:7:'+'a'.repeat(64)]]
])test('legacy or unproved markers refresh current entry: '+name,()=>{
 const text=memoryEntryDelta([entry],markers);assert.ok(text.startsWith(MEMORY_ENTRY_HEADER));const [delivered]=parse(text);assert.equal(delivered.id,entry.id);assert.equal(delivered.text,entry.text);assert.doesNotMatch(text,/Still matching/);
});

test('exact current marker alone suppresses repetition; migration refresh is needed only until remembered',()=>{
 const fresh=memoryEntryDelta([entry],[7]);assert.ok(parse(fresh).length);const token=memoryEntryVersion(entry);
 assert.equal(memoryEntryDelta([entry],[token]),'Still matching and shown in your previous turn: #7\n');
 assert.equal(memoryEntryDelta([entry],[7,token]),'Still matching and shown in your previous turn: #7\n');
 assert.equal(memoryEntryDelta([],[]),null);assert.equal(memoryEntryDelta([entry],null),null);
});

test('changed entries clear absent metadata and preserve exact current source bytes and ordering',()=>{
 const old={...entry,check:'old check',later:'old later',knowledge:[{at:'old'}],dependencyReview:{state:'review-needed'},correction:{sourceText:'old source'}};
 const text=memoryEntryDelta([entry,{...entry,seq:8,id:'second'}],[memoryEntryVersion(old)]);
 assert.match(text,/omitted fields clear earlier metadata/);assert.deepEqual(parse(text),[{...entry,dependencyReview:null},{...entry,seq:8,id:'second'}]);assert.doesNotMatch(text,/old check|old later|old source/);
 assert.deepEqual(entry,{seq:7,id:'source-a',date:'2026-01-01',text:'Exact original text.'});
});
