import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {FeaturePackages} from '../desktop/feature-packages.mjs';
import {FeatureSandbox} from '../desktop/feature-sandbox.mjs';

const deferred=()=>{let resolve;const promise=new Promise(ok=>{resolve=ok;});return {promise,resolve};};
const files=(version='1.0.0')=>[
  {name:'exomina-feature.json',text:JSON.stringify({id:'commit-board',name:'Commit board',description:'Synthetic storage fixture.',version,apiVersion:2,app:{page:{file:'page.html',title:'Board'},script:'logic.js'}})},
  {name:'page.html',text:'<h1>Board</h1>'},{name:'logic.js',text:'// No external effects.'}
];
async function fixture(t){
  const root=await mkdtemp(path.join(tmpdir(),'exomina-feature-commit-'));let servers=[];
  const packages=await new FeaturePackages({root,approve:async()=>true,getServers:()=>servers,saveServers:async value=>{servers=value;},external:{status:[],async disconnect(){},async refresh(){}}}).init();
  const install=async(version='1.0.0')=>{const preview=packages.prepare(files(version),'fixture');await packages.activate(preview.previewId,'fixture');};
  await install();
  const sandbox=new FeatureSandbox({packages});
  const token=(await sandbox.mount({id:'commit-board',placement:'page'})).token;
  const fresh=async()=>{const other=new FeatureSandbox({packages});const {token}=await other.mount({id:'commit-board',placement:'page'});return {get:key=>other.call(token,'storage.get',{key}),keys:()=>other.call(token,'storage.keys',{})};};
  const call=(method,args)=>sandbox.call(token,'storage.'+method,args);
  t.after(async()=>{await Promise.all([...sandbox.saves.values()]);await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
  return {root,packages,sandbox,token,install,fresh,call,storeFile:sandbox.storeFile('commit-board')};
}

test('a save queued across replacement cannot succeed without reaching a fresh instance',async t=>{
  const f=await fixture(t);await f.call('set',{key:'kept',value:'before'});
  const gate=deferred();const blocked=f.sandbox.serialSave('store:commit-board',()=>gate.promise);
  const entry=await f.sandbox.store(f.sandbox.mounts.get(f.token));
  const pending=f.call('set',{key:'late',value:'must not be falsely acknowledged'});
  // storage.set has reached the real serial-save queue before the lifecycle change.
  await new Promise(resolve=>setImmediate(resolve));
  try{await f.install('1.1.0');f.sandbox.sync();}finally{gate.resolve();}
  await blocked;
  const result=await pending.then(value=>({ok:true,value}),error=>({ok:false,error:error.message}));
  const after=await f.fresh();
  assert.ok(!result.ok||await after.get('late')==='must not be falsely acknowledged','storage.set returned success but a fresh instance has no acknowledged value');
  assert.equal(await after.get('kept'),'before');
  if(!result.ok)assert.equal(entry.map.has('late'),false,'rejected stale mutation leaked into the shared cache');
});

test('a rejected write cannot leak its value into a later successful write',async t=>{
  const f=await fixture(t);await f.call('set',{key:'kept',value:'before'});
  const original=f.sandbox.atomic.bind(f.sandbox);let fail=true;
  f.sandbox.atomic=async(...args)=>{if(fail&&args[0]===f.storeFile){fail=false;throw Error('synthetic write failure');}return original(...args);};
  await assert.rejects(f.call('set',{key:'failed',value:'must stay absent'}),/synthetic write failure/);
  assert.equal(await f.call('get',{key:'failed'}),null,'failed mutation changed the live value');
  await f.call('set',{key:'later',value:'acknowledged'});
  const after=await f.fresh();assert.equal(await after.get('failed'),null);assert.equal(await after.get('later'),'acknowledged');
  assert.equal(await after.get('kept'),'before');
});

test('a rejected remove retains the value in memory and after a later save',async t=>{
  const f=await fixture(t);await f.call('set',{key:'kept',value:'before'});
  const original=f.sandbox.atomic.bind(f.sandbox);let fail=true;
  f.sandbox.atomic=async(...args)=>{if(fail&&args[0]===f.storeFile){fail=false;throw Error('synthetic remove failure');}return original(...args);};
  await assert.rejects(f.call('remove',{key:'kept'}),/synthetic remove failure/);
  assert.equal(await f.call('get',{key:'kept'}),'before','failed remove deleted the live value');
  await f.call('set',{key:'later',value:1});const after=await f.fresh();assert.equal(await after.get('kept'),'before');
});


for(const action of ['disable','remove','unmount'])test('queued set and remove reject after '+action+' without changing retained data',async t=>{
  const f=await fixture(t);await f.call('set',{key:'kept',value:{text:'before'}});
  const gate=deferred();t.after(()=>gate.resolve());
  const blocked=f.sandbox.serialSave('store:commit-board',()=>gate.promise);
  const operations=[f.call('set',{key:'late',value:2}),f.call('remove',{key:'kept'})].map(p=>p.then(value=>({value}),error=>({error:error.message})));
  await new Promise(resolve=>setImmediate(resolve));
  if(action==='unmount')f.sandbox.unmount(f.token);else{await f.packages.change('commit-board',action);f.sandbox.sync();}
  gate.resolve();await blocked;for(const result of await Promise.all(operations))assert.match(result.error||'',/turned off|closed|replaced|updated/);
  const saved=JSON.parse(await readFile(f.storeFile,'utf8'));assert.deepEqual(saved,{kept:{text:'before'}});
  if(action==='disable')await f.packages.change('commit-board','enable');
  if(action==='remove')await f.install('1.1.0');
  const after=await f.fresh();assert.deepEqual(await after.get('kept'),{text:'before'});assert.equal(await after.get('late'),null);
});

test('reads see committed values while a set or remove waits for its write',async t=>{
  const f=await fixture(t);await f.call('set',{key:'kept',value:1});
  const original=f.sandbox.atomic.bind(f.sandbox);
  for(const [method,args,expected]of [['set',{key:'kept',value:2},2],['remove',{key:'kept'},null]]){
    const entered=deferred(),release=deferred();t.after(()=>release.resolve());
    f.sandbox.atomic=async(...args)=>{entered.resolve();await release.promise;return original(...args);};
    const before=await f.call('get',{key:'kept'}),pending=f.call(method,args);await entered.promise;
    assert.equal(await f.call('get',{key:'kept'}),before);
    release.resolve();assert.equal(await pending,true);assert.equal(await f.call('get',{key:'kept'}),expected);
  }
});

test('new generation waits behind an older admitted commit and derives from its committed map',async t=>{
  const f=await fixture(t);await f.call('set',{key:'kept',value:1});
  const original=f.sandbox.atomic.bind(f.sandbox),committed=deferred(),release=deferred();t.after(()=>release.resolve());let hold=true;
  f.sandbox.atomic=async(...args)=>{await original(...args);if(hold){hold=false;committed.resolve();await release.promise;}};
  const older=f.call('set',{key:'old',value:'committed before replacement'});await committed.promise;
  await f.install('1.1.0');f.sandbox.sync();
  const next=(await f.sandbox.mount({id:'commit-board',placement:'page'})).token;
  assert.equal(await f.sandbox.call(next,'storage.get',{key:'old'}),null,'pending commit has not published its cache yet');
  const newer=f.sandbox.call(next,'storage.set',{key:'new',value:2});release.resolve();
  assert.equal(await older,true);assert.equal(await newer,true);
  const after=await f.fresh();assert.equal(await after.get('old'),'committed before replacement');assert.equal(await after.get('new'),2);assert.equal(await after.get('kept'),1);
});

for(const action of ['disable','update','unmount'])test('revocation during staging aborts before rename: '+action,async t=>{
  const f=await fixture(t);await f.call('set',{key:'kept',value:1});
  const original=f.sandbox.atomic.bind(f.sandbox);let checked=false;
  f.sandbox.atomic=async(file,text,beforeCommit)=>{
    if(action==='unmount')f.sandbox.unmount(f.token);else if(action==='update')await f.install('1.1.0');else await f.packages.change('commit-board','disable');
    f.sandbox.sync();
    // Real atomic writes the temporary, then runs the production synchronous check.
    return original(file,text,()=>{checked=true;beforeCommit();});
  };
  await assert.rejects(f.call('set',{key:'late',value:2}),/turned off|removed|updated/);assert.equal(checked,true);
  const {readdir}=await import('node:fs/promises');
  assert.deepEqual((await readdir(path.dirname(f.storeFile))).filter(name=>name.endsWith('.tmp')),[]);
  assert.deepEqual(JSON.parse(await readFile(f.storeFile,'utf8')),{kept:1});
});

test('real rename failure preserves committed state, cleans the owned temporary and permits retry',async t=>{
  const {rename,readdir}=await import('node:fs/promises');
  const f=await fixture(t);await f.call('set',{key:'kept',value:1});
  const saved=f.storeFile+'.saved';await rename(f.storeFile,saved);await mkdir(f.storeFile);
  try{
    await assert.rejects(f.call('set',{key:'failed',value:2}));
    assert.equal(await f.call('get',{key:'failed'}),null);assert.equal(await f.call('get',{key:'kept'}),1);
    assert.deepEqual((await readdir(path.dirname(f.storeFile))).filter(name=>name.endsWith('.tmp')),[]);
  }finally{await rm(f.storeFile,{recursive:true});await rename(saved,f.storeFile);}
  await f.call('set',{key:'later',value:3});const after=await f.fresh();assert.equal(await after.get('failed'),null);assert.equal(await after.get('later'),3);
});

test('concurrent page and logic mutations retain admission order and exact reopen values',async t=>{
  const f=await fixture(t);const logic=(await f.sandbox.mount({id:'commit-board',placement:'logic'})).token;
  const operations=[
    f.call('set',{key:'same',value:1}),
    f.sandbox.call(logic,'storage.set',{key:'same',value:2},{source:'logic'}),
    f.call('remove',{key:'same'}),
    f.sandbox.call(logic,'storage.set',{key:'same',value:4},{source:'logic'}),
    ...Array.from({length:20},(_,i)=>f.call('set',{key:'key-'+i,value:{i,text:'界'.repeat(i)}}))
  ];
  assert.ok((await Promise.all(operations)).every(value=>value===true));
  const after=await f.fresh();assert.equal(await after.get('same'),4);assert.equal((await after.keys()).length,21);
  for(let i=0;i<20;i++)assert.deepEqual(await after.get('key-'+i),{i,text:'界'.repeat(i)});
});

test('failed mutation does not consume the last key slot or UTF-8 byte quota',async t=>{
  const f=await fixture(t);
  // Load a real on-disk near-quota fixture; thousands of API calls would hit the
  // separate request-rate limiter rather than exercise storage admission.
  const seed=Object.fromEntries(Array.from({length:1999},(_,i)=>['k'+i,i<4?'x'.repeat(1_048_000):0]));
  await writeFile(f.storeFile,JSON.stringify(seed));
  const entry=await f.sandbox.store(f.sandbox.mounts.get(f.token));
  const beforeBytes=entry.bytes,original=f.sandbox.atomic.bind(f.sandbox);let fail=true;
  f.sandbox.atomic=async(...args)=>{if(fail){fail=false;throw Error('synthetic quota failure');}return original(...args);};
  await assert.rejects(f.call('set',{key:'failed',value:'界'.repeat(300000)}),/synthetic quota failure/);
  assert.equal(entry.bytes,beforeBytes);assert.equal(entry.map.size,1999);
  await f.call('set',{key:'last',value:'界'});await assert.rejects(f.call('set',{key:'excess',value:0}),/2000/);
  const after=await f.fresh();assert.equal(await after.get('failed'),null);assert.equal(await after.get('last'),'界');assert.equal((await after.keys()).length,2000);
});

test('values are snapshotted at admission and reads cannot mutate committed objects',async t=>{
  const f=await fixture(t);const gate=deferred();t.after(()=>gate.resolve());
  const blocked=f.sandbox.serialSave('store:commit-board',()=>gate.promise),value={rows:[{text:'before'}]};
  const pending=f.call('set',{key:'object',value});value.rows[0].text='after';gate.resolve();await blocked;await pending;
  const read=await f.call('get',{key:'object'});assert.equal(read.rows[0].text,'before');read.rows.push({text:'alias'});
  assert.deepEqual(await (await f.fresh()).get('object'),{rows:[{text:'before'}]});assert.equal((await f.call('get',{key:'object'})).rows.length,1);
  await f.call('set',{key:'__proto__',value:{safe:true}});assert.deepEqual(await (await f.fresh()).get('__proto__'),{safe:true});
});

test('preview mutations share ordering, stay isolated and never create stored files',async t=>{
  const {access}=await import('node:fs/promises');const f=await fixture(t);
  const preview=f.packages.prepare(files('1.1.0'),'fixture'),m=await f.sandbox.mount({previewId:preview.previewId,owner:'fixture',placement:'page'});
  const call=(method,args)=>f.sandbox.call(m.token,'storage.'+method,args);
  await Promise.all([call('set',{key:'same',value:1}),call('remove',{key:'same'}),call('set',{key:'same',value:3})]);
  assert.equal(await call('get',{key:'same'}),3);assert.equal(await f.call('get',{key:'same'}),null);
  await assert.rejects(access(f.storeFile),{code:'ENOENT'});
  f.sandbox.unmount(m.token);await assert.rejects(call('set',{key:'late',value:4}),/closed or replaced/);
});


test('same-tick requests share one commit and preserve ordered replacement/removal results',async t=>{
  const f=await fixture(t);let writes=0;const original=f.sandbox.atomic.bind(f.sandbox);
  f.sandbox.atomic=async(...args)=>{writes++;return original(...args);};
  const result=await Promise.all([f.call('set',{key:'a',value:1}),f.call('set',{key:'a',value:2}),f.call('remove',{key:'a'}),f.call('remove',{key:'a'}),f.call('set',{key:'b',value:3})]);
  assert.deepEqual(result,[true,true,true,false,true]);assert.equal(writes,1);
  assert.deepEqual(JSON.parse(await readFile(f.storeFile,'utf8')),{b:3});
  assert.equal(await (await f.fresh()).get('a'),null);assert.equal(await (await f.fresh()).get('b'),3);
});

test('a failed batch rejects every included operation and a later waiting batch can commit',async t=>{
  const f=await fixture(t);await f.call('set',{key:'kept',value:1});
  const original=f.sandbox.atomic.bind(f.sandbox),entered=deferred(),release=deferred();t.after(()=>release.resolve());let first=true;
  f.sandbox.atomic=async(...args)=>{if(first){first=false;entered.resolve();await release.promise;throw Error('synthetic batch failure');}return original(...args);};
  const failed=[f.call('set',{key:'failed',value:2}),f.call('remove',{key:'kept'}),f.call('remove',{key:'missing'})].map(p=>p.then(()=>({ok:true}),error=>({ok:false,error:error.message})));
  await entered.promise;
  const next=f.call('set',{key:'later',value:3});release.resolve();
  for(const result of await Promise.all(failed)){assert.equal(result.ok,false);assert.match(result.error,/synthetic batch failure/);}
  assert.equal(await next,true);const after=await f.fresh();assert.equal(await after.get('kept'),1);assert.equal(await after.get('failed'),null);assert.equal(await after.get('later'),3);
});

test('a quota-refused operation does not poison valid operations in its batch',async t=>{
  const f=await fixture(t);await writeFile(f.storeFile,JSON.stringify(Object.fromEntries(Array.from({length:5},(_,i)=>['seed'+i,'x'.repeat(900000)]))));
  const results=await Promise.allSettled([f.call('set',{key:'first',value:'x'.repeat(100000)}),f.call('set',{key:'too-big',value:'x'.repeat(900000)}),f.call('set',{key:'last',value:'界'.repeat(10000)})]);
  assert.deepEqual(results.map(result=>result.status),['fulfilled','rejected','fulfilled']);assert.match(results[1].reason.message,/5 MiB/);
  const after=await f.fresh();assert.equal((await after.get('first')).length,100000);assert.equal(await after.get('too-big'),null);assert.equal((await after.get('last')).length,10000);
});

test('a different feature is not blocked by a held storage queue',async t=>{
  const f=await fixture(t),list=files(),manifest=JSON.parse(list[0].text);manifest.id='other-board';list[0].text=JSON.stringify(manifest);
  const preview=f.packages.prepare(list,'fixture');await f.packages.activate(preview.previewId,'fixture');
  const {token}=await f.sandbox.mount({id:'other-board',placement:'page'}),gate=deferred();t.after(()=>gate.resolve());
  const blocked=f.sandbox.serialSave('store:commit-board',()=>gate.promise),pending=f.call('set',{key:'a',value:1});
  assert.equal(await f.sandbox.call(token,'storage.set',{key:'a',value:2}),true);
  assert.equal(await f.sandbox.call(token,'storage.get',{key:'a'}),2);gate.resolve();await blocked;await pending;
  assert.equal(await f.call('get',{key:'a'}),1);
});
