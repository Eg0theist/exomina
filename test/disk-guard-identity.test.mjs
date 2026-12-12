import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,lstat} from 'node:fs/promises';
import {renameSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {pruneTemporaryFiles,pruneFileBackups} from '../desktop/disk-guard.mjs';

const DAY=86400000,originalContent='Measured synthetic contents.',replacementContent='Unmeasured replacement: keep these bytes.';
async function fixture(t){const root=await mkdtemp(path.join(os.tmpdir(),'exomina-disk-identity-'));t.after(()=>rm(root,{recursive:true,force:true}));return root;}
const identity=info=>`${info.dev}:${info.ino}`;

for(const [label,prune,folderName,fileName] of [
 ['temporary',pruneTemporaryFiles,'runtime-tmp','old.tmp'],
 ['backup',pruneFileBackups,'file-backups','12345678-1234-1234-1234-123456789abc.bak'],
]){
 // An open temp-child directory prevented the ancestor rename on Windows.
 // The recorded experiment could not exercise that replacement case.
 for(const mode of (label==='temporary'?['root']:['root','ancestor']))test(`${label} cleanup preserves a plain ${mode} replacement after measurement`,async t=>{
  const root=await fixture(t),admitted=path.join(root,'admitted'),original=path.join(root,'original'),replacement=path.join(root,'replacement');
  const suffix=mode==='root'?'':folderName;
  const folder=path.join(admitted,suffix),oldFolder=path.join(original,suffix);
  await mkdir(folder,{recursive:true});await writeFile(path.join(folder,fileName),originalContent);
  await mkdir(path.join(replacement,suffix),{recursive:true});await writeFile(path.join(replacement,suffix,fileName),replacementContent);
  const before=await lstat(folder,{bigint:true});let swapped=false,swapError=null;
  const result=await prune(folder,{now:Date.now()+200*DAY,activity:info=>{
   if(!swapped){try{renameSync(admitted,original);renameSync(replacement,admitted);swapped=true;}catch(error){swapError={code:error.code,message:error.message};throw error;}}
   return Math.max(info.mtimeMs,info.birthtimeMs||0);
  }});
  const after=await lstat(folder,{bigint:true});
  t.diagnostic(JSON.stringify({mode,result,before:identity(before),after:identity(after),swapError}));
  assert.equal(swapped,true);assert.notEqual(identity(before),identity(after));
  assert.equal(after.isSymbolicLink(),false);assert.equal(after.isDirectory(),true);
  assert.equal(result.removed,0);assert.equal(result.bytes,0);assert.equal(result.complete,false);
  assert.equal(await readFile(path.join(oldFolder,fileName),'utf8'),originalContent);
  assert.equal(await readFile(path.join(folder,fileName),'utf8'),replacementContent);
 });
}
