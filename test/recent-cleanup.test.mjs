import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {syncBuiltinESMExports} from 'node:module';
import {reviewManagedMaintenance,runManagedMaintenance} from '../desktop/managed-maintenance.mjs';
import {pruneTemporaryFiles,folderBytes,DiskGuard} from '../desktop/disk-guard.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

const DAY=86400000,FILE_BYTES=31,LEAVES=40;
async function fixture(t,{kind='managed',nested=false,recent=true}={}) {
  const root=await temporaryDirectory(t,'exomina-recent-cleanup-',{dispose:async()=>{t.mock.restoreAll();syncBuiltinESMExports();}});
  const workspace=path.join(root,kind==='managed'?'workspace':'runtime-tmp');await fs.mkdir(workspace);
  const names=kind==='managed'?['qa-first-aBc123','qa-later-dEf456']:['first','later'];
  const first=path.join(workspace,names[0]),later=path.join(workspace,names[1]);
  for(const target of [first,later])await fs.mkdir(kind==='managed'?path.join(target,'data'):target,{recursive:true});
  if(kind==='managed')for(const target of [first,later]){
    await fs.writeFile(path.join(target,'profile-preparation.json'),JSON.stringify({syntheticOnly:true,personalProfileAccessed:false}));
    await fs.writeFile(path.join(target,'result.json'),'Keep evidence.');
  }
  const firstData=kind==='managed'?path.join(first,'data'):first,laterData=kind==='managed'?path.join(later,'data'):later;
  const large=nested?path.join(firstData,'z-large'):firstData;
  if(nested)await fs.mkdir(large);
  for(let i=0;i<LEAVES;i++)await fs.writeFile(path.join(large,'leaf-'+i+'.tmp'),'x'.repeat(FILE_BYTES));
  const witness=nested?path.join(firstData,'a-witness.tmp'):firstData;
  if(nested)await fs.writeFile(witness,'Recent synthetic work.');
  await fs.writeFile(path.join(laterData,'old.tmp'),'Old synthetic work.');
  const now=Date.now()+20*DAY,cutoff=now-7*DAY;
  if(recent)await fs.utimes(witness,new Date(now),new Date(now));
  const orders=new Map();
  // Force the interesting order at the filesystem boundary. Dirent data and
  // every payload stat/read/removal are real; tests don't depend on OS order.
  orders.set(workspace,(await fs.readdir(workspace,{withFileTypes:true})).sort((a,b)=>names.indexOf(a.name)-names.indexOf(b.name)));
  if(nested)orders.set(firstData,(await fs.readdir(firstData,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name)));
  return {root,workspace,first,later,firstData,laterData,large,witness,now,cutoff,orders,
    review:options=>reviewManagedMaintenance({workspace,now,maxEntries:8,...options}),
    run:options=>runManagedMaintenance({workspace,now,maxEntries:8,idleCheck:async()=>true,...options}),
    prune:options=>pruneTemporaryFiles(workspace,{now,maxEntries:8,...options})};
}
function observe(t,f,{failOpen,afterStat}={}) {
  const calls={lstat:[],opendir:[]},nativeStat=fs.lstat,nativeOpen=fs.opendir;
  t.mock.method(fs,'lstat',async(file,...args)=>{
    calls.lstat.push(String(file));const info=await nativeStat(file,...args);await afterStat?.(file,info);return info;
  });
  t.mock.method(fs,'opendir',async(file,...args)=>{
    calls.opendir.push(String(file));if(file===failOpen)throw Error('Synthetic unreadable retained remainder.');
    if(f.orders.has(file))return {async *[Symbol.asyncIterator](){yield* f.orders.get(file);}};
    return nativeOpen(file,...args);
  });
  syncBuiltinESMExports();return calls;
}
async function kept(f,{removed=false}={}) {
  assert.ok((await fs.lstat(f.firstData)).isDirectory());
  assert.equal(await fs.readFile(path.join(f.large,'leaf-0.tmp'),'utf8'),'x'.repeat(FILE_BYTES));
  if(removed)await assert.rejects(fs.lstat(f.laterData),{code:'ENOENT'});
  else assert.equal(await fs.readFile(path.join(f.laterData,'old.tmp'),'utf8'),'Old synthetic work.');
  if(f.first!==f.firstData)for(const target of [f.first,f.later])assert.equal(await fs.readFile(path.join(target,'result.json'),'utf8'),'Keep evidence.');
}

for(const nested of [false,true])test('managed review reaches old payload beside a recent '+(nested?'descendant':'root')+' within its entry budget',async t=>{
  const f=await fixture(t,{nested}),calls=observe(t,f);
  const result=await f.review();
  t.diagnostic(JSON.stringify({candidates:result.candidates.map(item=>item.fixture+'/'+item.payload),complete:result.complete,stats:calls.lstat.length,opens:calls.opendir.length}));
  assert.deepEqual(result.candidates.map(item=>item.path),[f.laterData]);assert.equal(result.complete,true);
  assert.ok(result.skipped.some(item=>item.name.endsWith('/data')&&/recent synthetic work/.test(item.reason)));
  assert.ok(!calls.opendir.includes(f.large),'The known-recent remainder is never opened.');
  assert.ok(!calls.lstat.includes(path.join(f.large,'leaf-0.tmp')));
  await kept(f);
});
for(const nested of [false,true])test('runtime cleanup reaches old entry beside a recent '+(nested?'descendant':'root')+' within its entry budget',async t=>{
  const f=await fixture(t,{kind:'runtime',nested}),calls=observe(t,f),result=await f.prune();
  t.diagnostic(JSON.stringify({result,stats:calls.lstat.length,opens:calls.opendir.length}));
  assert.deepEqual(result,{removed:1,bytes:Buffer.byteLength('Old synthetic work.'),kept:1,complete:true});
  assert.ok(!calls.opendir.includes(f.large),'The known-recent remainder is never opened.');
  assert.ok(!calls.lstat.includes(path.join(f.large,'leaf-0.tmp')));await kept(f,{removed:true});
});

test('managed run disposes only the old inventoried payload and retains both evidence files',async t=>{
  const f=await fixture(t),calls=observe(t,f),result=await f.run();
  assert.equal(result.removed,1);assert.equal(result.bytes,Buffer.byteLength('Old synthetic work.'));assert.equal(result.complete,true);
  assert.deepEqual(result.deleted,[{name:'qa-later-dEf456/data',bytes:Buffer.byteLength('Old synthetic work.')}]);
  assert.ok(!calls.opendir.includes(f.firstData));await kept(f,{removed:true});
});

for(const kind of ['managed','runtime'])test(kind+' treats activity at the exact cutoff as a sufficient keep witness',async t=>{
  const f=await fixture(t,{kind});await fs.utimes(f.witness,new Date(f.cutoff),new Date(f.cutoff));
  const calls=observe(t,f),result=kind==='managed'?await f.review():await f.prune();
  assert.equal(result.complete,true);assert.ok(!calls.opendir.includes(f.firstData));
  if(kind==='managed')assert.deepEqual(result.candidates.map(item=>item.path),[f.laterData]);else assert.equal(result.removed,1);
  await kept(f,{removed:kind==='runtime'});
});

for(const kind of ['managed','runtime'])test(kind+' does not open an unreadable remainder once retention is established',async t=>{
  const f=await fixture(t,{kind,nested:true}),calls=observe(t,f,{failOpen:f.large});
  const result=kind==='managed'?await f.review():await f.prune();assert.equal(result.complete,true);
  assert.ok(!calls.opendir.includes(f.large),'Retention does not need an attempted remainder read.');
  if(kind==='managed')assert.deepEqual(result.candidates.map(item=>item.path),[f.laterData]);else assert.equal(result.removed,1);
  await kept(f,{removed:kind==='runtime'});
});

test('usage measurement remains complete for recent trees instead of reusing cleanup exclusion',async t=>{
  const f=await fixture(t,{kind:'runtime',nested:true}),calls=observe(t,f);
  const measured=await folderBytes(f.firstData);
  assert.deepEqual(measured,{bytes:LEAVES*FILE_BYTES+Buffer.byteLength('Recent synthetic work.'),complete:true});
  assert.ok(calls.opendir.includes(f.large));await kept(f);
});

for(const kind of ['managed','runtime'])test(kind+' does not treat an all-old over-budget inventory as a keep witness or removal authority',async t=>{
  const f=await fixture(t,{kind,recent:false});observe(t,f);
  const result=kind==='managed'?await f.run():await f.prune();assert.equal(result.complete,false);assert.equal(result.removed,0);
  await kept(f);
});

for(const kind of ['managed','runtime'])test(kind+' still scans all-old trees fully and accounts for removed bytes',async t=>{
  const f=await fixture(t,{kind,recent:false}),calls=observe(t,f);
  const result=kind==='managed'?await f.run({maxEntries:200}):await f.prune({maxEntries:200});
  assert.equal(result.removed,2);assert.equal(result.bytes,LEAVES*FILE_BYTES+Buffer.byteLength('Old synthetic work.'));assert.equal(result.complete,true);
  assert.ok(calls.opendir.includes(f.large));await assert.rejects(fs.lstat(f.firstData),{code:'ENOENT'});await assert.rejects(fs.lstat(f.laterData),{code:'ENOENT'});
});

for(const kind of ['managed','runtime'])test(kind+' retains a newly created tree even when its modified date looks old',async t=>{
  const f=await fixture(t,{kind,recent:false}),calls=observe(t,f,{afterStat:(file,info)=>{
    if(file===f.firstData&&typeof info.birthtimeMs==='number')info.birthtimeMs=f.now;
  }});
  const result=kind==='managed'?await f.review():await f.prune();assert.equal(result.complete,true);
  assert.ok(!calls.opendir.includes(f.firstData));
  if(kind==='managed')assert.deepEqual(result.candidates.map(item=>item.path),[f.laterData]);else assert.equal(result.removed,1);
  await kept(f,{removed:kind==='runtime'});
});

for(const kind of ['managed','runtime'])test(kind+' cannot accept a nested witness beyond the entry budget',async t=>{
  const f=await fixture(t,{kind,nested:true}),calls=observe(t,f);
  const options={maxEntries:kind==='managed'?2:1};
  const result=kind==='managed'?await f.run(options):await f.prune(options);
  assert.equal(result.complete,false);assert.equal(result.removed,0);
  assert.ok(!calls.lstat.includes(f.witness),'The unadmitted node is never inspected.');await kept(f);
});

for(const kind of ['managed','runtime'])test(kind+' reports incomplete if reading the recent witness crosses the deadline',async t=>{
  const f=await fixture(t,{kind,nested:true});let expired=false;
  observe(t,f,{afterStat:(file,info)=>{if(file===f.witness&&typeof info.mtimeMs==='number')expired=true;}});
  t.mock.method(Date,'now',()=>expired?1002:1000);
  const result=kind==='managed'?await f.run({maxMs:1}):await f.prune({maxMs:1});
  assert.equal(result.complete,false);assert.equal(result.removed,0);await kept(f);
});
