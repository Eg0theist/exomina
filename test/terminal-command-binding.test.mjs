import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {WorkspaceTools, workspaceShell} from '../desktop/workspace-tools.mjs';
import {approveTerminalCommand} from '../desktop/terminal-approval.mjs';
import {TerminalSessions} from '../desktop/terminal-sessions.mjs';
import {PermissionPolicy,normalizeRule} from '../desktop/permissions.mjs';

const first="Write-Output 'SUBMITTED_Grüße_世界'",later="Write-Output 'LATER_REQUEST'";
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};
const turn=()=>new Promise(resolve=>setImmediate(resolve));
const unpack=result=>JSON.parse(result.content[0].text);

async function fixture(t,{approve=async()=>true,platform=process.platform}={}){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-command-binding-'));
 const dataDir=path.join(root,'data'),workspace=path.join(root,'workspace');
 await fs.mkdir(dataDir);await fs.mkdir(workspace);
 const settings={workspace},spawns=[],requests=[];
 const spawnImpl=(file,args,options)=>{
  spawns.push({file,args:[...args],cwd:options.cwd});
  const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();
  child.pid=12345;child.exitCode=null;child.signalCode=null;child.kill=()=>true;
  setImmediate(()=>{child.stdout.end('SYNTHETIC_OUTPUT');child.stderr.end();child.exitCode=0;child.emit('close',0,null);});
  return child;
 };
 const tools=new WorkspaceTools({dataDir,getSettings:()=>settings,platform,spawnImpl,approve:async request=>{requests.push(structuredClone({detail:request.detail,action:request.action,input:request.input,conversationId:request.conversationId}));return approve(request);}});
 t.after(async()=>{tools.close();await fs.rm(root,{recursive:true,force:true});});
 return {root,dataDir,workspace,settings,tools,spawns,requests};
}
function checkCommand(f,command=first,platform=process.platform){
 assert.equal(f.spawns.length,1);
 const expected=workspaceShell(platform,command);
 assert.equal(f.spawns[0].file,expected.executable);assert.deepEqual(f.spawns[0].args,expected.args);
 assert.equal(f.requests.length,1);
 assert.equal(f.requests[0].action.target,command);
 assert.equal(f.requests[0].input.command,command);
 assert.ok(f.requests[0].detail.endsWith('\n\n'+command));
 assert.equal(f.requests[0].input.cwd,f.workspace);
}

for(const platform of ['win32','linux','darwin']){
 test(platform+' shell keeps the submitted command through its first asynchronous lookup',async t=>{
  const f=await fixture(t,{platform}),args={command:first,timeoutSeconds:5};
  const pending=f.tools.call('workspace_shell',args,'chat');
  args.command=later;args.timeoutSeconds=120;
  assert.equal(unpack(await pending).exitCode,0);
  checkCommand(f,first,platform);
 });
}

test('shell approval and execution agree when the caller edits the request during private-path validation',async t=>{
 const f=await fixture(t),entered=deferred(),release=deferred();
 const original=f.tools.excludePrivate.bind(f.tools);let calls=0;
 f.tools.excludePrivate=async value=>{await original(value);if(++calls===1){entered.resolve();await release.promise;}};
 const args={command:first},pending=f.tools.shell(args,'chat');
 try{await entered.promise;args.command=later;release.resolve();await pending;checkCommand(f);}
 finally{release.resolve();await pending.catch(()=>{});}
});

test('shell captures its deadline before pending approval can mutate the caller request',async t=>{
 const delays=[],setTimer=globalThis.setTimeout;
 t.mock.method(globalThis,'setTimeout',(callback,delay,...args)=>{delays.push(delay);return setTimer(callback,delay,...args);});
 const entered=deferred(),release=deferred(),f=await fixture(t,{approve:async()=>{entered.resolve();return release.promise;}});
 const args={command:first,timeoutSeconds:1},pending=f.tools.shell(args,'chat');
 try{await entered.promise;args.command=later;args.timeoutSeconds=120;release.resolve(true);await pending;checkCommand(f);assert.deepEqual(delays,[1000]);}
 finally{release.resolve(false);await pending.catch(()=>{});}
});

for(const [submitted,expected] of [[undefined,60],[0,60],[-5,1],[0.25,1],[2.5,2.5],[121,120],[Infinity,120],[NaN,60],['3',3]]){
 test('shell preserves timeout normalization for '+String(submitted),async t=>{
  const delays=[],setTimer=globalThis.setTimeout;
  t.mock.method(globalThis,'setTimeout',(callback,delay,...args)=>{delays.push(delay);return setTimer(callback,delay,...args);});
  const f=await fixture(t);await f.tools.shell({command:first,timeoutSeconds:submitted},'chat');
  assert.deepEqual(delays,[expected*1000]);checkCommand(f);
 });
}

for(const invalid of ['',42,' '.repeat(4),'x'.repeat(16001)]){
 test('invalid command fails before preparation or approval: '+typeof invalid+'/'+String(invalid).length,async t=>{
  const f=await fixture(t);let inspected=false;f.tools.excludePrivate=async()=>{inspected=true;};
  const args={command:invalid},pending=f.tools.shell(args,'chat');args.command=first;
  await assert.rejects(pending,/Provide a command/);assert.equal(inspected,false);assert.equal(f.requests.length,0);assert.equal(f.spawns.length,0);
 });
}

function manual(overrides={}){
 const input={command:first,cwd:'C:/synthetic'},request={conversationId:'chat',detail:'Review '+first,input};
 const actions=[],asked=[];
 const options={request,conversationId:'chat',getContext:async()=>({workspace:'C:/synthetic'}),evaluate:action=>{actions.push({...action});return {decision:'ask'};},ask:async value=>{asked.push(value);return true;},...overrides};
 return {input,request,actions,asked,options};
}

test('manual command approval keeps submitted input and preview through delayed context lookup',async()=>{
 const entered=deferred(),release=deferred();let lookups=0;
 const f=manual({getContext:async()=>{if(++lookups===1){entered.resolve();await release.promise;}return {workspace:'C:/synthetic'};}});
 const pending=approveTerminalCommand(f.options);
 try{
  await entered.promise;f.input.command=later;f.input.cwd='C:/later';f.request.detail='Review '+later;f.request.conversationId='other';release.resolve();
  assert.equal(await pending,true);
  assert.equal(f.asked[0].input.command,first);assert.equal(f.asked[0].input.cwd,'C:/synthetic');assert.equal(f.asked[0].detail,'Review '+first);
  assert.deepEqual(f.actions.map(action=>action.target),[first,first]);
 }finally{release.resolve();await pending.catch(()=>{});}
});

test('manual pending approval input is detached from subsequent caller changes',async()=>{
 const entered=deferred(),release=deferred();let prompt;
 const f=manual({ask:async value=>{prompt=value;entered.resolve();return release.promise;}});
 const pending=approveTerminalCommand(f.options);
 try{
  await entered.promise;f.input.command=later;f.input.cwd='C:/later';f.request.detail='Review '+later;release.resolve(true);
  assert.equal(await pending,true);assert.equal(prompt.input.command,first);assert.equal(prompt.input.cwd,'C:/synthetic');assert.equal(prompt.detail,'Review '+first);
  assert.deepEqual(f.actions.map(action=>action.target),[first,first]);
 }finally{release.resolve(false);await pending.catch(()=>{});}
});

test('manual policy recheck uses the captured primitive even if the prompt consumer edits its action',async()=>{
 let lookups=0;
 const f=manual({getContext:async()=>{lookups++;return {workspace:'C:/synthetic'};},ask:async prompt=>{prompt.action.target=later;return true;}});
 assert.equal(await approveTerminalCommand(f.options),true);assert.equal(lookups,2);
 assert.deepEqual(f.actions.map(action=>action.target),[first,first]);
});

async function policyFixture(t,ask=async()=>true){
 let f;
 const policy=new PermissionPolicy({getSettings:()=>f.settings});
 f=await fixture(t,{approve:request=>approveTerminalCommand({request,conversationId:'chat',getContext:async()=>({workspace:f.settings.workspace}),evaluate:(action,id)=>policy.evaluate(action,id),ask})});
 f.settings.permissionMode='ask';f.settings.permissionRules=[];
 return {...f,policy};
}

test('a submitted denied command cannot borrow an edited request that policy would allow',async t=>{
 const f=await policyFixture(t,()=>assert.fail('deny must prevent asking')),entered=deferred(),release=deferred();
 f.settings.permissionRules=[normalizeRule({effect:'deny',tool:'workspace_shell',match:first})];
 const original=f.tools.excludePrivate.bind(f.tools);let calls=0;
 f.tools.excludePrivate=async value=>{await original(value);if(++calls===1){entered.resolve();await release.promise;}};
 const args={command:first},pending=f.tools.shell(args,'chat');pending.catch(()=>{});
 try{await entered.promise;args.command=later;release.resolve();await assert.rejects(pending,error=>error.code==='TERMINAL_DENIED');assert.equal(f.spawns.length,0);}
 finally{release.resolve();await pending.catch(()=>{});}
});

for(const changed of ['read-only','deny-rule','workspace','private-path']){
 test(changed+' change while approval is open still prevents a shell spawn',async t=>{
  const entered=deferred(),release=deferred();
  const f=await policyFixture(t,async()=>{entered.resolve();return release.promise;});
  const pending=f.tools.shell({command:first},'chat');pending.catch(()=>{});
  try{
   await entered.promise;
   if(changed==='read-only')f.settings.permissionMode='read-only';
   if(changed==='deny-rule')f.settings.permissionRules=[normalizeRule({effect:'deny',tool:'workspace_shell',match:first})];
   if(changed==='workspace'){f.settings.workspace=path.join(f.root,'new-workspace');await fs.mkdir(f.settings.workspace);}
   if(changed==='private-path')f.tools.privateDirs.push(f.workspace);
   release.resolve(true);
   await assert.rejects(pending,changed==='read-only'?/Read only/:changed==='deny-rule'?/Blocked by your rule/:changed==='workspace'?/workspace changed/:/account stores/);
   assert.equal(f.spawns.length,0);assert.equal(f.tools.processes.size,0);
  }finally{release.resolve(false);await pending.catch(()=>{});}
 });
}

test('manual policy still rejects the captured command after a prompt object is edited',async t=>{
 let f;
 f=await policyFixture(t,async prompt=>{
  prompt.action.target=later;prompt.input.command=later;
  f.settings.permissionRules=[normalizeRule({effect:'deny',tool:'workspace_shell',match:first})];
  return true;
 });
 await assert.rejects(f.tools.shell({command:first},'chat'),error=>error.code==='TERMINAL_DENIED');
 assert.equal(f.spawns.length,0);
});

test('declined approval never starts a process',async t=>{
 const f=await policyFixture(t,async()=>false);
 await assert.rejects(f.tools.shell({command:first},'chat'),error=>error.code==='TERMINAL_DENIED');
 assert.equal(f.spawns.length,0);assert.equal(f.tools.processes.size,0);
});

test('cancelling pending approval prevents a process after a late approval answer',async t=>{
 const entered=deferred(),release=deferred(),controller=new AbortController();
 const f=await fixture(t,{approve:async()=>{entered.resolve();return release.promise;}});
 const pending=f.tools.shell({command:first},'chat',{signal:controller.signal});pending.catch(()=>{});
 try{
  await entered.promise;controller.abort();await assert.rejects(pending,error=>error.code==='TERMINAL_CANCELLED');
  release.resolve(true);await turn();assert.equal(f.spawns.length,0);assert.equal(f.tools.processes.size,0);
 }finally{release.resolve(false);await pending.catch(()=>{});}
});

test('an existing allow rule avoids another prompt and still executes the submitted command',async t=>{
 const f=await policyFixture(t,()=>assert.fail('existing allow should not ask'));
 f.settings.permissionRules=[normalizeRule({effect:'allow',tool:'workspace_shell',match:first})];
 const args={command:first},pending=f.tools.shell(args,'chat');args.command=later;
 assert.equal(unpack(await pending).exitCode,0);checkCommand(f);
});

test('manual approval rejects a different chat before looking up any context',async()=>{
 const f=manual({conversationId:'other',getContext:()=>assert.fail('must reject first')});
 await assert.rejects(approveTerminalCommand(f.options),/no matching chat/);
});

async function waitForTerminal(terminal){
 const deadline=Date.now()+15000;
 while(terminal.busy&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,10));
 assert.equal(terminal.busy,false,'owned direct command must settle');
}

test('direct terminal transcript, approval, policy and runner retain the same submitted command',async t=>{
 const entered=deferred(),release=deferred();
 const f=await policyFixture(t,async()=>{entered.resolve();return release.promise;});
 const terminal=new TerminalSessions({
  getContext:async()=>({workspace:f.workspace}),
  execute:(args,context)=>f.tools.shell(args,context.conversationId,{...context,expectedWorkspace:context.workspace}),
  cancel:key=>f.tools.cancel(key)
 });
 t.after(()=>terminal.close());
 const args={conversationId:'chat',command:first,timeoutSeconds:5},start=terminal.start(args);args.command=later;
 try{
  const entry=await start;await entered.promise;assert.equal(entry.command,first);release.resolve(true);
  await waitForTerminal(terminal);
  const view=await terminal.list('chat');assert.equal(view.entries.length,1);assert.equal(view.entries[0].command,first);assert.equal(view.entries[0].status,'complete');
  assert.equal(view.entries[0].output,'SYNTHETIC_OUTPUT');checkCommand(f);
 }finally{release.resolve(false);}
});

test('real foreground shell and direct-terminal transcript agree on a harmless Unicode command',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-command-smoke-'));
 const dataDir=path.join(root,'data'),workspace=path.join(root,'workspace');await fs.mkdir(dataDir);await fs.mkdir(workspace);
 const command=process.platform==='win32'?"Write-Output 'SMOKE_Grüße_世界'; (Get-Location).Path":"printf 'SMOKE_Grüße_世界\\n'; pwd";
 const settings={workspace,permissionMode:'ask',permissionRules:[]},policy=new PermissionPolicy({getSettings:()=>settings}),prompts=[],actions=[];
 const context=async()=>({workspace});
 const tools=new WorkspaceTools({dataDir,getSettings:()=>settings,approve:request=>approveTerminalCommand({
  request,conversationId:'chat',getContext:context,evaluate:(action,id)=>{actions.push({...action});return policy.evaluate(action,id);},
  ask:async prompt=>{prompts.push(structuredClone(prompt));return true;}
 })});
 const terminal=new TerminalSessions({getContext:context,execute:(args,run)=>tools.shell(args,run.conversationId,{...run,expectedWorkspace:run.workspace}),cancel:key=>tools.cancel(key)});
 t.after(async()=>{terminal.close();tools.close();await fs.rm(root,{recursive:true,force:true});});
 const args={conversationId:'chat',command,timeoutSeconds:10},pending=terminal.start(args);args.command=later;
 await pending;await waitForTerminal(terminal);
 const entry=(await terminal.list('chat')).entries[0];
 assert.equal(entry.command,command);assert.equal(entry.status,'complete');assert.equal(entry.exitCode,0);
 assert.match(entry.output,/SMOKE_Grüße_世界/);assert.ok(entry.output.includes(workspace));
 assert.equal(prompts.length,1);assert.equal(prompts[0].input.command,command);assert.ok(prompts[0].detail.endsWith('\n\n'+command));
 assert.deepEqual(actions.map(action=>action.target),[command,command]);assert.equal(tools.processes.size,0);
 t.diagnostic('Actual foreground shell: exact submitted Unicode marker and synthetic cwd observed; exit 0; one prompt; direct transcript complete.');
});
