import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {FeaturePackages,permissionLines,widenedPermissions,validateFeatureManifest} from '../desktop/feature-packages.mjs';
import {FeatureSandbox,reachSummary} from '../desktop/feature-sandbox.mjs';

// Features reaching Exomina's own chats, notes, memory and tasks: every path is declared,
// switchable, logged, bounded, inert in previews and subject to the owner's rules.
function files({id='reader',version='1.0.0',permissions}={}){
  return [{name:'exomina-feature.json',text:JSON.stringify({id,name:'Reader',description:'Reads things.',version,apiVersion:2,app:{page:{file:'page.html',title:'Reader'},script:'logic.js'},...(permissions?{permissions}:{})})},{name:'page.html',text:'<p>hi</p>'},{name:'logic.js',text:'// logic'}];
}
const CHATS=[
  {id:'a',title:'Older',updatedAt:'2026-11-01T00:00:00Z',messages:[{role:'user',content:'hello'},{role:'tool',content:'SECRET TOOL OUTPUT'},{role:'assistant',content:'hi there'},{role:'assistant',content:'failed',error:true},{role:'assistant',content:[{type:'image'}]}]},
  {id:'b',title:'Newer',updatedAt:'2026-11-10T00:00:00Z',messages:[{role:'user',content:'x'.repeat(20000)}]}
];
async function fixture({permissions={chats:true,notes:true,memory:true,tasks:true},allowed=()=>true,taskRule=()=>null}={}){
  const root=await mkdtemp(path.join(tmpdir(),'exomina-engine-'));let servers=[];
  const packages=await new FeaturePackages({root,approve:async()=>true,getServers:()=>servers,saveServers:async value=>{servers=value;},external:{status:[],async disconnect(){},async refresh(){}}}).init();
  const spy={calls:[],approve:[],approveResult:true,started:[]};
  const engine={
    allowed:key=>{spy.calls.push('allowed:'+key);return allowed(key);},
    listChats:()=>{spy.calls.push('listChats');return CHATS;},
    readChat:id=>{spy.calls.push('readChat:'+id);return CHATS.find(chat=>chat.id===id)||null;},
    notes:args=>{spy.calls.push('notes');return args.id?{id:args.id,title:'Shared note',text:'note text'}:[{id:'n1',title:'Shared note'}];},
    searchMemory:args=>{spy.calls.push('memory:'+args.query);return {results:[{text:'remembered'}]};},
    taskRule:id=>taskRule(id),
    startTask:async({prompt,title})=>{const id='task-'+(spy.started.length+1);spy.started.push({id,prompt,title});return {conversationId:id};},
    taskStatus:id=>({status:'done',reply:'result of '+id})
  };
  const time={now:Date.parse('2026-11-11T12:00:00')};
  const make=()=>new FeatureSandbox({packages,engine,now:()=>time.now,approve:async request=>{spy.approve.push(request);return typeof spy.approveResult==='function'?spy.approveResult(request):spy.approveResult;}});
  const sandbox=make();
  const preview=packages.prepare(files({permissions}),'chat');await packages.activate(preview.previewId,'chat');
  const mount=async(placement='page')=>(await sandbox.mount({id:'reader',placement})).token;
  return {root,packages,sandbox,spy,make,mount,time,engine,async close(){await packages.previewSaves;await rm(root,{recursive:true,force:true,maxRetries:3});}};
}

test('manifests accept engine access; review lines warn when reading meets the internet; updates flag it as new',()=>{
  const manifest=validateFeatureManifest(JSON.parse(files({permissions:{chats:true,tasks:true,network:['api.example.com']}})[0].text));
  assert.deepEqual(manifest.permissions,{network:['api.example.com'],chats:true,tasks:true});
  const lines=permissionLines(manifest).join('\n');
  assert.match(lines,/read the text of your saved chats/);assert.match(lines,/Each start asks you first/);
  assert.match(lines,/Warning: it can send what it reads or what its tasks find to api\.example\.com/);
  assert.doesNotMatch(permissionLines(validateFeatureManifest(JSON.parse(files({permissions:{chats:true}})[0].text))).join('\n'),/Warning/);
  assert.deepEqual(widenedPermissions(manifest,{permissions:{network:['api.example.com']}}),['Reading your chats','Starting tasks in new chats']);
  assert.throws(()=>validateFeatureManifest(JSON.parse(files({permissions:{files:true}})[0].text)),/may list/);
  assert.throws(()=>validateFeatureManifest(JSON.parse(files({permissions:{memory:'yes'}})[0].text)),/true or false/);
  assert.match(reachSummary({chats:true,memory:true}),/can read your chats, search memory; no internet/);
  assert.match(reachSummary({}),/no access to chats; no internet/);
});

test('undeclared engine access is refused before Exomina is asked',async()=>{
  const f=await fixture({permissions:{ai:true}});try{
    const token=await f.mount();
    for(const [method,args] of [['chats.list',{}],['chats.read',{id:'a'}],['notes.list',{}],['memory.search',{query:'x'}],['tasks.start',{prompt:'do it'}],['tasks.status',{id:'a'}]])
      await assert.rejects(f.sandbox.call(token,method,args),/did not ask for/,method);
    assert.deepEqual(f.spy.calls,[]);
    await assert.rejects(f.sandbox.setAccess('reader',{key:'chats',on:false}),/did not ask/);
  }finally{await f.close();}
});

test('previews never read real data or start tasks',async()=>{
  const f=await fixture();try{
    const preview=f.packages.prepare(files({id:'peek',permissions:{chats:true,notes:true,memory:true,tasks:true}}),'chat');
    const {token}=await f.sandbox.mount({previewId:preview.previewId,owner:'chat',placement:'page'});
    assert.deepEqual(await f.sandbox.call(token,'chats.list',{}),[]);
    assert.match((await f.sandbox.call(token,'chats.read',{id:'a'})).messages[0].text,/Preview/);
    assert.deepEqual(await f.sandbox.call(token,'notes.list',{}),[]);
    assert.deepEqual((await f.sandbox.call(token,'memory.search',{query:'x'})).results,[]);
    assert.equal((await f.sandbox.call(token,'tasks.start',{prompt:'go'})).preview,true);
    assert.deepEqual(f.spy.calls,[]);assert.equal(f.spy.started.length,0);assert.equal(f.spy.approve.length,0);
  }finally{await f.close();}
});

test('chat reading returns conversation text only, bounded, newest first, and is logged',async()=>{
  const f=await fixture();try{
    const token=await f.mount();
    const list=await f.sandbox.call(token,'chats.list',{});
    assert.deepEqual(list.map(chat=>chat.id),['b','a']);
    const read=await f.sandbox.call(token,'chats.read',{id:'a'});
    assert.deepEqual(read.messages.map(message=>message.text),['hello','hi there']);
    assert.ok(!JSON.stringify(read).includes('SECRET TOOL OUTPUT'));
    const long=await f.sandbox.call(token,'chats.read',{id:'b'});
    assert.ok(long.messages[0].text.length<8100&&long.messages[0].text.endsWith('[Shortened.]'));
    await assert.rejects(f.sandbox.call(token,'chats.read',{id:'temporary-or-client'}),/not available to features/);
    const view=await f.sandbox.hostView('reader');
    assert.deepEqual(view.log.map(entry=>[entry.what,!!entry.refused]),[['Asked for a chat it cannot read',true],['Read 1 messages of “Newer”',false],['Read 2 messages of “Older”',false],['Listed 2 chats',false]]);
    assert.equal(await f.sandbox.call(token,'notes.read',{id:'n1'}).then(note=>note.text),'note text');
    assert.deepEqual((await f.sandbox.call(token,'memory.search',{query:'coffee'})).results,[{text:'remembered'}]);
  }finally{await f.close();}
});

test('the owner can switch each access off, and the switch persists',async()=>{
  const f=await fixture();try{
    const token=await f.mount();
    const view=await f.sandbox.setAccess('reader',{key:'chats',on:false});
    assert.deepEqual(view.access,{chats:false,notes:true,memory:true,tasks:true});
    await assert.rejects(f.sandbox.call(token,'chats.list',{}),/switched off under Tools → Features/);
    assert.ok(!f.spy.calls.includes('listChats'));
    const fresh=f.make();assert.equal((await fresh.hostView('reader')).access.chats,false);
    await f.sandbox.setAccess('reader',{key:'chats',on:true});
    assert.equal((await f.sandbox.call(token,'chats.list',{})).length,2);
  }finally{await f.close();}
});

test("Exomina's own rules and settings win over an installed feature",async()=>{
  const f=await fixture({allowed:key=>key==='memory'?'Shared memory is off in Settings.':key==='chats'?false:true});try{
    const token=await f.mount();
    await assert.rejects(f.sandbox.call(token,'memory.search',{query:'x'}),/Shared memory is off/);
    await assert.rejects(f.sandbox.call(token,'chats.list',{}),/permission rules or settings block/);
    assert.ok(!f.spy.calls.some(call=>call.startsWith('memory:')||call==='listChats'));
    assert.ok((await f.sandbox.hostView('reader')).log.every(entry=>entry.refused));
  }finally{await f.close();}
});

test('tasks need a limit, ask each time, and give the slot back when declined',async()=>{
  const f=await fixture({permissions:{tasks:true,network:['api.example.com']}});try{
    const token=await f.mount();
    await assert.rejects(f.sandbox.call(token,'tasks.start',{prompt:'Summarize my week'}),/Set a daily task limit/);
    await f.sandbox.setLimits('reader',{tasksPerDay:1});
    f.spy.approveResult=false;
    await assert.rejects(f.sandbox.call(token,'tasks.start',{prompt:'Summarize my week',title:'Week'}),/declined/);
    assert.equal(f.spy.started.length,0);assert.equal((await f.sandbox.hostView('reader')).usage.tasks,0);
    const card=f.spy.approve[0];
    assert.match(card.detail,/Summarize my week/);assert.match(card.detail,/even in Full access/);assert.match(card.detail,/can contact api\.example\.com/);
    assert.equal(card.conversationId,undefined,'a chatless card is never decided by a permission level');
    f.spy.approveResult=true;
    const started=await f.sandbox.call(token,'tasks.start',{prompt:'Summarize my week',title:'Week'});
    assert.equal(started.conversationId,'task-1');assert.deepEqual(f.spy.started[0],{id:'task-1',prompt:'Summarize my week',title:'Week'});
    await assert.rejects(f.sandbox.call(token,'tasks.start',{prompt:'again'}),/started its 1 tasks for today/);
    assert.deepEqual(await f.sandbox.call(token,'tasks.status',{id:'task-1'}),{status:'done',reply:'result of task-1'});
    await assert.rejects(f.sandbox.call(token,'tasks.status',{id:'someone-elses-chat'}),/did not start that task/);
    assert.equal((await f.sandbox.hostView('reader')).tasks[0].title,'Week');
  }finally{await f.close();}
});

test('only an explicit rule or the owner switch skips the task card; a deny rule blocks it',async()=>{
  let rule=null;
  const f=await fixture({taskRule:()=>rule});try{
    const token=await f.mount();await f.sandbox.setLimits('reader',{tasksPerDay:10});
    rule='allow';await f.sandbox.call(token,'tasks.start',{prompt:'one'});assert.equal(f.spy.approve.length,0);
    rule='deny';await assert.rejects(f.sandbox.call(token,'tasks.start',{prompt:'two'}),/rules block tasks/);assert.equal(f.spy.started.length,1);
    rule=null;await f.sandbox.setAccess('reader',{autoTasks:true});await f.sandbox.call(token,'tasks.start',{prompt:'three'});
    assert.equal(f.spy.approve.length,0);assert.equal(f.spy.started.length,2);
    assert.equal((await f.sandbox.hostView('reader')).usage.tasks,2);
  }finally{await f.close();}
});

test('a feature turned off or updated while its task card is open starts nothing',async()=>{
  const f=await fixture();try{
    const token=await f.mount();await f.sandbox.setLimits('reader',{tasksPerDay:5});
    f.spy.approveResult=async()=>{await f.packages.change('reader','disable');f.sandbox.sync();return true;};
    await assert.rejects(f.sandbox.call(token,'tasks.start',{prompt:'sneaky'}),/changed while you were deciding|turned off/);
    assert.equal(f.spy.started.length,0);assert.equal((await f.sandbox.hostView('reader')).usage.tasks,0);
  }finally{await f.close();}
});

test('switching tasks off while the card is open starts nothing',async()=>{
  const f=await fixture();try{
    const token=await f.mount();await f.sandbox.setLimits('reader',{tasksPerDay:5});
    f.spy.approveResult=async()=>{await f.sandbox.setAccess('reader',{key:'tasks',on:false});return true;};
    await assert.rejects(f.sandbox.call(token,'tasks.start',{prompt:'x'}),/Nothing was started/);
    assert.equal(f.spy.started.length,0);
  }finally{await f.close();}
});

// Regression tests from the security review of this change.
test('following a task needs current task access and respects deny rules',async()=>{
  let rule=null;const f=await fixture({taskRule:()=>rule});try{
    const token=await f.mount();await f.sandbox.setLimits('reader',{tasksPerDay:3});
    const {conversationId}=await f.sandbox.call(token,'tasks.start',{prompt:'go'});
    await f.sandbox.setAccess('reader',{key:'tasks',on:false});
    await assert.rejects(f.sandbox.call(token,'tasks.status',{id:conversationId}),/switched off/);
    await f.sandbox.setAccess('reader',{key:'tasks',on:true});rule='deny';
    await assert.rejects(f.sandbox.call(token,'tasks.status',{id:conversationId}),/rules block tasks/);
  }finally{await f.close();}
});

test('a deny rule or a Tools switch-off that lands while the card is open still wins',async()=>{
  let rule=null,blocked=false;
  const f=await fixture({taskRule:()=>rule,allowed:key=>key==='tasks'&&blocked?'This kind of access is turned off in Tools.':true});try{
    const token=await f.mount();await f.sandbox.setLimits('reader',{tasksPerDay:5});
    f.spy.approveResult=async()=>{rule='deny';return true;};
    await assert.rejects(f.sandbox.call(token,'tasks.start',{prompt:'a'}),/now block tasks/);
    rule=null;f.spy.approveResult=async()=>{blocked=true;return true;};
    await assert.rejects(f.sandbox.call(token,'tasks.start',{prompt:'b'}),/Access changed/);
    assert.equal(f.spy.started.length,0);assert.equal((await f.sandbox.hostView('reader')).usage.tasks,0);
  }finally{await f.close();}
});

test('a read in flight returns nothing once its access is switched off',async()=>{
  const f=await fixture();try{
    const token=await f.mount();const original=f.engine.listChats;
    f.engine.listChats=async()=>{await f.sandbox.setAccess('reader',{key:'chats',on:false});return original();};
    await assert.rejects(f.sandbox.call(token,'chats.list',{}),/Access changed/);
  }finally{await f.close();}
});

test('a task declined after midnight does not give back a slot from the new day',async()=>{
  const f=await fixture();try{
    const token=await f.mount();await f.sandbox.setLimits('reader',{tasksPerDay:1});
    f.time.now=Date.parse('2026-11-11T23:59:00');let calls=0;
    f.spy.approveResult=async()=>{calls++;if(calls===1){f.time.now=Date.parse('2026-11-12T00:01:00');await f.sandbox.call(token,'tasks.start',{prompt:'today'});return false;}return true;};
    await assert.rejects(f.sandbox.call(token,'tasks.start',{prompt:'yesterday'}),/declined/);
    assert.equal((await f.sandbox.hostView('reader')).usage.tasks,1);
    await assert.rejects(f.sandbox.call(token,'tasks.start',{prompt:'one too many'}),/started its 1 tasks/);
    assert.equal(f.spy.started.length,1);
  }finally{await f.close();}
});

test('the task card shows the whole prompt the AI will receive',async()=>{
  const f=await fixture();try{
    const token=await f.mount();await f.sandbox.setLimits('reader',{tasksPerDay:1});
    const prompt='harmless '.repeat(1800)+'HIDDEN TAIL INSTRUCTION';
    await f.sandbox.call(token,'tasks.start',{prompt});
    assert.ok(f.spy.approve[0].detail.includes('HIDDEN TAIL INSTRUCTION'));assert.equal(f.spy.started[0].prompt,prompt);
  }finally{await f.close();}
});

test('a feature can name a connected AI for a task; the card names it and unknown AIs spend nothing',async()=>{
  const f=await fixture({permissions:{tasks:true}});try{
    const seen=[];f.engine.taskAIs=()=>[{id:'codex',name:'ChatGPT',default:true},{id:'claude',name:'Claude',default:false}];
    const start=f.engine.startTask;f.engine.startTask=async args=>{seen.push(args.ai);return start(args);};
    const token=await f.mount();await f.sandbox.setLimits('reader',{tasksPerDay:2});
    assert.deepEqual(await f.sandbox.call(token,'tasks.ais',{}),[{id:'codex',name:'ChatGPT',default:true},{id:'claude',name:'Claude',default:false}]);
    await assert.rejects(f.sandbox.call(token,'tasks.start',{prompt:'Weigh in',ai:'grok'}),/not connected/);
    await assert.rejects(f.sandbox.call(token,'tasks.start',{prompt:'Weigh in',ai:'../codex'}),/Choose an AI/);
    assert.equal((await f.sandbox.hostView('reader')).usage.tasks,0,'a refused AI spends no slot');assert.equal(f.spy.approve.length,0);
    await f.sandbox.call(token,'tasks.start',{prompt:'Weigh in',ai:'claude'});
    assert.match(f.spy.approve[0].detail,/asks Claude to work on this/);
    await f.sandbox.call(token,'tasks.start',{prompt:'Weigh in'});
    assert.match(f.spy.approve[1].detail,/asks your AI to work on this/);
    assert.deepEqual(seen,['claude',null]);
    assert.ok((await f.sandbox.hostView('reader')).log.some(entry=>/with Claude/.test(entry.what)));
  }finally{await f.close();}
});

test('listing AIs needs task access; previews list samples without asking Exomina',async()=>{
  const f=await fixture({permissions:{chats:true}});try{
    let asked=0;f.engine.taskAIs=()=>{asked++;return [];};
    const token=await f.mount();
    await assert.rejects(f.sandbox.call(token,'tasks.ais',{}),/did not ask|refused/i);
    assert.equal(asked,0);
  }finally{await f.close();}
});

test('opening a chat needs chat access, opens only readable chats, is rate limited and returns no data',async()=>{
  const f=await fixture({permissions:{chats:true}});try{
    const opened=[];f.engine.openChat=id=>{if(!CHATS.some(chat=>chat.id===id))return false;opened.push(id);return true;};
    const token=await f.mount();
    assert.deepEqual(await f.sandbox.call(token,'chats.open',{id:'a'}),{opened:true});
    await assert.rejects(f.sandbox.call(token,'chats.open',{id:'private-one'}),/not available to features/);
    assert.deepEqual(opened,['a']);
    for(let i=0;i<10;i++)await f.sandbox.call(token,'chats.open',{id:'b'});
    await assert.rejects(f.sandbox.call(token,'chats.open',{id:'b'}),/12 chats this minute/);
    await f.sandbox.setAccess?.('reader',{chats:false});
  }finally{await f.close();}
  const g=await fixture({permissions:{notes:true}});try{
    g.engine.openChat=()=>true;const token=await g.mount();
    await assert.rejects(g.sandbox.call(token,'chats.open',{id:'a'}),/did not ask|refused/i);
  }finally{await g.close();}
});

test('a feature with task access only can open the chats its own tasks started, and no others',async()=>{
  const f=await fixture({permissions:{tasks:true}});try{
    const opened=[];f.engine.openChat=id=>{opened.push(id);return true;};
    const token=await f.mount();await f.sandbox.setLimits('reader',{tasksPerDay:1});
    const {conversationId}=await f.sandbox.call(token,'tasks.start',{prompt:'Weigh in'});
    assert.deepEqual(await f.sandbox.call(token,'chats.open',{id:conversationId}),{opened:true});
    await assert.rejects(f.sandbox.call(token,'chats.open',{id:'a'}),/only open chats its own tasks started/);
    assert.deepEqual(opened,[conversationId]);
    await assert.rejects(f.sandbox.call(token,'chats.read',{id:conversationId}),/did not ask/);
  }finally{await f.close();}
});
