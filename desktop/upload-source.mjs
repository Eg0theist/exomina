import {lstat,open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {createHash} from 'node:crypto';
import {assertUploadInput} from './upload-workspace.mjs';

const TEXT=/\.(?:txt|md|markdown|csv|tsv|json|jsonl|xml|html|css|js|jsx|ts|tsx|py|mjs|cjs|yaml|yml|toml|ini|log|sql|sh|ps1|svg)$/i;
const TEXT_BYTES=256*1024,CHUNK_BYTES=64*1024,MAX_BYTES=20*1024*1024;
const hash=/^[a-f0-9]{64}$/;
const changed=()=>Object.assign(Error('The attachment copy changed or cannot be verified. Attach the original file again before sending.'),{code:'ATTACHMENT_SOURCE_CHANGED'});
const sameFile=(a,b)=>a.isFile()&&b.isFile()&&!a.isSymbolicLink()&&!b.isSymbolicLink()&&['dev','ino','birthtimeNs','size','mtimeNs','ctimeNs','nlink'].every(key=>a[key]===b[key]);

/** Same cache policy for publication and verified input; no encoding guesses. */
export function uploadInlineText(bytes,name){
 if(!TEXT.test(name)||bytes.length>TEXT_BYTES)return null;
 try{const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);return text.includes('\0')?null:text;}catch{return null;}
}

/** Read-only, bounded content observation for one snapshotted upload. This does
 * not use deletion policy or require upload-time file timestamps/inode support.
 * Caller checks every source again after async asset reads. Mutable paths remain
 * mutable after return; neither pass establishes a simultaneous batch snapshot.
 */
export async function readUploadSource(record,placement,workspaceTools,{text=false}={}){
 const a=record.attachment;
 if(!Number.isSafeInteger(a.bytes)||a.bytes<0||a.bytes>MAX_BYTES||!hash.test(a.sha256)||a.kind==='image'&&a.id!==a.sha256)throw changed();
 let handle,failed=false;
 try{
  await assertUploadInput(placement,workspaceTools);
  const before=await lstat(placement.file,{bigint:true});
  if(!before.isFile()||before.isSymbolicLink()||before.size!==BigInt(a.bytes))throw changed();
  const nonblock=process.platform==='win32'?0:(constants.O_NONBLOCK||0);
  handle=await open(placement.file,constants.O_RDONLY|(constants.O_NOFOLLOW||0)|nonblock);
  if(!sameFile(before,await handle.stat({bigint:true})))throw changed();
  await assertUploadInput(placement,workspaceTools);
  const digest=createHash('sha256'),buffer=Buffer.alloc(CHUNK_BYTES),chunks=text&&TEXT.test(a.name)&&a.bytes<=TEXT_BYTES?[]:null;
  let offset=0;
  while(offset<a.bytes){
   const length=Math.min(buffer.length,a.bytes-offset),{bytesRead}=await handle.read(buffer,0,length,offset);
   if(!Number.isInteger(bytesRead)||bytesRead<=0||bytesRead>length)throw changed();
   const part=buffer.subarray(0,bytesRead);digest.update(part);chunks?.push(Buffer.from(part));offset+=bytesRead;
  }
  const tail=await handle.read(buffer,0,1,offset);
  if(tail.bytesRead!==0||digest.digest('hex')!==a.sha256||!sameFile(before,await handle.stat({bigint:true}))||!sameFile(before,await lstat(placement.file,{bigint:true})))throw changed();
  await assertUploadInput(placement,workspaceTools);
  return chunks?uploadInlineText(Buffer.concat(chunks,a.bytes),a.name):null;
 }catch(error){
  failed=true;
  if(error.code==='ATTACHMENT_SOURCE_CHANGED'||['ENOENT','ENOTDIR','ELOOP','EISDIR','EINVAL'].includes(error.code))throw changed();
  throw error;
 }finally{
  try{await handle?.close();}catch(error){if(!failed)throw error;}
 }
}
