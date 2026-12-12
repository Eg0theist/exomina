import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {ChatMemoryService} from '../desktop/chat-memory-service.mjs';
import {ChatMemoryCompactor} from '../desktop/chat-memory-compactor.mjs';
import {joinedMaintenanceCommand} from '../desktop/chat-memory-maintenance.mjs';
import {cacheCases,legacyCacheFixture,decode,sourceRows,summaryRows,aliasRows,cacheRows} from './support/chat-memory-cache-cases.mjs';
const turn=()=>new Promise(resolve=>setImmediate(resolve));
const gate=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
async function enteredGate(g){let timer;try{await Promise.race([g.promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Synthetic gate was not reached within 3 seconds.')),3000);})]);}finally{clearTimeout(timer);}}
const canonical=value=>JSON.stringify(value,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const hash=value=>createHash('sha256').update(canonical(value)).digest('hex');
function dbCall(f,fn){const db=new DatabaseSync(f.file);db.exec('PRAGMA foreign_keys=ON');try{return fn(db);}finally{db.close();}}
function intact(f){dbCall(f,db=>{assert.deepEqual(sourceRows(db),f.before.originals);assert.deepEqual(summaryRows(db),f.before.summaries);assert.deepEqual(aliasRows(db),f.before.aliases);assert.deepEqual(db.prepare('SELECT * FROM tree_summary_commits').all(),f.before.commits);});}
async function fixture(t,c=cacheCases[0]){
 const f=await legacyCacheFixture({...c,alias:true});
 f.settings={chatMemoryEnabled:true};f.requests=[];f.statuses=[];f.barriers=[];f.private=false;f.active=false;
 f.compactor=new ChatMemoryCompactor({tree:f.tree,chooseModel:models=>models[0],available:()=>[{provider:'codex',model:'gpt-luna',role:'light',available:true}],summarize:async input=>{f.requests.push(input);return 'Synthetic summary';}});
 f.service=new ChatMemoryService({tree:f.tree,compactor:f.compactor,settings:()=>f.settings,isPrivate:()=>f.private,isActive:()=>f.active,onStatus:s=>f.statuses.push(s)});
 f.chat={id:'chat',messages:[]};f.command=payload=>joinedMaintenanceCommand(f.service,id=>id==='chat'?f.chat:null,{chatId:'chat',...payload});
 t.after(async()=>{for(const b of f.barriers)b.release.resolve();await f.service.close();await f.dispose();});return f;
}
function barrier(f){const entered=gate(),release=gate(),original=f.tree.repairJoinedCaches.bind(f.tree);let first=true;f.tree.repairJoinedCaches=async(...args)=>{if(first){first=false;entered.resolve();await release.promise;}return original(...args);};const b={entered,release};f.barriers.push(b);return b;}
async function exact(f){
 intact(f);dbCall(f,db=>{for(const row of f.expected)assert.equal(decode(db,db.prepare('SELECT CAST(text AS BLOB) AS text FROM tree_nodes WHERE id=? AND count=?').get(row.id,row.count).text),row.text);});
 for(const kind of ['turn','compaction']){const view=await f.tree.view('chat',{kind});assert.equal(view.text,f.expected.filter(row=>row.count===4).map(row=>row.id+'+4 '+row.text+'\n').join(''));assert.equal(view.bytes,Buffer.byteLength(view.text));}
 assert.equal((await f.tree.audit('chat')).valid,true);assert.equal(f.requests.length,0);assert.equal(f.compactor.stats().attempts,0);
}
function pending(f,id=0,count=8,state='ready'){
 dbCall(f,db=>{db.prepare('UPDATE tree_nodes SET text=NULL,content_hash=NULL,built_as=NULL WHERE id=? AND count=?').run(id,count);db.prepare("UPDATE tree_chats SET built_count=built_count-1 WHERE chat_id='chat'").run();db.prepare('INSERT INTO tree_jobs(chat_id,id,count,source_hash,state) SELECT chat_id,id,count,source_hash,? FROM tree_nodes WHERE id=? AND count=?').run(state,id,count);});
}

for(const c of cacheCases)test('operational quiet/healthy exact legacy and nonempty aliases: '+c.name,async t=>{
 const f=await fixture(t,c),pages=[];const original=f.tree.repairJoinedCaches.bind(f.tree);
 f.tree.repairJoinedCaches=async(...args)=>{const report=await original(...args);pages.push(report);return report;};
 const before=c.nulAt===-1?dbCall(f,db=>cacheRows(db)):null;
 const result=await f.command({action:'run',limit:2});assert.equal(result.completed,true);assert.equal(result.report.blocked,0);assert.ok(pages.every(r=>r.processed<=2));await exact(f);
 assert.equal(dbCall(f,db=>aliasRows(db)).length,1);assert.deepEqual(await f.tree.append('chat',f.aliasEvent),{chatId:'chat',id:6,appended:false});
 if(before)assert.deepEqual(dbCall(f,db=>cacheRows(db)),before);
 const status=await f.command({action:'status',limit:2});assert.equal(status.fenced,false);assert.equal(status.state,'done');assert.ok(status.repair.entries.length<=2);
});

test('operational empty missing chat completes without resurrection',async t=>{
 const f=await fixture(t);await f.tree.removeChat('chat');const result=await f.command({action:'run'});assert.equal(result.missing,true);assert.equal(result.completed,true);assert.equal((await f.tree.stats('chat')).total,0);assert.equal(f.requests.length,0);
});

test('operational append waits behind successful maintenance and records once in order',async t=>{
 const f=await fixture(t),b=barrier(f),run=f.command({action:'run',limit:2});await enteredGate(b.entered);
 let acknowledged=false;const first=f.service.append('chat',{key:'later-1',kind:'user',text:'After repair one'}).then(()=>acknowledged=true);
 const second=f.service.append('chat',{key:'later-2',kind:'user',text:'After repair two'});await turn();assert.equal(acknowledged,false);
 assert.equal((await f.tree.originals('chat')).originals.length,8);await assert.rejects(f.tree.view('chat'),{code:'CHAT_MEMORY_MAINTENANCE'});
 b.release.resolve();assert.equal((await run).completed,true);await Promise.all([first,second]);
 const rows=await f.tree.originals('chat');assert.equal(rows.originals.length,10);assert.deepEqual(rows.originals.slice(-2).map(r=>r.text),['After repair one','After repair two']);assert.equal(f.service.failures,0);await f.compactor.drain();assert.equal(f.requests.length,0);
});

test('operational late summary cannot commit during maintenance or after release',async t=>{
 const f=await fixture(t);pending(f);const [job]=await f.tree.readyJobs(1,{chatId:'chat'});assert.ok(job);
 const b=barrier(f),run=f.command({action:'run',limit:2});await enteredGate(b.entered);
 assert.equal((await f.tree.commitSummary(job,'Late result')).stale,true);assert.equal((await f.tree.sourceTask(job)).stale,true);
 b.release.resolve();assert.equal((await run).completed,true);assert.equal((await f.tree.commitSummary(job,'Late result after release')).stale,true);intact(f);assert.equal(f.requests.length,0);
});

test('operational compaction sees no partial ancestor, claims or structural mutations',async t=>{
 const f=await fixture(t);pending(f);const b=barrier(f),run=f.command({action:'run',limit:2});await enteredGate(b.entered);
 for(const kind of ['turn','compaction'])await assert.rejects(f.tree.view('chat',{kind}),{code:'CHAT_MEMORY_MAINTENANCE'});
 await assert.rejects(f.tree.zoom('chat',0,8),{code:'CHAT_MEMORY_MAINTENANCE'});assert.ok((await f.tree.zoom('chat',2)).text.includes('retained-2'));
 assert.deepEqual(await f.tree.readyJobs(8),[]);assert.deepEqual(await f.tree.readyJobs(8,{chatId:'chat'}),[]);
 await assert.rejects(f.tree.append('chat',{key:'direct-race',text:'Refused'}),{code:'CHAT_MEMORY_MAINTENANCE'});
 await assert.rejects(f.tree.sync('chat',[]),{code:'CHAT_MEMORY_MAINTENANCE'});
 await assert.rejects(f.tree.classifyDeterministic('chat'),{code:'CHAT_MEMORY_MAINTENANCE'});await assert.rejects(f.tree.resume('chat'),{code:'CHAT_MEMORY_MAINTENANCE'});
 f.compactor.notify('*');await f.compactor.drain();assert.equal(f.requests.length,0);b.release.resolve();assert.equal((await run).completed,true);intact(f);
});

test('operational async beforeRequest admission cannot dispatch after a hold begins',async t=>{
 const f=await fixture(t);pending(f);const entered=gate(),release=gate();f.compactor.beforeRequest=async()=>{entered.resolve();await release.promise;return true;};
 f.compactor.notify('chat');await enteredGate(entered);
 const run=f.command({action:'run',limit:2});release.resolve();assert.equal((await run).completed,true);await f.compactor.drain();assert.equal(f.requests.length,0);assert.equal(f.compactor.stats().attempts,0);intact(f);
});

for(const state of ['ready','running'])test('operational stale '+state+' jobs fail without replacement requests',async t=>{
 const f=await fixture(t);pending(f);if(state==='running')await f.tree.readyJobs(1,{chatId:'chat'});
 const result=await f.command({action:'run',limit:2});assert.equal(result.completed,true);assert.equal(result.report.staleJobs,1);assert.equal((await f.tree.stats('chat')).jobs.failed,1);assert.equal((await f.tree.readyJobs(8,{chatId:'chat'})).length,0);assert.equal(f.requests.length,0);intact(f);
});

for(const kind of ['private','disabled','active','other-maintenance'])test('operational '+kind+' scope is refused without maintenance state',async t=>{
 const f=await fixture(t);if(kind==='private')f.private=true;if(kind==='disabled')f.settings.chatMemoryEnabled=false;if(kind==='active')f.active=true;if(kind==='other-maintenance')f.service.repairing=true;
 const before=dbCall(f,db=>cacheRows(db));const result=await f.command({action:'run'});assert.equal(result.completed,false);assert.equal(result.reason,kind);assert.equal(dbCall(f,db=>db.prepare('SELECT COUNT(*) AS n FROM tree_join_maintenance').get().n),0);assert.deepEqual(dbCall(f,db=>cacheRows(db)),before);intact(f);assert.equal(f.requests.length,0);
});

test('operational deletion queued during repair removes all maintenance state without resurrection',async t=>{
 const f=await fixture(t),b=barrier(f),run=f.command({action:'run',limit:2});await enteredGate(b.entered);const removed=f.service.remove('chat');b.release.resolve();assert.equal((await run).completed,false);await removed;assert.equal((await f.tree.stats('chat')).total,0);assert.equal(dbCall(f,db=>db.prepare('SELECT COUNT(*) AS n FROM tree_join_maintenance').get().n),0);assert.equal((await f.command({action:'run'})).reason,'deleted');assert.equal(f.requests.length,0);
});

test('operational close/restart retains exclusion and resumes explicitly',async t=>{
 const f=await fixture(t);await f.tree.beginJoinedMaintenance('chat');await f.tree.repairJoinedCaches('chat',{limit:2});await f.tree.close();await f.tree.init();
 await assert.rejects(f.tree.view('chat'),{code:'CHAT_MEMORY_MAINTENANCE'});assert.deepEqual(await f.tree.readyJobs(8),[]);assert.equal((await f.command({action:'status'})).fenced,true);
 assert.equal((await f.command({action:'run',limit:2})).completed,true);await exact(f);
});

test('operational blocked oversized cache stays fenced across reset/status/restart',async t=>{
 const f=await fixture(t);dbCall(f,db=>{const sourceHash=db.prepare('SELECT source_hash FROM tree_nodes WHERE id=2 AND count=2').get().source_hash;const text='x'.repeat(2048);db.prepare('UPDATE tree_nodes SET text=?,content_hash=? WHERE id=2 AND count=2').run(text,hash({sourceHash,text}));});
 let result=await f.command({action:'run',limit:2});assert.equal(result.completed,false);assert.equal(result.publication.reason,'blocked-nodes');
 let cursor=null,entries=[];do{const status=await f.command({action:'status',limit:2,cursor});assert.equal(status.fenced,true);assert.ok(status.repair.entries.length<=2);entries.push(...status.repair.entries);cursor=status.repair.nextCursor;}while(cursor);
 assert.ok(entries.some(r=>r.id===2&&r.count===2&&r.status==='blocked-oversized-stored-node'));await assert.rejects(f.tree.view('chat'),{code:'CHAT_MEMORY_MAINTENANCE'});
 result=await f.command({action:'run',limit:2,reset:true});assert.equal(result.completed,false);await f.tree.close();await f.tree.init();await assert.rejects(f.tree.view('chat'),{code:'CHAT_MEMORY_MAINTENANCE'});intact(f);assert.equal(f.requests.length,0);
});

test('administrative route rejects malformed scope/options',async t=>{
 const f=await fixture(t);for(const payload of [{action:'other'},{action:'status',limit:65},{action:'run',limit:65},{action:'run',reset:'yes'},{chatId:'missing',action:'run'}])await assert.rejects(f.command(payload));
});


test('operational cached prompt lease refuses later maintenance until reopen',async t=>{
 const f=await fixture(t);const prepared=await f.service.prepare(f.chat);assert.equal(prepared.usable,true);
 const before=dbCall(f,db=>cacheRows(db));const result=await f.command({action:'run'});assert.equal(result.completed,false);assert.equal(result.reason,'context-already-prepared-reopen-required');assert.deepEqual(dbCall(f,db=>cacheRows(db)),before);assert.equal((await f.command({action:'status'})).state,'not-started');
});

test('operational final release checks current evidence and clean completion',async t=>{
 const f=await fixture(t);await f.tree.beginJoinedMaintenance('chat');assert.equal((await f.tree.finishJoinedMaintenance('chat')).released,false);
 let page;do{page=await f.tree.repairJoinedCaches('chat',{limit:2});}while(page.phase!=='done');
 // Deliberate second-connection interference is not an authorized app writer.
 dbCall(f,db=>db.prepare("UPDATE tree_chats SET revision=revision+1 WHERE chat_id='chat'").run());
 assert.equal((await f.tree.finishJoinedMaintenance('chat')).released,false);assert.equal((await f.command({action:'run',limit:2})).reason,'restart-required');
 assert.equal((await f.command({action:'run',limit:2,reset:true})).completed,true);await exact(f);
});


test('operational finalizer keeps ownership while its status response is suspended',async t=>{
 const f=await fixture(t),entered=gate(),release=gate();f.barriers.push({release});const original=f.tree.joinedMaintenanceStatus.bind(f.tree);let suspend=true,begins=0,holds=0;
 const begin=f.tree.beginJoinedMaintenance.bind(f.tree);f.tree.beginJoinedMaintenance=async(...args)=>{begins++;return begin(...args);};
 const hold=f.compactor.holdChat.bind(f.compactor);f.compactor.holdChat=async(...args)=>{holds++;return hold(...args);};
 f.tree.joinedMaintenanceStatus=async(...args)=>{const state=await original(...args);if(suspend&&args[1]?.limit===1&&state.state==='done'){suspend=false;entered.resolve();await release.promise;}return state;};
 const first=f.command({action:'run',limit:2});await enteredGate(entered);const second=f.command({action:'run',limit:2});await turn();assert.equal(begins,1);assert.equal(holds,1);assert.equal(f.requests.length,0);
 release.resolve();assert.equal((await first).completed,true);assert.equal((await second).completed,true);assert.equal((await f.command({action:'run',limit:2})).completed,true);assert.equal(begins,2);await exact(f);
});

test('operational fresh run rechecks cache damage and cannot reuse an old release certificate',async t=>{
 const f=await fixture(t);assert.equal((await f.command({action:'run',limit:2})).completed,true);
 dbCall(f,db=>{const sourceHash=db.prepare('SELECT source_hash FROM tree_nodes WHERE id=2 AND count=2').get().source_hash;const text='Self-consistent but incorrect cached text';db.prepare('UPDATE tree_nodes SET text=?,content_hash=? WHERE id=2 AND count=2').run(text,hash({sourceHash,text}));});
 await f.tree.beginJoinedMaintenance('chat');assert.equal((await f.tree.finishJoinedMaintenance('chat')).released,false);assert.equal((await f.tree.repairJoinedCaches('chat',{limit:2})).phase,'restart-required');
 assert.equal((await f.command({action:'run',limit:2,reset:true})).completed,true);await exact(f);
 dbCall(f,db=>{const sourceHash=db.prepare('SELECT source_hash FROM tree_nodes WHERE id=2 AND count=2').get().source_hash;const text='Another internally hashed incorrect join';db.prepare('UPDATE tree_nodes SET text=?,content_hash=? WHERE id=2 AND count=2').run(text,hash({sourceHash,text}));});
 // A new command must detect fresh cache damage without explicit reset input.
 const result=await f.command({action:'run',limit:2});assert.equal(result.completed,true);assert.ok(result.pages>2);assert.equal(result.report.scanned,15);await exact(f);
});
