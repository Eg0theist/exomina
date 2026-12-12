import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,access} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {FeaturePackages} from '../desktop/feature-packages.mjs';
import {FeatureSandbox,sandboxPolicy,injectBootstrap,automationDue} from '../desktop/feature-sandbox.mjs';

const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitFor(check,label='condition'){for(let i=0;i<200;i++){if(await check())return;await delay(10);}throw Error('Timed out waiting for '+label);}
const exists=file=>access(file).then(()=>true,()=>false);

function appFiles({id='board',version='1.0.0',permissions,pageOnly=false}={}){
  const app=pageOnly?{page:{file:'page.html',title:'Board'}}:{page:{file:'page.html',title:'Board'},script:'logic.js',tools:[{name:'add_card',description:'Add a card',inputSchema:{type:'object',properties:{}}}],automations:[{id:'digest',title:'Morning digest',daily:'08:00'},{id:'poll',title:'Poll',every:30}]};
  return [
    {name:'exomina-feature.json',text:JSON.stringify({id,name:'Card board',description:'A card board.',version,apiVersion:2,app,...(permissions?{permissions}:{})})},
    {name:'page.html',text:'<h1>ORIGINAL PAGE</h1>'},
    ...(pageOnly?[]:[{name:'logic.js',text:'// logic'}])];
}
async function fixture({files=appFiles(),clock=Date.now()}={}){
  const root=await mkdtemp(path.join(tmpdir(),'exomina-sandbox-'));let servers=[];
  const external={status:[],async disconnect(){},async refresh(){}};
  const packages=await new FeaturePackages({root,approve:async()=>true,getServers:()=>servers,saveServers:async value=>{servers=value;},external}).init();
  const spy={fetch:[],ai:[],notify:[],emit:[],approve:[]},time={now:clock};
  const make=()=>new FeatureSandbox({packages,emit:event=>spy.emit.push(event),notify:value=>spy.notify.push(value),
    askAI:async value=>{spy.ai.push(value);return 'answer';},
    fetch:async (request,options)=>{spy.fetch.push({request,options});return {status:200,body:'ok'};},
    approve:async request=>{spy.approve.push(request);return spy.approveResult!==false;},now:()=>time.now});
  const sandbox=make();
  const install=async(list,owner='chat')=>{const preview=packages.prepare(list,owner);await packages.activate(preview.previewId,owner);return preview;};
  if(files)await install(files);
  return {
    root, packages, sandbox, spy, time, make, install,
    data: id => path.join(root, id, 'data'),
    async close() {
      await packages.previewSaves;
      await rm(root, {recursive: true, force: true, maxRetries: 0});
    },
  };
}
const req=(url,init)=>new Request(url,init);
const FULL={network:['api.example.com','*.example.org'],ai:true,draft:true,notify:true};

test('mount returns a token, url and permissions; invalid placements throw',async()=>{
  const f=await fixture({files:appFiles({permissions:FULL})});try{
    const m=await f.sandbox.mount({id:'board',placement:'page'});
    assert.match(m.token,/^[a-f0-9]{32}$/);assert.equal(m.url,`exomina-feature://m${m.token}/page.html`);
    assert.deepEqual(m.info.permissions,{network:['*.example.org','api.example.com'],ai:true,draft:true,notify:true});assert.equal(m.info.preview,false);
    await assert.rejects(f.sandbox.mount({id:'board',placement:'panel'}),/does not offer a panel/);
    const preview=f.packages.prepare(appFiles({id:'other'}),'chat');
    await assert.rejects(f.sandbox.mount({previewId:preview.previewId,owner:'chat',placement:'logic'}),/do not run logic/);
    await assert.rejects(f.sandbox.mount({id:'board',placement:'bogus'}),/Choose where/);
  }finally{await f.close();}
});

test('serve applies CSP, injects bootstrap, hides the manifest and rejects unknown tokens and methods',async()=>{
  const f=await fixture();try{
    const m=await f.sandbox.mount({id:'board',placement:'page'});
    const res=await f.sandbox.serve(req(m.url));
    assert.equal(res.status,200);
    const csp=res.headers.get('content-security-policy');
    for(const part of ["connect-src 'none'",'sandbox allow-scripts',"frame-src 'none'"])assert.ok(csp.includes(part),part);
    const body=await res.text();
    assert.ok(body.startsWith('<!doctype'));
    const boot=body.indexOf("Object.defineProperty(W,'exomina'"),original=body.indexOf('ORIGINAL PAGE');
    assert.ok(boot>0&&original>boot);
    assert.equal((await f.sandbox.serve(req(`exomina-feature://m${m.token}/exomina-feature.json`))).status,404);
    assert.equal((await f.sandbox.serve(req(`exomina-feature://m${'0'.repeat(32)}/page.html`))).status,404);
    assert.equal((await f.sandbox.serve(req(m.url,{method:'POST',body:'x'}))).status,404);
    const logic=await f.sandbox.mount({id:'board',placement:'logic'});
    assert.equal(logic.url,`exomina-feature://m${logic.token}/__logic__.html`);
    const doc=await (await f.sandbox.serve(req(logic.url))).text();
    assert.match(doc,/<script src="\/logic\.js"><\/script>/);
  }finally{await f.close();}
});

test('storage round trips and persists to store.json across sandbox instances',async()=>{
  const f=await fixture();try{
    const m=await f.sandbox.mount({id:'board',placement:'page'});
    assert.equal(await f.sandbox.call(m.token,'storage.get',{key:'k'}),null);
    await f.sandbox.call(m.token,'storage.set',{key:'k',value:{a:[1,2]}});
    assert.deepEqual(await f.sandbox.call(m.token,'storage.get',{key:'k'}),{a:[1,2]});
    assert.deepEqual(await f.sandbox.call(m.token,'storage.keys',{}),['k']);
    assert.ok(JSON.parse(await readFile(path.join(f.data('board'),'store.json'),'utf8')).k);
    const other=f.make(),m2=await other.mount({id:'board',placement:'page'});
    assert.deepEqual(await other.call(m2.token,'storage.get',{key:'k'}),{a:[1,2]});
    assert.equal(await f.sandbox.call(m.token,'storage.remove',{key:'k'}),true);
    assert.equal(await f.sandbox.call(m.token,'storage.get',{key:'k'}),null);
  }finally{await f.close();}
});

test('preview storage stays in memory and is isolated from the installed feature',async()=>{
  const f=await fixture();try{
    const live=await f.sandbox.mount({id:'board',placement:'page'});
    await f.sandbox.call(live.token,'storage.set',{key:'live',value:1});
    const preview=f.packages.prepare(appFiles({id:'board',version:'1.1.0'}),'chat');
    const pm=await f.sandbox.mount({previewId:preview.previewId,owner:'chat',placement:'page'});
    assert.equal(pm.info.preview,true);
    assert.equal(await f.sandbox.call(pm.token,'storage.get',{key:'live'}),null);
    await f.sandbox.call(pm.token,'storage.set',{key:'sample',value:'x'});
    assert.equal(await f.sandbox.call(pm.token,'storage.get',{key:'sample'}),'x');
    assert.equal(await f.sandbox.call(live.token,'storage.get',{key:'sample'}),null);
    const stored=JSON.parse(await readFile(path.join(f.data('board'),'store.json'),'utf8'));
    assert.deepEqual(Object.keys(stored),['live']);
  }finally{await f.close();}
  const g=await fixture({files:null});try{
    const preview=g.packages.prepare(appFiles({id:'fresh'}),'chat');
    const pm=await g.sandbox.mount({previewId:preview.previewId,owner:'chat',placement:'page'});
    await g.sandbox.call(pm.token,'storage.set',{key:'a',value:1});
    assert.equal(await exists(path.join(g.data('fresh'),'store.json')),false);
  }finally{await g.close();}
});

test('storage quota refuses writes beyond 5 MiB and keeps the previous value',async()=>{
  const f=await fixture();try{
    const m=await f.sandbox.mount({id:'board',placement:'page'});
    await f.sandbox.call(m.token,'storage.set',{key:'k0',value:'small'});
    for(let i=1;i<=5;i++)await f.sandbox.call(m.token,'storage.set',{key:'k'+i,value:'x'.repeat(1_048_000)});
    await assert.rejects(f.sandbox.call(m.token,'storage.set',{key:'k0',value:'y'.repeat(10_000)}),/5 MiB/);
    assert.equal(await f.sandbox.call(m.token,'storage.get',{key:'k0'}),'small');
    await assert.rejects(f.sandbox.call(m.token,'storage.set',{key:'k6',value:'y'.repeat(10_000)}),/5 MiB/);
    assert.ok(!(await f.sandbox.call(m.token,'storage.keys',{})).includes('k6'));
  }finally{await f.close();}
});

test('draft and network permissions are enforced',async()=>{
  const f=await fixture({files:appFiles({id:'plain'})});try{
    await f.install(appFiles({id:'full',permissions:FULL}));
    const plain=await f.sandbox.mount({id:'plain',placement:'page'});
    await assert.rejects(f.sandbox.call(plain.token,'draft.insert',{text:'hi'}),/did not ask/);
    await assert.rejects(f.sandbox.call(plain.token,'net.fetch',{url:'https://api.example.com/'}),/did not ask/);
    const full=await f.sandbox.mount({id:'full',placement:'page'});
    assert.equal((await f.sandbox.call(full.token,'draft.insert',{text:'hi'})).text,'hi');
    const logic=await f.sandbox.mount({id:'full',placement:'logic'});
    await assert.rejects(f.sandbox.call(logic.token,'draft.insert',{text:'hi'},{source:'logic'}),/Only a page or panel/);
    const result=await f.sandbox.call(full.token,'net.fetch',{url:'https://api.example.com/x'});
    assert.equal(result.status,200);assert.equal(f.spy.fetch.length,1);
    assert.deepEqual(f.spy.fetch[0].options.allowed,['*.example.org','api.example.com']);
    const preview=f.packages.prepare(appFiles({id:'full',version:'1.1.0',permissions:FULL}),'chat');
    const pm=await f.sandbox.mount({previewId:preview.previewId,owner:'chat',placement:'page'});
    assert.equal((await f.sandbox.call(pm.token,'net.fetch',{url:'https://api.example.com/x'})).preview,true);
    assert.equal(f.spy.fetch.length,1);
  }finally{await f.close();}
});

test('ai.ask honours the daily limit, resets by day, and is inert in previews',async()=>{
  const start=new Date(2030,5,10,12,0,0).getTime();
  const f=await fixture({files:appFiles({permissions:FULL}),clock:start});try{
    const m=await f.sandbox.mount({id:'board',placement:'page'});
    await assert.rejects(f.sandbox.call(m.token,'ai.ask',{prompt:'hi'}),/daily AI limit/);
    await assert.rejects(f.sandbox.setLimits('board',{aiPerDay:501}),/0 to 500/);
    await assert.rejects(f.sandbox.setLimits('board',{aiPerDay:-1}),/0 to 500/);
    await f.sandbox.setLimits('board',{aiPerDay:2});
    assert.deepEqual(await f.sandbox.call(m.token,'ai.ask',{prompt:'one'}),{text:'answer'});
    await f.sandbox.call(m.token,'ai.ask',{prompt:'two'});
    await assert.rejects(f.sandbox.call(m.token,'ai.ask',{prompt:'three'}),/used its 2 AI requests/);
    assert.equal(f.spy.ai.length,2);
    f.time.now=start+24*3600_000;
    assert.equal((await f.sandbox.call(m.token,'ai.ask',{prompt:'next day'})).text,'answer');assert.equal(f.spy.ai.length,3);
    const preview=f.packages.prepare(appFiles({id:'board',version:'1.1.0',permissions:FULL}),'chat');
    const pm=await f.sandbox.mount({previewId:preview.previewId,owner:'chat',placement:'page'});
    assert.equal((await f.sandbox.call(pm.token,'ai.ask',{prompt:'x'})).preview,true);assert.equal(f.spy.ai.length,3);
  }finally{await f.close();}
});

test('call checks the request source against the mount placement',async()=>{
  const f=await fixture();try{
    const page=await f.sandbox.mount({id:'board',placement:'page'}),logic=await f.sandbox.mount({id:'board',placement:'logic'});
    await assert.rejects(f.sandbox.call(page.token,'storage.keys',{},{source:'logic'}),/wrong place/);
    await assert.rejects(f.sandbox.call(logic.token,'storage.keys',{},{source:'ui'}),/wrong place/);
    assert.deepEqual(await f.sandbox.call(logic.token,'storage.keys',{},{source:'logic'}),[]);
  }finally{await f.close();}
});

test('disabling a feature revokes its mounts after sync',async()=>{
  const f=await fixture();try{
    const m=await f.sandbox.mount({id:'board',placement:'page'});
    await f.sandbox.call(m.token,'storage.keys',{});
    await f.packages.change('board','disable','chat');f.sandbox.sync();
    await assert.rejects(f.sandbox.call(m.token,'storage.keys',{}),/closed or replaced|turned off/);
    assert.deepEqual(f.spy.emit.filter(event=>event.type==='feature.revoked'),[{type:'feature.revoked',tokens:[m.token]}]);
    assert.equal((await f.sandbox.serve(req(m.url))).status,404);
  }finally{await f.close();}
});

test('toolDefinitions and callTool',async()=>{
  const f=await fixture();try{
    const defs=f.sandbox.toolDefinitions();
    assert.equal(defs.length,1);assert.equal(defs[0].name,'ft_board__add_card');assert.match(defs[0].description,/Card board/);
    await assert.rejects(f.sandbox.callTool('ft_board__add_card',{},'chat'),/unavailable in this window/);
    const calls=[];f.sandbox.logic={invoke:async(id,kind,name,args)=>{calls.push([id,kind,name]);return {echo:args};},restart:async()=>{},revoked(){}};
    const out=await f.sandbox.callTool('ft_board__add_card',{title:'x'},'chat');
    assert.deepEqual(JSON.parse(out.content[0].text),{echo:{title:'x'}});assert.deepEqual(calls,[['board','tool','add_card']]);
    f.spy.approveResult=false;
    await assert.rejects(f.sandbox.callTool('ft_board__add_card',{},'chat'),/declined/);
    await assert.rejects(f.sandbox.callTool('ft_nothing__x',{},'chat'),/no longer available/);
  }finally{await f.close();}
});

test('automationDue for every and daily schedules',()=>{
  const at=(h,m,d=10)=>new Date(2030,5,d,h,m,0).getTime();
  const every={id:'p',title:'P',every:30};
  assert.equal(automationDue(every,null,at(9,0)),true);
  assert.equal(automationDue(every,at(9,0),at(9,30)),true);
  assert.equal(automationDue(every,at(9,0),at(9,29)),false);
  const daily={id:'d',title:'D',daily:'08:00'};
  assert.equal(automationDue(daily,at(8,30,9),at(8,1)),true);
  assert.equal(automationDue(daily,at(8,30,9),at(7,59)),false);
  assert.equal(automationDue(daily,at(8,1),at(9,0)),false);
  assert.equal(automationDue(daily,null,at(8,0)),true);
});

test('automations run through tick, report ok, failed and stopped',async()=>{
  const clock=new Date(2030,5,10,9,0,0).getTime();
  const f=await fixture({clock});try{
    const calls=[];
    f.sandbox.logic={invoke:async(id,kind,name,args)=>{calls.push({id,kind,name,args});return 'done';},restart:async()=>{},revoked(){}};
    await f.sandbox.setAutomation('board','digest','on');
    await f.sandbox.tick();
    await waitFor(async()=>(await f.sandbox.hostView('board')).automations.digest.lastStatus==='ok','ok status');
    assert.equal(calls.length,1);assert.equal(calls[0].kind,'automation');assert.equal(calls[0].name,'digest');assert.equal(calls[0].id,'board');
    assert.equal((await f.sandbox.hostView('board')).automations.digest.lastRun,clock);
    await f.sandbox.tick();await delay(30);assert.equal(calls.length,1,'not due again the same day');
    await assert.rejects(f.sandbox.setAutomation('board','nope','on'),/Choose an automation/);
    // failure
    f.sandbox.logic.invoke=async()=>{throw Error('boom');};
    await f.sandbox.setAutomation('board','poll','on');
    await f.sandbox.tick();
    await waitFor(async()=>(await f.sandbox.hostView('board')).automations.poll.lastStatus==='failed','failed status');
    const failed=(await f.sandbox.hostView('board')).automations.poll;assert.match(failed.lastError,/boom/);
    // stop while running
    let started=false;
    f.sandbox.logic.invoke=(id,kind,name,args,{signal})=>new Promise((resolve,reject)=>{started=true;signal.addEventListener('abort',()=>reject(Error('aborted')));});
    await f.sandbox.setAutomation('board','poll','run');
    await waitFor(()=>started,'invoke start');
    assert.equal((await f.sandbox.hostView('board')).automations.poll.running,true);
    await f.sandbox.setAutomation('board','poll','stop');
    await waitFor(async()=>(await f.sandbox.hostView('board')).automations.poll.lastStatus==='stopped','stopped status');
    const view=(await f.sandbox.hostView('board')).automations.poll;
    assert.equal(view.enabled,false);assert.equal(view.running,false);assert.equal(view.lastError,null);
  }finally{await f.close();}
});

test('injectBootstrap keeps a leading doctype first and sandboxPolicy can omit the sandbox directive',()=>{
  const origin='exomina-feature://mabc';
  const withDoctype=injectBootstrap('<!DOCTYPE html><p>x</p>',origin);
  assert.ok(withDoctype.startsWith('<!DOCTYPE html><meta'));assert.ok(withDoctype.endsWith('<p>x</p>'));
  const without=injectBootstrap('<p>x</p>',origin);assert.ok(without.startsWith('<!doctype html><meta'));
  assert.ok(sandboxPolicy(origin).includes('sandbox allow-scripts'));
  assert.ok(!sandboxPolicy(origin,{header:false}).includes('sandbox'));
});

// Regression tests for the independent security review (2026-11-11).
test('review: a write still in flight when the feature is turned off is dropped, and the bridge refuses afterwards',async()=>{
  const f=await fixture({files:appFiles({permissions:FULL})});try{
    const m=await f.sandbox.mount({id:'board',placement:'page'});
    await f.sandbox.call(m.token,'storage.set',{key:'kept',value:1});
    const store=path.join(f.data('board'),'store.json');await waitFor(()=>exists(store),'first write');
    const late=f.sandbox.call(m.token,'storage.set',{key:'late',value:2}).then(()=>'written',error=>error.message);
    await f.packages.change('board','disable','chat');f.sandbox.sync();
    assert.match(await late,/turned off|closed or replaced/);await delay(50);
    assert.equal(JSON.parse(await readFile(store,'utf8')).late,undefined);
    await assert.rejects(f.sandbox.call(m.token,'storage.get',{key:'kept'}),/closed or replaced|turned off/);
  }finally{await f.close();}
});
test('review: concurrent AI requests on a cold start cannot exceed the daily limit',async()=>{
  const f=await fixture({files:appFiles({permissions:FULL})});try{
    await f.sandbox.setLimits('board',{aiPerDay:1});
    const cold=f.make(),m=await cold.mount({id:'board',placement:'page'});
    const results=await Promise.allSettled(Array.from({length:8},()=>cold.call(m.token,'ai.ask',{prompt:'hi'})));
    assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
    assert.equal((await cold.hostView('board')).usage.ai,1);
  }finally{await f.close();}
});
test('review: tool names cannot collide across features',async()=>{
  const {validateFeatureManifest}=await import('../desktop/feature-packages.mjs');
  const base={name:'X',description:'X',version:'1.0.0',apiVersion:2};
  assert.throws(()=>validateFeatureManifest({...base,id:'a__b',app:{script:'l.js',tools:[{name:'c',description:'c'}]}}),/two underscores/);
  assert.throws(()=>validateFeatureManifest({...base,id:'a',app:{script:'l.js',tools:[{name:'b__c',description:'c'}]}}),/tool names/i);
});
test('review: storage quota counts UTF-8 bytes on disk and caps the number of items',async()=>{
  const f=await fixture({files:appFiles({permissions:FULL})});try{
    const m=await f.sandbox.mount({id:'board',placement:'page'}),wide='界'.repeat(300_000);
    await assert.rejects((async()=>{for(let i=0;i<6;i++)await f.sandbox.call(m.token,'storage.set',{key:'k'+i,value:wide});})(),/5 MiB/);
    await waitFor(async()=>exists(path.join(f.data('board'),'store.json')),'store');await delay(50);
    const bytes=(await readFile(path.join(f.data('board'),'store.json'))).length;assert.ok(bytes<=5*1024*1024,'persisted '+bytes);
    const reread=f.make(),again=await reread.mount({id:'board',placement:'page'});
    assert.equal(typeof await reread.call(again.token,'storage.get',{key:'k0'}),'string');
  }finally{await f.close();}
});
test('review: requests in flight per feature are bounded',async()=>{
  const f=await fixture({files:appFiles({permissions:FULL})});try{
    let release;const gate=new Promise(resolve=>{release=resolve;});
    const slow=new FeatureSandbox({packages:f.packages,fetch:async()=>{await gate;return {status:200,body:''};},now:()=>Date.now()});
    const m=await slow.mount({id:'board',placement:'page'});
    const pending=Array.from({length:32},()=>slow.call(m.token,'net.fetch',{url:'https://api.example.com/'}));
    await assert.rejects(slow.call(m.token,'storage.keys',{}),/too many requests waiting/);
    release();await Promise.all(pending);
    assert.deepEqual(await slow.call(m.token,'storage.keys',{}),[]);
  }finally{await f.close();}
});
