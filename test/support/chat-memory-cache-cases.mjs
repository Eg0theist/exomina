import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {ChatMemoryTree} from '../../desktop/chat-memory-tree.mjs';

const canonical=value=>JSON.stringify(value,(_,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item);
const hash=value=>createHash('sha256').update(canonical(value)).digest('hex');
export const cacheCases=Object.freeze([
 {name:'utf8-middle',encoding:'UTF-8',nulAt:2},
 {name:'utf16le-middle',encoding:'UTF-16le',nulAt:2},
 {name:'utf16be-middle',encoding:'UTF-16be',nulAt:2},
 {name:'utf8-leading',encoding:'UTF-8',nulAt:0},
 {name:'utf8-trailing',encoding:'UTF-8',nulAt:7},
 {name:'unicode-and-bom',encoding:'UTF-8',nulAt:3,unicode:true},
 {name:'saved-summary-child',encoding:'UTF-8',nulAt:2,summary:true},
 {name:'healthy-control',encoding:'UTF-8',nulAt:-1},
]);
export function sourceEvents(c){return Array.from({length:8},(_,id)=>({key:c.alias&&id===6?'followup:alias-test:answer:'+hash('legacy')+':part:0':'frozen-'+id,role:c.alias&&id===6?'assistant':'user',kind:c.alias&&id===6?'assistant':'message',...(c.alias&&id===6?{metadata:{followupId:'alias-test'}}:{}),createdAt:'2026-01-01T00:00:00.000Z',text:(c.unicode?'\uFEFFé😀':'')+'Fact '+id+(id===c.nulAt?'\0 retained-'+id:' complete-'+id)}));}
export const decode=(db,value)=>new TextDecoder(db.prepare('PRAGMA encoding').get().encoding,{fatal:true,ignoreBOM:true}).decode(value);
export function cacheRows(db){return db.prepare('SELECT chat_id,id,count,hex(CAST(text AS BLOB)) AS text,source_hash,content_hash,built_as FROM tree_nodes ORDER BY chat_id,count,id').all();}
export function sourceRows(db){return db.prepare('SELECT chat_id,id,event_key,role,kind,created_at,hex(CAST(text AS BLOB)) AS text,metadata,source_hash FROM tree_originals ORDER BY chat_id,id').all();}
export function aliasRows(db){return db.prepare('SELECT * FROM tree_event_aliases ORDER BY chat_id,event_key').all();}
export function summaryRows(db){return db.prepare("SELECT chat_id,id,count,hex(CAST(text AS BLOB)) AS text,source_hash,content_hash,built_as FROM tree_nodes WHERE built_as='summary' ORDER BY chat_id,count,id").all();}

/** Freeze historical TEXT truncation even on runtimes that preserve embedded NULs.
 * Production append writes intact originals. Only legacy joined rows are damaged. */
export async function legacyCacheFixture(c){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-legacy-cache-'));
 const file=path.join(dir,'chat-memory','tree.sqlite');await fs.mkdir(path.dirname(file));
 let db=new DatabaseSync(file);db.exec(`PRAGMA encoding='${c.encoding}'; CREATE TABLE frozen_encoding_marker(value TEXT)`);db.close();
 const options={repairInWorker:false};let tree=await new ChatMemoryTree(dir,options).init();
 const events=sourceEvents(c);for(const e of events)await tree.append('chat',e);
 const aliasEvent=c.alias?{...events[6],key:'followup:alias-test:answer:part:0'}:null;
 if(aliasEvent){const result=await tree.append('chat',aliasEvent);if(result.appended||result.id!==6)throw Error('Nonempty production alias fixture failed.');}
 await tree.close();
 db=new DatabaseSync(file);db.exec('PRAGMA foreign_keys=ON');
 if(db.prepare('PRAGMA encoding').get().encoding.toLowerCase()!==c.encoding.toLowerCase())throw Error('Frozen database encoding did not persist.');
 // A pre-existing model child is a frozen artifact, not a provider invocation.
 if(c.summary){const node=db.prepare('SELECT source_hash FROM tree_nodes WHERE id=2 AND count=1').get();const text='[user/message] saved model\0 retained-model';db.prepare("UPDATE tree_nodes SET text=?,content_hash=?,built_as='summary' WHERE id=2 AND count=1").run(text,hash({sourceHash:node.source_hash,text}));db.prepare("INSERT INTO tree_summary_commits VALUES('chat',2,1,'on-demand','synthetic','none','2026-01-02T00:00:00.000Z')").run();}
 const expectedLeaves=events.map(e=>'['+e.role+'/'+e.kind+'] '+e.text);if(c.summary)expectedLeaves[2]='[user/message] saved model\0 retained-model';
 const expected=[];
 for(let count=2;count<=8;count*=2)for(let id=0;id<8;id+=count){
  const children=db.prepare('SELECT id,count,text,content_hash FROM tree_nodes WHERE chat_id=? AND count=? AND id IN (?,?) ORDER BY id').all('chat',count/2,id,id+count/2);
  const sourceHash=hash(children.map(row=>({id:row.id,count:row.count,hash:row.content_hash})));
  const text=children.map(row=>row.text.split('\0',1)[0]).join('\n');
  db.prepare("UPDATE tree_nodes SET text=?,source_hash=?,content_hash=?,built_as='joined' WHERE chat_id='chat' AND id=? AND count=?").run(text,sourceHash,hash({sourceHash,text}),id,count);
  expected.push({id,count,text:expectedLeaves.slice(id,id+count).join('\n')});
 }
 // Freeze a real compacted view of two disjoint ranges, including the bad join.
 db.exec("DELETE FROM tree_view_entries; DELETE FROM tree_view_candidates;");
 const insert=db.prepare("INSERT INTO tree_view_entries VALUES('chat',?,?,?,?)");
 for(const mode of ['turn','compaction']){
  let total=0;for(const id of [0,4]){const text=decode(db,db.prepare('SELECT CAST(text AS BLOB) AS text FROM tree_nodes WHERE id=? AND count=4').get(id).text);const size=Buffer.byteLength(`${id}+4 ${text}\n`);insert.run(mode,id,4,size);total+=size;}
  db.prepare("UPDATE tree_views SET bytes=?,compacting=0 WHERE chat_id='chat' AND mode=?").run(total,mode);
 }
 seedViewCandidates(db);
 const before={aliases:aliasRows(db),originals:sourceRows(db),summaries:summaryRows(db),commits:db.prepare('SELECT * FROM tree_summary_commits').all(),nodes:cacheRows(db),expected};db.close();
 tree=await new ChatMemoryTree(dir,options).init();
 return {dir,file,tree,before,expected,options,aliasEvent,dispose:async()=>{await tree.close();await fs.rm(dir,{recursive:true,force:true});}};
}

export function seedViewCandidates(db){
 for(const mode of ['turn','compaction']){
  const entries=db.prepare("SELECT id,count,bytes FROM tree_view_entries WHERE chat_id='chat' AND mode=? ORDER BY id").all(mode);
  for(const left of entries){const count=left.count*2;if(left.id%count)continue;const right=entries.find(row=>row.id===left.id+left.count);if(right?.count!==left.count)continue;const node=db.prepare("SELECT CAST(text AS BLOB) AS text FROM tree_nodes WHERE chat_id='chat' AND id=? AND count=?").get(left.id,count);if(node?.text==null)continue;const saved=left.bytes+right.bytes-Buffer.byteLength(left.id+'+'+count+' '+decode(db,node.text)+'\n');if(saved>0)db.prepare("INSERT OR REPLACE INTO tree_view_candidates VALUES('chat',?,?,?,?,?)").run(mode,left.id,count,left.id+count-1,saved);}
 }
}
