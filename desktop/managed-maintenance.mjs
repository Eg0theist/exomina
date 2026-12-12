// Dispose of retained synthetic QA payloads, keeping their reports and evidence.
// A qa-* name alone never grants deletion: the production QA marker is required.
// Electron's ordinary fs treats .asar archives as virtual directories and keeps
// their handles cached until exit; use original-fs without toggling noAsar.
import fs from 'node:fs/promises';
import {createRequire} from 'node:module';
const io=process.versions.electron?createRequire(import.meta.url)('original-fs').promises:fs;
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {plainPath} from './update-source.mjs';

const DAY=86400000,GIB=1024**3;
const QA_NAME=/^qa-[a-z0-9-]+-[a-zA-Z0-9]{6}$/;
const PAYLOADS=['data','data.setup','data.updates','install','synthetic-home','synthetic-runtime'];
const MARKER='profile-preparation.json';
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const within=(root,value)=>{const rel=path.relative(root,value);return rel!==''&&rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel);};
const overlaps=(a,b)=>same(a,b)||within(a,b)||within(b,a);
const activity=info=>Math.max(info.mtimeMs,info.birthtimeMs||0);
const snapshot=info=>[info.dev,info.ino,info.size,info.mtimeMs,info.birthtimeMs].join(':');

async function marker(folder){
 const file=path.join(folder,MARKER);await plainPath(file);const info=await io.lstat(file);
 if(!info.isFile()||info.nlink!==1||info.size>16384)throw Error('QA ownership marker is not a bounded regular file.');
 const text=await io.readFile(file,'utf8'),value=JSON.parse(text);
 if(value.syntheticOnly!==true||value.personalProfileAccessed!==false)throw Error('No explicit synthetic-only QA ownership marker.');
 return text;
}

// A recent node proves retention, never a complete inventory or byte count.
// Only eligibility review supplies a cutoff; deletion admission stays exhaustive.
async function inventory(root,budget,activityOf=activity,retainAtOrAfter){
 await plainPath(root);const entries=[];let bytes=0,newest=0;
 async function walk(relative){
  if(--budget.entries<0||Date.now()>budget.deadline)throw Error('Maintenance scan limit reached; payload kept.');
  const file=path.join(root,relative),info=await io.lstat(file);
  if(info.isSymbolicLink()||info.isFile()&&info.nlink!==1)throw Error('Linked QA payload kept.');
  if(!info.isDirectory()&&!info.isFile())throw Error('Unsupported QA payload kept.');
  if(Date.now()>budget.deadline)throw Error('Maintenance scan limit reached; payload kept.');
  const at=activityOf(info);
  if (retainAtOrAfter !== undefined && at >= retainAtOrAfter) {
   throw Error('recent synthetic work');
  }
  newest=Math.max(newest,at);entries.push({relative,directory:info.isDirectory(),identity:snapshot(info)});
  if(info.isDirectory())for await(const entry of await io.opendir(file))await walk(path.join(relative,entry.name));
  else bytes+=info.size;
 }
 // Streaming discovery keeps enumeration bounded; stable order keeps the
 // admission comparison independent of the filesystem's enumeration order.
 await walk('');entries.sort((a,b)=>a.relative<b.relative?-1:a.relative>b.relative?1:0);return {entries,bytes,newest};
}

/** Read-only. Only explicit synthetic fixtures, never projects or app versions. */
export async function reviewManagedMaintenance({
 workspace, protectedPaths = [], now = Date.now(), minAgeDays = 7,
 maxEntries = 150000, maxMs = 15000, maxPayloads = 200, activityOf = activity,
} = {}) {
 if (!workspace) {
  throw Error('A workspace is required for managed maintenance.');
 }
 const root = path.resolve(workspace);
 await plainPath(root);
 if (!(await io.lstat(root)).isDirectory() || !same(await io.realpath(root), root)) {
  throw Error('Maintenance requires a plain workspace.');
 }
 const cutoff = now - minAgeDays * DAY;
 const budget = {entries: maxEntries, deadline: Date.now() + maxMs};
 const result = {
  workspace: root, at: new Date(now).toISOString(), readOnly: true,
  candidates: [], skipped: [], complete: true,
 };
 const protections = protectedPaths.filter(Boolean).map(value => path.resolve(value));
 const unreadable = (name, reason) => {
  // One relative example is enough to explain an incomplete discovery.
  if (result.complete) {
   result.skipped.push({name, reason});
  }
  result.complete = false;
 };
 for await (const entry of await io.opendir(root)) {
  // Count ordinary entries and unmarked fixtures in the discovery budget too.
  if (--budget.entries < 0 || Date.now() > budget.deadline) {
   result.complete = false;
   result.skipped.push({
    name: '.', reason: 'Maintenance scan limit reached; discovery incomplete.',
   });
   break;
  }
  const {name} = entry;
  if (!QA_NAME.test(name) || !entry.isDirectory()) {
   continue;
  }
  const fixture = path.join(root, name);
  if (protections.some(value => overlaps(fixture, value))) {
   result.skipped.push({name, reason: 'active or protected fixture'});
   continue;
  }
  let owner;
  try {
   owner = await marker(fixture);
  } catch (error) {
   if (error.code && error.code !== 'ENOENT') {
    unreadable(name, 'Could not read the QA ownership marker.');
   }
   continue;
  }
  for (const payload of PAYLOADS) {
   const label = name + '/' + payload;
   const target = path.join(fixture, payload);
   try {
    await io.lstat(target);
   } catch (error) {
    if (error.code !== 'ENOENT') {
     unreadable(label, 'Could not inspect the QA payload.');
    }
    continue;
   }
   let measured;
   try {
    measured = await inventory(target, budget, activityOf, cutoff);
   } catch (error) {
    if (error.code) {
     unreadable(label, 'Could not inventory the QA payload.');
    } else {
     result.skipped.push({name: label, reason: error.message});
    }
    if (budget.entries < 0 || Date.now() > budget.deadline) {
     result.complete = false;
     return result;
    }
    continue;
   }
   result.candidates.push({
    fixture: name, payload, path: target, bytes: measured.bytes,
    lastActivityAt: new Date(measured.newest).toISOString(), owner,
    inventory: measured.entries,
   });
   if (result.candidates.length >= maxPayloads) {
    result.complete = false;
    return result;
   }
  }
 }
 return result;
}

/** Conservative live-process check. Unknown Windows process metadata is busy.
 * Only a boolean crosses the PowerShell boundary, never process command lines. */
export async function managedMaintenanceIdle(directory){
 if(process.platform!=='win32')return false; // An embedding supplies its own exact platform check.
 // PowerShell cannot read Electron's virtual ASAR paths; desktop/** is unpacked.
 const helper=path.join(import.meta.dirname,'managed-maintenance-idle.ps1').replace(/([\\/])app\.asar([\\/])/u,'$1app.asar.unpacked$2');
 const {stdout}=await promisify(execFile)(path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoProfile','-NonInteractive','-File',helper,'-Directory',directory],{windowsHide:true,encoding:'utf8',timeout:15000,maxBuffer:16384});
 return stdout.trim()==='idle';
}

/** Review freshly, verify identity again, check live processes, then unlink only
 * that exact inventory. A partial or busy payload is reported, never retried. */
export async function runManagedMaintenance(options={}){
 const {idleCheck=managedMaintenanceIdle,maxDeleteBytes=16*GIB,maxRemovals=24,maxAttempts=24,dryRun=false}=options;
 const review=await reviewManagedMaintenance(options),result={at:review.at,readOnly:dryRun,attempted:0,removed:0,bytes:0,deletedFiles:0,eligibleBytes:review.candidates.reduce((sum,item)=>sum+item.bytes,0),deleted:[],partial:[],skipped:[...review.skipped],complete:review.complete};
 for(const candidate of [...review.candidates].sort((a,b)=>b.bytes-a.bytes)){
  const label=candidate.fixture+'/'+candidate.payload;
  if(dryRun)continue;
  if(result.removed>=maxRemovals||result.attempted>=maxAttempts){result.complete=false;break;}
  if(result.bytes+candidate.bytes>maxDeleteBytes){result.skipped.push({name:label,reason:'per-pass byte limit'});continue;}
  result.attempted++;
  const bytesBefore=result.bytes;let changed=false;
  try{
   const fixture=path.join(review.workspace,candidate.fixture),target=path.join(fixture,candidate.payload);
   if(!same(target,candidate.path)||path.dirname(fixture)!==review.workspace||!QA_NAME.test(candidate.fixture)||!PAYLOADS.includes(candidate.payload))throw Error('Invalid managed payload boundary.');
   if(await marker(fixture)!==candidate.owner)throw Error('QA ownership marker changed.');
   if(await idleCheck(fixture)!==true)throw Error('Fixture is active or process state is unknown.');
   const current=await inventory(target,{entries:150000,deadline:Date.now()+15000},options.activityOf||activity);
   if(JSON.stringify(current.entries)!==JSON.stringify(candidate.inventory))throw Error('QA payload changed after review.');
   if(await marker(fixture)!==candidate.owner)throw Error('QA ownership marker changed during admission.');
   // No recursive rm: linked ancestors are refused before every operation.
   for(const entry of current.entries.filter(entry=>!entry.directory)){
    const file=path.join(target,entry.relative);await plainPath(file);const info=await io.lstat(file);
    if(info.isSymbolicLink()||info.nlink!==1||snapshot(info)!==entry.identity)throw Error('QA payload changed during cleanup.');
    await io.unlink(file);changed=true;result.bytes+=info.size;result.deletedFiles++;
   }
   for(const entry of current.entries.filter(entry=>entry.directory).reverse()){
    const directory=path.join(target,entry.relative);await plainPath(directory);await io.rmdir(directory);changed=true;
   }
   result.removed++;result.deleted.push({name:label,bytes:candidate.bytes});
  }catch(error){if(changed)result.partial.push({name:label,bytes:result.bytes-bytesBefore});result.skipped.push({name:label,reason:error.message});}
 }
 return result;
}
