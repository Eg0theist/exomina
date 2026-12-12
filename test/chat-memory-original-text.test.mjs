import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {ChatMemoryTree} from '../desktop/chat-memory-tree.mjs';
import {ChatMemorySearch,runIndexRequest} from '../desktop/chat-memory-search.mjs';
import {ConversationTools} from '../desktop/conversation-tools.mjs';
import {chatTextCases} from './support/chat-memory-text-cases.mjs';

async function fixture(t,encoding='UTF-8',options={}){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-chat-original-text-'));
 await fs.mkdir(path.join(dir,'chat-memory'));
 const seed=new DatabaseSync(path.join(dir,'chat-memory','tree.sqlite'));seed.exec(`PRAGMA encoding='${encoding}'`);seed.close();
 const tree=await new ChatMemoryTree(dir,{repairInWorker:false,...options}).init();
 const search=await new ChatMemorySearch(dir).init();
 t.after(async()=>{await search.close();await tree.close();await fs.rm(dir,{recursive:true,force:true});});
 const tools=new ConversationTools({getConversations:()=>[{id:'chat',title:'Synthetic',messages:[]},{id:'other',title:'Separate',messages:[]}],getChatMemory:async()=>tree,getSearch:async()=>search});
 return {tree,search,tools,dir};
}
const unpack=result=>JSON.parse(result.content[0].text);
async function sourceRows(dir){const db=new DatabaseSync(path.join(dir,'chat-memory','tree.sqlite'),{readOnly:true});try{return db.prepare('SELECT chat_id,id,hex(CAST(text AS BLOB)) AS bytes,source_hash FROM tree_originals ORDER BY chat_id,id').all();}finally{db.close();}}

for(const encoding of ['UTF-8','UTF-16le','UTF-16be'])test('frozen original corpus survives recovery, search and restart: '+encoding,async t=>{
 const f=await fixture(t,encoding);
 for(const c of chatTextCases)await f.tree.append('chat',{key:c.key,kind:c.kind,role:c.role,text:c.text});
 await f.tree.append('other',{key:'separate',role:'user',kind:'user',text:'afterneedleone'});
 const before=await sourceRows(f.dir);
 runIndexRequest(f.dir,{type:'backfill'});
 const originals=await f.tree.originals('chat');
 assert.deepEqual(originals.originals.map(row=>row.text),chatTextCases.map(c=>c.text));
 for(const c of chatTextCases){
  const full=await f.tree.zoom('chat',c.id);
  assert.equal(full.text,c.text);assert.equal(full.totalCharacters,c.text.length);assert.equal(full.totalBytes,Buffer.byteLength(c.text));
  assert.equal(unpack(await f.tools.call('conversation_zoom',{id:c.id,count:1},'chat')).text,c.text);
  for(const limit of [1,2,7]){
   let offset=0,joined='';
   do{const page=await f.tree.zoom('chat',c.id,1,{offset,limit});joined+=page.text;assert.equal(page.sourceHash,full.sourceHash);if(page.nextOffset!==null)assert.ok(page.nextOffset>offset);offset=page.nextOffset;}while(offset!==null);
   assert.equal(joined,c.text);
  }
  assert.deepEqual(f.search.find(c.query,{chatIds:['chat']}).results.map(row=>row.id),[c.id]);
  const capture=f.search.snapshot(c.query,{chatIds:['chat']});assert.deepEqual(capture.results.map(row=>row.id),[c.id]);assert.equal(capture.coverage,'complete');assert.equal(capture.results[0].sourceHash,full.sourceHash);
  assert.deepEqual(unpack(await f.tools.call('conversation_find',{query:c.query},'chat')).results.map(row=>[row.conversation.id,row.id]),[['chat',c.id]]);
 }
 for(const query of ['head-one','head-three','firstneedleseven'])assert.equal(f.search.find(query,{chatIds:['chat']}).results.length,1);
 assert.equal((await f.tree.audit('chat')).valid,true);
 assert.deepEqual(await sourceRows(f.dir),before);
 await f.tree.close();await f.tree.init();
 assert.deepEqual((await f.tree.originals('chat')).originals.map(row=>row.text),chatTextCases.map(c=>c.text));
 await assert.rejects(f.tools.call('conversation_find',{query:'afterneedleone',conversationId:'other'},'chat'),/Shared memory is off/);
 assert.deepEqual(await sourceRows(f.dir),before);
});

test('long original and committed summary source/context remain exact, including NUL',async t=>{
 const f=await fixture(t);
 const first='earlier\0complete context';
 const long='long heading\0'+'Grüße 東京 😀 '.repeat(100)+'\0final';
 await f.tree.append('chat',{key:'first',role:'user',kind:'user',text:first});
 await f.tree.append('chat',{key:'long',role:'assistant',kind:'assistant',text:long});
 const before=await sourceRows(f.dir),[job]=await f.tree.readyJobs(1,{chatId:'chat'});
 const task=await f.tree.sourceTask(job);assert.equal(task.source[0].text,long);assert.equal(task.context[0].text,'[user/user] '+first);
 const summary='retained summary\0suffix';
 assert.equal((await f.tree.commitSummary(job,summary,{origin:'on-demand',provider:'synthetic',model:'none'})).committed,true);
 const progress=await f.tree.progress(['chat']);assert.equal(progress.entries[0].text,'[assistant/assistant] '+summary);
 assert.equal((await f.tree.zoom('chat',0,2)).children[1].text,'[assistant/assistant] '+summary);
 assert.equal((await f.tree.audit('chat')).valid,true);assert.deepEqual(await sourceRows(f.dir),before);
});

test('version-four derived search index rebuilds intact originals without rewriting them',async t=>{
 const f=await fixture(t);
 for(const c of chatTextCases)await f.tree.append('chat',{key:c.key,kind:c.kind,role:c.role,text:c.text});
 runIndexRequest(f.dir,{type:'backfill'});const before=await sourceRows(f.dir);
 const db=new DatabaseSync(path.join(f.dir,'chat-memory','search.sqlite'));
 try{db.exec("UPDATE search_meta SET value='4' WHERE key='index-version'; DELETE FROM search_docs; DELETE FROM tool_index; DELETE FROM tool_docs;");}finally{db.close();}
 runIndexRequest(f.dir,{type:'sync',chatId:'chat'});
 for(const c of chatTextCases)assert.deepEqual(f.search.find(c.query,{chatIds:['chat']}).results.map(row=>row.id),[c.id]);
 assert.deepEqual(await sourceRows(f.dir),before);assert.equal(f.search.status().documents,12);
});

test('new deterministic machine range keeps bounded last-output evidence after NUL',async t=>{
 const f=await fixture(t);
 const call='workspace_read\n'+'input '.repeat(200),output='preamble\0'+'payload '.repeat(200)+'final-proof-742';
 await f.tree.append('chat',{key:'call',role:'tool',kind:'tool',text:call});
 await f.tree.append('chat',{key:'out',role:'tool',kind:'echo',text:output});
 // The 2-record parent is observed as a child of the next aligned parent.
 await f.tree.append('chat',{key:'call2',role:'tool',kind:'tool',text:call});
 await f.tree.append('chat',{key:'out2',role:'tool',kind:'echo',text:output});
 const note=(await f.tree.zoom('chat',0,4)).children[0].text;
 assert.match(note,/final-proof-742/);assert.equal((await f.tree.readyJobs(8)).length,0);assert.equal((await f.tree.audit('chat')).valid,true);
});

for(const encoding of ['UTF-8','UTF-16le','UTF-16be'])test('legacy NUL-bearing machine classification counts bounded chunks: '+encoding,async t=>{
 const f=await fixture(t,encoding);
 const text='start\0'+'😀漢'.repeat(20000);
 await f.tree.append('chat',{key:'legacy',role:'tool',kind:'echo',text});
 const before=await sourceRows(f.dir);
 const db=new DatabaseSync(path.join(f.dir,'chat-memory','tree.sqlite'));
 try{db.exec("UPDATE tree_nodes SET text=NULL,content_hash=NULL,built_as=NULL; UPDATE tree_chats SET built_count=0; INSERT INTO tree_jobs(chat_id,id,count,source_hash) SELECT chat_id,id,count,source_hash FROM tree_nodes;");}finally{db.close();}
 const result=await f.tree.classifyDeterministic('chat');assert.equal(result.classified,1);
 const view=await f.tree.view('chat');assert.match(view.text,/40,006 characters/);assert.match(view.text,/kept out of summaries/);
 assert.equal((await f.tree.readyJobs(8)).length,0);assert.equal((await f.tree.audit('chat')).valid,true);assert.deepEqual(await sourceRows(f.dir),before);
});

for(const repairInWorker of [false,true])test('follow-up repair compares full NUL-bearing text before retirement: worker='+repairInWorker,async t=>{
 const {fingerprint}=await import('../desktop/chat-memory-records.mjs');
 const f=await fixture(t,'UTF-8',{repairInWorker});
 const answer='Canonical\0suffix-final',partial='Canonical\0suffix',divergent='Canonical\0different';
 const date='2026-11-15T00:00:00Z';
 for(const [id,text]of [partial,divergent,answer].entries())await f.tree.append('chat',{key:'followup:card:answer:'+fingerprint(text)+':part:0',role:'assistant',kind:'assistant',text,createdAt:id===2?date:null,metadata:{followupId:'card'}});
 await f.tree.append('chat',{key:'followup:card:answer:part:0',role:'assistant',kind:'assistant',text:answer,createdAt:date,metadata:{followupId:'card'}});
 const before=await sourceRows(f.dir);
 const result=await f.tree.repairFollowupDuplicates('chat','card',[answer],date);assert.equal(result.removed,1);
 const redirect=await f.tree.zoom('chat',0);assert.equal(redirect.retainedId,2);assert.equal(redirect.text,answer);
 assert.equal((await f.tree.zoom('chat',1)).text,divergent);assert.equal((await f.tree.zoom('chat',2)).text,answer);
 const after=await sourceRows(f.dir);assert.deepEqual(after.slice(1),before.slice(1));assert.equal((await f.tree.audit('chat')).valid,true);
});
