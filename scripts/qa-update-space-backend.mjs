// Actual updater, temporary packages, controlled filesystem failures and inert supervisor.
// This fixture never launches an installer, requests elevation or quits the app.
import fs from 'node:fs/promises';
import {syncBuiltinESMExports,createRequire} from 'node:module';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {Updater,STAMP} from '../desktop/updates.mjs';
import {DOWNLOAD_RESERVE_BYTES} from '../desktop/disk-guard.mjs';
import {measureUpdatePackage} from '../desktop/update-space.mjs';

export async function updateSpaceBackend(output){
 const home=path.join(output,'synthetic-install'),appDir=path.join(home,'App'),resourcesDir=path.join(appDir,'resources'),build=path.join(home,'Source','release','win-unpacked'),stateDir=path.join(home,'state');
 const installed={id:'installed-space-qa',version:'0.7.0',builtAt:'2026-01-01T00:00:00.000Z'},staged={id:'prepared-space-qa',version:'0.7.1',builtAt:'2026-01-02T00:00:00.000Z'};
 for(const folder of [build,path.join(resourcesDir,'app.asar.unpacked','desktop'),path.join(resourcesDir,'app.asar.unpacked','scripts')])await fs.mkdir(folder,{recursive:true});
 for(const [file,value]of [[path.join(appDir,STAMP),JSON.stringify(installed)],[path.join(build,STAMP),JSON.stringify(staged)],[path.join(build,'Exomina.exe'),'inert fixture'],[path.join(resourcesDir,'app.asar.unpacked','desktop','update-runner.ps1'),''],[path.join(resourcesDir,'app.asar.unpacked','scripts','install-windows.ps1'),'']])await fs.writeFile(file,value);
 const payload=path.join(build,'payload.bin');await fs.writeFile(payload,Buffer.alloc(2*1024**2));
 const raw=createRequire(import.meta.url)('original-fs').promises;
 const expectedPhysicalBytes=(await Promise.all([STAMP,'Exomina.exe','payload.bin','resources/app.asar'].map(file=>raw.lstat(path.join(build,file))))).reduce((total,info)=>total+info.size,0);
 const archiveSizeCheck={measured:await measureUpdatePackage(build),expectedPhysicalBytes};
 const calls=[],receipts=[],spawns=[];let mode='unreadable',held=null,waiting=false,statusReads=0,inFlight=false;
 const updater=new Updater({packaged:true,appDir,home,resourcesDir,stateDir,exePath:path.join(appDir,'Exomina.exe'),isProcessAlive:()=>true,readyTimeoutMs:1000,spawnImpl:(command,args)=>{
  spawns.push({command,buildId:args[args.indexOf('-BuildId')+1]});const child=new EventEmitter();child.pid=1234;child.kill=()=>{};child.unref=()=>{};
  fs.writeFile(path.join(stateDir,'update-ready.json'),JSON.stringify({attemptId:args[args.indexOf('-AttemptId')+1],pid:child.pid})).catch(error=>child.emit('error',error));return child;
 }});
 // Display-only override qualifies mode-aware copy; the inert updater still
 // uses its actual install plan. Admission for both modes is module-tested.
 let displayMode=null;
 const state=async()=>{const value=await updater.status();return {...value,...(displayMode?{installation:{...value.installation,mode:displayMode}}:{}),activity:{idle:true,blockers:[]}};};
 return {
  calls,receipts,spawns,archiveSizeCheck,
  stats:()=>({statusReads,waiting,inFlight}),
  setInstallationMode(next){if(!['administrator','current-user'].includes(next)||inFlight)throw Error('Invalid display mode');displayMode=next;},
  setMode(next){if(!['unreadable','low','low-byte','healthy'].includes(next)||inFlight)throw Error('Invalid fixture transition');mode=next;},
  hold(){if(held)throw Error('Already held');let release;const promise=new Promise(resolve=>{release=resolve;});held={promise,release};},
  release(){held?.release();},
  async snapshot(){return {mode,spawns:spawns.length,pending:await fs.readFile(path.join(stateDir,'pending-update.json'),'utf8').then(JSON.parse,()=>null),status:await state()};},
  async invoke(method){
   calls.push(method);
   if(method==='update.status'){const result=await state();statusReads++;return result;}
   if(method==='update.check')return state();
   if(method!=='update.install')throw Error('Unexpected fixture call: '+method);
   if(inFlight)throw Error('Overlapping install fixture');inFlight=true;
   const nativeStat=raw.lstat,nativeSpace=raw.statfs,receipt={mode,spawnBefore:spawns.length};
   try{
    if(held){waiting=true;await held.promise;held=null;waiting=false;}
    raw.lstat=async(file,...args)=>{if(mode==='unreadable'&&file===payload)throw Object.assign(Error('Synthetic unreadable update payload'),{code:'EACCES'});return nativeStat(file,...args);};
    receipt.freeBytes=DOWNLOAD_RESERVE_BYTES+(mode==='low-byte'?expectedPhysicalBytes-1:mode==='low'?1024**2:4*1024**2);
    raw.statfs=async()=>({bavail:receipt.freeBytes,bsize:1,blocks:20*1024**3});syncBuiltinESMExports();
    await updater.launch({expectedBuildId:staged.id});receipt.result='acknowledged';return {restarting:true};
   }catch(error){receipt.error={code:error.code,message:error.message};throw error;}
   finally{raw.lstat=nativeStat;raw.statfs=nativeSpace;syncBuiltinESMExports();inFlight=false;receipt.spawnAfter=spawns.length;receipts.push(receipt);}
  }
 };
}
