// Removal for synthetic QA output folders under Workspace. Package checks create
// one per run; left behind they accumulate hundreds of megabytes each.
// The handoff check junctions straight into the package candidate, so links
// are detached first, without descending into them: removal never depends on
// how a recursive delete treats junctions.
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {lstat,readdir,rm,rmdir,unlink} from 'node:fs/promises';

export const qaWork=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../Workspace');

async function detachLinks(directory){
  for(const entry of await readdir(directory,{withFileTypes:true})){
    const item=path.join(directory,entry.name),stat=await lstat(item);
    if(stat.isSymbolicLink()){await unlink(item).catch(error=>{if(error.code==='EPERM'||error.code==='EISDIR')return rmdir(item);throw error;});}
    else if(stat.isDirectory())await detachLinks(item);
  }
}

function assertQaOutput(output,work){
  const resolved=path.resolve(output);
  if(path.dirname(resolved).toLowerCase()!==path.resolve(work).toLowerCase()||!/^qa-[a-z0-9-]+$/i.test(path.basename(resolved)))throw Error('Refusing to remove a folder that is not a QA output: '+resolved);
  return resolved;
}

/** Remove one QA output folder. Links inside are removed, never followed. */
export async function removeQaOutput(output,{work=qaWork}={}){
  const resolved=assertQaOutput(output,work);
  const stat=await lstat(resolved).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  if(!stat)return false;
  if(stat.isSymbolicLink())throw Error('Refusing to remove a linked QA output: '+resolved);
  await detachLinks(resolved);
  // A just-closed app can hold files for a moment.
  await rm(resolved,{recursive:true,force:true,maxRetries:8,retryDelay:250});
  return true;
}

/** Remove leftover outputs with the given prefixes older than maxAgeMs
 * (failed or interrupted runs). Recent failures stay for diagnosis. */
export async function pruneQaOutputs(prefixes,{work=qaWork,maxAgeMs=7*24*3600_000,now=Date.now()}={}){
  const removed=[];
  for(const entry of await readdir(work,{withFileTypes:true}).catch(()=>[])){
    if(!entry.isDirectory()||!prefixes.some(prefix=>entry.name.startsWith(prefix)))continue;
    const item=path.join(work,entry.name);
    if(now-(await lstat(item)).mtimeMs<maxAgeMs)continue;
    try{if(await removeQaOutput(item,{work}))removed.push(entry.name);}catch(error){console.warn('Could not remove old QA output '+item+': '+error.message);}
  }
  return removed;
}
