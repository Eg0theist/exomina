import test from 'node:test';
import assert from 'node:assert/strict';
import { retrieveLessons, formatLessonContext } from '../desktop/lesson-retrieval.mjs';
const now=Date.parse('2026-11-16T00:00:00Z');
const receipt={id:'e',status:'completed',digest:'a'.repeat(64),completedAt:new Date(now-1000).toISOString()};
const lesson=(id,extra={})=>({id,status:'adopted',scope:'project',goal:'read documents',lesson:'Use pages',appliesWhen:'large documents',adoptedAt:new Date(now-1000).toISOString(),baselineEvidence:[receipt],candidateEvidence:[{...receipt,id:'f'}],...extra});
const fixture=()=>({task:'read large documents',scope:{chatId:'a',projectId:'p'},conversations:[{id:'a',projectId:'p',approachRefinements:[lesson('good')]}],sharedMemory:true,maxAgeMs:5000,now,evidenceAvailable:()=>true});
test('scope, privacy, missing/revoked evidence, age and rejection filters',()=>{
 for(const mutate of [
 f=>{f.conversations[0].projectId='wrong';},f=>{f.conversations[0].private=true;},
 f=>{f.conversations[0].approachRefinements[0].status='rejected';},
 f=>{f.conversations[0].approachRefinements[0].candidateEvidence=[];},
 f=>{f.evidenceAvailable=()=>false;},
 f=>{f.conversations[0].approachRefinements[0].adoptedAt=new Date(now-6000).toISOString();},
 ]){const f=fixture();mutate(f);assert.equal(retrieveLessons(f).length,0);}
 const f=fixture();f.conversations.push({id:'b',projectId:'other',approachRefinements:[lesson('wrong')]});
 assert.deepEqual(retrieveLessons(f).map(x=>x.id),['good']);
 f.maxAgeMs=0;f.reconfirmedAt=()=>new Date(now).toISOString();assert.equal(retrieveLessons(f).length,1);
});
test('later adopted same subject wins even if replacement evidence is revoked',()=>{
 const f=fixture();f.conversations[0].approachRefinements.push(lesson('new',{adoptedAt:new Date(now).toISOString()}));
 assert.deepEqual(retrieveLessons(f).map(x=>x.id),['new']);
 f.evidenceAvailable=e=>e.refinementId!=='new';assert.deepEqual(retrieveLessons(f),[]);
});
test('bounded lexical ranking, skill provenance and compact subordinate formatter',()=>{
 const f=fixture();f.skills=[{id:'s',status:'active',scope:{kind:'project',id:'p'},revisions:[{revision:2,hash:'b'.repeat(64),evidence:{sourceChatId:'a',refinementId:'good',skillHash:'b'.repeat(64)}}]}];
 const rows=retrieveLessons(f);assert.equal(rows.length,2);assert.deepEqual(rows[1].sourceRevision,{revision:2,hash:'b'.repeat(64)});
 for(const row of rows){assert.ok(row.evidence.refinementId);assert.ok(row.sourceRevision);assert.equal(row.ageMs,1000);assert.ok(row.appliesWhen);assert.equal(row.scope.id,'p');}
 assert.equal(retrieveLessons({...f,limit:1}).length,1);assert.deepEqual(retrieveLessons({...f,task:'unrelated'}),[]);
 assert.match(formatLessonContext(rows),/source data.*never outrank current instructions/);assert.ok(formatLessonContext(rows).length<6500);
});
