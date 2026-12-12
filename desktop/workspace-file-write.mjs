import {open,stat,mkdir,rename,rm} from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {normalizedPath} from './path-policy.mjs';
import {writeFileBytes} from './file-write.mjs';

const MAX_BACKUP_BYTES=32*1024*1024,CHUNK_BYTES=256*1024;
const changed=()=>new Error('The workspace file changed before writing. Review it and try again.');
const sameFile=(a,b)=>a.isFile()&&b.isFile()&&a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
const writes=new Map();

/** Serialize this process's writes to one canonical name, including aliases.
 * External writers and different hard-link names remain outside this queue. */
export async function withWorkspaceWrite(file,operation){
  const key=normalizedPath(file),previous=writes.get(key)||Promise.resolve();
  let release;const turn=new Promise(resolve=>{release=resolve;});
  writes.set(key,turn);
  await previous;
  try{return await operation();}
  finally{release();if(writes.get(key)===turn)writes.delete(key);}
}

/** Capture an ordinary stable original without unbounded copying. A published
 * .bak has completed its bounded read, write, flush and close. This is not an
 * atomic snapshot or a power-loss guarantee. Keep commit in place so hard links
 * and file metadata retain their existing semantics. */
export async function prepareWorkspaceWrite(file, {
  backupDirectory, checkTarget, expectedOriginal,
}) {
  let before;
  try{before=await stat(file,{bigint:true});}catch(error){if(error.code!=='ENOENT')throw error;}
  await checkTarget();
  if (expectedOriginal && before?.size !== BigInt(expectedOriginal.size)) {
    throw changed();
  }
  const check=async()=>{
    await checkTarget();
    let now;try{now=await stat(file,{bigint:true});}catch(error){if(error.code!=='ENOENT')throw error;}
    if(before?!now||!sameFile(before,now):!!now)throw changed();
    await checkTarget();
  };
  if(!before)return {backup:null,check};
  if(!before.isFile())throw Error('The destination is not a regular file.');
  if(before.size>BigInt(MAX_BACKUP_BYTES))throw Error('The existing file is too large to back up automatically.');
  await mkdir(backupDirectory,{recursive:true});await check();
  const backup=path.join(backupDirectory,randomUUID()+'.bak'),temporary=backup+'.partial';
  let source,destination,ownsTemporary=false,failure;
  try{
    const nonblock=process.platform==='win32'?0:(constants.O_NONBLOCK||0);
    source=await open(file,constants.O_RDONLY|(constants.O_NOFOLLOW||0)|nonblock);
    if(!sameFile(before,await source.stat({bigint:true})))throw changed();
    await check();
    destination=await open(temporary,'wx',0o600);ownsTemporary=true;
    const buffer=Buffer.alloc(Math.min(CHUNK_BYTES,Math.max(1,Number(before.size))));
    const hash = expectedOriginal ? createHash('sha256') : null;
    let offset=0;
    while(offset<Number(before.size)){
      const length=Math.min(buffer.length,Number(before.size)-offset);
      const {bytesRead}=await source.read(buffer,0,length,offset);
      if(!Number.isInteger(bytesRead)||bytesRead<=0||bytesRead>length)throw changed();
      const chunk = buffer.subarray(0, bytesRead);
      hash?.update(chunk);
      await writeFileBytes(destination, chunk);
      offset += bytesRead;
    }
    // A bounded EOF probe also catches growth before the final metadata check.
    const {bytesRead}=await source.read(buffer,0,1,offset);
    if(bytesRead!==0||!sameFile(before,await source.stat({bigint:true})))throw changed();
    // Exact edits must still match the bytes used to plan the replacement.
    if (hash && hash.digest('hex') !== expectedOriginal.sha256) {
      throw changed();
    }
    await check();
    await destination.sync();const output=destination;destination=null;await output.close();
    const input=source;source=null;await input.close();
    await check();
    await rename(temporary,backup);ownsTemporary=false;
    await check();
    return {backup,check};
  }catch(error){failure=error;throw error;}
  finally{
    let closeError;
    for(const handle of [source,destination])try{await handle?.close();}catch(error){closeError??=error;}
    if(ownsTemporary)try{await rm(temporary);}catch(error){
      const report=failure||closeError||error;
      report.incompleteBackup=temporary;
      report.message+=` An incomplete backup could not be removed at: ${temporary}. Do not use it for recovery.`;
      closeError??=report;
    }
    if(!failure&&closeError)throw closeError;
  }
}

/** Preserve the native error/code and make recovery discoverable to tool clients.
 * Never restore automatically: the target may already contain a later edit. */
export function workspaceWriteFailure(error,{backup,file}){
  const failure=error instanceof Error?error:new Error(String(error));
  failure.workspaceWritePhase='write';failure.backup=backup;
  failure.message+=backup?` The destination may be partially written. Original contents were backed up at: ${backup}`:` The new file may be partially written at: ${file}. No original file existed to back up.`;
  return failure;
}
