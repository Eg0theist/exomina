import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {syncBuiltinESMExports} from 'node:module';
import {performance} from 'node:perf_hooks';
import {diskSettingsFixture,turn} from './support/disk-settings-fixture.mjs';

const guardUrl=process.env.EXOMINA_REMOVAL_GUARD_SOURCE
 ?pathToFileURL(path.resolve(process.env.EXOMINA_REMOVAL_GUARD_SOURCE)).href
 :new URL('../desktop/disk-guard.mjs',import.meta.url).href;
const {pruneTemporaryFiles,pruneFileBackups,DiskGuard}=await import(guardUrl);
const DAY=86400000,payload='Synthetic retained contents.';
const backup=i=>String(i).padStart(8,'0')+'-0000-0000-0000-000000000000.bak';
const scratch=fileURLToPath(new URL('../.rnd-evidence/cleanup-removal-failures/tmp/',import.meta.url));
const injected=code=>Object.assign(Error('Synthetic rejected removal; no real permission change.'),code?{code}:{});
async function fixture(t){
 await fs.mkdir(scratch,{recursive:true});
 const root=await fs.mkdtemp(path.join(scratch,'case-'));
 t.after(async()=>{
  t.mock.restoreAll();syncBuiltinESMExports();
  assert.equal(path.dirname(root),path.resolve(scratch));
  await fs.rm(root,{recursive:true,force:true});
 });
 const dataDir=path.join(root,'data'),accountsDir=path.join(root,'accounts'),workspace=path.join(root,'workspace');
 const temporary=path.join(dataDir,'runtime-tmp'),accountTemporary=path.join(accountsDir,'runtime-tmp'),backups=path.join(dataDir,'file-backups');
 for(const folder of [temporary,accountTemporary,backups,workspace])await fs.mkdir(folder,{recursive:true});
 const now=Date.now()+200*DAY;
 const guard=new DiskGuard({dataDir,accountsDir,workspace,now:()=>now,
  statfs:async()=>({bavail:16*1024**3,bsize:1,blocks:32*1024**3})});
 return {root,dataDir,accountsDir,workspace,temporary,accountTemporary,backups,now,guard};
}
function hook(t,name,replacement){
 const mock=t.mock.method(fs,name,replacement);syncBuiltinESMExports();return mock;
}
function mockRemoval(t,targets,{beforeReject=async()=>{},code='EBUSY'}={}){
 const native=fs.rm,calls=[];
 hook(t,'rm',async(entry,options)=>{
  calls.push({entry,options});
  if(targets.includes(entry)){await beforeReject(entry,native);throw injected(code);}
  return native(entry,options);
 });
 return calls;
}
const uncertain=text=>{
 assert.doesNotMatch(text,/no disposable items were removed|nothing old enough|freeing|freed|untouched|intact/i);
 assert.match(text,/may have been removed/i);
 assert.match(text,/not included in.*totals/i);
 assert.match(text,/try Clean up now again/i);
};
const oneAttempt=(calls,target)=>assert.equal(calls.filter(call=>call.entry===target).length,1,'one attempt; no automatic retry');

for(const [label,prune,folderKey,name] of [
 ['temporary',pruneTemporaryFiles,'temporary','denied.tmp'],
 ['backup',pruneFileBackups,'backups',backup(1)]
])for(const code of ['EBUSY','EACCES','EPERM','EIO',null])test(label+' '+(code||'unclassified')+' removal failure is counted and never complete',async t=>{
 const f=await fixture(t),entry=path.join(f[folderKey],name);await fs.writeFile(entry,payload);
 const calls=mockRemoval(t,[entry],{code});
 const result=await prune(f[folderKey],{now:f.now});
 const text=await fs.readFile(entry,'utf8');
 t.diagnostic(JSON.stringify({kind:label,error:code,result,retainedBytes:Buffer.byteLength(text)}));
 assert.equal(text,payload);assert.equal(result.removed,0);assert.equal(result.bytes,0);assert.equal(result.kept,1);
 assert.equal(result.complete,false);assert.equal(result.removalFailures,1);oneAttempt(calls,entry);
 assert.deepEqual(calls[0].options,label==='temporary'?{recursive:true,force:true,maxRetries:0}:{force:true});
});

for(const [mode,text] of [['file',payload],['empty file',''],['empty directory',null]])test('a recursive rejection after removing a '+mode+' reports uncertain partial progress through actual Settings',async t=>{
 const f=await fixture(t),bundle=path.join(f.temporary,'bundle'),removedChild=path.join(bundle,'first'),retainedChild=path.join(bundle,'second');
 await fs.mkdir(bundle);if(text===null)await fs.mkdir(removedChild);else await fs.writeFile(removedChild,text);
 await fs.writeFile(retainedChild,payload);
 const calls=mockRemoval(t,[bundle],{beforeReject:async(entry,native)=>native(removedChild,{recursive:true,force:true})});
 const ui=await diskSettingsFixture({guard:f.guard}),view=await ui.cleanup(),done=view.status.lastCleanup;
 const removed=await fs.lstat(removedChild).catch(()=>null),retained=await fs.readFile(retainedChild,'utf8');
 t.diagnostic(JSON.stringify({mode,done,message:view.result,removedChildAbsent:removed===null,retainedChildBytes:Buffer.byteLength(retained)}));
 assert.equal(removed,null);assert.equal(retained,payload);assert.equal(done.removed,0);assert.equal(done.bytes,0);
 assert.equal(done.temporaryComplete,false);assert.equal(done.backupsComplete,true);assert.equal(done.temporaryRemovalFailures,1);
 assert.match(view.result,/1 temporary.*attempt.*failed/i);uncertain(view.result);
 assert.equal(view.pending,'');assert.equal(view.error,'');assert.equal(ui.statusRole,'status');oneAttempt(calls,bundle);
 assert.deepEqual(ui.calls,['disk.status','disk.cleanup']);
});

test('an entirely rejected temporary call discloses uncertainty without inventing actual partial removal',async t=>{
 const f=await fixture(t),entry=path.join(f.temporary,'denied.tmp');await fs.writeFile(entry,payload);mockRemoval(t,[entry]);
 const ui=await diskSettingsFixture({guard:f.guard}),view=await ui.cleanup();
 assert.equal(await fs.readFile(entry,'utf8'),payload);uncertain(view.result);
 assert.doesNotMatch(view.result,/were partly removed|some .*were removed/i);
 assert.equal(view.status.lastCleanup.temporaryRemovalFailures,1);
});

test('DiskGuard aggregates both temporary roots and backup failures while preserving independent successful removals',async t=>{
 const f=await fixture(t),failures=[path.join(f.temporary,'denied.tmp'),path.join(f.accountTemporary,'denied.tmp'),path.join(f.backups,backup(1))];
 const successes=[path.join(f.temporary,'good.tmp'),path.join(f.accountTemporary,'good.tmp'),path.join(f.backups,backup(2))];
 for(const entry of [...failures,...successes])await fs.writeFile(entry,payload);
 const calls=mockRemoval(t,failures),ui=await diskSettingsFixture({guard:f.guard}),view=await ui.cleanup(),done=view.status.lastCleanup;
 t.diagnostic(JSON.stringify({done,message:view.result}));
 for(const entry of failures){assert.equal(await fs.readFile(entry,'utf8'),payload);oneAttempt(calls,entry);}
 for(const entry of successes){await assert.rejects(fs.lstat(entry),{code:'ENOENT'});oneAttempt(calls,entry);}
 assert.equal(done.removed,3);assert.equal(done.bytes,3*Buffer.byteLength(payload));assert.equal(done.kept,3);
 assert.equal(done.temporaryComplete,false);assert.equal(done.backupsComplete,false);
 assert.equal(done.temporaryRemovalFailures,2);assert.equal(done.backupRemovalFailures,1);
 assert.match(view.result,/removed 3 disposable items/i);assert.match(view.result,/2 temporary.*attempts.*failed/i);
 assert.match(view.result,/1 file.backup.*attempt.*failed/i);assert.match(view.result,/file sizes total/i);uncertain(view.result);
 assert.equal((await f.guard.status()).lastCleanup,done);
});

test('a failed size-cap backup stays counted while a later eligible backup can be removed',async t=>{
 const f=await fixture(t),names=[backup(1),backup(2),backup(3)],at=Date.now();
 for(let i=0;i<names.length;i++){
  const entry=path.join(f.backups,names[i]);await fs.writeFile(entry,'1234');
  const date=new Date(at-(i===2?1:30-i)*DAY);await fs.utimes(entry,date,date);
 }
 const failed=path.join(f.backups,names[0]),calls=mockRemoval(t,[failed]);
 const result=await pruneFileBackups(f.backups,{now:at,maxBytes:4,activity:info=>info.mtimeMs});
 assert.equal(result.complete,false);assert.equal(result.removalFailures,1);assert.equal(result.removed,1);assert.equal(result.bytes,4);assert.equal(result.kept,2);
 assert.equal(await fs.readFile(failed,'utf8'),'1234');assert.equal(await fs.readFile(path.join(f.backups,names[2]),'utf8'),'1234');
 await assert.rejects(fs.lstat(path.join(f.backups,names[1])),{code:'ENOENT'});
 assert.equal(calls.length,2);oneAttempt(calls,failed);
});

test('backup-only failures are explained without implying the backups are untouched',async t=>{
 const f=await fixture(t),entry=path.join(f.backups,backup(1));await fs.writeFile(entry,payload);const calls=mockRemoval(t,[entry]);
 const ui=await diskSettingsFixture({guard:f.guard}),view=await ui.cleanup(),done=view.status.lastCleanup;
 t.diagnostic(JSON.stringify({done,message:view.result}));
 assert.equal(done.backupsComplete,false);assert.equal(done.backupRemovalFailures,1);
 assert.match(view.result,/1 file.backup.*attempt.*failed/i);assert.match(view.result,/try Clean up now again/i);
 assert.doesNotMatch(view.result,/untouched|intact|nothing old enough|parts may/i);oneAttempt(calls,entry);
});

test('explicit retry rediscovers remaining contents and clears failure feedback only after the new pass succeeds',async t=>{
 const f=await fixture(t),bundle=path.join(f.temporary,'bundle'),removedChild=path.join(bundle,'first'),retainedChild=path.join(bundle,'second');
 await fs.mkdir(bundle);await fs.writeFile(removedChild,'done');await fs.writeFile(retainedChild,payload);
 const native=fs.rm;let attempts=0;
 hook(t,'rm',async(entry,options)=>{
  if(entry===bundle&&++attempts===1){await native(removedChild,{force:true});throw injected('EBUSY');}
  return native(entry,options);
 });
 const ui=await diskSettingsFixture({guard:f.guard}),first=await ui.cleanup();uncertain(first.result);await turn();assert.equal(attempts,1);
 const second=await ui.cleanup(),done=second.status.lastCleanup;
 assert.equal(attempts,2);assert.equal(done.removed,1);assert.equal(done.bytes,Buffer.byteLength(payload));
 assert.equal(done.temporaryComplete,true);assert.equal(done.backupsComplete,true);
 assert.equal(done.temporaryRemovalFailures,undefined);assert.equal(done.backupRemovalFailures,undefined);
 assert.match(second.result,/removed 1 disposable item/i);assert.doesNotMatch(second.result,/incomplete|failed|may have been|try Clean/i);
 await assert.rejects(fs.lstat(bundle),{code:'ENOENT'});assert.deepEqual(ui.calls,['disk.status','disk.cleanup','disk.cleanup']);
});

test('existing known managed partial progress and uncertain temporary progress remain distinct',async t=>{
 const f=await fixture(t),entry=path.join(f.temporary,'denied.tmp');await fs.writeFile(entry,payload);mockRemoval(t,[entry]);
 f.guard.managedMaintenance=async()=>({removed:0,bytes:2048,deletedFiles:1,partial:[{name:'synthetic/data'}],complete:false,skipped:[]});
 const ui=await diskSettingsFixture({guard:f.guard}),view=await ui.cleanup(),done=view.status.lastCleanup;
 assert.equal(done.bytes,2048);assert.equal(done.removed,0);assert.equal(done.temporaryRemovalFailures,1);
 assert.match(view.result,/were partly removed/i);assert.match(view.result,/file sizes total 2 KB/i);assert.match(view.result,/test.data.*incomplete/i);
 uncertain(view.result);
});

for(const [label,prune,folderKey,name] of [
 ['temporary',pruneTemporaryFiles,'temporary','changed.tmp'],
 ['backup',pruneFileBackups,'backups',backup(1)]
])test(label+' pre-deletion identity failure is incomplete but is not a rejected removal',async t=>{
 const f=await fixture(t),folder=f[folderKey],entry=path.join(folder,name);await fs.writeFile(entry,payload);
 const nativeStat=fs.lstat,nativeRm=fs.rm;let entryReads=0,removals=0;
 hook(t,'lstat',async(location,options)=>{if(location===entry&&options?.bigint&&++entryReads===2)throw injected('EIO');return nativeStat(location,options);});
 hook(t,'rm',async(...args)=>{removals++;return nativeRm(...args);});
 const result=await prune(folder,{now:f.now});
 assert.equal(result.complete,false);assert.equal(result.removalFailures,undefined);assert.equal(result.removed,0);assert.equal(removals,0);
 assert.equal(await fs.readFile(entry,'utf8'),payload);
});

test('missing roots, protected recent files and retained diagnostics produce no removal-failure counts',async t=>{
 const f=await fixture(t),recent=path.join(f.temporary,'recent.tmp'),diagnostic=path.join(f.temporary,'startup-timing.json'),unknown=path.join(f.backups,'project.txt');
 for(const entry of [recent,diagnostic,unknown])await fs.writeFile(entry,payload);
 const calls=mockRemoval(t,[recent,diagnostic,unknown]);
 const current=await pruneTemporaryFiles(f.temporary),backups=await pruneFileBackups(f.backups,{now:f.now});
 const absent=await pruneTemporaryFiles(path.join(f.root,'absent'));
 const absentBackups=await pruneFileBackups(path.join(f.root,'absent-backups'));
 assert.equal(calls.length,0);
 for(const result of [current,backups,absent,absentBackups]){assert.equal(result.complete,true);assert.equal(result.removalFailures,undefined);assert.equal(result.removed,0);}
 for(const entry of [recent,diagnostic,unknown])assert.equal(await fs.readFile(entry,'utf8'),payload);
});

for(const [label,prune,folderKey,name] of [
 ['temporary',pruneTemporaryFiles,'temporary',i=>'candidate-'+i+'.tmp'],
 ['backup',pruneFileBackups,'backups',backup]
])test(label+' failure does not extend the existing deletion deadline',async t=>{
 const f=await fixture(t),folder=f[folderKey];for(let i=1;i<=2;i++)await fs.writeFile(path.join(folder,name(i)),payload);
 let clock=1000,calls=0;t.mock.method(label==='temporary'?Date:performance,'now',()=>clock);
 hook(t,'rm',async()=>{calls++;clock+=2000;throw injected('EBUSY');});
 const result=await prune(folder,{now:f.now,maxMs:1000});
 assert.equal(calls,1);assert.equal(result.complete,false);assert.equal(result.removalFailures,1);assert.equal(result.removed,0);
 assert.equal((await fs.readdir(folder)).length,2);
});

test('legacy cleanup detail still gives a factual result without asserting observed failure absence',async()=>{
 const ui=await diskSettingsFixture({invoke:async method=>method==='disk.cleanup'?{lastCleanup:{removed:0,bytes:0}}:{}});
 const view=await ui.cleanup();assert.equal(view.result,'No disposable items were removed.');assert.doesNotMatch(view.result,/no failures|all.*removed/i);
});
