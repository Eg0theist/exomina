import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {performance} from 'node:perf_hooks';
import os from 'node:os';
import path from 'node:path';
import {DiskGuard,measureUsageFolder as folderBytes,folderBytes as genericFolderBytes} from '../desktop/disk-guard.mjs';

async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-disk-usage-bounds-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 for(const relative of ['assets/deep/inner/leaf','chat-memory','runtime-tmp'])await fs.mkdir(path.join(root,relative),{recursive:true});
 for(const [relative,text] of [['assets/deep/inner/leaf/a','asset'],['chat-memory/a','chat'],['runtime-tmp/a','temporary']])await fs.writeFile(path.join(root,relative),text);
 return root;
}
async function withFs(replacements,work){
 const saved=Object.fromEntries(Object.keys(replacements).map(key=>[key,fs[key]]));
 Object.assign(fs,replacements);syncBuiltinESMExports();
 try{return await work();}finally{Object.assign(fs,saved);syncBuiltinESMExports();}
}
function trackDirectories(nativeOpen,{afterRead=()=>{},closeFailure=false}={}){
 const stats={active:0,peak:0,opened:0,closed:0,reads:0};
 const opendir=async(...args)=>{
  const dir=await nativeOpen(...args);stats.active++;stats.opened++;stats.peak=Math.max(stats.peak,stats.active);let closed=false;
  const wrapper={
   async read(){const result=await dir.read();stats.reads++;afterRead(result,args[0]);return result;},
   async close(){if(closed)return;closed=true;await dir.close();stats.active--;stats.closed++;if(closeFailure)throw Error('Synthetic close failure');},
   async *[Symbol.asyncIterator](){try{for(;;){const item=await wrapper.read();if(!item)break;yield item;}}finally{await wrapper.close();}}
  };
  return wrapper;
 };
 return {stats,opendir};
}

test('a deep read-only usage scan holds at most one directory handle',async t=>{
 const root=await fixture(t),tracker=trackDirectories(fs.opendir);
 const result=await withFs({opendir:tracker.opendir},()=>folderBytes(path.join(root,'assets')));
 assert.deepEqual(result,{bytes:5,complete:true});
 assert.equal(tracker.stats.active,0);assert.equal(tracker.stats.opened,4);assert.equal(tracker.stats.peak,1);
});

test('the default whole-library measurement stops new IO after its five-second budget',async t=>{
 const root=await fixture(t);let clock=0,lateCalls=0;
 t.mock.method(performance,'now',()=>clock);
 const nativeStat=fs.lstat,nativeOpen=fs.opendir;
 const result=await withFs({
  lstat:async(file,...args)=>{if(clock>=5000)lateCalls++;const result=await nativeStat(file,...args);if(path.basename(file)==='a')clock=5001;return result;},
  opendir:async(...args)=>{if(clock>=5000)lateCalls++;return nativeOpen(...args);}
 },()=>new DiskGuard({dataDir:root}).usage());
 assert.equal(lateCalls,0,'no later root/stat/open after the in-flight operation reaches the deadline');
 assert.equal(result.complete,false);
 assert.equal(result.folders.find(item=>item.name==='assets').complete,false);
 assert.equal(result.folders.find(item=>item.name==='runtime-tmp').complete,false);
});

test('zero entry budget does not open a directory or read its children',async t=>{
 const root=await fixture(t),tracker=trackDirectories(fs.opendir);
 const result=await withFs({opendir:tracker.opendir},()=>folderBytes(path.join(root,'assets'),{left:0}));
 assert.deepEqual(result,{bytes:0,complete:false});assert.equal(tracker.stats.opened,0);
});

test('a deadline crossed by directory read closes it and prevents child metadata work',async t=>{
 const root=await fixture(t);let clock=0,childStats=0;
 t.mock.method(performance,'now',()=>clock);
 const nativeStat=fs.lstat,tracker=trackDirectories(fs.opendir,{afterRead:item=>{if(item)clock=5001;}});
 const result=await withFs({opendir:tracker.opendir,lstat:async(file,...args)=>{if(path.dirname(file)===path.join(root,'assets'))childStats++;return nativeStat(file,...args);}},()=>folderBytes(path.join(root,'assets')));
 assert.deepEqual(result,{bytes:0,complete:false});assert.equal(childStats,0);assert.equal(tracker.stats.active,0);assert.equal(tracker.stats.reads,1);
});

test('a close failure stops subsequent directories in the shared library scan',async t=>{
 const root=await fixture(t),tracker=trackDirectories(fs.opendir,{closeFailure:true});
 const result=await withFs({opendir:tracker.opendir},()=>new DiskGuard({dataDir:root}).usage());
 assert.equal(result.complete,false);assert.equal(tracker.stats.opened,1);
 assert.equal(result.folders.find(item=>item.name==='assets').complete,false);
});

for(const maxEntries of [1,2,3])test('entry budget '+maxEntries+' admits only bounded metadata and allows exact EOF',async t=>{
 const root=await fixture(t),flat=path.join(root,'flat');await fs.mkdir(flat);
 await fs.writeFile(path.join(flat,'one'),'123');await fs.writeFile(path.join(flat,'two'),'4567');
 const tracker=trackDirectories(fs.opendir),nativeStat=fs.lstat;let children=0;
 const result=await withFs({opendir:tracker.opendir,lstat:async(file,...args)=>{if(path.dirname(file)===flat)children++;return nativeStat(file,...args);}},()=>folderBytes(flat,{left:maxEntries}));
 assert.equal(children,Math.min(maxEntries,2));assert.equal(result.complete,maxEntries>=2);
 assert.equal(tracker.stats.reads,maxEntries===1?2:3);assert.equal(tracker.stats.active,0);
 if(maxEntries>=2)assert.equal(result.bytes,7);else assert.ok([3,4].includes(result.bytes));
});

test('queued directories cannot open after the shared entry cap',async t=>{
 const root=await fixture(t),tracker=trackDirectories(fs.opendir);
 const result=await withFs({opendir:tracker.opendir},()=>folderBytes(path.join(root,'assets'),{left:1}));
 assert.deepEqual(result,{bytes:0,complete:false});assert.equal(tracker.stats.opened,1);assert.equal(tracker.stats.active,0);
});

for(const at of ['root','open','file','close'])test('deadline crossed during '+at+' keeps accepted bytes and closes acquired handles',async t=>{
 const root=await fixture(t),flat=path.join(root,'flat');await fs.mkdir(flat);await fs.writeFile(path.join(flat,'one'),'123');await fs.writeFile(path.join(flat,'two'),'4567');
 let clock=0,files=0,lateCalls=0;t.mock.method(performance,'now',()=>clock);
 const nativeStat=fs.lstat,tracker=trackDirectories(fs.opendir);
 const result=await withFs({
  lstat:async(file,...args)=>{if(clock>=5000)lateCalls++;const value=await nativeStat(file,...args);if(at==='root'&&file===flat)clock=5000;if(at==='file'&&path.dirname(file)===flat&&++files===2)clock=5000;return value;},
  opendir:async(...args)=>{if(clock>=5000)lateCalls++;const value=await tracker.opendir(...args);if(at==='open')clock=5000;if(at==='close'){const close=value.close;value.close=async()=>{await close();clock=5000;};}return value;}
 },()=>folderBytes(flat));
 assert.equal(result.complete,false);assert.equal(lateCalls,0);assert.equal(tracker.stats.active,0);
 if(at==='file')assert.ok([3,4].includes(result.bytes));else assert.equal(result.bytes,at==='close'?7:0);
});

test('directory read and close failures retain already measured bytes',async t=>{
 const root=await fixture(t),flat=path.join(root,'flat');await fs.mkdir(flat);await fs.writeFile(path.join(flat,'one'),'123');await fs.writeFile(path.join(flat,'two'),'4567');
 for(const failure of ['read','close']){
  const tracker=trackDirectories(fs.opendir,{closeFailure:failure==='close'});
  const result=await withFs({opendir:async(...args)=>{const dir=await tracker.opendir(...args);let reads=0;const read=dir.read;dir.read=async()=>{if(failure==='read'&&reads++===1)throw Error('Synthetic read failure');return read();};return dir;}},()=>folderBytes(flat));
  assert.equal(result.complete,false);assert.equal(tracker.stats.active,0);
  if(failure==='read')assert.ok([3,4].includes(result.bytes));else assert.equal(result.bytes,7);
 }
});

test('an observed queued-directory replacement is skipped before opening it',async t=>{
 const root=await fixture(t),target=path.join(root,'assets','deep'),nativeStat=fs.lstat,tracker=trackDirectories(fs.opendir);let reads=0;
 const result=await withFs({opendir:tracker.opendir,lstat:async(file,...args)=>{const value=await nativeStat(file,...args);if(file===target&&++reads===2)value.ino+=1n;return value;}},()=>folderBytes(path.join(root,'assets')));
 assert.deepEqual(result,{bytes:0,complete:false});assert.equal(tracker.stats.opened,1);
});

test('a wall-clock jump does not expire a monotonic usage scan',async t=>{
 const root=await fixture(t);let time=0;t.mock.method(Date,'now',()=>time+=100000);
 assert.deepEqual(await folderBytes(path.join(root,'assets')),{bytes:5,complete:true});
});

test('each explicit whole-library measurement has a fresh deadline',async t=>{
 const root=await fixture(t),guard=new DiskGuard({dataDir:root}),nativeStat=fs.lstat;let clock=0;t.mock.method(performance,'now',()=>clock);
 const first=await withFs({lstat:async(file,...args)=>{const result=await nativeStat(file,...args);clock=6000;return result;}},()=>guard.usage());
 assert.equal(first.complete,false);
 const second=await guard.usage();assert.equal(second.complete,true);assert.equal(second.folders.find(item=>item.name==='assets').bytes,5);
});


test('generic folder sizing used by updater retains its existing behavior',async t=>{
 const root=await fixture(t);let clock=0;t.mock.method(performance,'now',()=>clock+=6000);
 assert.deepEqual(await genericFolderBytes(path.join(root,'assets')),{bytes:5,complete:true});
 assert.deepEqual(await genericFolderBytes(path.join(root,'absent')),{bytes:0,complete:true});
});
