import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {FeaturePackages} from '../desktop/feature-packages.mjs';
import {FeatureSandbox} from '../desktop/feature-sandbox.mjs';

const files=[
  {name:'exomina-feature.json',text:JSON.stringify({id:'controls',name:'Controls',description:'Synthetic controls fixture.',version:'1.0.0',apiVersion:2,permissions:{chats:true,tasks:true,ai:true},app:{page:{file:'page.html',title:'Controls'},panel:{file:'page.html',title:'Controls'},script:'logic.js',automations:[{id:'poll',title:'Poll',every:15}]}})},
  {name:'page.html',text:'<h1>Controls</h1>'},{name:'logic.js',text:'// inert fixture'}
];
const cleanupReleases=new WeakMap();
async function fixture(t){
  const root=await mkdtemp(path.join(tmpdir(),'exomina-control-commit-'));let sandbox,servers=[];
  t.after(async()=>{
    if(sandbox){
      for(const release of cleanupReleases.get(sandbox)||[])release();
      for(const run of sandbox.running.values())run.controller.abort();
      await new Promise(resolve=>setImmediate(resolve));
      await drain(sandbox);
    }
    await rm(root,{recursive:true,force:true});
  });
  const packages=await new FeaturePackages({root,approve:async()=>true,getServers:()=>servers,saveServers:async value=>{servers=value;},external:{status:[],async disconnect(){},async refresh(){}}}).init();
  await packages.activate(packages.prepare(files,'fixture').previewId,'fixture');
  const effects=[],events=[];
  const make=()=>new FeatureSandbox({packages,emit:event=>events.push(event),engine:{allowed:()=>true,listChats:()=>{effects.push('chats');return [];}},askAI:async()=>{effects.push('ai');return 'synthetic';}});
  sandbox=make();cleanupReleases.set(sandbox,new Set());const token=(await sandbox.mount({id:'controls',placement:'page'})).token;
  await sandbox.setAccess('controls',{key:'chats',on:false});events.length=0;
  return {root,sandbox,packages,make,token,effects,events,file:sandbox.hostFile('controls'),onClose:release=>cleanupReleases.get(sandbox).add(release)};
}
const choices=view=>structuredClone({placements:view.placements,limits:view.limits,access:view.access,autoTasks:view.autoTasks,automation:!!view.automations.poll?.enabled});

for(const [name,change]of [
  ['access',sandbox=>sandbox.setAccess('controls',{key:'chats',on:true})],
  ['automatic task approval',sandbox=>sandbox.setAccess('controls',{autoTasks:true})],
  ['placement',sandbox=>sandbox.setPlacement('controls',{page:false,panel:false})],
  ['AI and task limits',sandbox=>sandbox.setLimits('controls',{aiPerDay:4,tasksPerDay:3})],
  ['automation',sandbox=>sandbox.setAutomation('controls','poll','on')]
])test('failed '+name+' save leaves current and subsequently persisted choices unchanged',async t=>{
  const f=await fixture(t),before=choices(await f.sandbox.hostView('controls')),bytes=await readFile(f.file,'utf8');
  const atomic=f.sandbox.atomic.bind(f.sandbox);f.sandbox.atomic=async()=>{throw Error('Synthetic control write failure');};
  await assert.rejects(change(f.sandbox),/Synthetic control write failure/);
  f.sandbox.atomic=atomic;
  assert.equal(await readFile(f.file,'utf8'),bytes);
  assert.deepEqual(choices(await f.sandbox.hostView('controls')),before);
  await assert.rejects(f.sandbox.call(f.token,'chats.list',{}),/switched off/);
  await f.sandbox.logAccess('controls','chats','Unrelated later log');
  assert.deepEqual(choices(await f.make().hostView('controls')),before);
  assert.deepEqual(f.effects,[]);
});

test('invalid combined access request validates all fields before changing any switch',async t=>{
  const f=await fixture(t),before=choices(await f.sandbox.hostView('controls'));
  await assert.rejects(f.sandbox.setAccess('controls',{key:'chats',on:true,autoTasks:'invalid'}),/Choose on or off/);
  assert.deepEqual(choices(await f.sandbox.hostView('controls')),before);
  await f.sandbox.logAccess('controls','chats','Later log after invalid input');
  assert.deepEqual(choices(await f.make().hostView('controls')),before);
});

test('ordinary successful settings preserve all control groups through fresh reopen',async t=>{
  const f=await fixture(t);
  await f.sandbox.setAccess('controls',{key:'chats',on:true,autoTasks:true});
  await f.sandbox.setLimits('controls',{aiPerDay:4,tasksPerDay:3});
  await f.sandbox.setPlacement('controls',{page:false,panel:true});
  await f.sandbox.setAutomation('controls','poll','on');
  const view=await f.make().hostView('controls');
  assert.deepEqual(choices(view),{placements:{page:false,panel:true},limits:{aiPerDay:4,tasksPerDay:3},access:{chats:true,tasks:true},autoTasks:true,automation:true});
});

const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
function pauseNextWrite(t,sandbox,{fail=false}={}){
  const entered=deferred(),release=deferred(),atomic=sandbox.atomic.bind(sandbox);let once=true;
  sandbox.atomic=async(...args)=>{if(once){once=false;entered.resolve();await release.promise;if(fail)throw Error('Synthetic staged write failure');}return atomic(...args);};
  cleanupReleases.get(sandbox).add(()=>release.resolve());return {entered:entered.promise,release:()=>release.resolve()};
}
async function drain(sandbox){await Promise.all([...sandbox.saves.values()]);}

test('pending settings retain committed access and placements until their replacement succeeds',async t=>{
  const f=await fixture(t),before=choices(await f.sandbox.hostView('controls')),barrier=pauseNextWrite(t,f.sandbox);
  const access=f.sandbox.setAccess('controls',{key:'chats',on:true});
  await barrier.entered;
  assert.deepEqual(choices(await f.sandbox.hostView('controls')),before);
  await assert.rejects(f.sandbox.call(f.token,'chats.list',{}),/switched off/);
  barrier.release();await access;
  assert.equal((await f.sandbox.hostView('controls')).access.chats,true);
  assert.deepEqual(await f.sandbox.call(f.token,'chats.list',{}),[]);assert.deepEqual(f.effects,['chats']);
});

test('a rejected draft cannot leak through a different queued successful setting',async t=>{
  const f=await fixture(t),barrier=pauseNextWrite(t,f.sandbox,{fail:true});
  const first=assert.rejects(f.sandbox.setAccess('controls',{key:'chats',on:true}),/Synthetic staged write failure/);
  await barrier.entered;
  const second=f.sandbox.setLimits('controls',{aiPerDay:2});
  barrier.release();await Promise.all([first,second]);
  const fresh=await f.make().hostView('controls');assert.equal(fresh.access.chats,false);assert.equal(fresh.limits.aiPerDay,2);
});

test('concurrent control calls commit in admission order and preserve unrelated fields',async t=>{
  const f=await fixture(t),barrier=pauseNextWrite(t,f.sandbox);
  const first=f.sandbox.setAccess('controls',{key:'chats',on:true});await barrier.entered;
  const second=f.sandbox.setAccess('controls',{key:'chats',on:false});
  const third=f.sandbox.setPlacement('controls',{panel:false});
  barrier.release();await Promise.all([first,second,third]);
  const fresh=await f.make().hostView('controls');assert.equal(fresh.access.chats,false);assert.deepEqual(fresh.placements,{page:true,panel:false});
});

test('admitted scalar controls cannot be retargeted by editing the request while queued',async t=>{
  const f=await fixture(t),barrier=pauseNextWrite(t,f.sandbox),args={key:'chats',on:true};
  const first=f.sandbox.setPlacement('controls',{panel:false});await barrier.entered;
  const pending=f.sandbox.setAccess('controls',args);args.key='tasks';args.on=false;
  barrier.release();await Promise.all([first,pending]);
  const fresh=await f.make().hostView('controls');assert.deepEqual(fresh.access,{chats:true,tasks:true});
});

test('usage and access log changes during a staged settings save survive its publication and reopen',async t=>{
  const f=await fixture(t);await f.sandbox.setLimits('controls',{aiPerDay:2});
  const state=await f.sandbox.hostState('controls'),usage=state.usage,log=state.log,barrier=pauseNextWrite(t,f.sandbox);
  const setting=f.sandbox.setPlacement('controls',{panel:false});await barrier.entered;
  const ai=f.sandbox.call(f.token,'ai.ask',{prompt:'Synthetic request'});
  const logged=f.sandbox.logAccess('controls','chats','Concurrent synthetic log');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(state.usage.ai,1);assert.equal(state.log.length,1);
  barrier.release();await Promise.all([setting,ai,logged]);
  assert.strictEqual(await f.sandbox.hostState('controls'),state);assert.strictEqual(state.usage,usage);assert.strictEqual(state.log,log);
  const fresh=await f.make().hostView('controls');assert.equal(fresh.usage.ai,1);assert.equal(fresh.log[0].what,'Concurrent synthetic log');assert.equal(fresh.placements.panel,false);
});

test('automation history and retained entry identity survive an off commit during completion',async t=>{
  const f=await fixture(t),invoked=deferred(),finish=deferred();
  f.onClose(()=>finish.resolve());f.sandbox.logic={invoke:async()=>{invoked.resolve();await finish.promise;}};
  await f.sandbox.setAutomation('controls','poll','on');await f.sandbox.setAutomation('controls','poll','run');await invoked.promise;
  const state=await f.sandbox.hostState('controls'),entry=state.automations.poll,barrier=pauseNextWrite(t,f.sandbox);
  const setting=f.sandbox.setAutomation('controls','poll','off');await barrier.entered;
  finish.resolve();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(entry.lastStatus,'ok');barrier.release();await setting;await drain(f.sandbox);
  assert.strictEqual(state.automations.poll,entry);
  const fresh=await f.make().hostView('controls');assert.equal(fresh.automations.poll.enabled,false);assert.equal(fresh.automations.poll.lastStatus,'ok');assert.equal(fresh.usage.runs,1);
});

test('a real replacement failure leaves the operating controls unchanged and cleans staging files',async t=>{
  const f=await fixture(t),fs=await import('node:fs/promises'),saved=f.file+'.saved',before=choices(await f.sandbox.hostView('controls'));
  await fs.rename(f.file,saved);await fs.mkdir(f.file);
  await assert.rejects(f.sandbox.setLimits('controls',{aiPerDay:4}));
  assert.deepEqual(choices(await f.sandbox.hostView('controls')),before);
  assert.deepEqual((await fs.readdir(path.dirname(f.file))).sort(),['host.json','host.json.saved']);
  await fs.rmdir(f.file);await fs.rename(saved,f.file);
  assert.deepEqual(choices(await f.make().hostView('controls')),before);
});

test('package replacement while a control snapshot is staged rejects before rename',async t=>{
  const f=await fixture(t),bytes=await readFile(f.file,'utf8'),barrier=pauseNextWrite(t,f.sandbox);
  const pending=assert.rejects(f.sandbox.setAccess('controls',{key:'chats',on:true}),/feature changed/);await barrier.entered;
  const updated=files.map(file=>file.name==='exomina-feature.json'?{...file,text:file.text.replace('1.0.0','1.1.0')}:file);
  await f.packages.activate(f.packages.prepare(updated,'fixture').previewId,'fixture');
  barrier.release();await pending;assert.equal(await readFile(f.file,'utf8'),bytes);assert.equal((await f.sandbox.hostView('controls')).access.chats,false);
});

test('retiring a cached load while staging rejects without evicting the replacement',async t=>{
  const f=await fixture(t),bytes=await readFile(f.file,'utf8'),barrier=pauseNextWrite(t,f.sandbox);
  const pending=assert.rejects(f.sandbox.setLimits('controls',{aiPerDay:3}),/feature changed/);await barrier.entered;
  f.sandbox.hosts.delete('controls');const replacement=f.sandbox.hostState('controls');await replacement;
  barrier.release();await pending;assert.strictEqual(f.sandbox.hostState('controls'),replacement);assert.equal(await readFile(f.file,'utf8'),bytes);
});

test('a confirmed rename remains successful if the old cache is retired before publication',async t=>{
  const f=await fixture(t),old=await f.sandbox.hostState('controls'),atomic=f.sandbox.atomic.bind(f.sandbox);
  let replacement;f.sandbox.atomic=async(...args)=>{await atomic(...args);f.sandbox.hosts.delete('controls');replacement=f.sandbox.hostState('controls');await replacement;};
  await f.sandbox.setAccess('controls',{key:'chats',on:true});
  assert.equal(old.off.chats,true);assert.strictEqual(f.sandbox.hostState('controls'),replacement);
  assert.equal((await f.sandbox.hostView('controls')).access.chats,true);assert.equal((await f.make().hostView('controls')).access.chats,true);
});

test('a throwing observer cannot turn a committed control save into reported failure',async t=>{
  const f=await fixture(t);f.sandbox.emit=()=>{throw Error('Synthetic observer failure');};
  await f.sandbox.setPlacement('controls',{panel:false});assert.equal((await f.make().hostView('controls')).placements.panel,false);
});

test('stop cancels immediately, fences new runs until restart settles, and commits Off despite restart failure',async t=>{
  const f=await fixture(t),started=deferred(),finish=deferred(),restart=deferred(),restarting=deferred();
  f.onClose(()=>{finish.resolve();restart.resolve();});
  let calls=0;f.sandbox.logic={invoke:async(_id,_kind,_name,_args,{signal})=>{calls++;started.resolve();await finish.promise;if(signal.aborted)throw Error('aborted');},restart:async()=>{restarting.resolve();await restart.promise;throw Error('Synthetic restart failure');}};
  await f.sandbox.setAutomation('controls','poll','on');await f.sandbox.setAutomation('controls','poll','run');await started.promise;
  const running=f.sandbox.running.get('controls\npoll'),barrier=pauseNextWrite(t,f.sandbox);
  const stopped=assert.rejects(f.sandbox.setAutomation('controls','poll','stop'),/Off setting was saved.*could not be confirmed/);
  await barrier.entered;assert.equal(running.controller.signal.aborted,true);
  finish.resolve();await new Promise(resolve=>setImmediate(resolve));await f.sandbox.tick();assert.equal(calls,1);
  barrier.release();await restarting.promise;await f.sandbox.tick();assert.equal(calls,1);
  restart.resolve();await stopped;await drain(f.sandbox);
  const fresh=await f.make().hostView('controls');assert.equal(fresh.automations.poll.enabled,false);assert.equal(fresh.automations.poll.lastStatus,'stopped');assert.equal(f.sandbox.stoppingAutomations.size,0);
});

test('failed stop persistence preserves enabled choice and releases the scheduling fence',async t=>{
  const f=await fixture(t);await f.sandbox.setAutomation('controls','poll','on');
  const atomic=f.sandbox.atomic.bind(f.sandbox);f.sandbox.atomic=async()=>{throw Error('Synthetic stop write failure');};
  await assert.rejects(f.sandbox.setAutomation('controls','poll','stop'),/Synthetic stop write failure/);
  f.sandbox.atomic=atomic;assert.equal((await f.make().hostView('controls')).automations.poll.enabled,true);assert.equal(f.sandbox.stoppingAutomations.size,0);
  let calls=0;f.sandbox.logic={invoke:async()=>{calls++;}};await f.sandbox.tick();await drain(f.sandbox);assert.equal(calls,1);
});

test('stop and a later on request retain admission order even on a cold host cache',async t=>{
  const f=await fixture(t);f.sandbox.hosts.delete('controls');
  await Promise.all([f.sandbox.setAutomation('controls','poll','stop'),f.sandbox.setAutomation('controls','poll','on')]);
  assert.equal((await f.make().hostView('controls')).automations.poll.enabled,true);
});

test('owned fixture teardown releases a staged writer before draining and removing its root',{timeout:10000},async t=>{
  const cleanup=[],f=await fixture({after:work=>cleanup.push(work)}),barrier=pauseNextWrite(t,f.sandbox);
  const pending=f.sandbox.setLimits('controls',{aiPerDay:2});await barrier.entered;
  const closing=cleanup[0]();
  t.after(async()=>{barrier.release();await closing;});
  let timer;
  try{await Promise.race([closing,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Fixture teardown did not release its owned writer')),5000);})]);}
  finally{clearTimeout(timer);}
  await pending;
  const {stat}=await import('node:fs/promises');await assert.rejects(stat(f.root),{code:'ENOENT'});
});

test('stop targets its admitted running generation before a delayed save can see a replacement',async t=>{
  const f=await fixture(t),finish=deferred(),restarts=[];f.onClose(()=>finish.resolve());
  f.sandbox.logic={invoke:()=>finish.promise,restart:async()=>{restarts.push(f.packages.record('controls').generation);}};
  await f.sandbox.setAutomation('controls','poll','run');
  const generation=f.packages.record('controls').generation,barrier=pauseNextWrite(t,f.sandbox);
  const stopped=assert.rejects(f.sandbox.setAutomation('controls','poll','stop'),/feature changed/);await barrier.entered;
  const updated=files.map(file=>file.name==='exomina-feature.json'?{...file,text:file.text.replace('1.0.0','1.1.0')}:file);
  await f.packages.activate(f.packages.prepare(updated,'fixture').previewId,'fixture');
  barrier.release();await stopped;assert.deepEqual(restarts,[generation]);
  finish.resolve();await new Promise(resolve=>setImmediate(resolve));await drain(f.sandbox);
});

test('overlapping stops share their admitted run restart and preserve a newer saved On choice',async t=>{
  const f=await fixture(t),finish=deferred(),restart=deferred(),restarting=deferred();f.onClose(()=>{finish.resolve();restart.resolve();});
  let restarts=0;f.sandbox.logic={invoke:()=>finish.promise,restart:async()=>{restarts++;restarting.resolve();await restart.promise;throw Error('Synthetic shared restart failure');}};
  await f.sandbox.setAutomation('controls','poll','run');
  const first=assert.rejects(f.sandbox.setAutomation('controls','poll','stop'),/could not be confirmed/);
  await restarting.promise;
  const second=assert.rejects(f.sandbox.setAutomation('controls','poll','stop'),/could not be confirmed/);
  await f.sandbox.setAutomation('controls','poll','on');
  assert.equal(f.sandbox.stoppingAutomations.get('controls\npoll').size,2);
  restart.resolve();await Promise.all([first,second]);assert.equal(restarts,1);
  assert.equal((await f.make().hostView('controls')).automations.poll.enabled,true);
  assert.equal(f.sandbox.stoppingAutomations.size,0);
  finish.resolve();await new Promise(resolve=>setImmediate(resolve));await drain(f.sandbox);assert.equal(f.sandbox.running.size,0);
});
