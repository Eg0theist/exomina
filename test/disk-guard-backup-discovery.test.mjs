import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {performance} from 'node:perf_hooks';
import path from 'node:path';
import os from 'node:os';
import {pruneFileBackups,DiskGuard} from '../desktop/disk-guard.mjs';

const DAY=86400000,NOW=Date.parse('2026-11-09T00:00:00Z'),payload='Synthetic backup.';
const name=i=>i.toString(16).padStart(8,'0')+'-0000-0000-0000-000000000000.bak';
const options={now:NOW,activity:info=>info.mtimeMs,maxBytes:Infinity};
async function fixture(t,count=3){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-backup-discovery-')),folder=path.join(root,'file-backups');
 t.after(()=>fs.rm(root,{recursive:true,force:true}));await fs.mkdir(folder);
 for(let i=0;i<count;i++){const entry=path.join(folder,name(i));await fs.writeFile(entry,payload);const at=new Date(NOW-(100-i)*DAY);await fs.utimes(entry,at,at);}
 return {root,folder};
}
function hooks(t,replacements){
 const originals=Object.fromEntries(Object.keys(replacements).map(key=>[key,fs[key]]));
 Object.assign(fs,replacements);syncBuiltinESMExports();
 t.after(()=>{Object.assign(fs,originals);syncBuiltinESMExports();});
 return originals;
}
async function contentsIntact(folder,count){
 assert.deepEqual((await fs.readdir(folder)).sort(),Array.from({length:count},(_,i)=>name(i)).sort());
 for(let i=0;i<count;i++)assert.equal(await fs.readFile(path.join(folder,name(i)),'utf8'),payload);
}

test('streamed discovery stops before inspecting an over-limit inventory and closes its directory',async t=>{
 const {folder}=await fixture(t,12),nativeOpen=fs.opendir,nativeStat=fs.lstat,nativeRm=fs.rm,nativeRead=fs.readdir;
 let directory,reads=0,entryReads=0,removals=0;
 hooks(t,{readdir:async()=>{assert.fail('cleanup must not allocate a full directory listing');},
  opendir:async(...args)=>{directory=await nativeOpen(...args);const read=directory.read.bind(directory);directory.read=async()=>{reads++;return read();};return directory;},
  lstat:async(entry,...args)=>{if(entry!==folder)entryReads++;return nativeStat(entry,...args);},
  rm:async(...args)=>{removals++;return nativeRm(...args);}
 });
 const result=await pruneFileBackups(folder,{...options,maxEntries:2});
 assert.equal(result.complete,false);assert.equal(result.removed,0);assert.equal(removals,0);assert.equal(entryReads,0);assert.equal(reads,3);
 await assert.rejects(directory.read(),{code:'ERR_DIR_CLOSED'});
 // Use the original listing function after testing the cleanup boundary.
 fs.readdir=nativeRead;syncBuiltinESMExports();await contentsIntact(folder,12);
});

test('nonmatching names consume discovery slots without metadata reads',async t=>{
 const {folder}=await fixture(t,0);for(let i=0;i<8;i++)await fs.writeFile(path.join(folder,'notes-'+i+'.txt'),payload);
 const nativeStat=fs.lstat;let stats=0;
 hooks(t,{lstat:async(...args)=>{stats++;return nativeStat(...args);}});
 const result=await pruneFileBackups(folder,{...options,maxEntries:2});
 assert.deepEqual(result,{removed:0,bytes:0,kept:0,complete:false});assert.equal(stats,1);
 assert.equal((await fs.readdir(folder)).length,8);
});

for(const count of [0,3])test('an exactly sufficient discovery limit permits the complete age pass: '+count,async t=>{
 const {folder}=await fixture(t,count),nativeOpen=fs.opendir;let directory;
 hooks(t,{opendir:async(...args)=>(directory=await nativeOpen(...args))});
 const result=await pruneFileBackups(folder,{...options,maxEntries:count});
 assert.deepEqual(result,{removed:count,bytes:count*Buffer.byteLength(payload),kept:0,complete:true});
 assert.deepEqual(await fs.readdir(folder),[]);await assert.rejects(directory.read(),{code:'ERR_DIR_CLOSED'});
});

for(const value of [NaN,Infinity,-1,1.5,200001])test('invalid discovery limit fails closed: '+value,async t=>{
 const {folder}=await fixture(t,1);
 const result=await pruneFileBackups(folder,{...options,maxEntries:value});
 assert.equal(result.complete,false);assert.equal(result.removed,0);await contentsIntact(folder,1);
});
for(const value of [NaN,Infinity,-1,0,15001])test('invalid or zero time budget starts no cleanup: '+value,async t=>{
 const {folder}=await fixture(t,1);
 const result=await pruneFileBackups(folder,{...options,maxMs:value});
 assert.equal(result.complete,false);assert.equal(result.removed,0);await contentsIntact(folder,1);
});

for(const stage of ['read','close','inventory state','inventory size','inventory validation'])test('pre-deletion '+stage+' failure keeps the entire inventory',async t=>{
 const {folder}=await fixture(t,3),nativeOpen=fs.opendir,nativeStat=fs.lstat,nativeRm=fs.rm;
 let directory,reads=0,bigReads=0,numberReads=0,removals=0;
 hooks(t,{
  opendir:async(...args)=>{
   directory=await nativeOpen(...args);
   const read=directory.read.bind(directory),close=directory.close.bind(directory);
   directory.read=async()=>{if(++reads===2&&stage==='read')throw Error('injected directory read failure');return read();};
   directory.close=async()=>{await close();if(stage==='close')throw Error('injected directory close failure');};
   return directory;
  },
  lstat:async(entry,opts)=>{
   if(entry!==folder){
    if(opts?.bigint){bigReads++;if((stage==='inventory state'&&bigReads===2)||(stage==='inventory validation'&&bigReads===4))throw Error('injected state failure');}
    if(!opts?.bigint&&++numberReads===2&&stage==='inventory size')throw Error('injected size failure');
   }
   return nativeStat(entry,opts);
  },
  rm:async(...args)=>{removals++;return nativeRm(...args);}
 });
 const result=await pruneFileBackups(folder,options);
 assert.equal(result.complete,false);assert.equal(result.removed,0);assert.equal(removals,0);
 assert.ok(directory,'streaming directory must be opened');await assert.rejects(directory.read(),{code:'ERR_DIR_CLOSED'});
 await contentsIntact(folder,3);
});

for(const stage of ['root','open','discovery read','discovery close','state read','size read','activity','admission root','admission read','last admission read','deletion root','deletion state','last cap read'])test('one deadline stops new work after '+stage,async t=>{
 const {folder}=await fixture(t,3),nativeOpen=fs.opendir,nativeStat=fs.lstat,nativeReal=fs.realpath,nativeRm=fs.rm;
 let clock=1000,expired=false,rootReads=0,entryBig=0,entryNumber=0,dirReads=0,activityCalls=0,operationsAfterExpiry=0,removals=0,directory;
 const check=()=>{if(expired)operationsAfterExpiry++;};
 const expire=()=>{expired=true;clock=1010;};
 t.mock.method(performance,'now',()=>clock);
 hooks(t,{
  opendir:async(...args)=>{
   check();directory=await nativeOpen(...args);
   const read=directory.read.bind(directory),close=directory.close.bind(directory);
   directory.read=async()=>{check();const value=await read();if(++dirReads===1&&stage==='discovery read')expire();return value;};
   // Closing remains required even after time expires.
   directory.close=async()=>{await close();if(stage==='discovery close')expire();};
   if(stage==='open')expire();return directory;
  },
  realpath:async(...args)=>{check();return nativeReal(...args);},
  lstat:async(entry,opts)=>{
   check();const info=await nativeStat(entry,opts);
   if(entry===folder){
    rootReads++;if((rootReads===1&&stage==='root')||(rootReads===2&&stage==='admission root')||(rootReads===3&&stage==='deletion root'))expire();
   }else if(opts?.bigint){
    entryBig++;if((entryBig===1&&stage==='state read')||(entryBig===4&&stage==='admission read')||(entryBig===6&&stage==='last admission read')||(entryBig===7&&stage==='deletion state')||(entryBig===9&&stage==='last cap read'))expire();
   }else{entryNumber++;if(entryNumber===1&&stage==='size read')expire();}
   return info;
  },
  rm:async(...args)=>{check();removals++;return nativeRm(...args);}
 });
 const result=await pruneFileBackups(folder,{...options,maxMs:10,maxAgeDays:stage==='last cap read'?200:90,maxBytes:stage==='last cap read'?0:Infinity,activity:info=>{if(++activityCalls===1&&stage==='activity')expire();return info.mtimeMs;}});
 t.diagnostic(JSON.stringify({stage,result,rootReads,entryBig,entryNumber,dirReads,operationsAfterExpiry,removals}));
 assert.equal(expired,true);assert.equal(result.complete,false);assert.equal(result.removed,0);assert.equal(removals,0);assert.equal(operationsAfterExpiry,0);
 if(directory)await assert.rejects(directory.read(),{code:'ERR_DIR_CLOSED'});
 await contentsIntact(folder,3);
});

test('a removal already started before expiry is accounted, then the pass stops',async t=>{
 const {folder}=await fixture(t,3),nativeRm=fs.rm;let clock=1000,removals=0;t.mock.method(performance,'now',()=>clock);
 hooks(t,{rm:async(...args)=>{removals++;const result=await nativeRm(...args);clock=1010;return result;}});
 const result=await pruneFileBackups(folder,{...options,maxMs:10});
 assert.equal(removals,1);assert.deepEqual(result,{removed:1,bytes:Buffer.byteLength(payload),kept:2,complete:false});
 assert.deepEqual((await fs.readdir(folder)).sort(),[name(1),name(2)]);
});

test('discovery is closed before file admission so Windows root identity checks remain exercisable',async t=>{
 const {folder}=await fixture(t,1),nativeOpen=fs.opendir,nativeStat=fs.lstat;let closed=false;
 hooks(t,{opendir:async(...args)=>{const directory=await nativeOpen(...args),close=directory.close.bind(directory);directory.close=async()=>{await close();closed=true;};return directory;},
  lstat:async(entry,...args)=>{if(entry!==folder)assert.equal(closed,true);return nativeStat(entry,...args);}
 });
 const result=await pruneFileBackups(folder,options);assert.equal(result.removed,1);assert.equal(closed,true);
});

test('DiskGuard propagates incomplete backup discovery to cleanup status',async t=>{
 const {root,folder}=await fixture(t,2),nativeOpen=fs.opendir;
 hooks(t,{opendir:async(entry,...args)=>{
  const directory=await nativeOpen(entry,...args);if(entry!==folder)return directory;
  const read=directory.read.bind(directory);let calls=0;directory.read=async()=>{if(++calls===2)throw Error('injected read failure');return read();};return directory;
 }});
 const guard=new DiskGuard({dataDir:root,now:()=>NOW+200*DAY}),result=await guard.cleanup();
 assert.equal(result.backupsComplete,false);assert.equal(result.removed,0);assert.equal((await guard.status()).lastCleanup.backupsComplete,false);
 await contentsIntact(folder,2);
});
