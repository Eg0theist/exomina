// Keeps Exomina's own disposable files bounded and refuses large work that would
// fill the drive. Chats, notes, sign-ins and project files are never removed here,
// and saving a chat is never refused: losing a reply is worse than a full disk.
// Electron's ordinary fs treats .asar archives as virtual directories and keeps
// their handles cached until exit; use original-fs without toggling noAsar.
import fs from 'node:fs/promises';
import {createRequire} from 'node:module';
const io=process.versions.electron?createRequire(import.meta.url)('original-fs').promises:fs;
const nativeStatfs=(...args)=>io.statfs(...args);
import {performance} from 'node:perf_hooks';
import path from 'node:path';
import {workspaceArchivePreview} from './workspace-archive-preview.mjs';

const GIB=1024**3,MIB=1024**2,DAY=24*60*60*1000;
export const DISK_LOW_BYTES=5*GIB;
export const DISK_CRITICAL_BYTES=GIB;
/** Free space to leave behind after a download or install. */
export const DOWNLOAD_RESERVE_BYTES=2*GIB;
/** A small write only needs enough room not to truncate the file it replaces. */
export const WRITE_RESERVE_BYTES=128*MIB;
export const TEMP_MAX_AGE_DAYS=7;
/** Leftover build and test work folders go after one untouched day. */
export const SCRATCH_MAX_AGE_DAYS=1;
export const BACKUP_MAX_AGE_DAYS=90;
export const BACKUP_MIN_AGE_DAYS=7;
export const BACKUP_MAX_BYTES=GIB;
const WALK_LIMIT=200000;
const TEMP_SCAN_MS=15000;
const exhausted=budget=>budget.left<0||Date.now()>budget.deadline;
// Live diagnostics written into the temp folder; rewritten in place, never stale work.
const TEMP_KEEP=new Set(['startup-timing.json','chat-scroll-incidents.json']);
// Test runs, QA scripts and adoption work name their temporary folders exomina-*.
// Exomina itself keeps only these names alive for as long as a terminal or its
// execution host runs, so they are never treated as leftovers.
const SCRATCH_NAME=/^exomina-[a-z0-9]/i;
const RUNTIME_TEMP_NAME=/^exomina-(?:pty-history|execution)-/i;
/** A plain exomina-* work folder. Links and files never qualify. */
export const isScratchFolder=(name,entry)=>entry.isDirectory()&&!entry.isSymbolicLink()&&SCRATCH_NAME.test(name)&&!RUNTIME_TEMP_NAME.test(name);
const anyEntry=()=>true;
const BACKUP_NAME=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.bak$/i;

export function formatBytes(bytes){
 if(!Number.isFinite(bytes))return 'unknown';
 if(bytes>=GIB)return (bytes/GIB).toFixed(1)+' GB';
 if(bytes>=MIB)return Math.round(bytes/MIB)+' MB';
 return Math.max(1,Math.round(bytes/1024))+' KB';
}

// Totals can round to the same number on either side of a refusal. Give an
// actionable additional amount, rounded up so the advice never understates it.
// Keep the existing binary-unit convention; this changes no admission decision.
function spaceRecovery(shortfall){
 if(!Number.isFinite(shortfall)||shortfall<=0)return 'Free up some space and try again.';
 let amount;
 if(shortfall<1024){const bytes=Math.ceil(shortfall);amount=bytes+(bytes===1?' byte':' bytes');}
 else{
  const [unit,name]=shortfall>=GIB?[GIB,'GB']:shortfall>=MIB?[MIB,'MB']:[1024,'KB'];
  amount=(Math.ceil(shortfall/unit*100)/100)+' '+name;
 }
 return `Free up at least ${amount} more and try again.`;
}

/** Free space for the volume holding a path; null when the system cannot say. */
export async function freeSpace(location,{statfs=nativeStatfs}={}){
 try{
  // A destination may not exist yet; its nearest existing parent has the answer.
  let info,current=path.resolve(location);
  for(;;){
   try{info=await statfs(current);break;}
   catch(error){const parent=path.dirname(current);if(error?.code!=='ENOENT'||parent===current)throw error;current=parent;}
  }
  const freeBytes=Number(info.bavail)*Number(info.bsize),totalBytes=Number(info.blocks)*Number(info.bsize);
  return Number.isFinite(freeBytes)&&freeBytes>=0?{freeBytes,totalBytes}:null;
 }catch{return null;}
}

export function diskLevel(freeBytes){
 if(!Number.isFinite(freeBytes))return 'unknown';
 return freeBytes<DISK_CRITICAL_BYTES?'critical':freeBytes<DISK_LOW_BYTES?'low':'ok';
}

/** Refuse before starting. An unreadable volume must not block the app, so it passes. */
export async function assertDiskSpace(location,bytesNeeded,{label='This action',reserve=DOWNLOAD_RESERVE_BYTES,statfs=nativeStatfs}={}){
 const space=await freeSpace(location,{statfs});
 if(!space)return null;
 const required=Math.max(0,Number(bytesNeeded)||0)+reserve;
 if(space.freeBytes<required)throw Object.assign(Error(`${label} needs about ${formatBytes(required)} of free disk space, but only ${formatBytes(space.freeBytes)} is available. ${spaceRecovery(required-space.freeBytes)} Nothing was changed.`),{code:'DISK_SPACE'});
 return space;
}

// Windows copies keep the source's modified date, so a file made today can look
// years old. Whichever of created or modified is later is when it last mattered.
export const lastActivity=info=>Math.max(info.mtimeMs,info.birthtimeMs||0);

async function measure(entry,info,budget,activity=lastActivity,descendants,retainAtOrAfter){
 // Links are measured and removed as links, never followed out of the folder.
 let bytes=info.isFile()?info.size:0,newest=activity(info),complete=true;
 // Age-based cleanup needs only one recent witness to keep the whole entry.
 // Return no totals for that decision. Usage measurement supplies no cutoff.
 if(retainAtOrAfter!==undefined&&newest>=retainAtOrAfter)return {retained:true,incomplete:false};
 if(!info.isDirectory()||info.isSymbolicLink())return {bytes,newest,complete};
 try{
  for await(const entryInfo of await io.opendir(entry)){
   --budget.left;if(exhausted(budget))return {bytes,newest,complete:false};
   const child=path.join(entry,entryInfo.name);let childInfo;
   try{
    if(descendants)descendants.push({entry:child,state:await cleanupEntry(child)});
    childInfo=await io.lstat(child);
   }catch{complete=false;continue;}
   const inner=await measure(child,childInfo,budget,activity,descendants,retainAtOrAfter);
   if(inner.retained)return {retained:true,incomplete:!complete||inner.incomplete};
   bytes+=inner.bytes;newest=Math.max(newest,inner.newest);complete&&=inner.complete;
   if(exhausted(budget))return {bytes,newest,complete:false};
  }
 }catch{complete=false;}
 return {bytes,newest,complete};
}

/** One entry's size and newest activity. With retainAtOrAfter, the walk stops at
 * the first node that recent and reports only {retained:true}. Links are measured
 * as links, never followed. */
export async function measureEntry(entry,{retainAtOrAfter,activity=lastActivity,maxEntries=WALK_LIMIT,maxMs=TEMP_SCAN_MS}={}){
 const info=await io.lstat(entry);
 return measure(entry,info,{left:maxEntries,deadline:Date.now()+maxMs},activity,undefined,retainAtOrAfter);
}

export async function folderBytes(location,budget={left:WALK_LIMIT}){
 let info;
 try{info=await io.lstat(location);}
 // Optional folders may not exist yet. Other read failures leave size unknown.
 catch(error){return {bytes:0,complete:error?.code==='ENOENT'};}
 const {bytes,complete}=await measure(location,info,budget);
 return {bytes,complete};
}

// Settings sizing has its own work budget. Generic folderBytes and cleanup
// retain their existing traversal; updater admission also calls folderBytes.
// The deadline limits new work, not a filesystem call or close already in flight.
const USAGE_SCAN_MS=5000;
function usageBudget(budget={left:WALK_LIMIT}){
 if(budget.deadline===undefined)budget.deadline=performance.now()+USAGE_SCAN_MS;
 if(!Number.isSafeInteger(budget.left)||budget.left<0||!Number.isFinite(budget.deadline))budget.stopped=true;
 budget.left=Math.min(budget.left,WALK_LIMIT);
 return budget;
}
const usageEnded=budget=>budget.stopped||performance.now()>=budget.deadline;

export async function measureUsageFolder(location,budget=usageBudget()){
 budget=usageBudget(budget);
 let bytes=0,complete=true;
 const result=()=>({bytes,complete});
 if(usageEnded(budget)||budget.left<=0)return {bytes,complete:false};
 let info;
 try{info=await io.lstat(location,{bigint:true});}
 // Optional roots can be absent; errors below a present root are incomplete.
 catch(error){return {bytes,complete:!usageEnded(budget)&&error?.code==='ENOENT'};}
 if(usageEnded(budget))return {bytes,complete:false};
 if(info.isSymbolicLink())return result();
 if(info.isFile())return {bytes:Number(info.size),complete:true};
 if(!info.isDirectory())return {bytes,complete:false};
 const pending=[{entry:location,info}];
 while(pending.length){
  if(usageEnded(budget)||budget.left<=0){complete=false;break;}
  const next=pending.pop();let directory;
  try{
   // Queued directories may have changed while a sibling was measured. Refuse
   // an observed replacement/link; this is not an atomic filesystem snapshot.
   const current=await io.lstat(next.entry,{bigint:true});
   if(usageEnded(budget)){complete=false;break;}
   if(current.isSymbolicLink()||!current.isDirectory()||current.dev!==next.info.dev||current.ino!==next.info.ino){complete=false;continue;}
   directory=await io.opendir(next.entry,{bufferSize:32});
   if(usageEnded(budget)){complete=false;break;}
   for(;;){
    if(usageEnded(budget)){complete=false;break;}
    const child=await directory.read();
    if(usageEnded(budget)){complete=false;break;}
    if(!child)break;
    // One EOF lookahead can prove an exactly full directory is complete. The
    // extra entry is never statted or queued, and cannot permit a new open.
    if(budget.left<=0){complete=false;break;}
    budget.left--;
    const entry=path.join(next.entry,child.name);let childInfo;
    try{childInfo=await io.lstat(entry,{bigint:true});}catch{complete=false;if(usageEnded(budget))break;continue;}
    if(usageEnded(budget)){complete=false;break;}
    if(childInfo.isSymbolicLink())continue;
    if(childInfo.isFile())bytes+=Number(childInfo.size);
    else if(childInfo.isDirectory())pending.push({entry,info:{dev:childInfo.dev,ino:childInfo.ino}});
    else complete=false;
   }
  }catch{complete=false;}
  finally{
   if(directory)try{await directory.close();}catch{complete=false;budget.stopped=true;}
  }
  if(usageEnded(budget)){complete=false;break;}
 }
 return result();
}

// A link at the cleanup root or in an ancestor redirects child deletion.
// Refuse aliases conservatively; ordinary links inside temp remain disposable.
async function cleanupRoot(folder,expected,checkBudget){
 checkBudget?.();
 const root=path.resolve(folder),info=await io.lstat(root,{bigint:true});
 checkBudget?.();
 if(!info.isDirectory()||info.isSymbolicLink())throw Error('Cleanup requires a plain directory.');
 const canonical=await io.realpath(root);
 checkBudget?.();
 const same=process.platform==='win32'?canonical.toLowerCase()===root.toLowerCase():canonical===root;
 if(!same)throw Error('Linked cleanup path kept.');
 // Canonical names survive replacement with another plain directory. Retain
 // exact filesystem identifiers, not timestamps changed by our own deletions.
 if(info.ino===0n)throw Error('Cleanup directory identity is unavailable.');
 if(expected&&(info.dev!==expected.dev||info.ino!==expected.ino))throw Error('Replaced cleanup directory kept.');
 return {folder:root,dev:info.dev,ino:info.ino};
}

// Root identity alone cannot detect replacement or writes to a measured entry.
// Capture exact identity and mutation metadata before the numeric age/size read,
// then compare immediately before deletion. Access times change during scans.
const ENTRY_STATE=['dev','ino','mode','size','mtimeNs','ctimeNs','birthtimeNs'];
async function cleanupEntry(entry,expected){
 const info=await io.lstat(entry,{bigint:true});
 if(info.ino===0n||ENTRY_STATE.some(key=>typeof info[key]!=='bigint'))throw Error('Cleanup entry identity is unavailable.');
 if(expected&&ENTRY_STATE.some(key=>info[key]!==expected[key]))throw Error('Changed cleanup entry kept.');
 // Retain only comparison fields: a temporary bundle can have many descendants.
 return Object.fromEntries(ENTRY_STATE.map(key=>[key,info[key]]));
}

// Count rejected top-level removal attempts, not remaining files. A recursive
// rm may have removed descendants before rejecting: kept does not mean intact,
// and removed/bytes do not include that unknown partial progress.
function recordRemovalFailure(result){
 result.complete=false;result.kept++;
 result.removalFailures=(result.removalFailures||0)+1;
}

/** Removes top-level temp entries nothing has touched for the age limit. Files
 * still held open can make a removal fail; such attempts remain incomplete.
 * select limits which top-level entries are considered at all; others are
 * neither measured nor counted. */
export async function pruneTemporaryFiles(folder,{maxAgeDays=TEMP_MAX_AGE_DAYS,now=Date.now(),activity=lastActivity,maxEntries=WALK_LIMIT,maxMs=TEMP_SCAN_MS,select=anyEntry}={}){
 const result={removed:0,bytes:0,kept:0,complete:true};
 const cutoff=now-maxAgeDays*DAY;
 // Discovery and nested measurements share one budget for this temporary root.
 // Streaming avoids allocating an unbounded list before checking the budget.
 const budget={left:maxEntries,deadline:Date.now()+maxMs};
 let directory,root;try{root=await cleanupRoot(folder);folder=root.folder;directory=await io.opendir(folder);}catch(error){result.complete=error.code==='ENOENT';return result;}
 try{
  for await(const entryInfo of directory){
   --budget.left;if(exhausted(budget)){result.complete=false;break;}
   const name=entryInfo.name;
   if(!select(name,entryInfo))continue;
   if(TEMP_KEEP.has(name)){result.kept++;continue;}
   const entry=path.join(folder,name);let info,entryState;
   try{entryState=await cleanupEntry(entry);info=await io.lstat(entry);}catch{result.complete=false;continue;}
   // Snapshots are bounded by discovery and retained only for this bundle.
   const descendants=[];
   const measured=await measure(entry,info,budget,activity,descendants,cutoff);
   if(measured.retained){
    result.kept++;result.complete&&=!measured.incomplete;
    if(exhausted(budget)){result.complete=false;break;}
    continue;
   }
   const {bytes,newest,complete}=measured;
   result.complete&&=complete;
   // An unmeasurable entry could hide recent work, so its age is unknown.
   // Recheck after measuring: never start deletion after the deadline.
   if(!complete||exhausted(budget)||newest>=cutoff){
    result.kept++;
    if(exhausted(budget)){result.complete=false;break;}
    continue;
   }
   try{
    // A directory's metadata does not reflect edits to deep files. Validate all
    // measured descendants, children before parents, under the same deadline.
    // Rechecks do not consume discovery slots: no new entries are admitted.
    for(let index=descendants.length-1;index>=0;index--){
     if(exhausted(budget))throw Error('Temporary revalidation deadline reached.');
     const child=descendants[index];await cleanupEntry(child.entry,child.state);
    }
    // The final descendant read or root check may itself cross the deadline.
    if(exhausted(budget))throw Error('Temporary revalidation deadline reached.');
    await cleanupRoot(folder,root);
    if(exhausted(budget))throw Error('Temporary revalidation deadline reached.');
    await cleanupEntry(entry,entryState);
   }catch{result.complete=false;result.kept++;break;}
   if(exhausted(budget)){result.complete=false;result.kept++;break;}
   try{await io.rm(entry,{recursive:true,force:true,maxRetries:0});result.removed++;result.bytes+=bytes;}catch{recordRemovalFailure(result);}
  }
 }catch{result.complete=false;}
 return result;
}

/** Overwrite backups expire with age, then oldest first above the size cap. The
 * most recent week always stays: those are the backups someone may still want. */
export async function pruneFileBackups(folder,{maxAgeDays=BACKUP_MAX_AGE_DAYS,minAgeDays=BACKUP_MIN_AGE_DAYS,maxBytes=BACKUP_MAX_BYTES,now=Date.now(),activity=lastActivity,maxEntries=WALK_LIMIT,maxMs=TEMP_SCAN_MS}={}){
 const result={removed:0,bytes:0,kept:0,complete:true};
 // These are ceilings for one pass, not ways to raise its automatic limits.
 if(!Number.isSafeInteger(maxEntries)||maxEntries<0||maxEntries>WALK_LIMIT||!Number.isFinite(maxMs)||maxMs<=0||maxMs>TEMP_SCAN_MS){result.complete=false;return result;}
 const deadline=performance.now()+maxMs;
 const checkBudget=()=>{if(performance.now()>=deadline)throw Error('Backup cleanup deadline reached.');};
 const readEntry=async(entry,state)=>{checkBudget();const info=await cleanupEntry(entry,state);checkBudget();return info;};
 const names=[];let root,directory,seen=0;
 try{
  root=await cleanupRoot(folder,undefined,checkBudget);folder=root.folder;
  checkBudget();directory=await io.opendir(folder);
  for(;;){
   checkBudget();const entryInfo=await directory.read();checkBudget();
   if(!entryInfo)break;
   // Count unknown names too. One lookahead distinguishes an exactly full
   // inventory from a partial one, without admitting or inspecting that entry.
   if(seen++>=maxEntries){result.complete=false;break;}
   if(BACKUP_NAME.test(entryInfo.name))names.push(entryInfo.name);
  }
 }catch(error){result.complete=!root&&error.code==='ENOENT';}
 finally{
  // Close before file inspection: an open Windows directory can prevent the
  // replacement checks below from observing a concurrent root/ancestor swap.
  if(directory)try{await directory.close();}catch{result.complete=false;}
 }
 // A partial inventory cannot establish the size total or the oldest backup.
 // kept counts only inspected files; unseen entries remain uncounted and safe.
 if(!root||!result.complete)return result;
 const files=[];
 try{
  checkBudget();
  for(const name of names){
   const entry=path.join(folder,name),entryState=await readEntry(entry);
   checkBudget();const info=await io.lstat(entry);checkBudget();
   if(info.isFile())files.push({entry,entryState,size:info.size,at:activity(info)});
   checkBudget();
  }
 // The total includes retained backups too. A changed protected backup can
 // otherwise make an unchanged older backup look unnecessarily over the cap.
 // Revalidate the inventory before making age/cap decisions. This is one
 // linear admission pass; filesystem changes after it remain non-atomic.
  await cleanupRoot(folder,root,checkBudget);
  for(const file of files)await readEntry(file.entry,file.entryState);
  checkBudget();files.sort((a,b)=>a.at-b.at);checkBudget();
 }catch{result.complete=false;result.kept=files.length;return result;}
 let total=files.reduce((sum,file)=>sum+file.size,0);
 // A cap deletion depends on every still-counted backup, so each one revalidates
 // them all. Shared check budget bounds the worst case; exhaustion keeps the rest.
 let checksLeft=WALK_LIMIT;
 for(let index=0;index<files.length;index++){
  const file=files[index];
  try{
   checkBudget();
   const expired=file.at<now-maxAgeDays*DAY,excess=total>maxBytes&&file.at<now-minAgeDays*DAY;
   if(!expired&&!excess){result.kept++;continue;}
   // A changed file also invalidates the measured total used by the size cap.
   await cleanupRoot(folder,root,checkBudget);await readEntry(file.entry,file.entryState);
   if(!expired){
    for(const other of files){
     checkBudget();
     if(other===file||other.removed)continue;
     if(--checksLeft<0)throw Error('Backup revalidation budget reached.');
     await readEntry(other.entry,other.entryState);
    }
   }
   checkBudget();
  }catch{result.complete=false;result.kept+=files.length-index;break;}
  try{await io.rm(file.entry,{force:true});file.removed=true;result.removed++;result.bytes+=file.size;total-=file.size;}catch{recordRemovalFailure(result);}
  if(performance.now()>=deadline){result.complete=false;result.kept+=files.length-index-1;break;}
 }
 return result;
}

const USAGE_FOLDERS=[
 ['chat-memory','Chat memory and search'],['assets','Images and attachments'],['ghidra-workspaces','Reverse-engineering projects'],
 ['browser-data','Built-in browser'],['managed-tools','Updated tools'],['decision-models','Local helper models'],
 ['runtime-tmp','Temporary files',true],['file-backups','Overwritten-file backups',true],
];

const sameRoot=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const insideRoot=(parent,child)=>{const relative=path.relative(parent,child);return !!relative&&relative!=='..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative);};
const overlapsRoot=(a,b)=>sameRoot(a,b)||insideRoot(a,b)||insideRoot(b,a);
async function withoutLinks(location){
 try{
  for(let cursor=path.resolve(location);;cursor=path.dirname(cursor)){
   if((await io.lstat(cursor)).isSymbolicLink())return false;
   if(path.dirname(cursor)===cursor)return true;
  }
 }catch{return false;}
}

export class DiskGuard{
 /** outsideTemporary: the system temp folders test runs use outside Exomina's
  * own runtime-tmp. qaScratch: the Workspace folder native update tests use.
  * buildMaintenance: removes local build output the updater no longer needs. */
 constructor({dataDir,accountsDir=dataDir,workspace,getWorkspace=()=>workspace,temporaryInUse=()=>false,managedMaintenance=null,outsideTemporary=[],qaScratch=null,buildMaintenance=null,emit=()=>{},statfs=nativeStatfs,log=()=>{},now=()=>Date.now()}){
  Object.assign(this,{dataDir,accountsDir,getWorkspace,temporaryInUse,managedMaintenance,outsideTemporary,qaScratch,buildMaintenance,emit,statfs,log,now});
  this.lastCleanup=null;this.level=null;this.timers=[];this.cleaning=null;
 }
 /** Folders searched for leftover work folders, each real folder once. Exomina's
  * private folders never count as a system temp folder, apart from its own
  * runtime-tmp, whichever way a path is spelled or redirected. */
 async scratchTargets(runtimeRoots){
  const protectedRoots=[];
  for(const root of [this.dataDir,this.accountsDir].filter(Boolean)){const resolved=path.resolve(root);protectedRoots.push(resolved);try{protectedRoots.push(await io.realpath(resolved));}catch{}}
  const candidates=[];
  const consider=async(folder,select,{trusted=false}={})=>{
   if(typeof folder!=='string'||!folder)return;
   const resolved=path.resolve(folder);let canonical=resolved;
   try{canonical=await io.realpath(resolved);}catch{}
   if(!trusted&&protectedRoots.some(root=>overlapsRoot(root,resolved)||overlapsRoot(root,canonical)))return;
   let target=resolved;
   if(!trusted&&!sameRoot(resolved,canonical)){
    // Windows often spells TEMP with 8.3 short names: the same folder, which
    // cleanupRoot would refuse under that spelling. A link is a redirection,
    // and a redirected temp folder is left alone.
    if(!await withoutLinks(resolved))return;
    target=canonical;
   }
   candidates.push({folder:target,canonical,select});
  };
  for(const folder of runtimeRoots)await consider(folder,isScratchFolder,{trusted:true});
  // Everything in this dedicated QA folder is test output, so its rule wins
  // when another listed folder is the same one.
  await consider(this.qaScratch,anyEntry);
  for(const folder of Array.isArray(this.outsideTemporary)?this.outsideTemporary:[])await consider(folder,isScratchFolder);
  const targets=[];
  for(const candidate of candidates)if(!targets.some(target=>sameRoot(target.canonical,candidate.canonical)))targets.push(candidate);
  return targets.map(({folder,select})=>({folder,select}));
 }
 async status(){
  const locations=[this.dataDir,this.getWorkspace()].filter(Boolean),volumes=new Map();
  for(const location of locations){
   const space=await freeSpace(location,{statfs:this.statfs});if(!space)continue;
   const key=path.parse(path.resolve(location)).root.toLowerCase()||location;
   if(!volumes.has(key))volumes.set(key,{root:path.parse(path.resolve(location)).root,...space,level:diskLevel(space.freeBytes)});
  }
  const list=[...volumes.values()],freeBytes=list.length?Math.min(...list.map(volume=>volume.freeBytes)):null;
  return {level:freeBytes==null?'unknown':diskLevel(freeBytes),freeBytes,volumes:list,lastCleanup:this.lastCleanup};
 }
 async usage(){
  const budget=usageBudget(),folders=[];
  for(const[name,label,disposable]of USAGE_FOLDERS){
   const measured=await measureUsageFolder(path.join(this.dataDir,name),budget);
   folders.push({name,label,disposable:disposable===true,...measured});
  }
  folders.sort((a,b)=>b.bytes-a.bytes);
  return {folders,complete:folders.every(folder=>folder.complete)};
 }
 archivePreview(){return workspaceArchivePreview(this.getWorkspace(),{protectedRoots:[this.dataDir,this.accountsDir]});}
 /** Only disposable files: temp folders, leftover test and build work folders,
  * expired overwrite backups and build output the updater no longer needs. */
 cleanup(){
  this.cleaning??=this.runCleanup().finally(()=>{this.cleaning=null;});
  return this.cleaning;
 }
 async runCleanup(){
  const now=this.now(),temporaryRoots=[...new Set([this.dataDir,this.accountsDir].map(root=>path.join(root,'runtime-tmp')))];
  const totals={removed:0,bytes:0,kept:0};
  const add=part=>{totals.removed+=part.removed;totals.bytes+=part.bytes;totals.kept+=part.kept;};
  // A long-running terminal can depend on an old temp file it never modifies.
  const temporarySkipped=this.temporaryInUse()===true;
  let temporaryComplete=!temporarySkipped,temporaryRemovalFailures=0;
  if(!temporarySkipped)for(const folder of temporaryRoots){
   const part=await pruneTemporaryFiles(folder,{now});add(part);temporaryComplete&&=part.complete;
   temporaryRemovalFailures+=part.removalFailures||0;
  }
  // Leftover test and build work folders after one day. Terminals and commands
  // keep their files in Exomina's own temp folders, so those wait for the same
  // idle moment as above; the system temp and QA folders do not hold them.
  const scratch={removed:0,bytes:0,kept:0,complete:true};let scratchRemovalFailures=0;
  for(const {folder,select} of await this.scratchTargets(temporarySkipped?[]:temporaryRoots)){
   const part=await pruneTemporaryFiles(folder,{now,maxAgeDays:SCRATCH_MAX_AGE_DAYS,select});
   scratch.removed+=part.removed;scratch.bytes+=part.bytes;scratch.kept+=part.kept;scratch.complete&&=part.complete;
   scratchRemovalFailures+=part.removalFailures||0;
  }
  if(scratchRemovalFailures)scratch.removalFailures=scratchRemovalFailures;
  add(scratch);
  const backups=await pruneFileBackups(path.join(this.dataDir,'file-backups'),{now});add(backups);
  let maintenance=null;
  // Managed QA maintenance performs an exact per-fixture process check. An
  // unrelated live terminal must not prevent retiring old synthetic payloads.
  if(this.managedMaintenance){
   try{maintenance=await this.managedMaintenance();add({removed:maintenance.removed||0,bytes:maintenance.bytes||0,kept:maintenance.skipped?.length||0});}
   catch(error){maintenance={removed:0,bytes:0,error:error.message};}
  }
  let build=null;
  if(this.buildMaintenance){
   try{build=await this.buildMaintenance({now});add({removed:build.removed||0,bytes:build.bytes||0,kept:build.kept||0});}
   catch(error){build={removed:0,bytes:0,kept:0,complete:false,error:error.message};}
  }
  this.lastCleanup={...totals,temporarySkipped,temporaryComplete,backupsComplete:backups.complete,maintenance,scratch,build,at:new Date(now).toISOString()};
  // Optional counts keep existing no-failure result shapes compatible.
  if(temporaryRemovalFailures)this.lastCleanup.temporaryRemovalFailures=temporaryRemovalFailures;
  if(backups.removalFailures)this.lastCleanup.backupRemovalFailures=backups.removalFailures;
  if(totals.removed)this.log(`Removed ${totals.removed} disposable items (${formatBytes(totals.bytes)}).`);
  return this.lastCleanup;
 }
 async check(){
  const status=await this.status();
  // Announce worsening only, so a nearly full drive does not nag every interval.
  const rank={unknown:0,ok:0,low:1,critical:2},worse=rank[status.level]>rank[this.level||'ok'];
  this.level=status.level;
  if(worse)this.emit({type:'disk.changed',disk:status,message:status.level==='critical'?`Your drive is almost full (${formatBytes(status.freeBytes)} free). Exomina may fail to save new work until you free up space.`:`Your drive is getting full (${formatBytes(status.freeBytes)} free). See Settings → Memory & privacy → Disk space.`});
  return status;
 }
 /** First pass waits until startup has settled, then runs every few hours so a
  * day-old leftover never waits most of another day. */
 start({cleanupDelayMs=2*60*1000,cleanupEveryMs=6*60*60*1000,checkEveryMs=15*60*1000,checkDelayMs=20*1000}={}){
  const guard=task=>()=>task().catch(error=>this.log('Disk check failed: '+error.message));
  const schedule=(timer)=>{timer.unref?.();this.timers.push(timer);};
  schedule(setTimeout(guard(()=>this.cleanup()),cleanupDelayMs));
  schedule(setInterval(guard(()=>this.cleanup()),cleanupEveryMs));
  // Delayed so the window exists to show the warning.
  schedule(setTimeout(guard(()=>this.check()),checkDelayMs));
  schedule(setInterval(guard(()=>this.check()),checkEveryMs));
 }
 stop(){for(const timer of this.timers)clearTimeout(timer);this.timers=[];}
}
