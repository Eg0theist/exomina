import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {ChatMemoryTree} from '../desktop/chat-memory-tree.mjs';
import {cacheCases,legacyCacheFixture,decode,cacheRows,sourceRows,summaryRows,seedViewCandidates} from './support/chat-memory-cache-cases.mjs';

const canonical=value=>JSON.stringify(value,(_,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item);
const hash=value=>createHash('sha256').update(canonical(value)).digest('hex');
async function fixture(t,c=cacheCases[0]){const f=await legacyCacheFixture(c);t.after(()=>f.dispose());return f;}
async function finish(tree,options={}){const reports=[];for(let n=0;n<200;n++){const report=await tree.repairJoinedCaches('chat',{...options,reset:n===0&&options.reset===true});reports.push(report);assert.notEqual(report.phase,'restart-required');if(report.phase==='done')return reports;}throw Error('Repair did not finish.');}
function withDb(f,fn){const db=new DatabaseSync(f.file);db.exec('PRAGMA foreign_keys=ON');try{return fn(db);}finally{db.close();}}
function intact(f,db){assert.deepEqual(sourceRows(db),f.before.originals);assert.deepEqual(summaryRows(db),f.before.summaries);assert.deepEqual(db.prepare('SELECT * FROM tree_summary_commits').all(),f.before.commits);}
function candidates(db){
 for(const mode of ['turn','compaction']){
  const entries=db.prepare('SELECT id,count,bytes FROM tree_view_entries WHERE chat_id=? AND mode=? ORDER BY id').all('chat',mode);
  const expected=[];
  for(const left of entries){
   const width=left.count*2;if(left.id%width!==0)continue;
   const right=entries.find(row=>row.id===left.id+left.count);if(right?.count!==left.count)continue;
   const parent=db.prepare('SELECT CAST(text AS BLOB) AS text FROM tree_nodes WHERE chat_id=? AND id=? AND count=?').get('chat',left.id,width);
   if(parent?.text==null)continue;
   const saved=left.bytes+right.bytes-Buffer.byteLength(`${left.id}+${width} ${decode(db,parent.text)}\n`);
   if(saved>0)expected.push({id:left.id,count:width,last_id:left.id+width-1,saved_bytes:saved});
  }
  assert.deepEqual(db.prepare('SELECT id,count,last_id,saved_bytes FROM tree_view_candidates WHERE chat_id=? AND mode=? ORDER BY id,count').all('chat',mode).map(row=>({...row})),expected);
 }
}
function rewrite(db,id,count,text,{as='joined',sourceHash}={}){
 const row=db.prepare('SELECT source_hash FROM tree_nodes WHERE chat_id=? AND id=? AND count=?').get('chat',id,count);
 sourceHash??=row.source_hash;
 db.prepare('UPDATE tree_nodes SET text=?,source_hash=?,content_hash=?,built_as=? WHERE chat_id=? AND id=? AND count=?').run(text,sourceHash,text===null?null:hash({sourceHash,text}),text===null?null:as,'chat',id,count);
}

for(const c of cacheCases)test('historical completed joins recover exactly: '+c.name,async t=>{
 const f=await fixture(t,c);
 const reports=await finish(f.tree,{limit:2});
 assert.ok(reports.every(row=>row.processed<=2));
 assert.equal(reports.at(-1).blocked,0);assert.equal(reports.at(-1).repaired,c.nulAt===-1?0:3);
 withDb(f,db=>{intact(f,db);for(const want of f.expected){const row=db.prepare('SELECT CAST(text AS BLOB) AS text FROM tree_nodes WHERE id=? AND count=?').get(want.id,want.count);assert.equal(decode(db,row.text),want.text);}candidates(db);});
 for(const kind of ['turn','compaction']){const view=await f.tree.view('chat',{kind});assert.equal(view.text,f.expected.filter(row=>row.count===4).map(row=>`${row.id}+4 ${row.text}\n`).join(''));assert.equal(view.bytes,Buffer.byteLength(view.text));}
 assert.equal((await f.tree.audit('chat')).valid,true);assert.deepEqual((await f.tree.stats('chat')).jobs,{ready:0,running:0,failed:0});
 const settled=withDb(f,db=>cacheRows(db));assert.equal((await f.tree.repairJoinedCaches('chat')).processed,0);
 await f.tree.close();await f.tree.init();assert.equal((await f.tree.repairJoinedCaches('chat')).phase,'done');
 assert.deepEqual(withDb(f,db=>cacheRows(db)),settled);
 const rerun=await finish(f.tree,{limit:128,reset:true});
 // reset only on the first page; a one-page scan plus one-page repair is explicit.
 assert.ok(rerun.length);
});

test('page state survives restart, and unrelated changes require explicit reset',async t=>{
 const f=await fixture(t);assert.equal((await f.tree.repairJoinedCaches('chat',{limit:2})).phase,'scan');
 await f.tree.close();await f.tree.init();assert.equal((await f.tree.repairJoinedCaches('chat',{limit:2})).scanned,4);
 await f.tree.append('chat',{key:'new',role:'user',kind:'message',text:'Unrelated later evidence'});
 const before=withDb(f,db=>cacheRows(db));const blocked=await f.tree.repairJoinedCaches('chat',{limit:2});assert.equal(blocked.phase,'restart-required');assert.deepEqual(withDb(f,db=>cacheRows(db)),before);
 assert.equal((await f.tree.repairJoinedCaches('chat',{limit:2,reset:true})).phase,'reset');
 await finish(f.tree,{limit:2});assert.equal((await f.tree.zoom('chat',8)).text,'Unrelated later evidence');
});

test('invalid self hashes block ancestors without modifying evidence',async t=>{
 const f=await fixture(t);
 withDb(f,db=>{db.prepare("UPDATE tree_nodes SET content_hash=? WHERE id=2 AND count=2").run('0'.repeat(64));});
 const before=withDb(f,db=>cacheRows(db));const reports=await finish(f.tree,{limit:3});
 assert.equal(reports.at(-1).blocked,3);assert.ok(reports.flatMap(row=>row.diagnostics).some(row=>row.status==='blocked-self-hash-mismatch'));
 assert.deepEqual(withDb(f,db=>cacheRows(db)),before);withDb(f,db=>intact(f,db));
});

test('expanded joins over the summary limit remain intact with explicit dependent refusals',async t=>{
 const f=await fixture(t);
 withDb(f,db=>{rewrite(db,2,1,'[user/message] prefix\0'+'s'.repeat(470),{as:'exact'});});
 const before=withDb(f,db=>cacheRows(db));const reports=await finish(f.tree,{limit:4});
 assert.equal(reports.at(-1).blocked,3);assert.ok(reports.flatMap(row=>row.diagnostics).some(row=>row.status==='blocked-expanded-join'));
 assert.deepEqual(withDb(f,db=>cacheRows(db)),before);withDb(f,db=>intact(f,db));
});

test('summary ancestor retains historical inputs and text while a join above it remains checkable',async t=>{
 const f=await fixture(t);
 withDb(f,db=>{rewrite(db,0,4,'Frozen historical model summary',{as:'summary'});db.prepare("INSERT INTO tree_summary_commits VALUES('chat',0,4,'catchup','synthetic','none','2026-01-02T00:00:00.000Z')").run();f.before.summaries=summaryRows(db);f.before.commits=db.prepare('SELECT * FROM tree_summary_commits').all();});
 const reports=await finish(f.tree,{limit:3}),diagnostics=reports.flatMap(row=>row.diagnostics);
 assert.ok(diagnostics.some(row=>row.id===0&&row.count===4&&row.status==='preserved-summary-historical-inputs'));
 assert.equal(reports.at(-1).preservedSummaries,1);assert.equal(reports.at(-1).blocked,0);withDb(f,db=>intact(f,db));
 const children=(await f.tree.zoom('chat',0,8)).children;
 assert.equal(children[0].text,'Frozen historical model summary');
});

test('changed pending parent rejects its old running job without queuing another provider attempt',async t=>{
 const f=await fixture(t);
 withDb(f,db=>{rewrite(db,0,8,null);db.prepare("UPDATE tree_chats SET built_count=built_count-1 WHERE chat_id='chat'").run();db.prepare("INSERT INTO tree_jobs(chat_id,id,count,source_hash,state) SELECT chat_id,id,count,source_hash,'ready' FROM tree_nodes WHERE id=0 AND count=8").run();});
 const [oldJob]=await f.tree.readyJobs(1,{chatId:'chat'});assert.ok(oldJob);assert.equal((await f.tree.sourceTask(oldJob)).stale,undefined);
 const reports=await finish(f.tree,{limit:2});assert.equal(reports.at(-1).staleJobs,1);
 assert.equal((await f.tree.sourceTask(oldJob)).stale,true);assert.equal((await f.tree.commitSummary(oldJob,'A stale helper result')).stale,true);
 assert.equal((await f.tree.readyJobs(8,{chatId:'chat'})).length,0);assert.deepEqual((await f.tree.stats('chat')).jobs,{ready:0,running:0,failed:1});
 withDb(f,db=>intact(f,db));
});

test('repair maintains both kinds of compaction candidate when a child and a parent change',async t=>{
 const f=await fixture(t);
 withDb(f,db=>{
  // Both views select pairs so candidates for four-record joins depend on
  // changed child bytes as well as the changed cached parent text.
  db.exec('DELETE FROM tree_view_entries; DELETE FROM tree_view_candidates');
  for(const mode of ['turn','compaction']){let total=0;for(const id of [0,2,4,6]){const row=db.prepare('SELECT CAST(text AS BLOB) AS text FROM tree_nodes WHERE id=? AND count=2').get(id);const size=Buffer.byteLength(`${id}+2 ${decode(db,row.text)}\n`);db.prepare("INSERT INTO tree_view_entries VALUES('chat',?,?,2,?)").run(mode,id,size);total+=size;}db.prepare("UPDATE tree_views SET bytes=? WHERE chat_id='chat' AND mode=?").run(total,mode);}
 });
 withDb(f,db=>seedViewCandidates(db));
 await finish(f.tree,{limit:1});withDb(f,db=>{candidates(db);intact(f,db);});assert.equal((await f.tree.audit('chat')).valid,true);
});

test('a failed update rolls back the page and checkpoint together',async t=>{
 const f=await fixture(t);await f.tree.repairJoinedCaches('chat',{limit:128});
 const before=withDb(f,db=>({nodes:cacheRows(db),state:db.prepare('SELECT * FROM tree_join_repairs').all()}));
 withDb(f,db=>db.exec("CREATE TRIGGER fail_join_repair BEFORE UPDATE OF text ON tree_nodes WHEN OLD.count=4 BEGIN SELECT RAISE(ABORT,'synthetic repair fault'); END"));
 await assert.rejects(f.tree.repairJoinedCaches('chat',{limit:128}),/synthetic repair fault/);
 assert.deepEqual(withDb(f,db=>({nodes:cacheRows(db),state:db.prepare('SELECT * FROM tree_join_repairs').all()})),before);
 withDb(f,db=>db.exec('DROP TRIGGER fail_join_repair'));await finish(f.tree,{limit:2});withDb(f,db=>intact(f,db));
});

test('invalid limits are refused and an unknown chat creates no work',async t=>{
 const f=await fixture(t);for(const limit of [0,129,1.5,NaN])await assert.rejects(f.tree.repairJoinedCaches('chat',{limit}),/options/);
 assert.equal((await f.tree.repairJoinedCaches('unknown')).missing,true);
 assert.equal(withDb(f,db=>db.prepare('SELECT COUNT(*) AS n FROM tree_join_repairs').get().n),0);
});

for(const encoding of ['UTF-8','UTF-16le','UTF-16be'])test('the real encoded store uses an exact 512-byte UTF-8 budget: '+encoding,async t=>{
 const f=await fixture(t,{...cacheCases[0],encoding});
 withDb(f,db=>{rewrite(db,0,1,'a'.repeat(256),{as:'exact'});rewrite(db,1,1,'b'.repeat(255),{as:'exact'});});
 const reports=await finish(f.tree,{limit:2});
 withDb(f,db=>{const text=decode(db,db.prepare('SELECT CAST(text AS BLOB) AS text FROM tree_nodes WHERE id=0 AND count=2').get().text);assert.equal(Buffer.byteLength(text),512);assert.equal(text,'a'.repeat(256)+'\n'+'b'.repeat(255));});
 assert.ok(reports.flatMap(row=>row.diagnostics).some(row=>row.id===0&&row.count===2&&row.status==='repaired-join'));
 // A direct malformed node establishes the audit's strict greater-than bound.
 withDb(f,db=>rewrite(db,0,1,'漢'.repeat(170)+'aa',{as:'exact'}));assert.equal((await f.tree.audit('chat')).oversizedNodes,0);
 withDb(f,db=>rewrite(db,0,1,'漢'.repeat(171),{as:'exact'}));assert.equal((await f.tree.audit('chat')).oversizedNodes,1);
});

test('duplicate children are excluded using production join rules',async t=>{
 const f=await fixture(t);withDb(f,db=>rewrite(db,2,1,'[retired duplicate pointer]',{as:'duplicate'}));
 const reports=await finish(f.tree,{limit:2});assert.equal(reports.at(-1).blocked,0);
 withDb(f,db=>assert.equal(decode(db,db.prepare('SELECT CAST(text AS BLOB) AS text FROM tree_nodes WHERE id=2 AND count=2').get().text),'[user/message] Fact 3 complete-3'));
});

test('unsupported deterministic parents form an explicit barrier',async t=>{
 const f=await fixture(t);withDb(f,db=>rewrite(db,0,4,'Frozen carried note',{as:'carried'}));
 const reports=await finish(f.tree,{limit:2}),d=reports.flatMap(row=>row.diagnostics);
 assert.ok(d.some(row=>row.id===0&&row.count===4&&row.status==='blocked-unsupported-parent'));
 assert.ok(d.some(row=>row.id===0&&row.count===8&&row.status==='blocked-dependent-child'));
 withDb(f,db=>assert.equal(decode(db,db.prepare('SELECT CAST(text AS BLOB) AS text FROM tree_nodes WHERE id=0 AND count=4').get().text),'Frozen carried note'));
});

test('missing children and oversized stored nodes refuse bounded reads',async t=>{
 const f=await fixture(t);withDb(f,db=>{db.prepare("DELETE FROM tree_nodes WHERE id=2 AND count=1").run();rewrite(db,6,2,'x'.repeat(2048));});
 const reports=await finish(f.tree,{limit:2}),d=reports.flatMap(row=>row.diagnostics);
 assert.ok(d.some(row=>row.id===2&&row.count===2&&row.status==='blocked-unavailable-child'));
 assert.ok(d.some(row=>row.id===6&&row.count===2&&row.status==='blocked-oversized-stored-node'));
 assert.ok(reports.at(-1).readBytes<12000);
});

test('repair state is scoped by chat and removed with that chat',async t=>{
 const f=await fixture(t);await f.tree.append('other',{key:'other',role:'user',kind:'message',text:'Separate chat'});
 const other=withDb(f,db=>db.prepare("SELECT * FROM tree_chats WHERE chat_id='other'").get());
 await finish(f.tree,{limit:3});assert.deepEqual(withDb(f,db=>db.prepare("SELECT * FROM tree_chats WHERE chat_id='other'").get()),other);
 await f.tree.removeChat('chat');assert.equal(withDb(f,db=>db.prepare('SELECT COUNT(*) AS n FROM tree_join_repairs').get().n),0);assert.equal(withDb(f,db=>db.prepare('SELECT COUNT(*) AS n FROM tree_join_repair_nodes').get().n),0);
});


test('a recreated parent candidate requires the current direct-child hashes between pages',async t=>{
 const f=await fixture(t);
 withDb(f,db=>{
  db.exec('DELETE FROM tree_view_entries; DELETE FROM tree_view_candidates');
  for(const mode of ['turn','compaction']){let total=0;for(const id of [0,2,4,6]){const row=db.prepare('SELECT CAST(text AS BLOB) AS text FROM tree_nodes WHERE id=? AND count=2').get(id);const size=Buffer.byteLength(id+'+2 '+decode(db,row.text)+'\n');db.prepare("INSERT INTO tree_view_entries VALUES('chat',?,?,2,?)").run(mode,id,size);total+=size;}db.prepare("UPDATE tree_views SET bytes=? WHERE chat_id='chat' AND mode=?").run(total,mode);}
  seedViewCandidates(db);
 });
 await f.tree.repairJoinedCaches('chat',{limit:128});
 const partial=await f.tree.repairJoinedCaches('chat',{limit:2});assert.equal(partial.phase,'repair');
 assert.equal(withDb(f,db=>db.prepare('SELECT COUNT(*) AS n FROM tree_view_candidates WHERE id=0 AND count=4').get().n),0);
 await finish(f.tree,{limit:2});withDb(f,db=>candidates(db));
});

test('a preserved saved summary is a boundary even when its descendants are unavailable',async t=>{
 const f=await fixture(t);
 withDb(f,db=>{rewrite(db,0,4,'Saved historical summary',{as:'summary'});db.prepare('DELETE FROM tree_nodes WHERE id=0 AND count=2').run();f.before.summaries=summaryRows(db);});
 const reports=await finish(f.tree,{limit:2}),d=reports.flatMap(row=>row.diagnostics);
 assert.ok(d.some(row=>row.id===0&&row.count===4&&row.status==='preserved-summary-unavailable-inputs'));
 assert.ok(d.some(row=>row.id===0&&row.count===8&&row.status==='repaired-join'));
 withDb(f,db=>intact(f,db));
});

test('paged repair does not promise atomic visibility of the full history',async t=>{
 const f=await fixture(t);
 await f.tree.repairJoinedCaches('chat',{limit:128});
 await f.tree.repairJoinedCaches('chat',{limit:2});
 assert.equal((await f.tree.view('chat')).text.includes('retained-2'),false);
 await finish(f.tree,{limit:2});assert.equal((await f.tree.view('chat')).text.includes('retained-2'),true);
});


test('durable diagnostics recover across restart through bounded status pages',async t=>{
 const f=await fixture(t);assert.equal((await f.tree.joinedCacheRepairStatus('chat')).phase,'not-started');
 withDb(f,db=>db.prepare('UPDATE tree_nodes SET content_hash=? WHERE id=2 AND count=2').run('0'.repeat(64)));
 await finish(f.tree,{limit:2});await f.tree.close();await f.tree.init();
 const entries=[];let cursor=null;do{const page=await f.tree.joinedCacheRepairStatus('chat',{limit:2,cursor});assert.equal(page.phase,'done');assert.equal(page.blocked,3);assert.ok(page.entries.length<=2);entries.push(...page.entries);cursor=page.nextCursor;}while(cursor);
 assert.equal(entries.length,7);assert.ok(entries.some(row=>row.status==='blocked-self-hash-mismatch'));
 for(const options of [{limit:0},{cursor:[0,0]},{cursor:[2,-1]},{cursor:[2]}])await assert.rejects(f.tree.joinedCacheRepairStatus('chat',options),/status options/);
});

test('an explicit reset clears old durable rows page by page',async t=>{
 const f=await fixture(t);await finish(f.tree,{limit:2});
 const pages=[];let report=await f.tree.repairJoinedCaches('chat',{limit:2,reset:true});pages.push(report);
 while(report.phase==='reset'){report=await f.tree.repairJoinedCaches('chat',{limit:2});pages.push(report);}
 assert.equal(pages.length,4);assert.ok(pages.every(row=>row.processed<=2));assert.equal(report.phase,'scan');
 await finish(f.tree,{limit:2});assert.equal((await f.tree.joinedCacheRepairStatus('chat')).repaired,0);
});
