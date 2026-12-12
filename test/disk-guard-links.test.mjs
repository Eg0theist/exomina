import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {renameSync,symlinkSync} from 'node:fs';
import {pruneTemporaryFiles,pruneFileBackups,DiskGuard} from '../desktop/disk-guard.mjs';

const DAY=86400000,content='Synthetic target: preserve these bytes.';
const later=()=>Date.now()+200*DAY;
const linkType=process.platform==='win32'?'junction':'dir';
async function fixture(t){const root=await mkdtemp(path.join(os.tmpdir(),'exomina-disk-links-'));t.after(()=>rm(root,{recursive:true,force:true}));return root;}

for(const [label,prune,folderName,fileName] of [
 ['temporary',pruneTemporaryFiles,'runtime-tmp','old.tmp'],
 ['backup',pruneFileBackups,'file-backups','12345678-1234-1234-1234-123456789abc.bak'],
]){
 for(const mode of ['root','ancestor'])test(`${label} cleanup refuses a linked ${mode} and preserves its target`,async t=>{
  const root=await fixture(t),target=path.join(root,'target'),alias=path.join(root,'alias');
  const actual=mode==='root'?target:path.join(target,folderName);
  await mkdir(actual,{recursive:true});await writeFile(path.join(actual,fileName),content);
  await symlink(target,alias,linkType);
  const folder=mode==='root'?alias:path.join(alias,folderName);
  const result=await prune(folder,{now:later()});
  assert.equal(result.removed,0);assert.equal(result.bytes,0);assert.equal(result.complete,false);
  assert.equal(await readFile(path.join(actual,fileName),'utf8'),content);
 });
}

test('DiskGuard exposes incomplete temporary and backup cleanup for a linked data root',async t=>{
 const root=await fixture(t),target=path.join(root,'target'),alias=path.join(root,'alias');
 for(const [folder,name] of [['runtime-tmp','old.tmp'],['file-backups','12345678-1234-1234-1234-123456789abc.bak']]){
  await mkdir(path.join(target,folder),{recursive:true});await writeFile(path.join(target,folder,name),content);
 }
 await symlink(target,alias,linkType);
 const result=await new DiskGuard({dataDir:alias,now:later}).cleanup();
 assert.equal(result.removed,0);assert.equal(result.temporaryComplete,false);assert.equal(result.backupsComplete,false);
 for(const [folder,name] of [['runtime-tmp','old.tmp'],['file-backups','12345678-1234-1234-1234-123456789abc.bak']])assert.equal(await readFile(path.join(target,folder,name),'utf8'),content);
});

test('a missing backup folder is a complete empty scan',async t=>{
 const root=await fixture(t);
 assert.deepEqual(await pruneFileBackups(path.join(root,'absent')),{removed:0,bytes:0,kept:0,complete:true});
});

for(const [label,prune,fileName] of [
 ['temporary',pruneTemporaryFiles,'old.tmp'],
 ['backup',pruneFileBackups,'12345678-1234-1234-1234-123456789abc.bak'],
]){
 test(label+' cleanup rechecks a root redirected after measurement',async t=>{
  const root=await fixture(t),folder=path.join(root,'scanned'),original=path.join(root,'original'),target=path.join(root,'target');
  for(const dir of [folder,target]){await mkdir(dir);await writeFile(path.join(dir,fileName),content);}
  let swapped=false;
  const result=await prune(folder,{now:later(),activity:info=>{
   if(!swapped){renameSync(folder,original);symlinkSync(target,folder,linkType);swapped=true;}
   return Math.max(info.mtimeMs,info.birthtimeMs||0);
  }});
  assert.equal(swapped,true);assert.equal(result.removed,0);assert.equal(result.complete,false);
  for(const dir of [original,target])assert.equal(await readFile(path.join(dir,fileName),'utf8'),content);
 });
 test(label+' cleanup accepts an ordinary relative root',async t=>{
  const root=await fixture(t);await writeFile(path.join(root,fileName),content);
  const result=await prune(path.relative(process.cwd(),root),{now:later()});
  assert.equal(result.removed,1);assert.equal(result.complete,true);
  await assert.rejects(readFile(path.join(root,fileName)),{code:'ENOENT'});
 });
}
