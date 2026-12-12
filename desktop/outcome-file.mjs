import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat,open} from 'node:fs/promises';
import path from 'node:path';
import {pathsEqual,pathWithin} from './path-policy.mjs';

const BUFFER_BYTES=256*1024;
const changed=()=>Object.assign(Error('The workspace or file changed during verification. Review the file and request a new check.'),{code:'OUTCOME_FILE_CHANGED'});
const absent=error=>error.code==='ENOENT'||error.code==='ENOTDIR';
const identity=info=>typeof info.dev==='bigint'&&info.dev>=0n&&typeof info.ino==='bigint'&&info.ino>0n;
const sameIdentity=(a,b)=>identity(a)&&identity(b)&&a.dev===b.dev&&a.ino===b.ino;
const sameEntry=(a,b)=>sameIdentity(a,b)&&a.mode===b.mode&&a.size===b.size&&a.nlink===b.nlink&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
const sameTarget=(a,b)=>pathsEqual(a.root,b.root)&&pathsEqual(a.file,b.file)&&pathsEqual(a.actual,b.actual);

function captureTarget(value){
 const target={root:value?.root,file:value?.file,actual:value?.actual};
 if(!Object.values(target).every(value=>typeof value==='string'&&path.isAbsolute(value))||!pathWithin(target.root,target.file)||!pathWithin(target.root,target.actual))throw Error('File verification requires a validated workspace target.');
 return Object.freeze(target);
}

/** Windows does not expose these POSIX flags. There we check the canonical
 * final entry and opened handle instead. Neither route pins ancestor traversal. */
export function outcomeFileOpenFlags({platform=process.platform,flags=constants}={}){
 if(!Number.isInteger(flags.O_RDONLY))throw Error('Safe file verification flags are unavailable on this platform.');
 if(platform==='win32')return flags.O_RDONLY;
 if(!Number.isInteger(flags.O_NOFOLLOW)||flags.O_NOFOLLOW<=0||!Number.isInteger(flags.O_NONBLOCK)||flags.O_NONBLOCK<=0)throw Error('Safe file verification flags are unavailable on this platform.');
 return flags.O_RDONLY|flags.O_NOFOLLOW|flags.O_NONBLOCK;
}

/** Observe one regular file through one handle, with bounded hashing and no
 * partial observations on detected change. resolveTarget must repeat workspace
 * and private-path authorization in the initiating chat's captured scope.
 * These comparisons detect changes; they are not an atomic filesystem snapshot.
 * Ancestor swaps, ABA and same-inode edits between observations remain possible. */
export async function checkOutcomeFile({path:value,sha256,minBytes},{resolveTarget,check=()=>{}}){
 check();let target;
 try{target=captureTarget(await resolveTarget(value));}
 catch(error){
  check();
  if(absent(error))return {status:'contradicted',observed:{exists:false},reason:'The file does not exist.'};
  // A missing trusted resolver/record is a wiring error, not a permission decision.
  if(typeof resolveTarget==='function'&&error.message!=='File verification requires a validated workspace target.')error.refused=true;
  throw error;
 }
 const root=await lstat(target.root,{bigint:true});
 if(!root.isDirectory()||root.isSymbolicLink()||!identity(root))throw changed();
 const current=async()=>{
  check();
  if(!sameTarget(target,captureTarget(await resolveTarget(value))))throw changed();
  const now=await lstat(target.root,{bigint:true});
  if(!now.isDirectory()||now.isSymbolicLink()||!sameIdentity(root,now))throw changed();
  check();
 };
 const before=await lstat(target.actual,{bigint:true});
 if(before.isSymbolicLink()||!identity(before))throw changed();
 await current();
 if(!before.isFile()){
  await current();
  if(!sameEntry(before,await lstat(target.actual,{bigint:true})))throw changed();
  check();
  return {status:'contradicted',observed:{exists:true,file:false},reason:'This path is not a file.'};
 }
 if(before.size<0n||before.size>BigInt(Number.MAX_SAFE_INTEGER))throw Error('The file size exceeds the supported verification range.');
 let handle;
 try{
  handle=await open(target.actual,outcomeFileOpenFlags());
  const opened=await handle.stat({bigint:true});
  if(!opened.isFile()||!sameEntry(before,opened))throw changed();
  await current();
  const observed={exists:true,bytes:Number(before.size),modifiedAt:before.mtime.toISOString()};
  const tooSmall=minBytes!==undefined&&before.size<BigInt(minBytes);
  if(sha256&&!tooSmall){
   const hash=createHash('sha256'),size=Number(before.size),buffer=Buffer.allocUnsafe(Math.min(size,BUFFER_BYTES));
   for(let position=0;position<size;){
    check();const length=Math.min(buffer.length,size-position);
    const {bytesRead}=await handle.read(buffer,0,length,position);
    if(!Number.isInteger(bytesRead)||bytesRead<=0||bytesRead>length)throw changed();
    check();hash.update(buffer.subarray(0,bytesRead));position+=bytesRead;
   }
   observed.sha256=hash.digest('hex');
  }
  await current();
  if(!sameEntry(before,await handle.stat({bigint:true}))||!sameEntry(before,await lstat(target.actual,{bigint:true})))throw changed();
  check();
  // Finalize contradictions only after the same checks as successful observations.
  if(tooSmall)return {status:'contradicted',observed,reason:`The file has ${before.size} bytes, fewer than ${minBytes}.`};
  if(sha256&&observed.sha256!==sha256.toLowerCase())return {status:'contradicted',observed,reason:'The SHA-256 hash differs.'};
  return {status:'verified',observed};
 }finally{await handle?.close();}
}
