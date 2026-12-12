import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {writeFileSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {pruneBuildOutput,RECENT_RECEIPTS} from '../desktop/build-output-cleanup.mjs';
import {DiskGuard} from '../desktop/disk-guard.mjs';
import {withStagingLock} from '../scripts/stage-build.mjs';

const {mkdtemp,mkdir,writeFile,utimes,readdir,readFile,rm,symlink,stat,lstat}=fs;
const DAY=86400000,HOUR=3600000;
const linkType=process.platform==='win32'?'junction':'dir';
// Creation times cannot be backdated: each pass looks two days ahead instead.
const later=Date.now()+2*DAY;
const INSTALLED={id:'11111111-0000-4000-8000-000000000165',version:'0.7.165',builtAt:'2026-11-30T04:10:00.000Z'};
const NEWER={id:'22222222-0000-4000-8000-000000000166',version:'0.7.166',builtAt:'2026-12-01T04:10:00.000Z'};
const STAGED_ID='33333333-0000-4000-8000-000000000999';
const status=(over={})=>({supported:true,installed:INSTALLED,staged:null,inProgress:false,...over});
const missing=file=>assert.rejects(lstat(file),{code:'ENOENT'});
async function put(file,content){await mkdir(path.dirname(file),{recursive:true});await writeFile(file,content);}
async function treeBytes(folder){let total=0;for(const entry of await readdir(folder,{withFileTypes:true})){const file=path.join(folder,entry.name);total+=entry.isDirectory()?await treeBytes(file):(await stat(file)).size;}return total;}
async function release(t,{stamp=INSTALLED}={}){
 const root=await mkdtemp(path.join(os.tmpdir(),'exomina-build-output-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const source=path.join(root,'Source'),dir=path.join(source,'release'),stage=path.join(dir,'win-unpacked');
 await put(path.join(stage,'exomina.build.json'),JSON.stringify(stamp));
 await put(path.join(stage,'Exomina.exe'),'MZ'+'x'.repeat(98));
 await put(path.join(stage,'resources','app.asar'),'a'.repeat(400));
 await put(path.join(stage,'locales','en-US.pak'),'l'.repeat(50));
 return {root,source,release:dir,stage};
}
// Oldest first. Modified times sit just before the pass, after every creation time.
async function receipts(folder,ids){
 for(const [index,id] of ids.entries()){
  const file=path.join(folder,`qualified-${id}.json`);await put(file,JSON.stringify({format:1,buildId:id,files:[]}));
  const at=new Date(later-(ids.length-index)*HOUR);await utimes(file,at,at);
 }
}
const receiptNames=async folder=>(await readdir(folder)).filter(name=>name.startsWith('qualified-')).sort();
const recentIds=Array.from({length:RECENT_RECEIPTS},(_,index)=>`receipt-recent-0000${index+1}`);

test('an installed build folder goes after a day unused; receipts of the installed, waiting and newest builds stay',async t=>{
 const f=await release(t);
 await receipts(f.release,[INSTALLED.id,STAGED_ID,'receipt-superseded-0001',...recentIds]);
 const buildBytes=await treeBytes(f.stage),receiptBytes=(await stat(path.join(f.release,'qualified-receipt-superseded-0001.json'))).size;
 const result=await pruneBuildOutput({release:f.release,status:status({staged:{id:STAGED_ID}}),now:later});
 await missing(f.stage);
 assert.deepEqual(await readdir(path.join(f.release,'.staging')),[],'no retired copy is left behind');
 await missing(path.join(f.release,'.staging.lock'));
 assert.deepEqual(await receiptNames(f.release),[INSTALLED.id,STAGED_ID,...recentIds].map(id=>`qualified-${id}.json`).sort());
 assert.deepEqual({removed:result.removed,bytes:result.bytes,complete:result.complete},{removed:2,bytes:buildBytes+receiptBytes,complete:true});
 assert.equal(await withStagingLock(f.source,async()=>'locked',{reclaimCandidate:false}),'locked','packaging can take its lock straight away');
});

test('a build newer than the installed one is the waiting update and stays with its receipt, however long unused',async t=>{
 const f=await release(t,{stamp:NEWER});
 await receipts(f.release,[NEWER.id,'receipt-older-00001',...recentIds]);
 const result=await pruneBuildOutput({release:f.release,status:status(),now:later});
 assert.equal(result.reason,'waiting-update');
 assert.equal(JSON.parse(await readFile(path.join(f.stage,'exomina.build.json'),'utf8')).id,NEWER.id);
 assert.ok((await receiptNames(f.release)).includes(`qualified-${NEWER.id}.json`));
 await missing(path.join(f.release,'qualified-receipt-older-00001.json'));
});

test('a build folder used within the last day stays',async t=>{
 const f=await release(t),log=path.join(f.stage,'debug.log');
 await put(log,'chromium log');const at=new Date(later-HOUR);await utimes(log,at,at);
 const result=await pruneBuildOutput({release:f.release,status:status(),now:later});
 assert.equal(result.reason,'recent');assert.equal(result.removed,0);await stat(path.join(f.stage,'Exomina.exe'));
});

for(const [label,state] of [
 ['an update is being installed',status({inProgress:true})],
 ['the updater does not support this installation',{supported:false,reason:'Development copy.'}],
 ['the installed build is unknown',status({installed:null})],
 ['no updater status is available',undefined],
])test(`nothing changes when ${label}`,async t=>{
 const f=await release(t);
 await receipts(f.release,['receipt-superseded-0001','receipt-superseded-0002',...recentIds]);
 const before=(await readdir(f.release)).sort();
 const result=await pruneBuildOutput({release:f.release,status:state,now:later});
 assert.equal(result.removed,0);assert.deepEqual((await readdir(f.release)).sort(),before);
 await stat(path.join(f.stage,'Exomina.exe'));
});

for(const [label,busy] of [
 ['a package run holds the staging lock','.staging.lock'],
 ['an interrupted promotion left its journal','.staging/transaction.json'],
 ['an interrupted promotion left its previous build','.staging/previous/exomina.build.json'],
])test(`${label}: the build, every receipt and the packaging state stay untouched`,async t=>{
 const f=await release(t),marker=path.join(f.release,...busy.split('/')),content=JSON.stringify({pid:process.pid,startedAt:new Date().toISOString()});
 await put(marker,content);
 await receipts(f.release,['receipt-superseded-0001','receipt-superseded-0002',...recentIds]);
 const before=(await readdir(f.release)).sort();
 const result=await pruneBuildOutput({release:f.release,status:status(),now:later});
 assert.equal(result.reason,'build-running');assert.equal(result.removed,0);
 assert.deepEqual((await readdir(f.release)).sort(),before);assert.equal(await readFile(marker,'utf8'),content);
 await stat(path.join(f.stage,'Exomina.exe'));
});

test('cleanup never holds the packaging lock, even while moving the build',async t=>{
 const f=await release(t),lock=path.join(f.release,'.staging.lock'),nativeRename=fs.rename;let checked=false;
 t.mock.method(fs,'rename',async(...args)=>{await missing(lock);checked=true;return nativeRename(...args);});syncBuiltinESMExports();
 t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
 const result=await pruneBuildOutput({release:f.release,status:status(),now:later});
 assert.equal(checked,true);assert.equal(result.removed,1);await missing(lock);
});

test('a package run that starts during the idle check keeps the build',async t=>{
 const f=await release(t),lock=path.join(f.release,'.staging.lock');let started=false;
 const activity=info=>{if(!started){started=true;writeFileSync(lock,JSON.stringify({pid:process.pid}));}return Math.max(info.mtimeMs,info.birthtimeMs||0);};
 const result=await pruneBuildOutput({release:f.release,status:status(),now:later,activity});
 assert.equal(started,true);assert.equal(result.reason,'build-running');await stat(path.join(f.stage,'Exomina.exe'));
});

test('an older build that is not the installed one stays: only the exact installed build is known to be unneeded',async t=>{
 const f=await release(t,{stamp:{id:'44444444-0000-4000-8000-000000000164',version:'0.7.164',builtAt:'2026-11-29T05:50:00.000Z'}});
 const result=await pruneBuildOutput({release:f.release,status:status(),now:later});
 assert.equal(result.reason,'other-build');assert.equal(result.removed,0);await stat(path.join(f.stage,'Exomina.exe'));
});

test('a failure late in a pass keeps the removals already made visible',async t=>{
 const f=await release(t,{stamp:NEWER}),retired=path.join(f.release,'.staging','retired-'+'b'.repeat(32));
 await put(path.join(retired,'resources','app.asar'),'r'.repeat(300));
 const failing={...status(),get staged(){throw Error('Synthetic status failure.');}};
 const result=await pruneBuildOutput({release:f.release,status:failing,now:later});
 assert.equal(result.removed,1);assert.equal(result.bytes,300);assert.equal(result.complete,false);assert.equal(result.error,'Synthetic status failure.');
 await missing(retired);await stat(path.join(f.stage,'Exomina.exe'));
});

test('a build Windows refuses to move stays complete and no lock is left',async t=>{
 const f=await release(t);
 t.mock.method(fs,'rename',async()=>{throw Object.assign(Error('Synthetic sharing violation.'),{code:'EPERM'});});syncBuiltinESMExports();
 t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
 const result=await pruneBuildOutput({release:f.release,status:status(),now:later});
 assert.equal(result.reason,'in-use');assert.equal(result.removed,0);
 assert.equal(JSON.parse(await readFile(path.join(f.stage,'exomina.build.json'),'utf8')).id,INSTALLED.id);
 await missing(path.join(f.release,'.staging.lock'));
});

test('a folder an interrupted pass retired is finished off; other staging slots stay',async t=>{
 const f=await release(t,{stamp:NEWER}),retired=path.join(f.release,'.staging','retired-'+'a'.repeat(32));
 await put(path.join(retired,'resources','app.asar'),'r'.repeat(300));
 await put(path.join(f.release,'.staging','candidate','win-unpacked','Exomina.exe'),'MZ');
 const result=await pruneBuildOutput({release:f.release,status:status(),now:later});
 assert.deepEqual(await readdir(path.join(f.release,'.staging')),['candidate']);
 assert.equal(result.removed,1);assert.equal(result.bytes,300);
});

test('a release folder reached through a link is refused and its target kept',async t=>{
 const f=await release(t),alias=path.join(f.root,'alias');await symlink(f.source,alias,linkType);
 await assert.rejects(pruneBuildOutput({release:path.join(alias,'release'),status:status(),now:later}),/Linked/);
 await stat(path.join(f.stage,'Exomina.exe'));
});

test('DiskGuard counts removed build output and reports a failing build step without stopping the pass',async t=>{
 const f=await release(t),dataDir=path.join(f.root,'data');
 let done=await new DiskGuard({dataDir,now:()=>later,buildMaintenance:({now})=>pruneBuildOutput({release:f.release,status:status(),now})}).cleanup();
 assert.equal(done.build.removed,1);assert.equal(done.removed,1);assert.equal(done.bytes,done.build.bytes);await missing(f.stage);
 done=await new DiskGuard({dataDir,now:()=>later,buildMaintenance:async()=>{throw Error('Synthetic build cleanup failure.');}}).cleanup();
 assert.equal(done.build.error,'Synthetic build cleanup failure.');assert.equal(done.build.complete,false);assert.equal(done.removed,0);
});
