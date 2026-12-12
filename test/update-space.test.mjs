import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {measureUpdatePackage} from '../desktop/update-space.mjs';

async function fixture(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-update-measure-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));return root;}
async function withFs(replacements,work){
 const saved=Object.fromEntries(Object.keys(replacements).map(key=>[key,fs[key]]));Object.assign(fs,replacements);
 try{return await work();}finally{Object.assign(fs,saved);}
}
const changed=(info,overrides)=>Object.assign(Object.create(Object.getPrototypeOf(info)),info,overrides);
function directories(nativeOpen,{failRead=false,failClose=false}={}){
 const stats={open:0,closed:0,active:0,peak:0};
 return {stats,async opendir(...args){
  const dir=await nativeOpen(...args);stats.open++;stats.active++;stats.peak=Math.max(stats.peak,stats.active);
  return {async read(){if(failRead)throw Error('Synthetic directory read failure');return dir.read();},async close(){await dir.close();stats.closed++;stats.active--;if(failClose)throw Error('Synthetic directory close failure');}};
 }};
}

test('physical package measurement counts nested archive and unpacked bytes exactly once',async t=>{
 const root=await fixture(t);await fs.mkdir(path.join(root,'resources','app.asar.unpacked'),{recursive:true});
 for(const [name,text]of [['Exomina.exe','exe'],['resources/app.asar','archive'],['resources/app.asar.unpacked/Ω.node','native']])await fs.writeFile(path.join(root,name),text);
 const tracker=directories(fs.opendir);const result=await withFs({opendir:tracker.opendir},()=>measureUpdatePackage(root));
 assert.deepEqual(result,{bytes:16,complete:true});assert.equal(tracker.stats.peak,1);assert.equal(tracker.stats.active,0);assert.equal(tracker.stats.closed,3);
});

test('empty package directories are complete but absent and file roots are unknown',async t=>{
 const root=await fixture(t);assert.deepEqual(await measureUpdatePackage(root,{maxEntries:0}),{bytes:0,complete:true});
 assert.deepEqual(await measureUpdatePackage(path.join(root,'missing')),{bytes:0,complete:false});
 const file=path.join(root,'file');await fs.writeFile(file,'value');assert.deepEqual(await measureUpdatePackage(file),{bytes:0,complete:false});
});

for(const limit of [0,1,2,3])test('entry limit '+limit+' distinguishes a partial inventory from exact completion',async t=>{
 const root=await fixture(t);await fs.writeFile(path.join(root,'one'),'123');await fs.writeFile(path.join(root,'two'),'4567');
 const tracker=directories(fs.opendir),nativeStat=fs.lstat;let childReads=0;
 const result=await withFs({opendir:tracker.opendir,lstat:async(file,...args)=>{if(path.dirname(file)===root)childReads++;return nativeStat(file,...args);}},()=>measureUpdatePackage(root,{maxEntries:limit}));
 assert.equal(result.complete,limit>=2);assert.equal(childReads,Math.min(2,limit));assert.equal(tracker.stats.active,0);
 if(limit>=2)assert.equal(result.bytes,7);else if(limit===0)assert.equal(result.bytes,0);else assert.ok([3,4].includes(result.bytes));
});

test('invalid budgets perform no filesystem work and cannot raise the entry ceiling',async t=>{
 const root=await fixture(t);await withFs({lstat:async()=>assert.fail('invalid budget read filesystem')},async()=>{
  for(const maxEntries of [-1,1.5,Infinity,200001])assert.deepEqual(await measureUpdatePackage(root,{maxEntries}),{bytes:0,complete:false});
 });
});

for(const phase of ['read','close'])test('directory '+phase+' failure closes owned handles and stops the scan',async t=>{
 const root=await fixture(t);await fs.mkdir(path.join(root,'nested'));await fs.writeFile(path.join(root,'nested','child'),'value');
 const tracker=directories(fs.opendir,{failRead:phase==='read',failClose:phase==='close'});
 const result=await withFs({opendir:tracker.opendir},()=>measureUpdatePackage(root));
 assert.equal(result.complete,false);assert.equal(tracker.stats.active,0);assert.equal(tracker.stats.open,1);assert.equal(tracker.stats.closed,1);
});

for(const kind of ['link','special','oversize','unreadable'])test('a '+kind+' child cannot be silently omitted from a complete update estimate',async t=>{
 const root=await fixture(t),file=path.join(root,'child');await fs.writeFile(file,'value');const nativeStat=fs.lstat;
 const result=await withFs({lstat:async(entry,...args)=>{
  const info=await nativeStat(entry,...args);if(entry!==file)return info;
  if(kind==='unreadable')throw Object.assign(Error('Synthetic denied read'),{code:'EACCES'});
  return changed(info,kind==='link'?{isSymbolicLink:()=>true}:kind==='special'?{isFile:()=>false}:{size:2n**54n});
 }},()=>measureUpdatePackage(root));
 assert.deepEqual(result,{bytes:0,complete:false});
});

test('observed queued-directory replacement is rejected before opening it',async t=>{
 const root=await fixture(t),nested=path.join(root,'nested');await fs.mkdir(nested);await fs.writeFile(path.join(nested,'child'),'value');
 const nativeStat=fs.lstat,tracker=directories(fs.opendir);let reads=0;
 const result=await withFs({opendir:tracker.opendir,lstat:async(file,...args)=>{const info=await nativeStat(file,...args);return file===nested&&++reads>1?changed(info,{ino:info.ino+1n}):info;}},()=>measureUpdatePackage(root));
 assert.equal(result.complete,false);assert.equal(tracker.stats.open,1);assert.equal(tracker.stats.active,0);
});

test('observed root replacement before publication cannot yield a complete total',async t=>{
 const root=await fixture(t);await fs.writeFile(path.join(root,'child'),'value');const nativeStat=fs.lstat;let reads=0;
 const result=await withFs({lstat:async(file,...args)=>{const info=await nativeStat(file,...args);return file===root&&++reads>=3?changed(info,{ino:info.ino+1n}):info;}},()=>measureUpdatePackage(root));
 assert.deepEqual(result,{bytes:5,complete:false});
});
