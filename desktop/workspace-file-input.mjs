import {open,stat} from 'node:fs/promises';
import {constants} from 'node:fs';
import {pathsEqual} from './path-policy.mjs';

const changed=()=>new Error('The workspace or shared file changed while preparing input. Try again after reviewing the file.');
const sameTarget=(a,b)=>pathsEqual(a.root,b.root)&&pathsEqual(a.actual,b.actual);
const sameFile=(a,b)=>a.isFile()&&b.isFile()&&a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
const READ_CHUNK_BYTES=256*1024;

/** Keep one chat's configured workspace across awaits, independently of UI focus. */
export function createWorkspaceInputTarget({workspaceTools,workspace,getWorkspace=()=>workspace,run=operation=>operation()}) {
  return async value=>{
    if(!pathsEqual(workspace,getWorkspace()))throw changed();
    const target=await run(()=>workspaceTools.fileTarget(value));
    if(!pathsEqual(workspace,getWorkspace()))throw changed();
    return target;
  };
}

/** Capture a validated destination and return bytes only after verification.
 * resolveTarget must retain the initiating workspace scope and private exclusions.
 * This detects ordinary replacement/redirection; pathname checks are not atomic
 * against hostile ancestor swaps or same-inode changes between observations.
 * Nonblocking POSIX open avoids waiting for a substituted FIFO; it is not a
 * deadline for regular-file or network filesystem IO. */
export async function readWorkspaceInput(value,{resolveTarget,maxBytes,include=()=>true,referenceWhenOversize=false,limitMessage='The shared file exceeds the input byte limit.'}) {
  if(!Number.isSafeInteger(maxBytes)||maxBytes<0)throw Error('Provide a bounded workspace input size.');
  const target=await resolveTarget(value);
  const current=async()=>{if(!sameTarget(target,await resolveTarget(value)))throw changed();};
  const before=await stat(target.actual,{bigint:true});
  if(!before.isFile())throw Error('Shared input must be a regular workspace file.');
  await current();
  if(!include(value)||referenceWhenOversize&&before.size>BigInt(maxBytes)) {
    if(!sameFile(before,await stat(target.actual,{bigint:true})))throw changed();
    await current();
    return {path:target.file,bytes:null};
  }
  if(before.size>BigInt(maxBytes))throw Error(limitMessage);
  let handle,failed=false;
  try {
    const nonblock=process.platform==='win32'?0:(constants.O_NONBLOCK||0);
    handle=await open(target.actual,constants.O_RDONLY|(constants.O_NOFOLLOW||0)|nonblock);
    if(!sameFile(before,await handle.stat({bigint:true})))throw changed();
    await current();
    const buffer=Buffer.alloc(Number(before.size));let offset=0;
    while(offset<buffer.length) {
      const length=Math.min(READ_CHUNK_BYTES,buffer.length-offset);
      const {bytesRead}=await handle.read(buffer,offset,length,offset);
      if(!Number.isInteger(bytesRead)||bytesRead<=0||bytesRead>length)throw changed();
      offset+=bytesRead;
    }
    if(!sameFile(before,await handle.stat({bigint:true}))||!sameFile(before,await stat(target.actual,{bigint:true})))throw changed();
    await current();
    return {path:target.file,bytes:buffer};
  } catch(error) {
    failed=true;throw error;
  } finally {
    try{await handle?.close();}catch(error){if(!failed)throw error;}
  }
}
