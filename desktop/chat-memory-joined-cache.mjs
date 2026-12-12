import {createHash} from 'node:crypto';
import {chatTextReader} from './chat-memory-text.mjs';

const canonical=value=>JSON.stringify(value,(_,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item);
const hash=value=>createHash('sha256').update(canonical(value)).digest('hex');
const bytes=text=>Buffer.byteLength(text,'utf8');
const entryBytes=(id,count,text)=>bytes(`${id}+${count} ${text}\n`);
const hashValue=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const aligned=(id,count)=>Number.isSafeInteger(id)&&id>=0&&Number.isSafeInteger(count)&&count>0&&Number.isSafeInteger(id+count)&&(BigInt(count)&(BigInt(count)-1n))===0n&&id%count===0;
const blocked=status=>status?.startsWith('blocked-');

/** Explicit, provider-free migration of completed deterministic joins only.
 * Each call scans or checks at most limit nodes. Work tables contain identities
 * and counters, never source text. Originals and saved summaries are not edited.
 * Revision checks reject interleaved source/summary changes; reset is explicit.
 */
export function repairJoinedCachePage(db,chatId,{limit=64,reset=false,maxSummaryBytes=512}={}){
 if(typeof chatId!=='string'||!chatId||bytes(chatId)>512||chatId.includes('\0'))throw Error('Invalid chat id.');
 if(!Number.isSafeInteger(limit)||limit<1||limit>128||typeof reset!=='boolean'||!Number.isSafeInteger(maxSummaryBytes)||maxSummaryBytes<1||maxSummaryBytes>512)throw Error('Invalid joined-cache repair options.');
 db.exec('BEGIN IMMEDIATE');
 try{
  db.exec(`CREATE TABLE IF NOT EXISTS tree_join_repairs(
   chat_id TEXT PRIMARY KEY REFERENCES tree_chats(chat_id) ON DELETE CASCADE,
   phase TEXT NOT NULL,revision INTEGER NOT NULL,next_id INTEGER NOT NULL,
   scan_id INTEGER NOT NULL DEFAULT -1,scan_count INTEGER NOT NULL DEFAULT 0,
   apply_count INTEGER NOT NULL DEFAULT 0,apply_id INTEGER NOT NULL DEFAULT -1,
   scanned INTEGER NOT NULL DEFAULT 0,checked INTEGER NOT NULL DEFAULT 0,
   repaired INTEGER NOT NULL DEFAULT 0,blocked INTEGER NOT NULL DEFAULT 0,
   preserved_summaries INTEGER NOT NULL DEFAULT 0,stale_jobs INTEGER NOT NULL DEFAULT 0,
   read_bytes INTEGER NOT NULL DEFAULT 0,maintenance_epoch INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE IF NOT EXISTS tree_join_repair_nodes(
   chat_id TEXT NOT NULL REFERENCES tree_join_repairs(chat_id) ON DELETE CASCADE,
   id INTEGER NOT NULL,count INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'pending',changed INTEGER NOT NULL DEFAULT 0,
   PRIMARY KEY(chat_id,count,id));`);
  if(!db.prepare('PRAGMA table_info(tree_join_repairs)').all().some(row=>row.name==='maintenance_epoch'))db.exec('ALTER TABLE tree_join_repairs ADD COLUMN maintenance_epoch INTEGER NOT NULL DEFAULT 0');
  const hasMaintenance=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tree_join_maintenance'").get();
  const maintenanceEpoch=hasMaintenance?(db.prepare('SELECT epoch FROM tree_join_maintenance WHERE chat_id=?').get(chatId)?.epoch??0):0;
  const chat=db.prepare('SELECT revision,next_id,generation FROM tree_chats WHERE chat_id=?').get(chatId);
  if(!chat){db.exec('COMMIT');return {chatId,phase:'done',missing:true,processed:0,diagnostics:[]};}
  let state=db.prepare('SELECT * FROM tree_join_repairs WHERE chat_id=?').get(chatId);
  if(!state){db.prepare("INSERT INTO tree_join_repairs(chat_id,phase,revision,next_id,maintenance_epoch) VALUES(?,'scan',?,?,?)").run(chatId,chat.revision,chat.next_id,maintenanceEpoch);state=db.prepare('SELECT * FROM tree_join_repairs WHERE chat_id=?').get(chatId);}
  if(reset){
   db.prepare("UPDATE tree_join_repairs SET phase='reset',revision=?,next_id=?,maintenance_epoch=?,scan_id=-1,scan_count=0,apply_count=0,apply_id=-1,scanned=0,checked=0,repaired=0,blocked=0,preserved_summaries=0,stale_jobs=0,read_bytes=0 WHERE chat_id=?").run(chat.revision,chat.next_id,maintenanceEpoch,chatId);
   state=db.prepare('SELECT * FROM tree_join_repairs WHERE chat_id=?').get(chatId);
  }
  const report=(extra={})=>({chatId,phase:state.phase,processed:0,scanned:state.scanned,checked:state.checked,repaired:state.repaired,blocked:state.blocked,preservedSummaries:state.preserved_summaries,staleJobs:state.stale_jobs,readBytes:state.read_bytes,diagnostics:[],...extra});
  if(state.maintenance_epoch!==maintenanceEpoch||state.revision!==chat.revision||state.next_id!==chat.next_id){db.exec('COMMIT');return report({phase:'restart-required',reason:'Chat evidence changed between repair pages. Explicit reset is required.'});}
  if(state.phase==='done'){db.exec('COMMIT');return report();}
  if(state.phase==='reset'){
   const rows=db.prepare('SELECT id,count FROM tree_join_repair_nodes WHERE chat_id=? ORDER BY count,id LIMIT ?').all(chatId,limit);
   for(const row of rows)db.prepare('DELETE FROM tree_join_repair_nodes WHERE chat_id=? AND id=? AND count=?').run(chatId,row.id,row.count);
   if(rows.length<limit){state.phase='scan';db.prepare("UPDATE tree_join_repairs SET phase='scan' WHERE chat_id=?").run(chatId);}
   db.exec('COMMIT');return report({processed:rows.length});
  }
  if(state.phase==='scan'){
   // Primary-key seek, including leaves so an empty match cannot scan a history.
   const rows=db.prepare('SELECT id,count FROM tree_nodes WHERE chat_id=? AND (id,count)>(?,?) ORDER BY id,count LIMIT ?').all(chatId,state.scan_id,state.scan_count,limit);
   const fenced=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tree_join_maintenance'").get()&&db.prepare("SELECT 1 FROM tree_join_maintenance WHERE chat_id=? AND state<>'done'").get(chatId);
   if(fenced)for(const row of rows)state.stale_jobs+=db.prepare("UPDATE tree_jobs SET state='failed',token=NULL,retry_after=0,blocked_generation=?,last_error='Explicit joined-cache maintenance discarded this pre-maintenance request.' WHERE chat_id=? AND id=? AND count=? AND state='running'").run(chat.generation,chatId,row.id,row.count).changes;
   for(const row of rows)if(row.count>1)db.prepare('INSERT INTO tree_join_repair_nodes(chat_id,id,count) VALUES(?,?,?)').run(chatId,row.id,row.count);
   const last=rows.at(-1);state.scanned+=rows.length;
   if(last){state.scan_id=last.id;state.scan_count=last.count;}
   if(rows.length<limit)state.phase='repair';
   db.prepare('UPDATE tree_join_repairs SET phase=?,scan_id=?,scan_count=?,scanned=?,stale_jobs=? WHERE chat_id=?').run(state.phase,state.scan_id,state.scan_count,state.scanned,state.stale_jobs,chatId);
   db.exec('COMMIT');return report({processed:rows.length});
  }
  const reader=chatTextReader(db),diagnostics=[];
  const rows=db.prepare('SELECT id,count FROM tree_join_repair_nodes WHERE chat_id=? AND (count,id)>(?,?) ORDER BY count,id LIMIT ?').all(chatId,state.apply_count,state.apply_id,limit);
  const read=(id,count)=>{
   const meta=db.prepare('SELECT built_as,source_hash,content_hash,length(CAST(text AS BLOB)) AS bytes FROM tree_nodes WHERE chat_id=? AND id=? AND count=?').get(chatId,id,count);
   if(!meta)return {reason:'missing-node'};
   if(meta.bytes===null)return {meta,text:null};
   if(meta.bytes>2*maxSummaryBytes||meta.bytes<0)return {reason:'oversized-stored-node'};
   if(!hashValue(meta.source_hash)||!hashValue(meta.content_hash))return {reason:'invalid-hash'};
   const text=reader.prepare('SELECT CAST(text AS BLOB) AS text FROM tree_nodes WHERE chat_id=? AND id=? AND count=?').get(chatId,id,count).text;
   state.read_bytes+=meta.bytes;
   if(bytes(text)>maxSummaryBytes)return {reason:'oversized-stored-node'};
   if(hash({sourceHash:meta.source_hash,text})!==meta.content_hash)return {reason:'self-hash-mismatch'};
   return {meta,text};
  };
  // A candidate depends on its own cached parent and its two selected children.
  // Repairing N changes candidates N and parent(N), in each of the two views.
  const candidate=(mode,id,count)=>{
   db.prepare('DELETE FROM tree_view_candidates WHERE chat_id=? AND mode=? AND id=? AND count=?').run(chatId,mode,id,count);
   if(count<2)return;
   const half=count/2;
   const first=db.prepare('SELECT count,bytes FROM tree_view_entries WHERE chat_id=? AND mode=? AND id=?').get(chatId,mode,id);
   const second=db.prepare('SELECT count,bytes FROM tree_view_entries WHERE chat_id=? AND mode=? AND id=?').get(chatId,mode,id+half);
   if(first?.count!==half||second?.count!==half)return;
   const parent=read(id,count);if(parent.reason||parent.text===null)return;
   const inputs=[read(id,half),read(id+half,half)];
   if(inputs.some(value=>value.reason||value.text===null))return;
   const expectedSource=hash(inputs.map((value,index)=>({id:id+index*half,count:half,hash:value.meta.content_hash})));
   if(parent.meta.source_hash!==expectedSource)return;
   if([id,id+half].some(child=>blocked(db.prepare('SELECT status FROM tree_join_repair_nodes WHERE chat_id=? AND id=? AND count=?').get(chatId,child,half)?.status)))return;
   const saved=first.bytes+second.bytes-entryBytes(id,count,parent.text);
   if(saved>0)db.prepare('INSERT INTO tree_view_candidates(chat_id,mode,id,count,last_id,saved_bytes) VALUES(?,?,?,?,?,?)').run(chatId,mode,id,count,id+count-1,saved);
  };
  const saveStatus=(row,status,changed=false)=>{
   db.prepare('UPDATE tree_join_repair_nodes SET status=?,changed=? WHERE chat_id=? AND id=? AND count=?').run(status,changed?1:0,chatId,row.id,row.count);
   diagnostics.push({...row,status,changed});if(blocked(status))state.blocked++;
  };
  for(const row of rows){
   state.checked++;state.apply_count=row.count;state.apply_id=row.id;
   if(!aligned(row.id,row.count)||row.id+row.count>state.next_id){saveStatus(row,'blocked-invalid-range');continue;}
   const half=row.count/2,node=read(row.id,row.count);
   if(node.reason){saveStatus(row,'blocked-'+node.reason);continue;}
   const inputs=[read(row.id,half),read(row.id+half,half)];
   if(node.meta.built_as==='summary'&&inputs.some(value=>value.reason||value.text===null)){state.preserved_summaries++;saveStatus(row,'preserved-summary-unavailable-inputs');continue;}
   if(inputs.some(value=>value.reason||value.text===null)){saveStatus(row,'blocked-unavailable-child');continue;}
   const childStates=[row.id,row.id+half].map(id=>db.prepare('SELECT status,changed FROM tree_join_repair_nodes WHERE chat_id=? AND id=? AND count=?').get(chatId,id,half));
   const sourceHash=hash(inputs.map((value,index)=>({id:row.id+index*half,count:half,hash:value.meta.content_hash})));
   if(node.meta.built_as==='summary'){
    const status=node.meta.source_hash===sourceHash?'preserved-summary':'preserved-summary-historical-inputs';
    state.preserved_summaries++;saveStatus(row,status);continue;
   }
   if(node.text===null){
    if(node.meta.source_hash!==sourceHash){
     // A repair never queues a replacement model request. The old token can no
     // longer commit; a future normal source event may resume this failed job.
     db.prepare('UPDATE tree_nodes SET source_hash=? WHERE chat_id=? AND id=? AND count=?').run(sourceHash,chatId,row.id,row.count);
     const alreadyInvalidated=db.prepare('SELECT last_error FROM tree_jobs WHERE chat_id=? AND id=? AND count=?').get(chatId,row.id,row.count)?.last_error==='Explicit joined-cache maintenance discarded this pre-maintenance request.';
     const stale=db.prepare("UPDATE tree_jobs SET source_hash=?,state='failed',token=NULL,retry_after=0,blocked_generation=?,last_error='Joined-cache repair changed this source; old request discarded.' WHERE chat_id=? AND id=? AND count=?").run(sourceHash,chat.generation,chatId,row.id,row.count).changes;
     state.stale_jobs+=alreadyInvalidated?0:stale;db.prepare('UPDATE tree_chats SET revision=revision+1 WHERE chat_id=?').run(chatId);
     saveStatus(row,'pending-source-invalidated',true);
    }else saveStatus(row,'pending-unchanged');
    continue;
   }
   if(childStates.some(value=>blocked(value?.status))){saveStatus(row,'blocked-dependent-child');continue;}
   if(node.meta.built_as!=='joined'){
    // Machine/carried/excerpt caches are deliberately outside this migration.
    saveStatus(row,childStates.some(value=>value?.changed)?'blocked-unsupported-parent':'outside-joined-scope');continue;
   }
   const retained=inputs.filter(value=>value.meta.built_as!=='duplicate');
   if(!retained.length){saveStatus(row,'blocked-empty-join');continue;}
   const text=retained.map(value=>value.text).join('\n');
   if(bytes(text)>maxSummaryBytes){saveStatus(row,'blocked-expanded-join');continue;}
   if(text===node.text&&sourceHash===node.meta.source_hash){saveStatus(row,'verified-join');continue;}
   db.prepare('UPDATE tree_nodes SET text=?,source_hash=?,content_hash=? WHERE chat_id=? AND id=? AND count=?').run(text,sourceHash,hash({sourceHash,text}),chatId,row.id,row.count);
   db.prepare('UPDATE tree_chats SET revision=revision+1 WHERE chat_id=?').run(chatId);
   for(const mode of ['turn','compaction']){
    const entry=db.prepare('SELECT count,bytes FROM tree_view_entries WHERE chat_id=? AND mode=? AND id=?').get(chatId,mode,row.id);
    if(entry?.count===row.count){
     const size=entryBytes(row.id,row.count,text);
     db.prepare('UPDATE tree_view_entries SET bytes=? WHERE chat_id=? AND mode=? AND id=?').run(size,chatId,mode,row.id);
     db.prepare('UPDATE tree_views SET bytes=bytes+?,revision=revision+1 WHERE chat_id=? AND mode=?').run(size-entry.bytes,chatId,mode);
    }
    candidate(mode,row.id,row.count);
    const width=row.count*2,left=Math.floor(row.id/width)*width;
    if(Number.isSafeInteger(left+width)&&left+width<=state.next_id)candidate(mode,left,width);
   }
   state.repaired++;saveStatus(row,'repaired-join',true);
  }
  if(rows.length<limit)state.phase='done';
  state.revision=db.prepare('SELECT revision FROM tree_chats WHERE chat_id=?').get(chatId).revision;
  db.prepare('UPDATE tree_join_repairs SET phase=?,revision=?,apply_count=?,apply_id=?,checked=?,repaired=?,blocked=?,preserved_summaries=?,stale_jobs=?,read_bytes=? WHERE chat_id=?').run(state.phase,state.revision,state.apply_count,state.apply_id,state.checked,state.repaired,state.blocked,state.preserved_summaries,state.stale_jobs,state.read_bytes,chatId);
  db.exec('COMMIT');return report({processed:rows.length,diagnostics});
 }catch(error){db.exec('ROLLBACK');throw error;}
}

/** Recover durable page diagnostics after a caller restarts or misses a reply. */
export function joinedCacheRepairStatus(db,chatId,{limit=20,cursor=null}={}){
 if(typeof chatId!=='string'||!chatId||bytes(chatId)>512||chatId.includes('\0'))throw Error('Invalid chat id.');
 if(!Number.isSafeInteger(limit)||limit<1||limit>128||cursor!==null&&(!Array.isArray(cursor)||cursor.length!==2||!cursor.every(Number.isSafeInteger)||cursor[0]<1||cursor[1]<0))throw Error('Invalid joined-cache status options.');
 if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tree_join_repairs'").get())return {chatId,phase:'not-started',entries:[],nextCursor:null};
 const state=db.prepare('SELECT phase,scanned,checked,repaired,blocked,preserved_summaries AS preservedSummaries,stale_jobs AS staleJobs,read_bytes AS readBytes FROM tree_join_repairs WHERE chat_id=?').get(chatId);
 if(!state)return {chatId,phase:'not-started',entries:[],nextCursor:null};
 const [count,id]=cursor??[0,-1];
 const rows=db.prepare('SELECT id,count,status,changed FROM tree_join_repair_nodes WHERE chat_id=? AND (count,id)>(?,?) ORDER BY count,id LIMIT ?').all(chatId,count,id,limit+1);
 const entries=rows.slice(0,limit).map(row=>({...row,changed:Boolean(row.changed)})),last=entries.at(-1);
 return {chatId,...state,entries,nextCursor:rows.length>limit?[last.count,last.id]:null};
}
