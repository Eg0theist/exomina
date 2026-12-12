import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {syncBuiltinESMExports} from 'node:module';
import {DiskGuard,pruneTemporaryFiles} from '../desktop/disk-guard.mjs';
import {reviewManagedMaintenance,runManagedMaintenance} from '../desktop/managed-maintenance.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

const DAY=86400000,TEXT='Disposable synthetic data.';
async function root(t){return temporaryDirectory(t,'exomina-recent-cleanup-integration-',{dispose:async()=>{t.mock.restoreAll();syncBuiltinESMExports();}});}
async function payload(folder,{recent=false,now}={}){
  await fs.mkdir(folder,{recursive:true});await fs.writeFile(path.join(folder,'payload.tmp'),TEXT);
  if(recent)await fs.utimes(folder,new Date(now),new Date(now));return folder;
}
async function marked(workspace,name,options){
  const folder=path.join(workspace,name);await payload(path.join(folder,'data'),options);
  await fs.writeFile(path.join(folder,'profile-preparation.json'),JSON.stringify({syntheticOnly:true,personalProfileAccessed:false}));
  await fs.writeFile(path.join(folder,'result.json'),'Preserve evidence.');return folder;
}

test('real DiskGuard cleanup retires both old payload types, keeps recent work and reports logical bytes once',async t=>{
  const base=await root(t),dataDir=path.join(base,'profile'),workspace=path.join(base,'workspace'),now=Date.now()+20*DAY;
  const recentTemp=await payload(path.join(dataDir,'runtime-tmp','recent'),{recent:true,now});
  const oldTemp=await payload(path.join(dataDir,'runtime-tmp','old'));
  await fs.mkdir(path.join(dataDir,'file-backups'));await fs.mkdir(workspace);
  const recentQa=await marked(workspace,'qa-recent-aBc123',{recent:true,now}),oldQa=await marked(workspace,'qa-old-dEf456',{});
  const nativeOpen=fs.opendir,opens=[];
  t.mock.method(fs,'opendir',async(file,...args)=>{opens.push(file);return nativeOpen(file,...args);});syncBuiltinESMExports();
  const guard=new DiskGuard({dataDir,workspace,now:()=>now,
    statfs:async()=>({bavail:16*1024**3,bsize:1,blocks:32*1024**3}),
    managedMaintenance:()=>runManagedMaintenance({workspace,now,idleCheck:async()=>true})});
  const first=guard.cleanup();assert.equal(guard.cleanup(),first,'Overlapping cleanup has one shared execution.');
  const done=await first,status=await guard.status();
  assert.equal(done.removed,2);assert.equal(done.bytes,2*Buffer.byteLength(TEXT));assert.equal(done.maintenance.removed,1);
  assert.equal(done.temporaryComplete,true);assert.equal(done.backupsComplete,true);assert.equal(done.maintenance.complete,true);
  assert.equal(status.lastCleanup,done);assert.equal(status.freeBytes,16*1024**3,'Logical removed sizes do not fabricate physical free-space growth.');
  assert.ok(!opens.includes(recentTemp));assert.ok(!opens.includes(path.join(recentQa,'data')));
  for(const directory of [recentTemp,path.join(recentQa,'data')])assert.equal(await fs.readFile(path.join(directory,'payload.tmp'),'utf8'),TEXT);
  for(const directory of [oldTemp,path.join(oldQa,'data')])await assert.rejects(fs.lstat(directory),{code:'ENOENT'});
  for(const directory of [recentQa,oldQa])assert.equal(await fs.readFile(path.join(directory,'result.json'),'utf8'),'Preserve evidence.');
  t.diagnostic(JSON.stringify({removed:done.removed,bytes:done.bytes,maintenanceRemoved:done.maintenance.removed,complete:done.temporaryComplete&&done.maintenance.complete}));
});

test('runtime retention preserves a read failure observed before the recent witness',async t=>{
  const base=await root(t),temp=path.join(base,'runtime-tmp'),bundle=path.join(temp,'first'),later=path.join(temp,'later'),now=Date.now()+20*DAY;
  await payload(bundle);await payload(later);const bad=path.join(bundle,'0-unreadable.tmp'),witness=path.join(bundle,'1-recent.tmp');
  await fs.writeFile(bad,'Synthetic unreadable file.');await fs.writeFile(witness,'Recent work.');await fs.utimes(witness,new Date(now),new Date(now));
  const nativeStat=fs.lstat,nativeOpen=fs.opendir,order=(await fs.readdir(bundle,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name));
  t.mock.method(fs,'lstat',async(file,...args)=>{if(file===bad)throw Error('Synthetic stat failure.');return nativeStat(file,...args);});
  t.mock.method(fs,'opendir',async(file,...args)=>file===bundle?{async *[Symbol.asyncIterator](){yield* order;}}:nativeOpen(file,...args));syncBuiltinESMExports();
  const result=await pruneTemporaryFiles(temp,{now});
  assert.deepEqual(result,{removed:1,bytes:Buffer.byteLength(TEXT),kept:1,complete:false});
  assert.equal(await fs.readFile(witness,'utf8'),'Recent work.');assert.equal(await fs.readFile(bad,'utf8'),'Synthetic unreadable file.');
  assert.equal(await fs.readFile(path.join(bundle,'payload.tmp'),'utf8'),TEXT);
});

for(const kind of ['managed','runtime'])test(kind+' early nested retention closes every opened directory handle',async t=>{
  const base=await root(t),workspace=path.join(base,'workspace'),now=Date.now()+20*DAY;
  await fs.mkdir(workspace);const owner=kind==='managed'?await marked(workspace,'qa-nested-aBc123',{}):workspace;
  const bundle=kind==='managed'?path.join(owner,'data'):await payload(path.join(workspace,'bundle'));
  const witness=path.join(bundle,'payload.tmp');await fs.utimes(witness,new Date(now),new Date(now));
  const nativeOpen=fs.opendir,handles=[];
  t.mock.method(fs,'opendir',async(file,...args)=>{const handle=await nativeOpen(file,...args);handles.push(handle);return handle;});syncBuiltinESMExports();
  const result=kind==='managed'?await reviewManagedMaintenance({workspace,now}):await pruneTemporaryFiles(workspace,{now});
  assert.equal(result.complete,true);if(kind==='managed')assert.equal(result.candidates.length,0);else assert.equal(result.removed,0);
  assert.ok(handles.length>=2);for(const handle of handles)await assert.rejects(handle.read(),{code:'ERR_DIR_CLOSED'});
  assert.equal(await fs.readFile(witness,'utf8'),TEXT);
});

for(const kind of ['managed','runtime'])test(kind+' never uses a recent observation as deletion authority after a timestamp change',async t=>{
  const base=await root(t),workspace=path.join(base,'workspace'),now=Date.now()+20*DAY;
  await fs.mkdir(workspace);const owner=kind==='managed'?await marked(workspace,'qa-race-aBc123',{}):workspace;
  const bundle=kind==='managed'?path.join(owner,'data'):await payload(path.join(workspace,'bundle'));
  const witness=path.join(bundle,'payload.tmp');await fs.utimes(witness,new Date(now),new Date(now));
  const nativeStat=fs.lstat;let changed=false;
  t.mock.method(fs,'lstat',async(file,...args)=>{
    const info=await nativeStat(file,...args);
    if(file===witness&&typeof info.mtimeMs==='number'&&!changed){changed=true;await fs.utimes(witness,new Date(now-20*DAY),new Date(now-20*DAY));}
    return info;
  });syncBuiltinESMExports();
  const result=kind==='managed'?await reviewManagedMaintenance({workspace,now}):await pruneTemporaryFiles(workspace,{now});
  assert.equal(changed,true);assert.equal(result.complete,true);
  if(kind==='managed')assert.deepEqual(result.candidates,[]);else assert.equal(result.removed,0);
  assert.equal(await fs.readFile(witness,'utf8'),TEXT);
});
