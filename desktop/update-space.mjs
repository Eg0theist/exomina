// Installation needs physical bytes, including app.asar itself. Electron's
// ordinary fs can expose archives as virtual directories; never toggle noAsar.
import fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
const io=process.versions.electron?createRequire(import.meta.url)('original-fs').promises:fs;
const ENTRY_LIMIT=200000;

/** Read-only package estimate. Unknown/partial totals cannot admit a restart.
 * One directory handle at a time; the entry ceiling bounds subsequent work,
 * not the latency of an individual filesystem call. No atomic snapshot claim. */
export async function measureUpdatePackage(location,{maxEntries=ENTRY_LIMIT}={}){
 let bytes=0,seen=0;
 const partial=()=>({bytes,complete:false});
 if(!Number.isSafeInteger(maxEntries)||maxEntries<0||maxEntries>ENTRY_LIMIT)return partial();
 try{
  const root=await io.lstat(location,{bigint:true});
  if(!root.isDirectory()||root.isSymbolicLink())return partial();
  const pending=[{folder:location,info:root}];
  while(pending.length){
   const {folder,info}=pending.pop(),current=await io.lstat(folder,{bigint:true});
   if(!current.isDirectory()||current.isSymbolicLink()||current.dev!==info.dev||current.ino!==info.ino)return partial();
   const directory=await io.opendir(folder);
   try{
    for(;;){
     const entry=await directory.read();if(!entry)break;
     if(++seen>maxEntries)throw Error('Update measurement entry limit reached.');
     const file=path.join(folder,entry.name),child=await io.lstat(file,{bigint:true});
     // The installer already refuses links; do not follow or count them as empty.
     if(child.isSymbolicLink())throw Error('Linked update entry.');
     if(child.isDirectory())pending.push({folder:file,info:child});
     else if(child.isFile()){
      const size=Number(child.size);if(!Number.isSafeInteger(size)||size<0||!Number.isSafeInteger(bytes+size))throw Error('Invalid update size.');
      bytes+=size;
     }else throw Error('Unsupported update entry.');
    }
   }finally{await directory.close();}
  }
  const final=await io.lstat(location,{bigint:true});
  if(!final.isDirectory()||final.isSymbolicLink()||final.dev!==root.dev||final.ino!==root.ino)return partial();
  return {bytes,complete:true};
 }catch{return partial();}
}
