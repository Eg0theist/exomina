import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,lstat} from 'node:fs/promises';
import {renameSync,writeFileSync,utimesSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {pruneTemporaryFiles,pruneFileBackups} from '../desktop/disk-guard.mjs';

const DAY=86400000,originalContent='Measured synthetic contents.',replacementContent='New synthetic work: preserve every byte, including this extra content.';
const identity=info=>`${info.dev}:${info.ino}`;
async function fixture(t){const root=await mkdtemp(path.join(os.tmpdir(),'exomina-disk-entry-'));t.after(()=>rm(root,{recursive:true,force:true}));return root;}

for(const [label,prune,name] of [
 ['temporary',pruneTemporaryFiles,'old.tmp'],
 ['backup',pruneFileBackups,'12345678-1234-1234-1234-123456789abc.bak'],
])for(const mode of ['replacement','in-place write','same-size write'])test(`${label} cleanup retains a measured file changed by ${mode}`,async t=>{
 const root=await fixture(t),folder=path.join(root,'cleanup'),entry=path.join(folder,name),original=path.join(root,'original'),incoming=path.join(root,'incoming');
 const expectedContent=mode==='same-size write'?'Modified synthetic contents.':replacementContent;
 await mkdir(folder);await writeFile(entry,originalContent);await writeFile(incoming,replacementContent);
 const rootBefore=await lstat(folder,{bigint:true}),before=await lstat(entry,{bigint:true});let changed=false,changeError=null;
 const result=await prune(folder,{now:Date.now()+200*DAY,activity:info=>{
  if(!changed){try{
   if(mode==='replacement'){renameSync(entry,original);renameSync(incoming,entry);}else{
    writeFileSync(entry,expectedContent);
    // Deterministic changed activity even on filesystems with coarse clocks.
    if(mode==='same-size write')utimesSync(entry,info.atime,new Date(info.mtimeMs+DAY));
   }
   changed=true;
  }catch(error){changeError={code:error.code,message:error.message};throw error;}}
  return Math.max(info.mtimeMs,info.birthtimeMs||0);
 }});
 const rootAfter=await lstat(folder,{bigint:true}),after=await lstat(entry,{bigint:true}).catch(()=>null);
 const contents=await readFile(entry,'utf8').catch(()=>null);
 t.diagnostic(JSON.stringify({mode,result,rootBefore:identity(rootBefore),rootAfter:identity(rootAfter),before:identity(before),after:after&&identity(after),contents,changeError}));
 assert.equal(changed,true);assert.equal(changeError,null);assert.equal(identity(rootAfter),identity(rootBefore));
 if(mode==='replacement')assert.equal(await readFile(original,'utf8'),originalContent);
 assert.equal(result.removed,0);assert.equal(result.bytes,0);assert.equal(result.kept,1);assert.equal(result.complete,false);
 assert.equal(contents,expectedContent);assert.ok(after);assert.equal(after.isFile(),true);
 if(mode==='replacement')assert.notEqual(identity(after),identity(before));else assert.equal(identity(after),identity(before));
 if(mode==='same-size write'){assert.equal(after.size,before.size);assert.notEqual(after.mtimeNs,before.mtimeNs);}
});
