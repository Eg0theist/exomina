import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {Updater,STAMP} from '../desktop/updates.mjs';
import {DOWNLOAD_RESERVE_BYTES} from '../desktop/disk-guard.mjs';
import {currentUserProgramHome} from '../desktop/update-install-mode.mjs';

const installed={id:'installed-space-test',version:'0.7.0',builtAt:'2026-01-01T00:00:00.000Z'};
const staged={id:'incoming-space-test',version:'0.7.1',builtAt:'2026-01-02T00:00:00.000Z'};
const merged={...staged,id:'customized-space-test'};
const readJson=async file=>JSON.parse(await fs.readFile(file,'utf8'));
async function fixture(t,{currentUser=false,migrated=false}={}){
 const home=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-update-space-'));
 t.after(()=>fs.rm(home,{recursive:true,force:true}));
 const localAppData=currentUser?path.join(home,'synthetic-local'):undefined;
 const programHome=migrated?currentUserProgramHome(home,localAppData):home;
 const appDir=path.join(programHome,'App'),resourcesDir=path.join(appDir,'resources'),build=path.join(home,'Source','release','win-unpacked'),custom=path.join(home,'customized-build'),stateDir=path.join(home,'state');
 for(const folder of [build,custom,path.join(resourcesDir,'app.asar.unpacked','desktop'),path.join(resourcesDir,'app.asar.unpacked','scripts')])await fs.mkdir(folder,{recursive:true});
 for(const [file,value] of [[path.join(appDir,STAMP),JSON.stringify(installed)],[path.join(build,STAMP),JSON.stringify(staged)],[path.join(build,'Exomina.exe'),'fixture only'],[path.join(custom,STAMP),JSON.stringify(merged)],[path.join(custom,'Exomina.exe'),'fixture only'],[path.join(resourcesDir,'app.asar.unpacked','desktop','update-runner.ps1'),''],[path.join(resourcesDir,'app.asar.unpacked','scripts','install-windows.ps1'),'']])await fs.writeFile(file,value);
 const calls=[];
 const updater=new Updater({packaged:true,appDir,home,localAppData,resourcesDir,stateDir,exePath:path.join(appDir,'Exomina.exe'),isProcessAlive:()=>true,readyTimeoutMs:500,spawnImpl:(command,args,options)=>{
  calls.push({command,args,options});const child=new EventEmitter();child.pid=1234;child.kill=()=>{};child.unref=()=>{};
  fs.writeFile(path.join(stateDir,'update-ready.json'),JSON.stringify({attemptId:args[args.indexOf('-AttemptId')+1],pid:child.pid})).catch(error=>child.emit('error',error));return child;
 }});
 return {updater,calls,home,appDir,build,custom,stateDir,localAppData};
}
async function withFs(replacements,work){
 const saved=Object.fromEntries(Object.keys(replacements).map(key=>[key,fs[key]]));
 Object.assign(fs,replacements);syncBuiltinESMExports();
 try{return await work();}finally{Object.assign(fs,saved);syncBuiltinESMExports();}
}
const space=free=>async()=>({bavail:free,bsize:1,blocks:free*2});
async function noHandoff(f){
 assert.equal(f.calls.length,0,'no runner spawn');assert.equal(f.updater.launched,false);
 await assert.rejects(fs.readFile(path.join(f.stateDir,'pending-update.json')),{code:'ENOENT'});
 await assert.rejects(fs.readFile(path.join(f.stateDir,'last-update.json')),{code:'ENOENT'});
 assert.equal(f.updater.launchPromise,null);assert.equal((await f.updater.status()).available,true);
}
async function useMerged(f){
 const current=await f.updater.status();f.updater.status=async()=>({...current,merge:{required:true}});
 f.updater.merge.approvedBuild=async()=>({buildPath:f.custom,staged:merged,receipt:path.join(f.stateDir,'synthetic-receipt.json'),receiptHash:'a'.repeat(64)});
}

function assertMergedHandoff(f){
 assert.equal(f.calls.length,1);
 const {command,args}=f.calls[0];
 assert.equal(command,f.updater.powershell);
 assert.equal(args[args.indexOf('-File')+1],path.join(f.appDir,'resources','app.asar.unpacked','desktop','update-supervisor.ps1'));
 assert.equal(args[args.indexOf('-Build')+1],f.custom);
}

test('an unreadable package child blocks restart without pending state and permits explicit recovery',async t=>{
 const f=await fixture(t),unreadable=path.join(f.build,'payload.bin');await fs.writeFile(unreadable,'payload');
 const nativeStat=fs.lstat;
 await withFs({statfs:space(DOWNLOAD_RESERVE_BYTES+1024**2),lstat:async(file,...args)=>{if(file===unreadable)throw Object.assign(Error('Synthetic unreadable payload'),{code:'EACCES'});return nativeStat(file,...args);}},async()=>{
  await assert.rejects(f.updater.launch(),{code:'UPDATE_SIZE_UNKNOWN'});await noHandoff(f);
 });
 await withFs({statfs:space(DOWNLOAD_RESERVE_BYTES+1024**2)},()=>f.updater.launch());
 assert.equal(f.calls.length,1);assert.equal((await readJson(path.join(f.stateDir,'pending-update.json'))).buildId,staged.id);
});

test('a directory enumeration failure cannot admit a partial package total',async t=>{
 const f=await fixture(t),nativeOpen=fs.opendir;
 await withFs({statfs:space(DOWNLOAD_RESERVE_BYTES+1024**2),opendir:async(folder,...args)=>{
  if(folder!==f.build)return nativeOpen(folder,...args);
  return {async read(){throw Object.assign(Error('Synthetic enumeration failure'),{code:'EIO'});},async close(){}};
 }},async()=>{await assert.rejects(f.updater.launch(),{code:'UPDATE_SIZE_UNKNOWN'});await noHandoff(f);});
});

test('space admission measures the selected merged package rather than its smaller incoming release',async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.custom,'payload.bin'),Buffer.alloc(2*1024**2));await useMerged(f);
 await withFs({statfs:space(DOWNLOAD_RESERVE_BYTES+1024**2)},async()=>{
  await assert.rejects(f.updater.launch({expectedReleaseId:staged.id,expectedBuildId:merged.id}),{code:'DISK_SPACE'});await noHandoff(f);
 });
 await withFs({statfs:space(DOWNLOAD_RESERVE_BYTES+4*1024**2)},()=>f.updater.launch({expectedReleaseId:staged.id,expectedBuildId:merged.id}));
 assertMergedHandoff(f);
 assert.equal((await readJson(path.join(f.stateDir,'pending-update.json'))).buildId,merged.id);
});

test('a smaller approved merged build is not blocked by the larger incoming package',async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.build,'payload.bin'),Buffer.alloc(2*1024**2));await useMerged(f);
 await withFs({statfs:space(DOWNLOAD_RESERVE_BYTES+1024**2)},()=>f.updater.launch({expectedReleaseId:staged.id,expectedBuildId:merged.id}));
 assertMergedHandoff(f);
});

test('a final build approval mismatch rejects before size or free-space reads',async t=>{
 const f=await fixture(t);await useMerged(f);const nativeOpen=fs.opendir;let sizeReads=0,spaceReads=0;
 await withFs({opendir:async(folder,...args)=>{if(folder===f.custom)sizeReads++;return nativeOpen(folder,...args);},statfs:async()=>{spaceReads++;throw Error('Must not measure');}},async()=>{
  await assert.rejects(f.updater.launch({expectedReleaseId:staged.id,expectedBuildId:'other-approved-build'}),/differs from the approved build/);await noHandoff(f);
 });
 assert.equal(sizeReads,0);assert.equal(spaceReads,0);
});

test('public authentication failure rejects before package sizing or handoff',async t=>{
 const f=await fixture(t),current=await f.updater.status();f.updater.status=async()=>({...current,source:'public'});
 f.updater.public.ready=async()=>null;let spaceReads=0;
 await withFs({statfs:async()=>{spaceReads++;throw Error('Must not measure');}},async()=>{
  await assert.rejects(f.updater.launch(),/could not be authenticated/);await noHandoff(f);
 });assert.equal(spaceReads,0);
});

test('an authenticated public build still receives the complete-size gate',async t=>{
 const f=await fixture(t),current=await f.updater.status(),nativeStat=fs.lstat;
 f.updater.status=async()=>({...current,source:'public'});
 f.updater.public.ready=async()=>({release:staged,buildPath:f.build,receipt:path.join(f.stateDir,'synthetic-receipt.json'),receiptHash:'b'.repeat(64)});
 const child=path.join(f.build,'payload.bin');await fs.writeFile(child,'payload');
 await withFs({statfs:space(DOWNLOAD_RESERVE_BYTES+1024**2),lstat:async(file,...args)=>{if(file===child)throw Object.assign(Error('Synthetic unreadable payload'),{code:'EACCES'});return nativeStat(file,...args);}},async()=>{
  await assert.rejects(f.updater.launch(),{code:'UPDATE_SIZE_UNKNOWN'});await noHandoff(f);
 });
 await withFs({statfs:space(DOWNLOAD_RESERVE_BYTES+1024**2)},()=>f.updater.launch());assert.equal(f.calls.length,1);
 assert.equal(f.calls[0].args[f.calls[0].args.indexOf('-ExpectedManifestHash')+1],'b'.repeat(64));
});

test('complete local packages keep the reserve boundary and unknown-volume policy',async t=>{
 for(const mode of ['short','exact','unknown']){
  const f=await fixture(t);let total=0;
  for(const entry of await fs.readdir(f.build))total+=(await fs.lstat(path.join(f.build,entry))).size;
  const statfs=mode==='unknown'?async()=>{throw Object.assign(Error('Synthetic unsupported volume'),{code:'ENOSYS'});}:space(DOWNLOAD_RESERVE_BYTES+total-(mode==='short'?1:0));
  await withFs({statfs},async()=>{
   if(mode==='short'){await assert.rejects(f.updater.launch(),{code:'DISK_SPACE'});await noHandoff(f);}
   else{await f.updater.launch();assert.equal(f.calls.length,1);}
  });
 }
});

test('a selected package that disappears after verification cannot be measured as an empty optional folder',async t=>{
 const f=await fixture(t),current=await f.updater.status();f.updater.status=async()=>current;
 f.updater.merge.assertProgramUnmodified=async()=>fs.rename(f.build,f.build+'-retained');
 await withFs({statfs:space(DOWNLOAD_RESERVE_BYTES+1024**2)},async()=>{
  await assert.rejects(f.updater.launch(),{code:'UPDATE_SIZE_UNKNOWN'});await noHandoff(f);
 });
});

test('final-package preflight preserves current-user destination and migration copy allowance',{skip:process.platform!=='win32'},async t=>{
 for(const migrated of [false,true]){
  const f=await fixture(t,{currentUser:true,migrated});
  await fs.writeFile(path.join(f.custom,'payload.bin'),Buffer.alloc(2*1024**2));await useMerged(f);
  const destination=currentUserProgramHome(f.home,f.localAppData);
  let measuredBytes=0;for(const entry of await fs.readdir(f.custom))measuredBytes+=(await fs.lstat(path.join(f.custom,entry))).size;
  const copyBytes=measuredBytes*(migrated?1:2),locations=[];
  let available=DOWNLOAD_RESERVE_BYTES+copyBytes-1;
  await withFs({statfs:async location=>{
   locations.push(location);
   return space(location===destination?available:DOWNLOAD_RESERVE_BYTES+copyBytes*4)();
  }},async()=>{
   await assert.rejects(f.updater.launch({expectedReleaseId:staged.id,expectedBuildId:merged.id}),{code:'DISK_SPACE'});
   await noHandoff(f);assert.deepEqual(locations,[destination]);
   available++;locations.length=0;
   await f.updater.launch({expectedReleaseId:staged.id,expectedBuildId:merged.id});
  });
  assert.deepEqual(locations,[destination]);assert.equal(f.calls.length,1);
  const {args}=f.calls[0];assert.ok(args.includes('-CurrentUser'));
  assert.equal(args[args.indexOf('-InstallHome')+1],destination);
  assert.equal(args[args.indexOf('-ProfileHome')+1],f.home);
  assert.equal(args[args.indexOf('-PreviousApp')+1],f.appDir);
  assert.equal(args[args.indexOf('-Build')+1],f.custom);
  assert.equal((await readJson(path.join(f.stateDir,'pending-update.json'))).buildId,merged.id);
 }
});

test('unknown final current-user package size rejects before capacity reads or handoff',{skip:process.platform!=='win32'},async t=>{
 const f=await fixture(t,{currentUser:true});await useMerged(f);
 const child=path.join(f.custom,'unreadable.bin');await fs.writeFile(child,'fixture');
 const nativeStat=fs.lstat;let capacityReads=0;
 await withFs({lstat:async(file,...args)=>{if(file===child)throw Object.assign(Error('Synthetic unreadable final payload'),{code:'EACCES'});return nativeStat(file,...args);},statfs:async()=>{capacityReads++;throw Error('Must not check capacity');}},async()=>{
  await assert.rejects(f.updater.launch({expectedReleaseId:staged.id,expectedBuildId:merged.id}),{code:'UPDATE_SIZE_UNKNOWN'});await noHandoff(f);
 });
 assert.equal(capacityReads,0);
});
