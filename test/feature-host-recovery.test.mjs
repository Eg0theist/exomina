import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,lstat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {FeaturePackages} from '../desktop/feature-packages.mjs';
import {FeatureSandbox} from '../desktop/feature-sandbox.mjs';
import {readFeatureHost,FEATURE_HOST_LIMIT} from '../desktop/feature-host-state.mjs';

const files=id=>[
  {name:'exomina-feature.json',text:JSON.stringify({id,name:id,description:'Synthetic recovery fixture.',version:'1.0.0',apiVersion:2,permissions:{chats:true,notes:true,memory:true,tasks:true,ai:true},app:{page:{file:'page.html',title:id},script:'logic.js',automations:[{id:'poll',title:'Poll',every:15}]}})},
  {name:'page.html',text:'<h1>Fixture</h1>'},{name:'logic.js',text:'// Synthetic fixture'}
];
async function fixture(t){
  const root=await mkdtemp(path.join(tmpdir(),'exomina-host-recovery-'));let servers=[];
  let sandbox;
  // Own the fixture before package creation: a denied setup must not skip teardown.
  t.after(async()=>{if(sandbox)await Promise.all([...sandbox.saves.values()]);await rm(root,{recursive:true,force:true});});
  const packages=await new FeaturePackages({root,approve:async()=>true,getServers:()=>servers,saveServers:async value=>{servers=value;},external:{status:[],async disconnect(){},async refresh(){}}}).init();
  for(const id of ['broken','healthy']){const preview=packages.prepare(files(id),'fixture');await packages.activate(preview.previewId,'fixture');}
  const effects=[];
  const make=()=>new FeatureSandbox({packages,engine:{allowed:()=>true,listChats:()=>{effects.push('chats');return [{id:'sample',title:'Synthetic chat',messages:[]}];}},askAI:async()=>{effects.push('ai');return 'sample';}});
  sandbox=make();const file=sandbox.hostFile('broken');
  await mkdir(path.dirname(file),{recursive:true});
  const token=(await sandbox.mount({id:'broken',placement:'page'})).token;
  return {root,packages,sandbox,make,file,token,effects};
}

test('missing host controls retain install defaults without writing a file',async t=>{
  const f=await fixture(t),host=await f.sandbox.hostView('broken');
  assert.deepEqual(host.access,{chats:true,notes:true,memory:true,tasks:true});
  assert.deepEqual(host.limits,{aiPerDay:0,tasksPerDay:0});
  assert.equal(host.autoTasks,false);
  await assert.rejects(readFile(f.file),{code:'ENOENT'});
});

for(const [name,text] of [['truncated','{"off":{"chats":true}'],['array','[]'],['null','null'],['string','"damaged"'],['oversized',' '.repeat(256*1024)]])test(name+' existing host state refuses engine access and retains its bytes',async t=>{
  const f=await fixture(t);await writeFile(f.file,text);
  const outcome=await f.sandbox.call(f.token,'chats.list',{}).then(()=>({allowed:true}),error=>({allowed:false,error:error.message}));
  const bytesChanged=(await readFile(f.file,'utf8'))!==text;
  assert.deepEqual({allowed:outcome.allowed,effects:f.effects.length,bytesChanged},{allowed:false,effects:0,bytesChanged:false});
  assert.match(outcome.error,/saved.*controls|host state/i);
});

test('a directory at host.json is unavailable, never interpreted as installation defaults',async t=>{
  const f=await fixture(t);await mkdir(f.file);
  await assert.rejects(f.sandbox.hostState('broken'),/saved.*controls|host state/i);
});

test('an unavailable host is represented separately from healthy controls',async t=>{
  const f=await fixture(t);await writeFile(f.file,'{');
  const [broken,healthy]=await Promise.all([f.sandbox.hostView('broken'),f.sandbox.hostView('healthy')]);
  assert.match(broken.error||'',/saved.*controls|host state/i);
  assert.deepEqual(broken.placements,{page:false,panel:false});
  assert.ok(Object.values(broken.access).every(value=>value===false));
  assert.deepEqual(healthy.access,{chats:true,notes:true,memory:true,tasks:true});
  assert.equal(healthy.error,undefined);
  assert.equal(await readFile(f.file,'utf8'),'{');
});

test('attempted control changes do not reset damaged state',async t=>{
  const f=await fixture(t);await writeFile(f.file,'{');
  await assert.rejects(f.sandbox.setAccess('broken',{key:'chats',on:true}),/saved.*controls|host state/i);
  await assert.rejects(f.sandbox.setLimits('broken',{aiPerDay:3}),/saved.*controls|host state/i);
  await assert.rejects(f.sandbox.setPlacement('broken',{page:true}),/saved.*controls|host state/i);
  await assert.rejects(f.sandbox.setAutomation('broken','poll','on'),/saved.*controls|host state/i);
  assert.equal(await readFile(f.file,'utf8'),'{');
});

test('restored controls can be read on a later request without replacing evidence',async t=>{
  const f=await fixture(t);await writeFile(f.file,'{');
  await assert.rejects(f.sandbox.hostState('broken'),/saved.*controls|host state/i);
  const restored=JSON.stringify({off:{chats:true},placements:{page:false,panel:true},limits:{aiPerDay:2,tasksPerDay:1}});
  await writeFile(f.file,restored);
  const view=await f.sandbox.hostView('broken');assert.equal(view.error,undefined);assert.equal(view.access.chats,false);
  assert.deepEqual(view.placements,{page:false,panel:true});assert.equal(view.limits.aiPerDay,2);
  assert.equal(await readFile(f.file,'utf8'),restored);
  await assert.rejects(f.sandbox.call(f.token,'chats.list',{}),/switched off/);
});

test('valid legacy host controls preserve switches, limits and automation history',async t=>{
  const f=await fixture(t);
  await writeFile(f.file,JSON.stringify({off:{chats:true,notes:true},autoTasks:true,limits:{aiPerDay:4,tasksPerDay:2},automations:{poll:{enabled:true,lastRun:100,lastStatus:'ok'}},usage:{day:'2026-11-12',ai:2,tasks:1,runs:3}}));
  const host=await f.sandbox.hostView('broken');
  assert.equal(host.error,undefined);assert.equal(host.access.chats,false);assert.equal(host.access.notes,false);assert.equal(host.access.memory,true);
  assert.equal(host.autoTasks,true);assert.equal(host.limits.aiPerDay,4);assert.equal(host.automations.poll.lastStatus,'ok');
});

test('one unavailable feature cannot starve a healthy automation',async t=>{
  const f=await fixture(t);await writeFile(f.file,'{');
  await f.sandbox.setAutomation('healthy','poll','on');
  const invoked=[];f.sandbox.logic={invoke:async id=>{invoked.push(id);}};
  await f.sandbox.tick();await Promise.all([...f.sandbox.saves.values()]);
  assert.deepEqual(invoked,['healthy']);assert.equal(await readFile(f.file,'utf8'),'{');
});

for(const [name,value] of [
  ['placements container',{placements:[]}],['placement switch',{placements:{page:'false'}}],
  ['access container',{off:null}],['access switch',{off:{chats:'true'}}],
  ['automatic tasks',{autoTasks:'false'}],['limits container',{limits:[]}],
  ['AI limit',{limits:{aiPerDay:'2'}}],['task limit',{limits:{tasksPerDay:51}}],
  ['usage container',{usage:[]}],['usage counter',{usage:{ai:-1}}],
  ['usage day',{usage:{day:42}}],['automations container',{automations:[]}],
  ['automation entry',{automations:{poll:null}}],['automation switch',{automations:{poll:{enabled:'false'}}}],
  ['automation last run',{automations:{poll:{lastRun:'yesterday'}}}]
])test('malformed '+name+' cannot fall back to permissive controls',async t=>{
  const f=await fixture(t),text=JSON.stringify(value);await writeFile(f.file,text);
  await assert.rejects(f.sandbox.call(f.token,'chats.list',{}),/saved.*controls/i);
  await assert.rejects(f.sandbox.setAccess('broken',{key:'chats',on:true}),/saved.*controls/i);
  assert.equal(await readFile(f.file,'utf8'),text);assert.deepEqual(f.effects,[]);
});

test('partial legacy controls, unknown fields and harmless malformed history remain compatible',async t=>{
  const f=await fixture(t);
  await writeFile(f.file,JSON.stringify({off:{chats:true,futureAccess:'future'},limits:{aiPerDay:1},futureControl:{version:3},log:'old format',tasks:[null],automations:{poll:{enabled:false,lastStatus:'future status',lastError:42}}}));
  const host=await f.sandbox.hostView('broken');assert.equal(host.error,undefined);
  assert.equal(host.access.chats,false);assert.equal(host.access.notes,true);assert.equal(host.limits.aiPerDay,1);assert.equal(host.limits.tasksPerDay,0);
  assert.deepEqual(host.log,[]);assert.deepEqual(host.tasks,[]);assert.equal(host.automations.poll.enabled,false);
  assert.equal(host.automations.poll.lastStatus,null);assert.equal(host.automations.poll.lastError,null);
});

test('all host-gated bridge requests and direct saves retain unreadable controls',async t=>{
  const f=await fixture(t);await writeFile(f.file,'{');
  f.sandbox.engine.taskAIs=()=>[{id:'fixture',name:'Fixture'}];
  for(const [method,args]of [
    ['chats.list',{}],['chats.read',{id:'sample'}],['chats.open',{id:'sample'}],
    ['notes.list',{}],['notes.read',{id:'sample'}],['memory.search',{query:'sample'}],
    ['ai.ask',{prompt:'sample'}],['tasks.ais',{}],['tasks.start',{prompt:'sample'}],['tasks.status',{id:'sample'}]
  ])await assert.rejects(f.sandbox.call(f.token,method,args),/saved.*controls/i,method);
  await assert.rejects(f.sandbox.logAccess('broken','chats','Synthetic access'),/saved.*controls/i);
  await f.sandbox.saveHost('broken'); // No loaded operational state is published by hostView.
  assert.equal(await readFile(f.file,'utf8'),'{');assert.deepEqual(f.effects,[]);
});

test('cold concurrent requests share failure without caching a defaults descriptor',async t=>{
  const f=await fixture(t);await writeFile(f.file,'{');
  const results=await Promise.all(Array.from({length:12},()=>f.sandbox.call(f.token,'chats.list',{}).then(()=>false,error=>/saved.*controls/i.test(error.message))));
  assert.ok(results.every(Boolean));assert.equal(f.sandbox.hosts.has('broken'),false);
  assert.match((await f.sandbox.hostView('broken')).error,/saved.*controls/i);assert.equal(f.sandbox.hosts.has('broken'),false);
  assert.equal(await readFile(f.file,'utf8'),'{');assert.deepEqual(f.effects,[]);
});

test('scheduler propagates unexpected faults instead of labelling them damaged controls',async t=>{
  const f=await fixture(t);f.sandbox.hostState=async()=>{throw Error('Unexpected scheduler fault');};
  await assert.rejects(f.sandbox.tick(),/Unexpected scheduler fault/);
  await assert.rejects(f.sandbox.hostView('broken'),/Unexpected scheduler fault/);
});

test('only the initial absent-entry observation can choose defaults',async t=>{
  const f=await fixture(t);await writeFile(f.file,'{}');
  await assert.rejects(readFeatureHost(f.file,{lstat:async file=>{const info=await lstat(file);await rm(file);return info;},readFile}),{code:'FEATURE_HOST_UNAVAILABLE'});
  assert.deepEqual(await readFeatureHost(f.file),{});
});

test('read or metadata errors are unavailable and reveal neither file content nor path',async t=>{
  const f=await fixture(t);await writeFile(f.file,'{}');
  for(const operation of ['lstat','readFile']){
    const io={lstat,readFile,[operation]:async()=>{throw Object.assign(Error('Synthetic inaccessible path '+f.file),{code:'EACCES'});}};
    await assert.rejects(readFeatureHost(f.file,io),error=>error.code==='FEATURE_HOST_UNAVAILABLE'&&!error.message.includes(f.file)&&!error.message.includes('EACCES'));
  }
  assert.equal(await readFile(f.file,'utf8'),'{}');
});

test('the post-read byte check rejects growth beyond the metadata observation',async t=>{
  const f=await fixture(t);await writeFile(f.file,'{}');
  await assert.rejects(readFeatureHost(f.file,{lstat,readFile:async()=>JSON.stringify({note:'x'.repeat(FEATURE_HOST_LIMIT)})}),{code:'FEATURE_HOST_UNAVAILABLE'});
  assert.equal(await readFile(f.file,'utf8'),'{}');
});

test('concurrent recovery emits one refresh and preserves the repaired bytes',async t=>{
  const f=await fixture(t),events=[];f.sandbox.emit=event=>events.push(event);
  await writeFile(f.file,'{');
  const broken=await Promise.all(Array.from({length:8},()=>f.sandbox.hostView('broken')));
  assert.ok(broken.every(view=>view.error));assert.deepEqual(events,[]);
  assert.equal(await readFile(f.file,'utf8'),'{');
  const restored=JSON.stringify({off:{chats:true},placements:{page:true,panel:false},limits:{aiPerDay:3,tasksPerDay:2}});
  await writeFile(f.file,restored);
  const views=await Promise.all(Array.from({length:8},()=>f.sandbox.hostView('broken')));
  assert.ok(views.every(view=>view.access.chats===false&&view.placements.panel===false));
  assert.deepEqual(events,[{type:'state.changed'}]);
  assert.equal(await readFile(f.file,'utf8'),restored);
  await assert.rejects(f.sandbox.call(f.token,'chats.list',{}),/switched off/);
  await f.sandbox.hostView('broken');assert.equal(events.length,1);assert.deepEqual(f.effects,[]);
});

test('first-use and cached controls do not manufacture recovery notifications',async t=>{
  const f=await fixture(t),events=[];f.sandbox.emit=event=>events.push(event);
  await Promise.all(Array.from({length:8},()=>f.sandbox.hostView('broken')));
  await f.sandbox.hostView('broken');await f.sandbox.hostView('healthy');
  assert.deepEqual(events,[]);await assert.rejects(readFile(f.file),{code:'ENOENT'});
});

test('failure followed by an absent file recovers once without writing defaults',async t=>{
  const f=await fixture(t),events=[];f.sandbox.emit=event=>events.push(event);
  await writeFile(f.file,'{');await f.sandbox.hostView('broken');
  await rm(f.file);const views=await Promise.all([f.sandbox.hostView('broken'),f.sandbox.hostView('broken')]);
  assert.ok(views.every(view=>view.access.chats===true));
  assert.deepEqual(events,[{type:'state.changed'}]);await assert.rejects(readFile(f.file),{code:'ENOENT'});
});

test('an unrelated healthy read cannot consume another features recovery notification',async t=>{
  const f=await fixture(t),events=[];f.sandbox.emit=event=>events.push(event);
  await writeFile(f.file,'{');await f.sandbox.hostView('broken');
  await f.sandbox.hostView('healthy');assert.deepEqual(events,[]);
  await writeFile(f.file,'{}');await f.sandbox.hostView('broken');
  assert.deepEqual(events,[{type:'state.changed'}]);
});

test('unexpected loader failures do not arm an unavailable-state transition',async t=>{
  const f=await fixture(t),events=[];f.sandbox.emit=event=>events.push(event);
  const load=f.sandbox.loadHost.bind(f.sandbox);
  f.sandbox.loadHost=async()=>{throw Error('Unexpected fixture loader error');};
  await assert.rejects(f.sandbox.hostView('broken'),/Unexpected fixture loader error/);
  f.sandbox.loadHost=load;await f.sandbox.hostView('broken');
  assert.deepEqual(events,[]);await assert.rejects(readFile(f.file),{code:'ENOENT'});
});

test('a throwing recovery observer cannot invalidate or re-arm valid controls',async t=>{
  const f=await fixture(t);let notifications=0;
  f.sandbox.emit=()=>{notifications++;throw Error('Synthetic observer failure');};
  await writeFile(f.file,'{');await f.sandbox.hostView('broken');
  await writeFile(f.file,'{"off":{"chats":true}}');
  const host=await f.sandbox.hostView('broken'),cached=f.sandbox.hostState('broken');
  assert.equal(host.access.chats,false);assert.equal((await cached).off.chats,true);
  assert.strictEqual(f.sandbox.hostState('broken'),cached);await f.sandbox.hostView('broken');
  assert.equal(notifications,1);assert.equal(await readFile(f.file,'utf8'),'{"off":{"chats":true}}');
});

test('reentrant recovery observation shares the installed successful load',async t=>{
  const f=await fixture(t),reentrant=[];
  f.sandbox.emit=()=>reentrant.push(f.sandbox.hostState('broken'));
  await writeFile(f.file,'{');await f.sandbox.hostView('broken');
  await writeFile(f.file,'{}');const current=f.sandbox.hostState('broken');await current;
  assert.equal(reentrant.length,1);assert.strictEqual(reentrant[0],current);
  assert.strictEqual(await reentrant[0],await current);
});

test('retired failed load cannot evict or mark a newer package read',async t=>{
  const f=await fixture(t),events=[];f.sandbox.emit=event=>events.push(event);
  let rejectOld;const oldError=Object.assign(Error('Synthetic old unavailable load'),{code:'FEATURE_HOST_UNAVAILABLE'});
  const load=f.sandbox.loadHost.bind(f.sandbox);
  f.sandbox.loadHost=()=>new Promise((_,reject)=>{rejectOld=reject;});
  const old=f.sandbox.hostState('broken'),rejected=assert.rejects(old,error=>error===oldError);
  await f.packages.change('broken','disable','fixture');f.sandbox.sync();
  // Eviction models overlapping readers without allowing the old completion
  // to delete a newer promise. Production still retains valid cached controls.
  f.sandbox.hosts.delete('broken');f.sandbox.loadHost=load;
  const fresh=f.sandbox.hostState('broken');await fresh;
  rejectOld(oldError);await rejected;
  assert.strictEqual(f.sandbox.hostState('broken'),fresh);
  assert.deepEqual(events.filter(event=>event.type==='state.changed'),[]);
});

test('package replacement retires a prior unreadable-state marker',async t=>{
  const f=await fixture(t),events=[];f.sandbox.emit=event=>events.push(event);
  await writeFile(f.file,'{');await f.sandbox.hostView('broken');
  await f.packages.change('broken','disable','fixture');f.sandbox.sync();
  await writeFile(f.file,'{}');await f.sandbox.hostView('broken');
  assert.deepEqual(events.filter(event=>event.type==='state.changed'),[]);
});

test('a recovery load finishing after removal does not announce a retired feature',async t=>{
  const f=await fixture(t),events=[];f.sandbox.emit=event=>events.push(event);
  await writeFile(f.file,'{');await f.sandbox.hostView('broken');await writeFile(f.file,'{}');
  const load=f.sandbox.loadHost.bind(f.sandbox);let release,loaded;
  const gate=new Promise(resolve=>{release=resolve;});
  const reading=new Promise(resolve=>{loaded=resolve;});
  f.sandbox.loadHost=async id=>{const state=await load(id);loaded();await gate;return state;};
  const pending=f.sandbox.hostState('broken');await reading;
  await f.packages.change('broken','remove','fixture');f.sandbox.sync();
  release();await pending;
  assert.deepEqual(events.filter(event=>event.type==='state.changed'),[]);
});

test('separate unreadable features each announce only their own successful recovery',async t=>{
  const f=await fixture(t),events=[];f.sandbox.emit=event=>events.push(event);
  const healthy=f.sandbox.hostFile('healthy');await mkdir(path.dirname(healthy),{recursive:true});
  await writeFile(f.file,'{');await writeFile(healthy,'{');
  await Promise.all([f.sandbox.hostView('broken'),f.sandbox.hostView('healthy')]);
  await writeFile(f.file,'{}');await f.sandbox.hostView('broken');assert.equal(events.length,1);
  assert.ok((await f.sandbox.hostView('healthy')).error);assert.equal(events.length,1);
  await writeFile(healthy,'{}');await f.sandbox.hostView('healthy');assert.equal(events.length,2);
});

test('retired successful load cannot displace a replacement load or consume its recovery',async t=>{
  const f=await fixture(t),events=[];f.sandbox.emit=event=>events.push(event);
  const realLoad=f.sandbox.loadHost.bind(f.sandbox);
  await writeFile(f.file,'{');await f.sandbox.hostView('broken');await writeFile(f.file,'{}');
  let releaseOld,oldReady,releaseNew,newReady;
  const oldGate=new Promise(resolve=>{releaseOld=resolve;}),oldRead=new Promise(resolve=>{oldReady=resolve;});
  const newGate=new Promise(resolve=>{releaseNew=resolve;}),newRead=new Promise(resolve=>{newReady=resolve;});
  t.after(()=>{releaseOld();releaseNew();});
  f.sandbox.loadHost=async id=>{const state=await realLoad(id);oldReady();await oldGate;return state;};
  const old=f.sandbox.hostState('broken');await oldRead;
  await f.packages.change('broken','disable','fixture');f.sandbox.sync();
  f.sandbox.hosts.delete('broken');f.sandbox.loadHost=realLoad;
  await writeFile(f.file,'{');assert.ok((await f.sandbox.hostView('broken')).error);
  await writeFile(f.file,'{}');
  f.sandbox.loadHost=async id=>{const state=await realLoad(id);newReady();await newGate;return state;};
  const current=f.sandbox.hostState('broken');await newRead;
  releaseOld();await old;
  assert.strictEqual(f.sandbox.hostState('broken'),current);
  assert.deepEqual(events.filter(event=>event.type==='state.changed'),[]);
  releaseNew();await current;
  assert.strictEqual(f.sandbox.hostState('broken'),current);
  assert.deepEqual(events.filter(event=>event.type==='state.changed'),[{type:'state.changed'}]);
});
