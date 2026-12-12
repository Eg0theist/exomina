import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {mkdtemp,mkdir,writeFile,readFile,lstat,rm,symlink,link} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {reviewManagedMaintenance,runManagedMaintenance} from '../desktop/managed-maintenance.mjs';
const DAY=86400000,NOW=Date.now()+10*DAY;
async function fixture(t){const workspace=await mkdtemp(path.join(os.tmpdir(),'exomina-maintenance-'));t.after(()=>rm(workspace,{recursive:true,force:true}));return workspace;}
async function qa(workspace,name='qa-test-aBc123'){
 const root=path.join(workspace,name);await mkdir(path.join(root,'data'),{recursive:true});
 await writeFile(path.join(root,'profile-preparation.json'),JSON.stringify({syntheticOnly:true,personalProfileAccessed:false}));
 await writeFile(path.join(root,'data','synthetic-profile.txt'),'Synthetic Exomina QA profile. Contains no personal data.');
 await writeFile(path.join(root,'result.json'),'Retain the result.');return root;
}
test('only old marked synthetic payloads are deleted; evidence and arbitrary projects remain',async t=>{
 const workspace=await fixture(t),root=await qa(workspace),project=path.join(workspace,'project');await mkdir(project);await writeFile(path.join(project,'important.txt'),'Keep');
 await mkdir(path.join(workspace,'qa-unmarked-aBc123','data'),{recursive:true});await writeFile(path.join(workspace,'qa-unmarked-aBc123','data','important.txt'),'Keep');
 await writeFile(path.join(workspace, 'qa-ordinary-gHi789'), 'Keep');
 const expected=Buffer.byteLength('Synthetic Exomina QA profile. Contains no personal data.');
 const dry=await runManagedMaintenance({workspace,now:NOW,dryRun:true});assert.equal(dry.eligibleBytes,expected);assert.equal(dry.complete,true);await lstat(path.join(root,'data'));
 const result=await runManagedMaintenance({workspace,now:NOW,idleCheck:async()=>true});assert.equal(result.removed,1);assert.equal(result.bytes,expected);await assert.rejects(lstat(path.join(root,'data')),{code:'ENOENT'});
 assert.equal(await readFile(path.join(root,'result.json'),'utf8'),'Retain the result.');assert.equal(await readFile(path.join(project,'important.txt'),'utf8'),'Keep');await lstat(path.join(workspace,'qa-unmarked-aBc123','data'));
});
test('recent, busy, protected and unknown process state retain payloads',async t=>{
 const workspace=await fixture(t),root=await qa(workspace);
 assert.equal((await reviewManagedMaintenance({workspace})).candidates.length,0);
 assert.equal((await runManagedMaintenance({workspace,now:NOW,idleCheck:async()=>false})).removed,0);
 assert.equal((await runManagedMaintenance({workspace,now:NOW,protectedPaths:[path.join(root,'data')],idleCheck:async()=>true})).removed,0);
 assert.equal((await runManagedMaintenance({workspace,now:NOW,idleCheck:async()=>undefined})).removed,0);await lstat(path.join(root,'data'));
});
test('links, hard links and linked workspace ancestors are refused',async t=>{
 const workspace=await fixture(t),root=await qa(workspace),outside=path.join(workspace,'precious');await mkdir(outside);await writeFile(path.join(outside,'keep.txt'),'Keep');
 await symlink(outside,path.join(root,'data','linked'),process.platform==='win32'?'junction':'dir');assert.equal((await runManagedMaintenance({workspace,now:NOW,idleCheck:async()=>true})).removed,0);await lstat(path.join(outside,'keep.txt'));
 await rm(path.join(root,'data','linked'));await link(path.join(outside,'keep.txt'),path.join(root,'data','hard'));assert.equal((await runManagedMaintenance({workspace,now:NOW,idleCheck:async()=>true})).removed,0);
 const alias=path.join(workspace,'alias');await symlink(workspace,alias,process.platform==='win32'?'junction':'dir');await assert.rejects(reviewManagedMaintenance({workspace:alias}),/Linked/);
});
test('changed payload or ownership marker during admission is kept',async t=>{
 const workspace=await fixture(t),root=await qa(workspace);
 const changed=await runManagedMaintenance({workspace,now:NOW,idleCheck:async()=>{await writeFile(path.join(root,'data','new.txt'),'New work');return true;}});assert.equal(changed.removed,0);await lstat(path.join(root,'data','new.txt'));
});
test('bounded scans and per-pass byte caps never remove incomplete or oversized work',async t=>{
 const workspace=await fixture(t),root=await qa(workspace);
 assert.equal((await runManagedMaintenance({workspace,now:NOW,maxEntries:1,idleCheck:async()=>true})).removed,0);
 assert.equal((await runManagedMaintenance({workspace,now:NOW,maxDeleteBytes:1,idleCheck:async()=>true})).removed,0);await lstat(path.join(root,'data'));
});
test('busy fixtures cannot turn a bounded pass into unbounded process probes',async t=>{
 const workspace=await fixture(t);await qa(workspace);await qa(workspace,'qa-other-aBc123');let calls=0;
 const result=await runManagedMaintenance({workspace,now:NOW,maxAttempts:1,idleCheck:async()=>{calls++;return false;}});
 assert.equal(calls,1);assert.equal(result.attempted,1);assert.equal(result.removed,0);assert.equal(result.complete,false);
});

test('discovery of unmarked fixtures and ordinary entries shares the scan entry budget',async t=>{
 for(const names of [['qa-unmarked-aBc123','qa-other-dEf456'],['project-a','project-b']]){
  const workspace=await fixture(t);for(const name of names)await mkdir(path.join(workspace,name));
  const result=await reviewManagedMaintenance({workspace,maxEntries:1});
  assert.equal(result.complete,false);assert.deepEqual(result.candidates,[]);
  for(const name of names)assert.ok((await lstat(path.join(workspace,name))).isDirectory());
 }
});

test('expired discovery deadline reports incomplete even without eligible payloads',async t=>{
 const workspace=await fixture(t);await mkdir(path.join(workspace,'qa-unmarked-aBc123'));
 const result=await reviewManagedMaintenance({workspace,maxMs:-1});
 assert.equal(result.complete,false);assert.deepEqual(result.candidates,[]);
});

test('discovery rechecks a positive time budget between unmarked fixtures',async t=>{
 const workspace=await fixture(t);
 for(const name of ['qa-one-aBc123','qa-two-dEf456'])await mkdir(path.join(workspace,name));
 const times=[1000,1000,1002];t.mock.method(Date,'now',()=>times.shift()??1002);
 const result=await reviewManagedMaintenance({workspace,now:NOW,maxMs:1});
 assert.equal(result.complete,false);assert.deepEqual(result.candidates,[]);
});

test('a truncated discovery cannot probe or delete an unreviewed payload',async t=>{
 const workspace=await fixture(t),root=await qa(workspace);let calls=0;
 const result=await runManagedMaintenance({workspace,now:NOW,maxEntries:1,idleCheck:async()=>{calls++;return true;}});
 assert.equal(result.complete,false);assert.equal(result.removed,0);assert.equal(calls,0);
 assert.equal(await readFile(path.join(root,'result.json'),'utf8'),'Retain the result.');
 await lstat(path.join(root,'data','synthetic-profile.txt'));
});

test('streamed inventories retain nested removal order and preserve fixture evidence',async t=>{
 const workspace=await fixture(t),root=await qa(workspace);
 for(const relative of ['z/deep','a/deep']){
  const folder=path.join(root,'data',relative);await mkdir(folder,{recursive:true});await writeFile(path.join(folder,'payload.txt'),'Synthetic');
 }
 const result=await runManagedMaintenance({workspace,now:NOW,idleCheck:async()=>true});
 assert.equal(result.removed,1);assert.deepEqual(result.partial,[]);assert.deepEqual(result.skipped,[]);
 await assert.rejects(lstat(path.join(root,'data')),{code:'ENOENT'});
 assert.equal(await readFile(path.join(root,'result.json'),'utf8'),'Retain the result.');
});

for (const [description, relative, reported] of [
 ['marker', 'profile-preparation.json', 'qa-blocked-aBc123'],
 ['payload root', 'data', 'qa-blocked-aBc123/data'],
 ['descendant', 'data/synthetic-profile.txt', 'qa-blocked-aBc123/data'],
]) {
 test('a maintenance scan reports an unreadable ' + description, async t => {
  const workspace = await fixture(t);
  const blocked = await qa(workspace, 'qa-blocked-aBc123');
  const healthy = await qa(workspace, 'qa-healthy-dEf456');
  const denied = path.resolve(blocked, relative);
  const secondDenial = path.join(blocked, 'install');
  await mkdir(secondDenial);
  const entries = await fs.readdir(workspace, {withFileTypes: true});
  entries.sort((a, b) => a.name.localeCompare(b.name));
  assert.equal(entries[0].name, path.basename(blocked));

  const nativeStat = fs.lstat;
  const nativeOpen = fs.opendir;
  const stat = t.mock.method(fs, 'lstat', async (file, ...args) => {
   if (file === denied || file === secondDenial) {
    throw Object.assign(Error('synthetic native error ' + file), {code: 'EPERM'});
   }
   return nativeStat(file, ...args);
  });
  const open = t.mock.method(fs, 'opendir', async (folder, ...args) => {
   if (folder !== workspace) {
    return nativeOpen(folder, ...args);
   }
   return {async *[Symbol.asyncIterator]() { yield* entries; }};
  });
  syncBuiltinESMExports();
  let dry, result;
  const inspected = [];
  try {
   dry = await runManagedMaintenance({workspace, now: NOW, dryRun: true});
   result = await runManagedMaintenance({
    workspace, now: NOW, idleCheck: async folder => {
     inspected.push(folder);
     return true;
    },
   });
  } finally {
   stat.mock.restore();
   open.mock.restore();
   syncBuiltinESMExports();
  }

  const survivor = path.join(blocked, 'data', 'synthetic-profile.txt');
  const bytes = Buffer.byteLength(await readFile(survivor, 'utf8'));
  assert.equal(dry.attempted, 0);
  assert.deepEqual(inspected, [healthy]);
  assert.equal(result.removed, 1);
  assert.equal(result.bytes, bytes);
  assert.equal((await lstat(secondDenial)).isDirectory(), true);
  await assert.rejects(lstat(path.join(healthy, 'data')), {code: 'ENOENT'});
  for (const item of [blocked, healthy]) {
   assert.equal(await readFile(path.join(item, 'result.json'), 'utf8'), 'Retain the result.');
  }
  for (const report of [dry, result]) {
   assert.equal(report.eligibleBytes, bytes);
   assert.equal(report.complete, false);
   assert.equal(report.skipped.length, 1);
   assert.equal(report.skipped[0].name, reported);
   assert.match(report.skipped[0].reason, /could not/i);
   assert.ok(!report.skipped[0].reason.includes(workspace));
  }
 });
}
