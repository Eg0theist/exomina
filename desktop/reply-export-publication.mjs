import {open,link,rename,unlink} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

const operations={open,link,rename,unlink};
const cleanupWarning='The reply was saved, but a temporary copy could not be removed.';

/** Publish only an already validated native Save reply destination.
 * A new name must still be absent when the complete staged file is linked.
 * Unsupported hard links fail explicitly; replacement is never a fallback.
 * This is complete-file publication, not a power-loss durability guarantee.
 */
export async function publishReplyExport({target,bytes,replace=false},{operations:io=operations}={}){
  const temporary=path.join(path.dirname(target),'.exomina-export-'+randomUUID()+'.tmp');
  let owned=false,published=false,failure,cleanupFailure,phase='staging';
  try {
    // Ownership is known before writing, including partial-write failures. A
    // failed exclusive open must never remove somebody else's temporary file.
    const handle=await io.open(temporary,'wx',0o600);owned=true;
    try {await handle.writeFile(bytes);} catch(error){failure=error;}
    try {await handle.close();} catch(error){failure ||= error;}
    if(failure)throw failure;
    phase='publication';
    if(replace){
      // Preserve the existing confirmed-replacement behavior for busy Windows
      // destinations. This retry is not used when publishing a new name.
      try {await io.rename(temporary,target);} catch(error){
        if(!['EPERM','EBUSY'].includes(error.code))throw error;
        await new Promise(resolve=>setTimeout(resolve,80));
        await io.rename(temporary,target);
      }
    } else await io.link(temporary,target);
    published=true;
  } catch(error){failure ||= error;}
  finally {
    if(owned)try {await io.unlink(temporary);} catch(error){if(error.code!=='ENOENT')cleanupFailure=error;}
  }
  if(published){
    // A completed save must not become a normal save failure merely because
    // removal of its second name failed. The existing caller can use path;
    // warning metadata and a content-free diagnostic preserve the distinction.
    if(cleanupFailure){
      const code=typeof cleanupFailure.code==='string'&&/^[A-Z0-9_]{1,30}$/.test(cleanupFailure.code)?cleanupFailure.code:'unknown';
      console.warn('Exomina saved a reply export but temporary-file cleanup failed ('+code+').');
      return {path:target,cleanupWarning};
    }
    return {path:target};
  }
  let message=failure?.message||'Could not save the reply.';
  if(phase==='publication'&&!replace){
    if(failure?.code==='EEXIST')message='The destination now exists. It was kept; choose another filename.';
    else if(['ENOTSUP','EOPNOTSUPP','ENOSYS'].includes(failure?.code))message='This location does not support publishing a new export without replacement. Choose a different folder.';
    else message='Could not create the new export at this location without replacement. Choose another writable destination.';
  } else if(['EPERM','EBUSY','EACCES'].includes(failure?.code))message='Could not save the file. Close it in the app using it, or choose another writable location.';
  const error=new Error(message,{cause:failure});
  if(typeof failure?.code==='string')error.code=failure.code;
  if(cleanupFailure)error.cleanupFailed=true;
  throw error;
}
