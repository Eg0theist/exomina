import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {DiskGuard} from '../desktop/disk-guard.mjs';
import {runManagedMaintenance} from '../desktop/managed-maintenance.mjs';
import {diskSettingsFixture,deferred,turn} from './support/disk-settings-fixture.mjs';

const DAY=86400000,payload='Synthetic file data.',backup='00000000-0000-0000-0000-000000000001.bak';
async function fixture(t,{busy=false}={}){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-cleanup-feedback-'));
 t.after(async()=>{t.mock.restoreAll();syncBuiltinESMExports();await fs.rm(root,{recursive:true,force:true});});
 const dataDir=path.join(root,'data'),accountsDir=path.join(root,'accounts'),workspace=path.join(root,'workspace');
 for(const folder of [dataDir,accountsDir,workspace,path.join(dataDir,'runtime-tmp'),path.join(accountsDir,'runtime-tmp'),path.join(dataDir,'file-backups')])await fs.mkdir(folder,{recursive:true});
 const now=Date.now()+200*DAY;
 const guard=new DiskGuard({dataDir,accountsDir,workspace,temporaryInUse:()=>busy,now:()=>now,
  statfs:async()=>({bavail:16*1024**3,bsize:1,blocks:32*1024**3})});
 return {root,dataDir,accountsDir,workspace,guard,now};
}
function hook(t,name,replacement){t.mock.method(fs,name,replacement);syncBuiltinESMExports();t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});}
async function interruptBackups(t,f){
 const folder=path.join(f.dataDir,'file-backups'),nativeOpen=fs.opendir;
 for(const name of [backup,backup.replace('0001.bak','0002.bak')])await fs.writeFile(path.join(folder,name),payload);
 hook(t,'opendir',async(location,...args)=>{
  const directory=await nativeOpen(location,...args);if(location!==folder)return directory;
  let reads=0;const read=directory.read.bind(directory);
  directory.read=async()=>{if(++reads===2)throw Error('Injected backup discovery interruption.');return read();};
  return directory;
 });
 return folder;
}
async function managedFixture(f,{text=payload,emptyChild=false}={}){
 const root=path.join(f.workspace,'qa-feedback-aBc123'),data=path.join(root,'data');
 await fs.mkdir(data,{recursive:true});
 await fs.writeFile(path.join(root,'profile-preparation.json'),JSON.stringify({syntheticOnly:true,personalProfileAccessed:false}));
 await fs.writeFile(path.join(root,'result.json'),'Preserve test evidence.');
 if(emptyChild)await fs.mkdir(path.join(data,'empty-child'));else await fs.writeFile(path.join(data,'selected.tmp'),text);
 f.guard.managedMaintenance=()=>runManagedMaintenance({workspace:f.workspace,now:f.now,idleCheck:async()=>true});
 return {root,data};
}
const honest=text=>assert.doesNotMatch(text,/nothing old enough|freeing|freed|all.*removed/i);
async function cleanup(f){
 const ui=await diskSettingsFixture({guard:f.guard}),view=await ui.cleanup();
 assert.equal(ui.statusRole,'status');assert.equal(view.pending,'');assert.equal(view.error,'');
 assert.deepEqual(ui.calls,['disk.status','disk.cleanup'],'one explicit cleanup, no automatic retry');
 return {ui,view,done:view.status.lastCleanup};
}

test('incomplete real backup discovery is visible instead of claiming no eligible work',async t=>{
 const f=await fixture(t),folder=await interruptBackups(t,f),{view,done}=await cleanup(f);
 assert.equal(done.backupsComplete,false);assert.equal(done.removed,0);
 assert.match(view.result,/backup.*incomplete/i);honest(view.result);
 assert.equal((await fs.readdir(folder)).length,2);
 for(const name of await fs.readdir(folder))assert.equal(await fs.readFile(path.join(folder,name),'utf8'),payload);
});

test('incomplete real temporary-root discovery is visible and keeps the files',async t=>{
 const f=await fixture(t),folder=path.join(f.dataDir,'runtime-tmp'),file=path.join(folder,'keep.tmp');
 await fs.writeFile(file,payload);const nativeOpen=fs.opendir;
 hook(t,'opendir',async(location,...args)=>{if(location===folder)throw Error('Injected temporary discovery interruption.');return nativeOpen(location,...args);});
 const {view,done}=await cleanup(f);assert.equal(done.temporaryComplete,false);assert.equal(done.removed,0);
 assert.match(view.result,/temporary.*incomplete/i);honest(view.result);assert.equal(await fs.readFile(file,'utf8'),payload);
});

test('progress survives a later incomplete scan and is not presented as measured free-space recovery',async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.dataDir,'runtime-tmp','old.tmp'),payload);await interruptBackups(t,f);
 const {view,done}=await cleanup(f);assert.equal(done.removed,1);assert.equal(done.bytes,Buffer.byteLength(payload));assert.equal(done.backupsComplete,false);
 assert.match(view.result,/removed 1 disposable item/i);assert.match(view.result,/backup.*incomplete/i);
 assert.match(view.result,/file size/i);honest(view.result);
 assert.equal(view.status.freeBytes,16*1024**3,'the free-space observation is intentionally unchanged');
});

test('managed payload removals while temporary files are busy are never called backups',async t=>{
 const f=await fixture(t,{busy:true}),managed=await managedFixture(f);
 const held=path.join(f.dataDir,'runtime-tmp','held.tmp');await fs.writeFile(held,payload);
 const {view,done}=await cleanup(f);assert.equal(done.removed,1);assert.equal(done.maintenance.removed,1);assert.equal(done.temporarySkipped,true);
 assert.match(view.result,/removed 1 disposable item/i);assert.doesNotMatch(view.result,/removed.*backup/i);
 assert.match(view.result,/temporary files.*kept.*terminal or command/i);honest(view.result);
 assert.equal(await fs.readFile(held,'utf8'),payload);await assert.rejects(fs.lstat(managed.data),{code:'ENOENT'});
 assert.equal(await fs.readFile(path.join(managed.root,'result.json'),'utf8'),'Preserve test evidence.');
});

test('busy temporary cleanup with no removals reports retention without an eligibility claim',async t=>{
 const f=await fixture(t,{busy:true}),{view,done}=await cleanup(f);
 assert.equal(done.removed,0);assert.equal(done.temporarySkipped,true);assert.equal(done.temporaryComplete,false);
 assert.match(view.result,/temporary files.*kept.*terminal or command/i);honest(view.result);
});

for(const text of [payload,''])test('partial managed file removal stays visible, including '+(text?'nonzero':'zero')+' file bytes',async t=>{
 const f=await fixture(t),managed=await managedFixture(f,{text}),nativeRmdir=fs.rmdir;
 hook(t,'rmdir',async(location,...args)=>{if(location===managed.data)throw Error('Injected parent removal interruption.');return nativeRmdir(location,...args);});
 const {view,done}=await cleanup(f);
 assert.equal(done.removed,0);assert.equal(done.bytes,Buffer.byteLength(text));assert.equal(done.maintenance.deletedFiles,1);assert.equal(done.maintenance.partial.length,1);
 assert.match(view.result,/partly removed/i);assert.match(view.result,/test.data.*incomplete/i);honest(view.result);
 if(text)assert.match(view.result,/file size/i);
 await assert.rejects(fs.lstat(path.join(managed.data,'selected.tmp')),{code:'ENOENT'});
 assert.ok((await fs.lstat(managed.data)).isDirectory());assert.equal(await fs.readFile(path.join(managed.root,'result.json'),'utf8'),'Preserve test evidence.');
});

test('zero-byte partial directory removal is a change even with no deleted files',async t=>{
 const f=await fixture(t),managed=await managedFixture(f,{emptyChild:true}),nativeRmdir=fs.rmdir;
 hook(t,'rmdir',async(location,...args)=>{if(location===managed.data)throw Error('Injected parent removal interruption.');return nativeRmdir(location,...args);});
 const {view,done}=await cleanup(f);assert.equal(done.removed,0);assert.equal(done.bytes,0);assert.equal(done.maintenance.deletedFiles,0);assert.equal(done.maintenance.partial.length,1);
 assert.match(view.result,/partly removed/i);assert.match(view.result,/test.data.*incomplete/i);honest(view.result);
 await assert.rejects(fs.lstat(path.join(managed.data,'empty-child')),{code:'ENOENT'});assert.ok((await fs.lstat(managed.data)).isDirectory());
});

test('bounded real managed discovery is disclosed without pretending all candidates were checked',async t=>{
 const f=await fixture(t),managed=await managedFixture(f);
 f.guard.managedMaintenance=()=>runManagedMaintenance({workspace:f.workspace,now:f.now,maxEntries:0,idleCheck:async()=>true});
 const {view,done}=await cleanup(f);assert.equal(done.maintenance.complete,false);assert.equal(done.removed,0);
 assert.match(view.result,/test.data.*incomplete/i);honest(view.result);assert.equal(await fs.readFile(path.join(managed.data,'selected.tmp'),'utf8'),payload);
});

test('a managed-maintenance error is disclosed even though DiskGuard returns a successful status response',async t=>{
 const f=await fixture(t);f.guard.managedMaintenance=async()=>{throw Error('Synthetic maintenance failure.');};
 const {view,done}=await cleanup(f);assert.equal(done.maintenance.error,'Synthetic maintenance failure.');assert.equal(done.removed,0);
 assert.match(view.result,/test.data.*(could not finish|failed|incomplete)/i);honest(view.result);
});

test('a complete empty cleanup reports what happened without asserting why nothing was removed',async t=>{
 const f=await fixture(t),{view,done}=await cleanup(f);
 assert.equal(done.temporaryComplete,true);assert.equal(done.backupsComplete,true);assert.equal(done.maintenance,null);
 assert.equal(view.result,'No disposable items were removed.');honest(view.result);assert.doesNotMatch(view.result,/incomplete/i);
});

test('a successful backup removal reports its count and logical file sizes',async t=>{
 const f=await fixture(t),file=path.join(f.dataDir,'file-backups',backup);await fs.writeFile(file,'x'.repeat(2048));
 const {view,done}=await cleanup(f);assert.equal(done.removed,1);assert.equal(done.bytes,2048);
 assert.match(view.result,/removed 1 disposable item/i);assert.match(view.result,/file sizes.*2 KB/i);honest(view.result);
 assert.doesNotMatch(view.result,/incomplete/i);await assert.rejects(fs.lstat(file),{code:'ENOENT'});
});

test('retained managed payloads do not produce a claim that nothing is old enough',async t=>{
 const f=await fixture(t),managed=await managedFixture(f);
 f.guard.managedMaintenance=()=>runManagedMaintenance({workspace:f.workspace,now:Date.now(),idleCheck:async()=>true});
 const {view,done}=await cleanup(f);assert.equal(done.maintenance.skipped.length,1);assert.equal(done.removed,0);
 honest(view.result);assert.equal(await fs.readFile(path.join(managed.data,'selected.tmp'),'utf8'),payload);
});

test('legacy result fields still yield a factual generic removal count',async()=>{
 const ui=await diskSettingsFixture({invoke:async method=>method==='disk.cleanup'?{lastCleanup:{removed:2,bytes:2048}}:{freeBytes:1}});
 const view=await ui.cleanup();assert.match(view.result,/removed 2 disposable items/i);assert.match(view.result,/file sizes.*2 KB/i);honest(view.result);
 assert.doesNotMatch(view.result,/incomplete/i);
});

test('a missing cleanup detail never fabricates a no-op result',async()=>{
 const ui=await diskSettingsFixture({invoke:async()=>({freeBytes:1})}),view=await ui.cleanup();
 assert.match(view.result,/detailed result.*unavailable|did not return.*result/i);honest(view.result);
});

test('transport failure is shown, pending clears and only an explicit retry starts another cleanup',async()=>{
 let attempts=0;
 const ui=await diskSettingsFixture({invoke:async method=>{
  if(method==='disk.status')return {freeBytes:1};
  if(method==='disk.cleanup'){if(++attempts===1)throw Error("Error invoking remote method 'disk.cleanup': Error: Synthetic failure.");return {lastCleanup:{removed:0,bytes:0,temporaryComplete:true,backupsComplete:false}};}
  assert.fail('Unexpected method '+method);
 }});
 let view=await ui.cleanup();assert.equal(view.error,'Synthetic failure.');assert.equal(view.pending,'');assert.equal(view.result,'');await turn();assert.equal(attempts,1);
 view=await ui.cleanup();assert.equal(attempts,2);assert.equal(view.error,'');assert.match(view.result,/backup.*incomplete/i);
});

test('unmounted Settings never publishes a late cleanup result',async()=>{
 const gate=deferred(),ui=await diskSettingsFixture({invoke:method=>method==='disk.status'?Promise.resolve({}):gate.promise});
 const pending=ui.cleanup();assert.equal(ui.view().pending,'cleanup');ui.unmount();const writes=ui.writes.length;
 gate.resolve({lastCleanup:{removed:2,bytes:2048,backupsComplete:false}});await pending;
 assert.equal(ui.writes.length,writes);assert.equal(ui.view().result,'');
});

test('a later usage-refresh error preserves the accepted cleanup progress',async()=>{
 const ui=await diskSettingsFixture({invoke:async method=>{
  if(method==='disk.status')return {};
  if(method==='disk.cleanup')return {lastCleanup:{removed:1,bytes:2048,temporaryComplete:false}};
  if(method==='disk.usage'){if(ui.calls.filter(value=>value==='disk.usage').length>1)throw Error('Synthetic measurement failure.');return {folders:[],complete:true};}
 }});
 await ui.measure();const view=await ui.cleanup();assert.match(view.result,/removed 1 disposable item/i);assert.match(view.result,/temporary.*incomplete/i);
 assert.equal(view.error,'Synthetic measurement failure.');assert.equal(view.pending,'');honest(view.result);
});
