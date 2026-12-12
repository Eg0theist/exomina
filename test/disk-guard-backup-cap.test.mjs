import test from 'node:test';
import assert from 'node:assert/strict';
import fs,{mkdtemp,mkdir,writeFile,utimes,readFile,readdir,rm,lstat} from 'node:fs/promises';
import {writeFileSync,utimesSync,unlinkSync,renameSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import path from 'node:path';
import os from 'node:os';
import {pruneFileBackups} from '../desktop/disk-guard.mjs';

const DAY=86400000,NOW=Date.parse('2026-11-09T00:00:00Z');
const names=['11111111-1111-1111-1111-111111111111.bak','22222222-2222-2222-2222-222222222222.bak','33333333-3333-3333-3333-333333333333.bak'];
async function fixture(t,sizes,ages=[30,20,1]){
 const root=await mkdtemp(path.join(os.tmpdir(),'exomina-backup-cap-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const folder=path.join(root,'backups');await mkdir(folder);
 for(let i=0;i<names.length;i++){
  const file=path.join(folder,names[i]),at=new Date(NOW-ages[i]*DAY);
  await writeFile(file,String(i).repeat(sizes[i]));await utimes(file,at,at);
 }
 return {folder,root};
}
const identity=info=>`${info.dev}:${info.ino}`;
for(const mode of ['shrink','grow','same-size write','replacement','disappearance'])test(`backup cap retains inventory changed by protected backup ${mode}`,async t=>{
 const sizes=mode==='shrink'?[4,4,8]:[4,4,4],{folder,root}=await fixture(t,sizes),protectedFile=path.join(folder,names[2]);
 const replacement=mode==='grow'?'22222222':mode==='same-size write'?'new!':'2222';
 const before=await lstat(folder,{bigint:true});let measured=0,rmCalls=0;
 const originalRm=fs.rm;fs.rm=async(...args)=>{rmCalls++;return originalRm(...args);};syncBuiltinESMExports();
 let result;
 try{result=await pruneFileBackups(folder,{now:NOW,maxBytes:12,activity:info=>{
  if(++measured===3){
   if(mode==='disappearance')unlinkSync(protectedFile);
   else{
    if(mode==='replacement')renameSync(protectedFile,path.join(root,'original.bak'));
    writeFileSync(protectedFile,replacement);
    // Ensure same-size writes differ even with coarse timestamp resolution.
    const at=new Date(NOW-(mode==='same-size write'?2:1)*DAY);utimesSync(protectedFile,at,at);
   }
  }
  return info.mtimeMs;
 }});}finally{fs.rm=originalRm;syncBuiltinESMExports();}
 const remaining=(await readdir(folder)).sort(),after=await lstat(folder,{bigint:true});
 t.diagnostic(JSON.stringify({mode,measured,rmCalls,result,remaining}));
 assert.equal(identity(before),identity(after));assert.equal(measured,3);assert.equal(rmCalls,0);
 assert.deepEqual(remaining,mode==='disappearance'?names.slice(0,2):names);
 assert.equal(await readFile(path.join(folder,names[0]),'utf8'),'0000');assert.equal(await readFile(path.join(folder,names[1]),'utf8'),'1111');
 if(mode!=='disappearance')assert.equal(await readFile(protectedFile,'utf8'),replacement);
 if(mode==='replacement')assert.equal(await readFile(path.join(root,'original.bak'),'utf8'),'2222');
 assert.deepEqual(result,{removed:0,bytes:0,kept:3,complete:false});
});
for(const [label,sizes,ages,maxBytes,removed,bytes,remaining] of [
 ['exact cap',[4,4,4],[30,20,1],12,0,0,names],
 ['oldest first',[4,4,8],[30,20,1],12,1,4,names.slice(1)],
 ['multiple removals',[4,4,8],[30,20,1],8,2,8,names.slice(2)],
 ['protected week',[4,4,8],[30,20,1],1,2,8,names.slice(2)],
 ['age expiry',[4,4,4],[91,20,1],100,1,4,names.slice(1)],
])test(`unchanged backup inventory preserves ${label} behavior`,async t=>{
 const {folder}=await fixture(t,sizes,ages);
 const result=await pruneFileBackups(folder,{now:NOW,maxBytes,activity:info=>info.mtimeMs});
 t.diagnostic(JSON.stringify({label,result}));
 assert.deepEqual(result,{removed,bytes,kept:3-removed,complete:true});assert.deepEqual((await readdir(folder)).sort(),remaining);
 for(const name of remaining){const i=names.indexOf(name);assert.equal(await readFile(path.join(folder,name),'utf8'),String(i).repeat(sizes[i]));}
});

for(const mode of ['shrink','replacement'])test(`backup cap stops when a protected backup is ${mode==="shrink"?"shrunk":"replaced"} between cap deletions`,async t=>{
 const {folder,root}=await fixture(t,[4,4,8]),protectedFile=path.join(folder,names[2]);
 const originalRm=fs.rm;let rmCalls=0;
 fs.rm=async(...args)=>{
  const out=await originalRm(...args);
  if(++rmCalls===1){
   if(mode==='replacement')renameSync(protectedFile,path.join(root,'original.bak'));
   writeFileSync(protectedFile,'2222');
   const at=new Date(NOW-2*DAY);utimesSync(protectedFile,at,at);
  }
  return out;
 };syncBuiltinESMExports();
 let result;
 try{result=await pruneFileBackups(folder,{now:NOW,maxBytes:8,activity:info=>info.mtimeMs});}finally{fs.rm=originalRm;syncBuiltinESMExports();}
 t.diagnostic(JSON.stringify({mode,rmCalls,result}));
 assert.equal(rmCalls,1);
 assert.deepEqual((await readdir(folder)).sort(),names.slice(1));
 assert.equal(await readFile(path.join(folder,names[1]),'utf8'),'1111');
 assert.deepEqual(result,{removed:1,bytes:4,kept:2,complete:false});
});

test('expired backups are removed without revalidating unrelated retained backups',async t=>{
 const {folder}=await fixture(t,[4,4,4],[95,91,1]);
 const result=await pruneFileBackups(folder,{now:NOW,maxBytes:100,activity:info=>info.mtimeMs});
 assert.deepEqual(result,{removed:2,bytes:8,kept:1,complete:true});
 assert.deepEqual(await readdir(folder),names.slice(2));
});
