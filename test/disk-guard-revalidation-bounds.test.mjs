import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import path from 'node:path';
import os from 'node:os';
import {pruneTemporaryFiles} from '../desktop/disk-guard.mjs';

const DAY=86400000,payload='Synthetic bounded revalidation payload.';
async function fixture(t,shape){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-revalidation-bounds-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const bundle=path.join(root,'bundle');await fs.mkdir(bundle);
 const files=[];let parent=bundle,descendants=0;
 for(let index=0;index<(shape==='wide'?128:24);index++){
  if(shape==='deep'){parent=path.join(parent,'d');await fs.mkdir(parent);descendants++;}
  const file=path.join(parent,`${index}.tmp`);await fs.writeFile(file,payload);files.push(file);descendants++;
 }
 return {root,bundle,files,descendants};
}

for(const shape of ['wide','deep'])for(const boundary of ['unchanged','midway','last read','root read'])test(`${shape} bundle revalidation: ${boundary}`,async t=>{
 const {root,bundle,files,descendants}=await fixture(t,shape),nativeLstat=fs.lstat,nativeRm=fs.rm;
 const counts=new Map();let validationReads=0,rootReads=0,deleteCalls=0,clock=1000,readsAfterExpiration=0;
 const expireAt=boundary==='midway'?3:boundary==='last read'?descendants:Infinity;
 fs.lstat=async(entry,options)=>{
  if(clock>1010)readsAfterExpiration++;
  const info=await nativeLstat(entry,options);
  if(options?.bigint&&entry===root&&++rootReads===2&&boundary==='root read')clock=1011;
  if(options?.bigint&&entry!==root&&entry!==bundle){
   const count=(counts.get(entry)||0)+1;counts.set(entry,count);
   if(count===2){validationReads++;if(validationReads===expireAt)clock=1011;}
  }
  return info;
 };
 fs.rm=async(...args)=>{deleteCalls++;return nativeRm(...args);};
 syncBuiltinESMExports();
 t.mock.method(Date,'now',()=>clock);
 let result;
 try{result=await pruneTemporaryFiles(root,{now:Date.parse('2027-11-09')+200*DAY,maxMs:10,maxEntries:descendants+1});}
 finally{fs.lstat=nativeLstat;fs.rm=nativeRm;syncBuiltinESMExports();}
 t.diagnostic(JSON.stringify({shape,boundary,descendants,validationReads,deleteCalls,readsAfterExpiration,result}));
 assert.equal(counts.size,descendants);
 if(boundary==='unchanged'){
  assert.equal(validationReads,descendants);assert.equal(deleteCalls,1);
  assert.deepEqual(result,{removed:1,bytes:files.length*Buffer.byteLength(payload),kept:0,complete:true});
  assert.deepEqual(await fs.readdir(root),[]);
 }else{
  assert.equal(validationReads,boundary==='root read'?descendants:expireAt);assert.equal(deleteCalls,0);assert.equal(readsAfterExpiration,0);
  assert.deepEqual(result,{removed:0,bytes:0,kept:1,complete:false});
  for(const file of files)assert.equal(await fs.readFile(file,'utf8'),payload);
 }
});

