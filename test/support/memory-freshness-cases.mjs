// Frozen synthetic source/metadata transitions. No research files, accounts or model calls.
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {MemoryStore} from '../../desktop/note-store.mjs';
import {planSharedContext,rememberSharedContext} from '../../desktop/shared-context.mjs';
const FIRST='2026-01-01T12:00:00Z',SECOND='2026-01-02T12:00:00Z';
const ALPHA='Quartz record format alpha.',BETA='Quartz record format beta.';
const CLAIM='Quartz build 1b9af14d installed.';
const MARK={id:'synthetic-mark',at:FIRST,kind:'update_installed',status:'verified',subject:'installed build 1b9af14d',observed:{buildId:'1b9af14d'}};
const knowledge=s=>s.knowledgeOperation({action:'define',type:'project',name:'Quartz catalog',aliases:[]});
const link=(s,entityId,extra={})=>s.knowledgeOperation({action:'link',noteId:'target',entityId,predicate:'format',...extra});
const depends=s=>s.knowledgeOperation({action:'depends',sourceId:'premise',dependentId:'target'});
const sync=(s,text,createdAt=FIRST)=>s.applySyncedNote({id:'target',text,createdAt});
const contains=(entry,field,pattern)=>typeof entry?.[field]==='string'&&pattern.test(entry[field]);
export const memoryFreshnessCases=Object.freeze([
 {id:'source-text',family:'source',mutate:s=>sync(s,BETA),valid:e=>e.text===BETA},
 {id:'source-date',family:'source',mutate:s=>sync(s,ALPHA,SECOND),valid:e=>e.text===ALPHA&&e.date==='2026-01-02'},
 {id:'source-unicode',family:'source',text:'Quartz café format alpha.',mutate:s=>sync(s,'Quartz cafe\u0301 format alpha.'),valid:e=>e.text==='Quartz cafe\u0301 format alpha.'},
 {id:'source-return',family:'source',text:BETA,mutate:s=>sync(s,ALPHA),valid:e=>e.text===ALPHA},
 {id:'check-added',family:'evidence',text:CLAIM,mutate:s=>s.setOutcomeSource(()=>[MARK]),valid:e=>contains(e,'check',/^Exomina-verified:/)},
 {id:'check-removed',family:'evidence',text:CLAIM,setup:s=>s.setOutcomeSource(()=>[MARK]),mutate:s=>s.setOutcomeSource(()=>[]),valid:e=>e.check==='reported; no Exomina check'},
 {id:'check-contradicted',family:'evidence',text:CLAIM,setup:s=>s.setOutcomeSource(()=>[MARK]),mutate:s=>s.setOutcomeSource(()=>[{...MARK,id:'contradicted-mark',status:'contradicted'}]),valid:e=>contains(e,'check',/^Contradicted/)},
 {id:'later-cue-added',family:'evidence',text:'Quartz build 1b9af14d staged, not installed.',mutate:s=>s.note('Build 1b9af14d installed.',{id:'later',createdAt:SECOND}),valid:e=>contains(e,'later',/as done/)},
 {id:'annotation-added',family:'annotations',mutate:async(s,x)=>{x.entity=await knowledge(s);await link(s,x.entity.id);},valid:e=>e.knowledge?.[0]?.predicate==='format'},
 {id:'annotation-removed',family:'annotations',setup:async(s,x)=>{x.entity=await knowledge(s);await link(s,x.entity.id);},mutate:(s,x)=>s.knowledgeOperation({action:'unlink',noteId:'target',entityId:x.entity.id,predicate:'format'}),valid:e=>!Object.hasOwn(e,'knowledge')},
 {id:'entity-renamed',family:'annotations',setup:async(s,x)=>{x.entity=await knowledge(s);await link(s,x.entity.id);},mutate:(s,x)=>s.knowledgeOperation({action:'define',id:x.entity.id,type:'project',name:'Quartz revised catalog',aliases:['quartz-old']}),valid:e=>e.knowledge?.[0]?.entity.name==='Quartz revised catalog'&&e.knowledge[0].entity.aliases[0]==='quartz-old'},
 {id:'validity-revised',family:'annotations',setup:async(s,x)=>{x.entity=await knowledge(s);await link(s,x.entity.id);},mutate:(s,x)=>link(s,x.entity.id,{validTo:'2020-01-01'}),valid:e=>e.knowledge?.[0]?.applicable===false&&e.knowledge[0].validTo==='2020-01-01T00:00:00.000Z'},
 {id:'later-cue-removed',family:'review',text:'Quartz build 1b9af14d staged, not installed.',setup:s=>s.note('Build 1b9af14d installed.',{id:'later',createdAt:SECOND}),mutate:s=>s.remove('later'),valid:e=>!Object.hasOwn(e,'later')},
 {id:'correction-source-edited',family:'review',setup:async(s,x)=>{await s.note('Replacement format gamma.',{id:'terminal',createdAt:SECOND});await s.recordEvidence({id:'target',otherId:'terminal',action:'superseded'});x.target='terminal';},mutate:s=>sync(s,'Quartz record format edited historical source.'),valid:e=>e.text==='Replacement format gamma.'&&e.correction?.sourceText==='Quartz record format edited historical source.'},
 {id:'correction-link-removed',family:'review',setup:async s=>{await s.note('Replacement format gamma.',{id:'terminal',createdAt:SECOND});await s.recordEvidence({id:'target',otherId:'terminal',action:'superseded'});},mutate:s=>s.recordEvidence({id:'target',otherId:'terminal',action:'clearCorrection'}),valid:e=>e.id==='target'&&e.text===ALPHA&&!Object.hasOwn(e,'correction')},
 {id:'annotation-source-stale',family:'review',setup:async(s,x)=>{x.entity=await knowledge(s);await link(s,x.entity.id);},mutate:s=>sync(s,BETA),valid:e=>e.text===BETA&&e.knowledge?.[0]?.stale===true&&e.knowledge[0].applicable===false},
 {id:'dependency-added',family:'dependencies',mutate:depends,valid:e=>e.dependencyReview?.state==='unchanged'},
 {id:'dependency-changed',family:'dependencies',setup:depends,mutate:s=>s.applySyncedNote({id:'premise',text:'Premise version two.',createdAt:SECOND}),valid:e=>e.dependencyReview?.reasonCounts['source-changed']===1},
 {id:'dependency-removed',family:'dependencies',setup:depends,mutate:s=>s.knowledgeOperation({action:'depends',sourceId:'premise',dependentId:'target',remove:true}),valid:e=>!Object.hasOwn(e,'dependencyReview')},
 {id:'dependency-repinned',family:'dependencies',setup:async s=>{await depends(s);await s.applySyncedNote({id:'premise',text:'Premise version two.',createdAt:SECOND});},mutate:depends,valid:e=>e.dependencyReview?.state==='unchanged'},
 {id:'unchanged',family:'session',unchanged:true,mutate:()=>{},valid:e=>e.text===ALPHA},
 {id:'unrelated-added',family:'session',unchanged:true,mutate:s=>s.note('Independent later filler.',{id:'independent',createdAt:SECOND}),valid:e=>e.text===ALPHA},
 {id:'legacy-numeric',family:'session',legacy:true,mutate:s=>sync(s,BETA),valid:e=>e.text===BETA},
 {id:'new-session',family:'session',newSession:true,mutate:s=>sync(s,BETA),valid:e=>e.text===BETA}
]);
export const meaningfulEntry=entry=>{if(!entry)return entry;const out={...entry};if(out.knowledge)out.knowledge=out.knowledge.map(({at,...item})=>item);if(out.dependencyReview===null)delete out.dependencyReview;return out;};
export function deliveredEntries(text){
 const rows=[];for(const line of text.split('\n'))if(line.startsWith('[')){try{const value=JSON.parse(line);if(Array.isArray(value))rows.push(...value);}catch{}}
 return rows;
}
function snapshot(store){const tables=['notes','note_chats','note_checks','note_relations','memory_entities','memory_fact_links','memory_dependencies','memory_dependency_pins','memory_meta'];return Object.fromEntries(tables.map(name=>[name,store.db.prepare('SELECT * FROM '+name+' ORDER BY rowid').all()]));}
export async function runMemoryFreshnessCase(card){
 const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-memory-freshness-')),s=new MemoryStore(dir),x={},c={};
 try{
  await s.note(card.text||ALPHA,{id:'target',createdAt:FIRST});await s.note('Premise version one.',{id:'premise',createdAt:FIRST});
  await card.setup?.(s,x);for(let i=0;i<8;i++)await s.note('Independent filler '+i,{id:'filler'+i,createdAt:FIRST});
  const brief=()=>s.brief({query:'Quartz',stableBytes:0,relevantLimit:1});
  const plan=(b,session='synthetic-session')=>planSharedContext(c,'synthetic',session,{memory:b.stable,memoryRelevant:b.relevant},{versions:{memory:s.meta(),memoryRelevant:b.relevantSeqs},delta:(name,earlier)=>name==='memoryRelevant'?b.relevantDelta(earlier):null});
  const before=await brief(),first=plan(before);rememberSharedContext(c,'synthetic',first,{selection:{provider:'synthetic'},sessionId:'synthetic-session'},false);
  if(card.legacy)c.contextSent.synthetic.versions.memoryRelevant=deliveredEntries(before.relevant).map(item=>item.seq);
  await card.mutate(s,x);const originals=snapshot(s),after=await brief(),next=plan(after,card.newSession?'new-session':'synthetic-session');
  const selected=deliveredEntries(after.relevant),targetId=card.id==='correction-source-edited'?'terminal':'target',entry=selected.find(item=>item.id===targetId),actual=deliveredEntries(next.text).find(item=>item.id===targetId);
  const valid=!!entry&&card.valid(entry),exact=!!actual&&isDeepStrictEqual(meaningfulEntry(actual),meaningfulEntry(entry));
  const unchangedReference=!actual&&(next.skipped.includes('memoryRelevant')||next.text.includes('#'+entry?.seq));
  const preserved=isDeepStrictEqual(originals,snapshot(s));
  const passed=valid&&preserved&&(card.unchanged?unchangedReference:exact);
  return {id:card.id,family:card.family,passed,valid,preserved,expectedDelivery:card.unchanged?'unchanged reference or skip':'complete current entry',exact,unchangedReference,before:{entries:deliveredEntries(before.relevant),tokens:before.relevantSeqs},after:{entries:selected,tokens:after.relevantSeqs},delivered:{text:next.text,partial:next.partial,skipped:next.skipped,entry:actual||null},bytes:{full:Buffer.byteLength(after.relevant),delivered:Buffer.byteLength(next.text),tokens:Buffer.byteLength(JSON.stringify(after.relevantSeqs))}};
 }finally{s.close();await rm(dir,{recursive:true,force:true});}
}
