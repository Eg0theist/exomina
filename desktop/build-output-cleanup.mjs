// A local package stays in Source\release\win-unpacked until the next package
// replaces it. Once that exact build is installed, the folder is only a copy of
// the running program (about 2.5 GB). Remove it after a day without use, only
// while packaging is idle, and keep the receipts an update can still need.
// Electron's ordinary fs opens .asar archives as virtual directories and keeps
// their handles cached until exit; use original-fs without toggling noAsar.
import fs from 'node:fs/promises';
import {createRequire} from 'node:module';
const io=process.versions.electron?createRequire(import.meta.url)('original-fs').promises:fs;
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {lastActivity,measureEntry} from './disk-guard.mjs';
import {releaseIsNewer} from './public-updates.mjs';
import {plainPath} from './update-source.mjs';
import {readStamp} from './updates.mjs';

const DAY=86400000;
export const BUILD_IDLE_DAYS=1;
/** Qualification receipts kept by age, besides the installed and waiting builds'. */
export const RECENT_RECEIPTS=5;
const RECEIPT=/^qualified-([-\w]{8,64})\.json$/;
const RETIRED=/^retired-[a-f0-9]{32}$/;
const exists=async file=>{try{await io.lstat(file);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}};

// Every packaging step holds .staging.lock (scripts/stage-build.mjs), and an
// interrupted promotion leaves its journal or previous slot. Cleanup never takes
// the lock itself, so it can neither strand packaging nor be mistaken for an
// exited build whose candidate may be reclaimed. It only acts while all are absent.
async function packagingBusy(release,work){
 return await exists(path.join(release,'.staging.lock'))||await exists(path.join(work,'transaction.json'))||await exists(path.join(work,'previous'));
}

async function removeFolder(folder,result,knownBytes){
 let bytes=knownBytes;
 if(bytes===undefined){
  const measured=await measureEntry(folder).catch(()=>null);
  bytes=measured?.complete?measured.bytes:0;
 }
 // A retired build holds no links; any added later are removed as links.
 try{await io.rm(folder,{recursive:true,force:true,maxRetries:2,retryDelay:200});result.removed++;result.bytes+=bytes;}
 catch{result.complete=false;result.removalFailures=(result.removalFailures||0)+1;}
}

// Folders retired by an earlier pass that could not finish removing them.
async function removeRetired(work,result){
 const names=[];
 try{
  await plainPath(work);
  for await(const entry of await io.opendir(work))if(RETIRED.test(entry.name)&&entry.isDirectory()&&!entry.isSymbolicLink())names.push(entry.name);
 }catch(error){if(error.code!=='ENOENT')result.complete=false;return;}
 for(const name of names)await removeFolder(path.join(work,name),result);
}

async function pruneReceipts(release,keep,{keepRecent,activity,result}){
 const receipts=[];
 try{
  for await(const entry of await io.opendir(release)){
   const match=RECEIPT.exec(entry.name);
   if(!match||!entry.isFile())continue;
   const file=path.join(release,entry.name),info=await io.lstat(file);
   if(!info.isFile()||info.nlink!==1)continue;
   receipts.push({file,id:match[1],at:activity(info),size:info.size});
  }
 }catch{result.complete=false;return;}
 receipts.sort((a,b)=>b.at-a.at);
 for(const [index,receipt] of receipts.entries()){
  if(index<keepRecent||keep.has(receipt.id)){result.kept++;continue;}
  try{await io.unlink(receipt.file);result.removed++;result.bytes+=receipt.size;}
  catch(error){if(error.code!=='ENOENT')result.complete=false;}
 }
}

/** status is Updater.status(). Without a supported, idle updater and a known
 * installed build nothing here can be shown to be unneeded, so nothing changes. */
export async function pruneBuildOutput({release,status,now=Date.now(),idleDays=BUILD_IDLE_DAYS,keepRecent=RECENT_RECEIPTS,activity=lastActivity}={}){
 const result={removed:0,bytes:0,kept:0,complete:true};
 if(!release||!status?.supported||!status.installed?.id)return result;
 release=path.resolve(release);
 await plainPath(release);
 const info=await io.lstat(release).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
 if(!info)return result;
 if(!info.isDirectory())throw Error('The build output folder is not a plain folder.');
 if(status.inProgress){result.kept++;result.reason='update-running';return result;}
 const work=path.join(release,'.staging'),stage=path.join(release,'win-unpacked');
 // Work already done stays counted if a later step fails.
 try{
  if(await packagingBusy(release,work)){result.kept++;result.reason='build-running';return result;}
  await removeRetired(work,result);
  const local=await readStamp(stage);
  let stageKept=!!local;
  if(local){
   // Only the exact installed build is known to be unneeded. Another build may
   // be a waiting update or a repair source, whatever its version says.
   if(local.id!==status.installed.id){result.kept++;result.reason=releaseIsNewer(local,status.installed)?'waiting-update':'other-build';}
   else{
    const measured=await measureEntry(stage,{retainAtOrAfter:now-idleDays*DAY,activity});
    if(measured.retained){result.kept++;result.reason='recent';result.complete&&=!measured.incomplete;}
    else if(!measured.complete){result.kept++;result.complete=false;}
    // Packaging takes its lock seconds before any step that moves this folder;
    // this recheck and the rename below take milliseconds.
    else if(await packagingBusy(release,work)){result.kept++;result.reason='build-running';}
    else if((await readStamp(stage))?.id!==local.id){result.kept++;result.reason='changed';}
    else{
     await plainPath(work);await io.mkdir(work,{recursive:true});
     const retired=path.join(work,'retired-'+randomUUID().replaceAll('-',''));
     // One rename takes the build out of the updater's sight. Files still in
     // use make Windows refuse it, and then nothing has changed.
     let moved=false;
     try{await io.rename(stage,retired);moved=true;}catch{result.kept++;result.reason='in-use';}
     if(moved){stageKept=false;await removeFolder(retired,result,measured.bytes);}
    }
   }
  }
  // An interrupted promotion keeps its previous build's receipt for recovery.
  if(await packagingBusy(release,work))return result;
  const keep=new Set([status.installed.id,status.staged?.id,stageKept?local.id:null].filter(Boolean));
  await pruneReceipts(release,keep,{keepRecent,activity,result});
 }catch(error){result.complete=false;result.error=error.message;}
 return result;
}
