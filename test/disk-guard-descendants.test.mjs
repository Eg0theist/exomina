import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,lstat,readdir} from 'node:fs/promises';
import {writeFileSync,utimesSync,lstatSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {pruneTemporaryFiles} from '../desktop/disk-guard.mjs';

const DAY=86400000,original='Measured synthetic contents.';
const state=info=>['dev','ino','mode','size','mtimeNs','ctimeNs','birthtimeNs'].map(key=>String(info[key]));
async function fixture(t){
 const root=await mkdtemp(path.join(os.tmpdir(),'exomina-disk-descendants-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const bundle=path.join(root,'bundle'),deep=path.join(bundle,'deep','deeper'),file=path.join(deep,'work.tmp');
 await mkdir(deep,{recursive:true});await writeFile(file,original);
 return {root,bundle,deep,file};
}

for(const mode of ['longer write','same-size write'])test(`temporary cleanup retains a deep descendant changed by ${mode}`,async t=>{
 const {root,bundle,deep,file}=await fixture(t),directories=[root,bundle,path.dirname(deep),deep];
 const before=await lstat(file,{bigint:true}),expected=mode==='same-size write'?'Modified synthetic contents.':'New synthetic work: preserve every byte, including this extra content.';
 let changed=false,changeError=null,dirsBefore,dirsAfter;
 const result=await pruneTemporaryFiles(root,{now:Date.now()+200*DAY,activity:info=>{
  if(info.isFile()&&!changed){try{
   dirsBefore=directories.map(dir=>state(lstatSync(dir,{bigint:true})));
   writeFileSync(file,expected);utimesSync(file,info.atime,new Date(info.mtimeMs+DAY));
   dirsAfter=directories.map(dir=>state(lstatSync(dir,{bigint:true})));changed=true;
  }catch(error){changeError={code:error.code,message:error.message};throw error;}}
  return Math.max(info.mtimeMs,info.birthtimeMs||0);
 }});
 const after=await lstat(file,{bigint:true}).catch(()=>null),contents=await readFile(file,'utf8').catch(()=>null);
 t.diagnostic(JSON.stringify({mode,result,changed,changeError,directoriesUnchanged:JSON.stringify(dirsBefore)===JSON.stringify(dirsAfter),contents}));
 assert.equal(changed,true);assert.equal(changeError,null);assert.deepEqual(dirsAfter,dirsBefore);
 assert.equal(result.removed,0);assert.equal(result.bytes,0);assert.equal(result.kept,1);assert.equal(result.complete,false);
 assert.equal(contents,expected);assert.ok(after);assert.equal(after.dev,before.dev);assert.equal(after.ino,before.ino);
 assert.notEqual(after.mtimeNs,before.mtimeNs);
 if(mode==='same-size write')assert.equal(after.size,before.size);
});

test('an unchanged deep bundle is removed with an exactly sufficient discovery budget',async t=>{
 const {root}=await fixture(t);
 const result=await pruneTemporaryFiles(root,{now:Date.now()+200*DAY,maxEntries:4});
 assert.deepEqual(result,{removed:1,bytes:Buffer.byteLength(original),kept:0,complete:true});
 assert.deepEqual(await readdir(root),[]);
});

// Mutation of an earlier child must survive even when its own measurement and
// callback have already finished. Choose by observed size, not directory order.
test('a later sibling measurement cannot hide a write to an earlier deep file',async t=>{
 const {root,bundle,deep,file}=await fixture(t),other=path.join(deep,'other.tmp');
 const otherContent='Second measured synthetic file.';await writeFile(other,otherContent);
 const directories=[root,bundle,path.dirname(deep),deep];let seen=0,target,before,expected,dirsBefore,dirsAfter;
 const result=await pruneTemporaryFiles(root,{now:Date.now()+200*DAY,activity:info=>{
  if(info.isFile()){
   seen++;
   if(seen===1){
    target=info.size===Buffer.byteLength(original)?file:other;
    before=lstatSync(target,{bigint:true});expected='x'.repeat(Number(before.size));
   }else if(seen===2){
    dirsBefore=directories.map(dir=>state(lstatSync(dir,{bigint:true})));
    writeFileSync(target,expected);utimesSync(target,new Date(),new Date(Number(before.mtimeMs)+DAY));
    dirsAfter=directories.map(dir=>state(lstatSync(dir,{bigint:true})));
   }
  }
  return Math.max(info.mtimeMs,info.birthtimeMs||0);
 }});
 const after=await lstat(target,{bigint:true}).catch(()=>null),contents=await readFile(target,'utf8').catch(()=>null);
 t.diagnostic(JSON.stringify({result,seen,directoriesUnchanged:JSON.stringify(dirsBefore)===JSON.stringify(dirsAfter),contents}));
 assert.equal(seen,2);assert.deepEqual(dirsAfter,dirsBefore);
 assert.deepEqual(result,{removed:0,bytes:0,kept:1,complete:false});assert.equal(contents,expected);
 assert.ok(after);assert.equal(after.ino,before.ino);assert.equal(after.size,before.size);assert.notEqual(after.mtimeNs,before.mtimeNs);
 assert.equal(await readFile(target===file?other:file,'utf8'),target===file?otherContent:original);
});
