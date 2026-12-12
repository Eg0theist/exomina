// Direct production imports. UI feedback is exercised in disk-usage-rendered.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {DiskGuard,measureUsageFolder as folderBytes} from '../desktop/disk-guard.mjs';

async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-usage-accuracy-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const assets=path.join(root,'assets'),chat=path.join(root,'chat-memory');
 await fs.mkdir(assets);await fs.mkdir(chat);
 await fs.writeFile(path.join(assets,'known.bin'),Buffer.alloc(2048,1));
 await fs.writeFile(path.join(assets,'other.bin'),Buffer.alloc(4096,2));
 await fs.writeFile(path.join(chat,'known.bin'),Buffer.alloc(1024,3));
 return {root,assets,chat};
}
async function withFs(replacements,run){
 const originals=Object.fromEntries(Object.keys(replacements).map(key=>[key,fs[key]]));
 Object.assign(fs,replacements);syncBuiltinESMExports();
 try{return await run();}finally{Object.assign(fs,originals);syncBuiltinESMExports();}
}
const failure=code=>Object.assign(Error('Synthetic read failure; private path must not enter feedback'),code?{code}:{});
const guard=root=>new DiskGuard({dataDir:root});
const row=(usage,name)=>usage.folders.find(item=>item.name===name);

test('absent optional folders, empty folders and zero-byte files remain completely measured',async t=>{
 const {root}=await fixture(t),empty=path.join(root,'empty'),zero=path.join(root,'zero');await fs.mkdir(empty);await fs.writeFile(zero,'');
 for(const location of [path.join(root,'absent'),empty,zero])assert.deepEqual(await folderBytes(location),{bytes:0,complete:true});
});

for(const code of ['EACCES','EPERM','EIO','ENOTDIR',undefined])test('a root metadata failure is unknown rather than an empty folder: '+(code||'no code'),async t=>{
 const {assets}=await fixture(t),nativeStat=fs.lstat,nativeOpen=fs.opendir;let opens=0;
 await withFs({lstat:async(entry,...args)=>{if(entry===assets)throw failure(code);return nativeStat(entry,...args);},opendir:async(...args)=>{opens++;return nativeOpen(...args);}},async()=>{
  assert.deepEqual(await folderBytes(assets),{bytes:0,complete:false});assert.equal(opens,0);
 });
});

test('library measurement marks an unreadable group and retains a healthy sibling',async t=>{
 const {root,assets}=await fixture(t),nativeStat=fs.lstat;
 const usage=await withFs({lstat:async(entry,...args)=>{if(entry===assets)throw failure('EACCES');return nativeStat(entry,...args);}},()=>guard(root).usage());
 assert.equal(usage.complete,false);assert.equal(row(usage,'assets').complete,false);assert.equal(row(usage,'assets').bytes,0);
 assert.equal(row(usage,'chat-memory').bytes,1024);assert.equal(row(usage,'chat-memory').complete,true);
 assert.doesNotMatch(JSON.stringify(usage),/Synthetic read failure|private path|EACCES/);
});

test('an unreadable root directory is incomplete even when no bytes could be measured',async t=>{
 const {root,assets}=await fixture(t),nativeOpen=fs.opendir;
 const usage=await withFs({opendir:async(entry,...args)=>{if(entry===assets)throw failure('EPERM');return nativeOpen(entry,...args);}},()=>guard(root).usage());
 assert.equal(usage.complete,false);assert.equal(row(usage,'assets').bytes,0);assert.equal(row(usage,'assets').complete,false);
 assert.equal(row(usage,'chat-memory').bytes,1024);
});

for(const code of ['EACCES','ENOENT'])test('a child metadata '+code+' failure preserves successfully measured bytes',async t=>{
 const {root,assets}=await fixture(t),nativeStat=fs.lstat;
 const usage=await withFs({lstat:async(entry,...args)=>{if(entry===path.join(assets,'other.bin'))throw failure(code);return nativeStat(entry,...args);}},()=>guard(root).usage());
 assert.equal(row(usage,'assets').bytes,2048);assert.equal(row(usage,'assets').complete,false);assert.equal(row(usage,'chat-memory').bytes,1024);assert.equal(usage.complete,false);
});

test('a directory read failure preserves prior bytes and closes the directory',async t=>{
 const {root,assets}=await fixture(t),nativeOpen=fs.opendir;let directory;
 const usage=await withFs({opendir:async(entry,...args)=>{
  const value=await nativeOpen(entry,...args);if(entry!==assets)return value;
  directory=value;const read=value.read.bind(value);let count=0;
  value.read=async()=>{if(count++===1)throw failure('EIO');return read();};return value;
 }},()=>guard(root).usage());
 const measured=row(usage,'assets');assert.equal(measured.complete,false);assert.ok([2048,4096].includes(measured.bytes));
 // The injected read wrapper is restored before checking the native handle.
 await assert.rejects(Object.getPrototypeOf(directory).read.call(directory),{code:'ERR_DIR_CLOSED'});
});

test('the existing entry limit yields qualified partial bytes',async t=>{
 const {assets}=await fixture(t),measured=await folderBytes(assets,{left:1});
 assert.equal(measured.complete,false);assert.ok([2048,4096].includes(measured.bytes));
});

test('all unmeasurable groups remain represented',async t=>{
 const {root}=await fixture(t),nativeStat=fs.lstat;
 const usage=await withFs({lstat:async(entry,...args)=>{if(path.dirname(entry)===root)throw failure('EACCES');return nativeStat(entry,...args);}},()=>guard(root).usage());
 assert.equal(usage.complete,false);assert.equal(usage.folders.length,8);assert.ok(usage.folders.every(item=>item.complete===false&&item.bytes===0));
});

test('an explicit later measurement replaces an incomplete result with complete sizes',async t=>{
 const {root,assets}=await fixture(t),nativeStat=fs.lstat,disk=guard(root);
 const failed=await withFs({lstat:async(entry,...args)=>{if(entry===assets)throw failure('EACCES');return nativeStat(entry,...args);}},()=>disk.usage());
 assert.equal(failed.complete,false);
 const recovered=await disk.usage();assert.equal(recovered.complete,true);assert.equal(row(recovered,'assets').bytes,6144);
});

test('healthy sizes, ordering and group classifications are preserved',async t=>{
 const {root}=await fixture(t),usage=await guard(root).usage();assert.equal(usage.complete,true);
 assert.deepEqual(usage.folders.filter(item=>item.bytes>0).map(({name,bytes})=>({name,bytes})),[{name:'assets',bytes:6144},{name:'chat-memory',bytes:1024}]);
 assert.equal(row(usage,'assets').disposable,false);assert.equal(row(usage,'runtime-tmp').disposable,true);
 assert.ok(usage.folders.filter(item=>item.bytes===0).every(item=>item.complete===true));
});

test('ordinary directory links are not followed during measurement',async t=>{
 const {root,assets}=await fixture(t),target=path.join(root,'outside');await fs.mkdir(target);await fs.writeFile(path.join(target,'preserve'),'Synthetic separate project.');
 await fs.symlink(target,path.join(assets,'link'),process.platform==='win32'?'junction':'dir');
 assert.deepEqual(await folderBytes(assets),{bytes:6144,complete:true});
});

test('read-only size reporting starts no cleanup and does not mutate fixture content',async t=>{
 const {root,assets,chat}=await fixture(t);let mutations=0;
 const files=[path.join(assets,'known.bin'),path.join(assets,'other.bin'),path.join(chat,'known.bin')],before=await Promise.all(files.map(file=>fs.readFile(file)));
 const replacements=Object.fromEntries(['rm','writeFile','mkdir','unlink','rmdir','rename'].map(name=>[name,async()=>{mutations++;throw Error('Unexpected mutation');}]));
 const disk=guard(root);disk.cleanup=()=>{throw Error('Unexpected cleanup');};
 const usage=await withFs(replacements,()=>disk.usage());assert.equal(usage.complete,true);assert.equal(mutations,0);
 assert.deepEqual(await Promise.all(files.map(file=>fs.readFile(file))),before);
});
