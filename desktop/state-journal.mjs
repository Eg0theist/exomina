// Change journal for the chat library.
//
// state.json stays the complete library. Rewriting all of it for every change
// cost a full serialization, hash, write and backup copy of the whole file,
// most of which is finished tool activity that never changes again. Between
// full snapshots the store appends only the items that changed to
// state.journal, one checksummed line per save. Opening the library reads the
// snapshot and replays the journal.
//
// A journal names the snapshot it continues by content hash. A journal for a
// different snapshot is never applied: an older build that knows nothing about
// journals may have continued from the snapshot alone.
import * as fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID,createHash,hash} from 'node:crypto';
import {digestChunks,parseState,validateState,yieldToEvents} from './durable-state.mjs';
import {writeFileBytes} from './file-write.mjs';

export const JOURNAL='state.journal',JOURNAL_PREVIOUS='state.journal.prev',DIGESTS='state.digests.json';
const FORMAT=1,SLICE_MS=6,CHUNK_CHARS=1<<19,RECENT_MESSAGES=16,ORPHANS_KEPT=2;
const ORPHAN=/^state\.journal\.orphan-[\w-]+$/;
// Most item JSON is small and already in memory. One-shot hashing avoids a
// native Hash wrapper per message; retain the object API for oversized items.
const digest=text=>(text.length<=CHUNK_CHARS?hash('sha256',text,'hex'):createHash('sha256').update(text).digest('hex')).slice(0,32);
const lineDigest=text=>createHash('sha256').update(text).digest('hex');
const own=(object,key)=>Object.prototype.hasOwnProperty.call(object,key);

export const emptyCache=()=>({top:new Map(),order:[],conversations:new Map(),incomplete:false});
const persisted=(state,omit)=>(Array.isArray(state?.conversations)?state.conversations:[]).filter(chat=>!omit(chat));
const plain=chat=>chat&&typeof chat==='object'&&typeof chat.id==='string'&&Array.isArray(chat.messages)&&typeof chat.toJSON!=='function';
const metaJson=chat=>{const {messages,...meta}=chat;return JSON.stringify(meta);};
function pacer(){let at=performance.now();return ()=>{if(performance.now()-at<SLICE_MS)return null;return yieldToEvents().then(()=>{at=performance.now();});};}

/** One pass over the library that records a digest for every item, and
 * optionally the complete JSON text as chunks. The digests describe exactly
 * the text produced here, so a change made while the pass is yielding is found
 * by the next comparison instead of being mistaken for saved. */
export async function scanState(state,{omit=()=>false,collect=false}={}){
  const cache=emptyCache(),chunks=[],pause=pacer();let current=[],size=0;
  const push=text=>{if(!collect)return;current.push(text);size+=text.length;if(size>=CHUNK_CHARS){chunks.push(current.join(''));current=[];size=0;}};
  const conversations=persisted(state,omit).map(chat=>[chat,Array.isArray(chat?.messages)?[...chat.messages]:null]);
  push('{');let first=true;
  for(const key of Object.keys(state)){
    if(key==='conversations'&&Array.isArray(state.conversations)){
      push((first?'':',')+'"conversations":[');first=false;
      for(let i=0;i<conversations.length;i++){
        const [chat,messages]=conversations[i];
        if(!plain(chat)||cache.conversations.has(chat.id)){cache.incomplete=true;push((i?',':'')+(JSON.stringify(chat)??'null'));await pause();continue;}
        const meta=metaJson(chat),entry={meta:digest(meta),ids:[],messages:new Map()};
        cache.conversations.set(chat.id,entry);cache.order.push(chat.id);
        push((i?',':'')+meta.slice(0,-1)+(meta.length>2?',':'')+'"messages":[');
        for(let j=0;j<messages.length;j++){
          const message=messages[j],json=JSON.stringify(message)??'null';
          if(typeof message?.id!=='string'||entry.messages.has(message.id))cache.incomplete=true;
          else{entry.ids.push(message.id);entry.messages.set(message.id,digest(json));}
          push((j?',':'')+json);await pause();
        }
        push(']}');await pause();
      }
      push(']');continue;
    }
    const json=JSON.stringify(state[key]);if(json===undefined)continue;
    cache.top.set(key,digest(json));push((first?'':',')+JSON.stringify(key)+':'+json);first=false;
  }
  push('}');if(current.length)chunks.push(current.join(''));
  return {cache,chunks:collect?chunks:null};
}

/** Compares the library with the digests of what is already durable.
 * Returns the changes as journal operations and a commit step that records
 * them as saved once the append is durable. `recent` checks everything except
 * the bodies of older messages; a full pass follows it.
 * A removed chat or message asks for a snapshot instead, so deleted text does
 * not stay behind in a journal. */
export async function diffState(state,cache,{omit=()=>false,recent=false,shouldAbort=()=>false}={}){
  if(cache.incomplete)return {snapshot:true};
  const ops=[],commits=[],pause=pacer();let work=0;
  // Cheap entries still count as work: a recent pass may skip nearly every
  // body in a large chat. Check time between bounded batches, without making
  // a promise for each skipped item.
  const step=()=>++work%256===0?pause():null;
  // Capture membership, order and identities before yielding. Bodies remain
  // live until their atomic serialization, as in a full snapshot. Never mix
  // captured IDs with a changed message identity after an event-loop yield.
  const conversations=persisted(state,omit).map(chat=>{
    const messages=Array.isArray(chat?.messages)?[...chat.messages]:null;
    return {chat,id:chat?.id,messages,ids:messages?.map(message=>message?.id)};
  }),present=new Set();
  for(const key of Object.keys(state)){
    if(key==='conversations'&&Array.isArray(state.conversations))continue;
    const json=JSON.stringify(state[key]);if(json===undefined)continue;
    present.add(key);const value=digest(json);if(cache.top.get(key)!==value){ops.push('["top",'+JSON.stringify(key)+','+json+']');commits.push(()=>cache.top.set(key,value));}
  }
  for(const key of cache.top.keys())if(!present.has(key)){ops.push('["top",'+JSON.stringify(key)+']');commits.push(()=>cache.top.delete(key));}
  const order=[],seen=new Set();
  for(const {chat,id} of conversations){
    if(!plain(chat)||chat.id!==id||seen.has(id))return {snapshot:true};seen.add(id);order.push(id);
    const pending=step();if(pending)await pending;if(shouldAbort())return {aborted:true};
  }
  for(const id of cache.order){
    if(!seen.has(id))return {snapshot:true,purge:true};
    const pending=step();if(pending)await pending;if(shouldAbort())return {aborted:true};
  }
  for(const {chat,id,messages,ids} of conversations){
    if(shouldAbort())return {aborted:true};
    if(chat.id!==id)return {snapshot:true};
    const known=cache.conversations.get(id),entry=known||{meta:null,ids:[],messages:new Map()};
    const meta=metaJson(chat),metaDigest=digest(meta);
    if(entry.meta!==metaDigest){ops.push('["meta",'+JSON.stringify(id)+','+meta+']');commits.push(()=>{entry.meta=metaDigest;});}
    const unique=new Set();
    for(const messageId of ids){
      if(typeof messageId!=='string'||unique.has(messageId))return {snapshot:true};unique.add(messageId);
      const pending=step();if(pending)await pending;if(shouldAbort())return {aborted:true};
    }
    for(const messageId of entry.ids){
      if(!unique.has(messageId))return {snapshot:true,purge:true};
      const pending=step();if(pending)await pending;if(shouldAbort())return {aborted:true};
    }
    const from=ids.length-RECENT_MESSAGES,changed=[];
    for(let index=0;index<messages.length;index++){
      const message=messages[index],messageId=ids[index];
      if(message?.id!==messageId)return {snapshot:true};
      const before=entry.messages.get(messageId);
      if(recent&&index<from&&before!==undefined){
        const pending=step();if(pending)await pending;if(shouldAbort())return {aborted:true};continue;
      }
      const json=JSON.stringify(message)??'null',value=digest(json);
      if(before!==value){ops.push('["msg",'+JSON.stringify(id)+','+JSON.stringify(messageId)+','+json+']');changed.push([messageId,value]);}
      const pending=pause();if(pending)await pending;if(shouldAbort())return {aborted:true};
    }
    if(changed.length)commits.push(()=>{for(const [messageId,value] of changed)entry.messages.set(messageId,value);});
    let prefix=entry.ids.length<=ids.length;
    if(prefix)for(let index=0;index<entry.ids.length;index++){
      if(ids[index]!==entry.ids[index]){prefix=false;break;}
      const pending=step();if(pending)await pending;if(shouldAbort())return {aborted:true};
    }
    if(prefix&&ids.length>entry.ids.length)ops.push('["ids+",'+JSON.stringify(id)+','+entry.ids.length+','+JSON.stringify(ids.slice(entry.ids.length))+']');
    else if(!prefix)ops.push('["ids",'+JSON.stringify(id)+','+JSON.stringify(ids)+']');
    if(!prefix||ids.length>entry.ids.length)commits.push(()=>{entry.ids=ids;});
    if(!known)commits.push(()=>cache.conversations.set(id,entry));
    const pending=pause();if(pending)await pending;
  }
  let sameOrder=order.length===cache.order.length;
  if(sameOrder)for(let index=0;index<order.length;index++){
    if(order[index]!==cache.order[index]){sameOrder=false;break;}
    const pending=step();if(pending)await pending;if(shouldAbort())return {aborted:true};
  }
  if(shouldAbort())return {aborted:true};
  if(!sameOrder){ops.push('["order",'+JSON.stringify(order)+']');commits.push(()=>{cache.order=order;});}
  return {ops,commit:()=>{for(const apply of commits)apply();}};
}

/** Applies journal batches to a library parsed from the snapshot they name. */
export function applyJournal(state,batches){
  if(!batches.length)return state;
  if(!Array.isArray(state.conversations))state.conversations=[];
  const chats=new Map(),work=new Map();let order=state.conversations.map(chat=>chat.id);
  for(const chat of state.conversations)chats.set(chat.id,chat);
  const open=id=>{
    let item=work.get(id);if(item)return item;
    let chat=chats.get(id);if(!chat){chat={id,messages:[]};chats.set(id,chat);}
    item={ids:chat.messages.map(message=>message?.id),pool:new Map(chat.messages.map(message=>[message?.id,message]))};work.set(id,item);return item;
  };
  for(const batch of batches)for(const op of batch){
    if(!Array.isArray(op))throw Error('Unreadable journal entry.');
    const [kind,id]=op;
    if(kind==='top'){if(typeof id!=='string'||id==='conversations'||id==='__proto__')throw Error('Unreadable journal entry.');if(op.length>2)state[id]=op[2];else delete state[id];continue;}
    if(kind==='order'){if(!Array.isArray(id))throw Error('Unreadable journal entry.');order=id;continue;}
    if(typeof id!=='string')throw Error('Unreadable journal entry.');
    if(kind==='meta'){open(id);const chat=chats.get(id),meta=op[2];if(!meta||typeof meta!=='object'||Array.isArray(meta))throw Error('Unreadable journal entry.');for(const key of Object.keys(chat))if(key!=='messages')delete chat[key];Object.assign(chat,meta,{messages:chat.messages});}
    else if(kind==='msg'){if(typeof op[2]!=='string')throw Error('Unreadable journal entry.');open(id).pool.set(op[2],op[3]);}
    else if(kind==='ids'){
      if(!Array.isArray(op[2])){
        throw Error('Unreadable journal entry.');
      }
      // Backup recovery may replay this batch again after a later entry fails.
      open(id).ids=op[2].slice();
    }
    else if(kind==='ids+'){
      const {ids}=open(id),tail=op[3];
      if(!Array.isArray(tail)||op[2]!==ids.length){
        throw Error('Journal entries are out of order.');
      }
      for(const messageId of tail){
        ids.push(messageId);
      }
    }
    else throw Error('Unreadable journal entry.');
  }
  for(const [id,item] of work){
    const messages=item.ids.map(messageId=>item.pool.get(messageId));
    if(messages.some(message=>!message||typeof message!=='object'))throw Error('The journal refers to a message it does not contain.');
    chats.get(id).messages=messages;
  }
  const result=order.map(id=>chats.get(id));
  if(result.some(chat=>!chat||!own(chat,'id')||typeof chat.id!=='string'))throw Error('The journal refers to a chat it does not contain.');
  state.conversations=result;return state;
}

/** Reads a journal. A line that is cut short or fails its checksum ends the
 * readable part; everything before it was fully written. */
export async function readJournal(file) {
  let buffer;
  try {
    buffer = await fs.readFile(file);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
  const batches = [], pause = pacer();
  let header = null, validBytes = 0;
  while (validBytes < buffer.length) {
    const end = buffer.indexOf(10, validBytes);
    if (end < 0) {
      break;
    }
    const line = buffer.toString('utf8', validBytes, end);
    const payload = header ? line.slice(65) : line;
    if (header && (line[64] !== ' ' || lineDigest(payload) !== line.slice(0, 64))) {
      break;
    }
    let value;
    try {
      value = JSON.parse(payload);
    } catch {
      break;
    }
    if (header) {
      if (!Array.isArray(value)) {
        break;
      }
      batches.push(value);
    } else {
      if (value?.exominaJournal !== FORMAT || typeof value.base !== 'string') {
        break;
      }
      header = value;
    }
    validBytes = end + 1;
    // Yield between verified frames in the captured bytes.
    const wait = pause();
    if (wait) {
      await wait;
    }
  }
  return {header, batches, validBytes, damaged: validBytes < buffer.length};
}

function replayBackup(backup,batches){
  try{return validateState(applyJournal(parseState(backup.text),batches));}
  catch{return null;}
}

/** Select an exact replay base before writing primary. For older layouts
 * where the bytes of the intermediate snapshot cannot be reproduced, fold
 * the readable chain into primary so it also survives a second startup. */
export async function resolveJournalBackup(dir,backup,readOlder){
  const current=await readJournal(path.join(dir,JOURNAL));
  if(!current)return backup; // Normal startup can replay an interrupted retirement.
  const base=lineDigest(backup.text);
  if(current.header?.base===base)return backup;
  const linked=current.header?.previous===base;
  const earlier=await readJournal(path.join(dir,JOURNAL_PREVIOUS));
  if(linked&&readOlder&&earlier?.header?.base===current.header.base&&earlier.batches.length){
    const older=await readOlder();
    if(older&&lineDigest(older.text)===current.header.base){
      // Returning to the exact older snapshot reverses a journaled transition.
      // Require proof of both directions before bypassing the first backup.
      const transition=replayBackup(older,earlier.batches);
      if(transition){
        const {chunks}=await scanState(transition,{collect:true});
        if(await digestChunks(chunks)===base)return older;
      }
    }
  }
  if(earlier?.header?.base!==base||!earlier.batches.length)return backup;
  const preceding=replayBackup(backup,earlier.batches);
  if(!preceding)return backup;
  const {chunks}=await scanState(preceding,{collect:true});
  if(linked&&await digestChunks(chunks)===current.header.base){
    return {...backup,state:preceding,text:chunks.join('')};
  }
  if(linked&&current.batches.length){
    const complete=replayBackup(backup,[...earlier.batches,...current.batches]);
    if(complete){
      const {chunks:replayed}=await scanState(complete,{collect:true});
      return {...backup,state:complete,text:replayed.join(''),rebuildBackup:true,replayedCurrent:true};
    }
  }
  return {...backup,state:preceding,text:chunks.join(''),rebuildBackup:true};
}

/** Removes an unfinished final line so later appends follow complete ones. */
export async function trimJournal(file,validBytes){await fs.truncate(file,validBytes);}

/** Appends one save as a single flushed line. Returns the bytes written. */
export async function appendJournal(file,ops,receipt){
  let line,handle;
  try{
    const payload='['+ops.join(',')+']';
    line=Buffer.from(lineDigest(payload)+' '+payload+'\n','utf8');
    handle=await fs.open(file,'a');
  }catch(error){
    receipt?.notPublished();
    throw error;
  }
  try{
    await writeFileBytes(handle,line);
    await handle.sync();
    receipt?.committed(line.length);
  }finally{await handle.close();}
  return line.length;
}

/** Moves the journal aside before a snapshot replaces what it continues.
 * Until that snapshot is written, the previous journal is still the live one;
 * afterwards it no longer matches the snapshot and is never applied. A journal
 * found beside a snapshot it does not match therefore always means that
 * something else replaced the snapshot. */
export async function retireJournal(dir){
  await fs.rename(path.join(dir,JOURNAL),path.join(dir,JOURNAL_PREVIOUS)).catch(error=>{if(error.code!=='ENOENT')throw error;});
}
export async function removePreviousJournal(dir){await fs.rm(path.join(dir,JOURNAL_PREVIOUS),{force:true});}

/** Starts an empty journal for a snapshot. */
export async function startJournal(dir,{base,previous=null}){
  const file=path.join(dir,JOURNAL);
  const text=JSON.stringify({exominaJournal:FORMAT,base,previous,createdAt:new Date().toISOString()})+'\n',tmp=path.join(dir,'state.'+randomUUID()+'.tmp');
  let handle;
  try{handle=await fs.open(tmp,'wx',0o600);await handle.writeFile(text,'utf8');await handle.sync();await handle.close();handle=null;await fs.rename(tmp,file);}
  finally{await handle?.close();await fs.rm(tmp,{force:true}).catch(()=>{});}
  return Buffer.byteLength(text);
}

/** Sets aside a journal that belongs to another snapshot. It is kept, not
 * applied; only the newest few are retained. */
export async function orphanJournal(dir){
  const name='state.journal.orphan-'+new Date().toISOString().replace(/[:.]/g,'-');
  await fs.rename(path.join(dir,JOURNAL),path.join(dir,name));
  const old=(await fs.readdir(dir)).filter(item=>ORPHAN.test(item)).sort().slice(0,-ORPHANS_KEPT);
  for(const item of old)await fs.rm(path.join(dir,item),{force:true}).catch(()=>{});
  return name;
}

/** Saves the digests of a snapshot beside it, so the next start does not have
 * to serialize the whole library again to learn them. They are only ever read
 * for the exact snapshot they were computed from. */
export async function writeDigests(dir, base, cache) {
  const file = path.join(dir, DIGESTS);
  if (cache.incomplete) {
    await fs.rm(file, {force: true});
    return;
  }

  // Keep the version-one arrays on disk, and bound each serialization pass
  // even when one conversation accounts for most of the library.
  const pause = pacer(), chunks = [], batchSize = 4096;
  let parts = [], size = 0;
  const push = text => {
    parts.push(text);
    size += text.length;
    if (size >= CHUNK_CHARS) {
      chunks.push(parts.join(''));
      parts = [];
      size = 0;
    }
  };
  const {top, order, conversations} = cache;
  const header = JSON.stringify({exominaDigests: FORMAT, base, top: [...top], order});
  push(header.slice(0, -1) + ',"conversations":[');
  for (const [index, id] of order.entries()) {
    const {meta, ids, messages} = conversations.get(id);
    push((index ? ',' : '') + JSON.stringify([id, meta]).slice(0, -1));
    for (const digests of [null, messages]) {
      push(',[');
      for (let start = 0; start < ids.length; start += batchSize) {
        const batch = ids.slice(start, start + batchSize);
        const json = JSON.stringify(digests ? batch.map(key => digests.get(key)) : batch);
        push((start ? ',' : '') + json.slice(1, -1));
        const pending = pause();
        if (pending) {
          await pending;
        }
      }
      push(']');
    }
    push(']');
    const pending = pause();
    if (pending) {
      await pending;
    }
  }
  push(']}');
  if (parts.length) {
    chunks.push(parts.join(''));
  }

  const tmp = path.join(dir, 'state.' + randomUUID() + '.tmp');
  try {
    await fs.writeFile(tmp, chunks, {mode: 0o600, flag: 'wx'});
    await fs.rename(tmp, file);
  } finally {
    await fs.rm(tmp, {force: true}).catch(() => {});
  }
}

/** The saved digests for this snapshot, or null when they are missing, belong
 * to another snapshot or do not line up with the library as loaded. */
export async function readDigests(dir,base,state){
  let value;
  try{value=JSON.parse(await fs.readFile(path.join(dir,DIGESTS),'utf8'));}catch{return null;}
  const text=item=>typeof item==='string';
  if(value?.exominaDigests!==FORMAT||value.base!==base||!Array.isArray(value.top)||!Array.isArray(value.order)||!Array.isArray(value.conversations))return null;
  const cache=emptyCache(),chats=Array.isArray(state?.conversations)?state.conversations:[];
  if(chats.length!==value.order.length||value.conversations.length!==value.order.length)return null;
  for(const pair of value.top){if(!Array.isArray(pair)||!text(pair[0])||!text(pair[1]))return null;cache.top.set(pair[0],pair[1]);}
  const keys=Object.keys(state).filter(key=>!(key==='conversations'&&Array.isArray(state.conversations))&&JSON.stringify(state[key])!==undefined);
  if(keys.length!==cache.top.size||keys.some(key=>!cache.top.has(key)))return null;
  for(let index=0;index<chats.length;index++){
    const chat=chats[index],row=value.conversations[index];
    if(!plain(chat)||!Array.isArray(row)||row[0]!==chat.id||value.order[index]!==chat.id||!text(row[1])||!Array.isArray(row[2])||!Array.isArray(row[3])||row[2].length!==chat.messages.length||row[3].length!==row[2].length||cache.conversations.has(chat.id))return null;
    const messages=new Map();
    for(let j=0;j<row[2].length;j++){if(chat.messages[j]?.id!==row[2][j]||!text(row[3][j])||messages.has(row[2][j]))return null;messages.set(row[2][j],row[3][j]);}
    cache.conversations.set(chat.id,{meta:row[1],ids:row[2],messages});cache.order.push(chat.id);
  }
  return cache;
}

/** The library as the app would open it: snapshot plus its own journal.
 * For tools and checks that read the files while no app is writing them. */
export async function readLibrary(dir){
  const text=await fs.readFile(path.join(dir,'state.json'),'utf8'),state=JSON.parse(text),journal=await readJournal(path.join(dir,JOURNAL));
  if(journal?.header?.base===createHash('sha256').update(text).digest('hex'))applyJournal(state,journal.batches);
  return state;
}
