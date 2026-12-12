import path from 'node:path';
import {validateLiveTheme,validateThemePackageSizes} from './live-themes.mjs';
import {lstat,realpath,opendir,open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {createHash} from 'node:crypto';
import {pathsEqual,pathWithin} from './path-policy.mjs';

const changed=()=>Error('The feature source changed or cannot be verified. Preview the selected folder again.');
const identity=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.birthtimeNs===b.birthtimeNs;
const metadata=(a,b)=>identity(a,b)&&a.mode===b.mode&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
const identifiable=info=>info.dev>=0n&&info.ino>0n&&info.birthtimeNs>0n;
async function directoryInfo(file){
 const info=await lstat(file,{bigint:true});
 if(!info.isDirectory()||info.isSymbolicLink()||!identifiable(info)||!pathsEqual(await realpath(file),file))throw changed();
 return info;
}

/** Admission retains a directory, not its preapproval contents. The resolver
 * belongs to the initiating chat and rechecks the original lexical selection. */
export async function captureFeatureDirectory(value,{resolveTarget}={}){
 const target=resolveTarget?await resolveTarget(value):null;
 const lexical=target?.file||path.resolve(value),root=target?.actual||await realpath(lexical);
 const before=await directoryInfo(root),workspace=target?await directoryInfo(target.root):null;
 const assertCurrent=async()=>{
  if(!pathsEqual(await realpath(lexical),root)||!identity(before,await directoryInfo(root)))throw changed();
  if(resolveTarget){
   const current=await resolveTarget(value);
   if(!pathsEqual(current.root,target.root)||!pathsEqual(current.actual,root)||!identity(workspace,await directoryInfo(target.root)))throw changed();
  }
  if(!pathsEqual(await realpath(lexical),root)||!identity(before,await directoryInfo(root)))throw changed();
 };
 await assertCurrent();
 return {root,assertCurrent};
}

/** Bounded observations, not an atomic snapshot. Later ancestor swaps, ABA and
 * metadata-indistinguishable same-inode writes remain filesystem limits. */
export async function readFeatureDirectory(directory,{source,exclude=async()=>{},managedRoot}={}){
 source??=await captureFeatureDirectory(directory);
 const root=source.root;
 if(!pathsEqual(await realpath(directory),root))throw changed();
 const managed=managedRoot===undefined?null:await realpath(managedRoot);
 if(managed&&(!pathWithin(managed,root)||pathsEqual(managed,root)))throw Error('Invalid installed feature path.');
 const current=async()=>{
  await source.assertCurrent();
  if(managed){if(!pathsEqual(await realpath(managedRoot),managed)||!pathWithin(managed,root))throw changed();}
 };
 const inspect=async file=>{
  if(!pathWithin(root,file)||!pathsEqual(await realpath(file),file))throw Error('Feature packages cannot contain links or paths outside their directory.');
  if(!managed)await exclude(file);
  await current();
 };
 await current();if(!managed)await exclude(root);await current();
 const files=[],observedFiles=[],directories=[];let bytes=0,entries=0;
 const inventory=async folder=>{
  const names=[];
  // Streaming enumeration bounds even malformed directories with many entries.
  const stream=await opendir(folder);
  for await(const entry of stream){
   if(names.length>=199)throw Error('Feature directory entry count exceeds its limit.');
   names.push(entry.name);
  }
  return names.sort();
 };
 const stableFile=async(file,before)=>{
  await inspect(file);
  const info=await lstat(file,{bigint:true});
  if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1n||!identifiable(info)||!metadata(before,info))throw changed();
 };
 const walk=async(folder,depth=0)=>{
  if(directories.length>=100||depth>12)throw Error('Feature directory nesting exceeds its limit.');
  const before=await directoryInfo(folder);await inspect(folder);
  const names=await inventory(folder);directories.push({folder,before,names});
  for(const name of names){
   if(++entries>199)throw Error('Feature directory entry count exceeds its limit.');
   if(/[\p{Cc}\p{Cf}]/u.test(name))throw Error('Package file names cannot contain control characters.');
   const file=path.join(folder,name),info=await lstat(file,{bigint:true});
   if(info.isSymbolicLink())throw Error('Feature packages cannot contain links or paths outside their directory.');
   await inspect(file);
   if(info.isDirectory()){
    if(name==='node_modules'||name.startsWith('.'))throw Error('Use a self-contained package without dependency or hidden directories.');
    await walk(file,depth+1);
   }else if(info.isFile()){
    if(!identifiable(info)||info.nlink!==1n)throw Error('Feature packages need verifiable regular files without hard links.');
    const fileLimit=/\.(?:mp4|webm)$/.test(name)?96n*1024n*1024n:8n*1024n*1024n;
    if(files.length>=100||info.size>fileLimit||(bytes+=Number(info.size))>112*1024*1024)throw Error('Feature packages allow 100 files and 112 MiB maximum total, 8 MiB per file (declared theme video: up to 96 MiB).');
    await stableFile(file,info);
    let handle;
    try{
     handle=await open(file,constants.O_RDONLY|(constants.O_NOFOLLOW||0)|(constants.O_NONBLOCK||0));
     if(!metadata(info,await handle.stat({bigint:true})))throw changed();
     await stableFile(file,info);
     const data=Buffer.alloc(Number(info.size));let offset=0;
     while(offset<data.length){
      const count=Math.min(256*1024,data.length-offset);
      const {bytesRead}=await handle.read(data,offset,count,offset);
      if(!bytesRead)throw changed();offset+=bytesRead;
     }
     if(!metadata(info,await handle.stat({bigint:true})))throw changed();
     await stableFile(file,info);
     files.push({name:path.relative(root,file).split(path.sep).join('/'),data,sha256:createHash('sha256').update(data).digest('hex')});
     observedFiles.push({file,info});
    }finally{await handle?.close();}
   }else throw Error('Only regular files are allowed.');
  }
  if(!metadata(before,await directoryInfo(folder)))throw changed();
 };
 await walk(root);
 const manifestFile=files.find(f=>f.name==='exomina-feature.json');
 let theme;
 if(manifestFile&&manifestFile.data.length<=32000){const manifest=JSON.parse(manifestFile.data.toString('utf8'));if(manifest.theme!==undefined)theme=validateLiveTheme(manifest.theme);}
 validateThemePackageSizes(files,theme?.video);
 for(const {file,info}of observedFiles)await stableFile(file,info);
 for(const {folder,before,names}of directories){
  await inspect(folder);
  const after=await inventory(folder);
  if(!metadata(before,await directoryInfo(folder))||names.length!==after.length||names.some((name,i)=>name!==after[i]))throw changed();
 }
 await current();return {root,files};
}
