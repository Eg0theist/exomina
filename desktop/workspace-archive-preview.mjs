// Metadata-only review of the selected workspace. This never copies, moves,
// deletes, opens file contents or follows links. Size and age do not prove that
// a project is finished or safe to move.
// Electron's ordinary fs treats .asar archives as virtual directories and keeps
// their handles cached until exit; use original-fs without toggling noAsar.
import fs from 'node:fs/promises';
import {createRequire} from 'node:module';
const io=process.versions.electron?createRequire(import.meta.url)('original-fs').promises:fs;
import path from 'node:path';

export const ARCHIVE_PREVIEW_MIN_BYTES=256*1024**2;
const EXCLUDED=new Set(['accounts','private','app','source','node_modules']);
const hidden=name=>name.startsWith('.')||EXCLUDED.has(name.toLowerCase());
const within=(root,entry)=>{const relative=path.relative(root,entry);return relative!==''&&!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep);};

export async function workspaceArchivePreview(workspace,{protectedRoots=[],maxEntries=20000,maxMs=5000,minBytes=ARCHIVE_PREVIEW_MIN_BYTES,now=()=>Date.now()}={}){
 if(!workspace)throw Error('Choose a workspace before reviewing project sizes.');
 const root=path.resolve(workspace),rootInfo=await io.lstat(root);
 if(rootInfo.isSymbolicLink()||!rootInfo.isDirectory())throw Error('Choose a regular workspace folder, not a link.');
 const resolvedRoot=await io.realpath(root),protectedPaths=await Promise.all(protectedRoots.filter(Boolean).map(async folder=>path.resolve(await io.realpath(folder).catch(()=>folder))));
 // App/profile ancestors are never workspace archive candidates. A parent of
 // an account store is refused too, so traversal cannot inspect it indirectly.
 if(protectedPaths.some(folder=>folder===resolvedRoot||within(folder,resolvedRoot)||within(resolvedRoot,folder)))throw Error('App and account folders cannot be reviewed as project archives. Choose a project workspace.');
 const started=now(),rows=[];let visited=0,complete=true,linksSkipped=0,closeFailed=false;
 const expired=()=>now()-started>=maxMs;
 // visited counts every discovered name, including excluded entries. Metadata
 // work for admitted names may finish after reaching the entry cap, but always
 // checks the shared deadline. An in-flight filesystem call cannot be cancelled.
 async function discover(entry,{failOnError=false}={}){
  const names=[];let directory,listed=true;
  try{
   if(closeFailed||visited>=maxEntries||expired())return {names,complete:false};
   directory=await io.opendir(entry,{bufferSize:32});
   while(true){
    if(visited>=maxEntries||expired()){listed=false;break;}
    const child=await directory.read();
    if(child){visited++;names.push(child.name);}
    if(expired()){listed=false;break;}
    if(!child)break;
   }
  }catch(error){if(failOnError)throw error;listed=false;}
  finally{
   if(directory)try{await directory.close();}catch{listed=false;closeFailed=true;}
  }
  if(expired())listed=false;
  // At the exact cap no extra read is made to prove EOF. Treat it as incomplete.
  // Close before recursion so deep trees never accumulate directory handles.
  // If closing fails, do not open any more directories in this preview.
  return {names,complete:listed};
 }
 async function measure(entry,info){
  if(info.isSymbolicLink()){linksSkipped++;return {bytes:0,newest:null,complete:false};}
  if(info.isFile())return {bytes:info.size,newest:info.mtimeMs,complete:true};
  if(!info.isDirectory())return {bytes:0,newest:null,complete:false};
  let bytes=0,newest=info.mtimeMs;
  const listing=await discover(entry);let measured=listing.complete;
  for(const name of listing.names){
   if(expired()){measured=false;break;}
   // Include dependency sizes inside project folders, but never inspect hidden
   // metadata or account/private directories.
   if(name.startsWith('.')||['accounts','private'].includes(name.toLowerCase())){measured=false;continue;}
   const child=path.join(entry,name);let childInfo;
   try{childInfo=await io.lstat(child);}catch{measured=false;continue;}
   const part=await measure(child,childInfo);bytes+=part.bytes;newest=Math.max(newest,part.newest||0);measured&&=part.complete;
   if(expired()){measured=false;break;}
  }
  return {bytes,newest,complete:measured};
 }
 const listing=await discover(root,{failOnError:true});complete=listing.complete;
 for(const name of listing.names){
  if(expired()){complete=false;break;}
  if(hidden(name))continue;
  const entry=path.join(root,name);let info;
  try{info=await io.lstat(entry);}catch{complete=false;continue;}
  if(info.isSymbolicLink()){linksSkipped++;continue;}
  const measured=await measure(entry,info);complete&&=measured.complete;
  if(measured.bytes>=minBytes)rows.push({name,kind:info.isDirectory()?'folder':'file',bytes:measured.bytes,complete:measured.complete,modifiedAt:new Date(measured.newest||info.mtimeMs).toISOString()});
  if(expired()){complete=false;break;}
 }
 if(expired())complete=false;
 rows.sort((a,b)=>b.bytes-a.bytes||a.name.localeCompare(b.name));
 return {workspace:root,entries:rows.slice(0,12),complete,visited,linksSkipped,minBytes,readOnly:true,automaticMoves:false};
}
