import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,mkdir,writeFile,readFile,rename,rm,realpath,symlink} from 'node:fs/promises';
import {randomUUID,randomBytes} from 'node:crypto';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {captureTerminalStartup,assertTerminalStartup,terminalStartupReceipt} from '../desktop/terminal-startup.mjs';
import {TerminalPtySessions} from '../desktop/terminal-pty.mjs';
import {startExecutionHost} from '../desktop/execution-host.mjs';
import {ExecutionClient} from '../desktop/execution-client.mjs';
import {executionEndpoint} from '../desktop/execution-protocol.mjs';
import {EXECUTION_RUNTIME_MODULES} from '../desktop/execution-runtime.mjs';

const changed=/folder changed|could not be verified/;
async function fixture(t){
  const root=await mkdtemp(path.join(tmpdir(),'exomina-terminal-startup-')),workspace=path.join(root,'project'),home=path.join(root,'home'),other=path.join(root,'other');
  for(const dir of [workspace,home,other]){await mkdir(dir);await writeFile(path.join(dir,'marker.txt'),'reviewed');}
  const cleanup=[];t.after(async()=>{for(const close of cleanup.reverse())await close();await rm(root,{recursive:true,force:true});});return {root,workspace,home,other,cleanup};
}
async function replace(folder){await rename(folder,folder+'-retained');await mkdir(folder);await writeFile(path.join(folder,'marker.txt'),'replacement');}
function native(){const spawns=[],writes=[];return {spawns,writes,spawn(_shell,_args,options){let onExit;const pty={pid:9100+spawns.length,onData(){return {dispose(){}};},onExit:cb=>{onExit=cb;return {dispose(){}};},write:text=>writes.push(text),resize(){},kill(){onExit?.({exitCode:0});}};spawns.push({options,pty});return pty;}};}
async function registry(t,f,options={}){const backend=native();let workspace=f.workspace;const terminals=new TerminalPtySessions({getContext:async()=>({workspace,permissionMode:'ask'}),getHomeDirectory:async()=>f.home,approve:async()=>true,load:async()=>backend,killTree:async pty=>pty.kill(),...options});f.cleanup.push(()=>terminals.close());return {terminals,backend,setWorkspace:value=>workspace=value};}
async function opened(f,args={},options={owner:'agent'}){const first=await f.terminals.open({conversationId:'synthetic',...args},options);await f.terminals.sessions.get(first.id).ready;return f.terminals.sessions.get(first.id);}
async function hosted(t,f,options={}){
  const root=path.join(f.root,'host'),token=randomBytes(32).toString('hex'),nonce=randomUUID(),endpoint=executionEndpoint(root),backend=native();
  const host=await startExecutionHost({root,endpoint,token,nonce,idleMs:100000,load:async()=>backend,killTree:async pty=>pty.kill(),...options});
  const descriptor={version:1,token,nonce,endpoint,pid:process.pid};await writeFile(path.join(root,'endpoint.json'),JSON.stringify(descriptor));const client=new ExecutionClient({root});
  f.cleanup.push(async()=>{client.close();await host.close();});return {host,client,backend,descriptor};
}
const binding=f=>({id:'pty:'+randomUUID(),conversationId:'synthetic',owner:'agent',workspace:f.workspace,startDirectory:f.workspace,cols:80,rows:24});

for(const target of ['workspace','home'])test('receipt rejects a replaced '+target+' directory while unchanged content edits remain valid',async t=>{
  const f=await fixture(t),receipt=await captureTerminalStartup({workspace:f.workspace,startDirectory:f.home});
  await writeFile(path.join(f[target],'new.txt'),'ordinary content edit');await assertTerminalStartup(receipt);
  await replace(f[target]);await assert.rejects(assertTerminalStartup(receipt),changed);
});

test('capture verifies its completed observation and rejects replacement during policy validation',async t=>{
  const f=await fixture(t);let calls=0;
  await assert.rejects(captureTerminalStartup({workspace:f.workspace,startDirectory:f.home,validateDirectory:async()=>{if(++calls===1)await replace(f.workspace);}}),changed);
});

test('canonical receipt keeps both configured aliases and rejects an observed redirection',async t=>{
  const f=await fixture(t),alias=path.join(f.root,'alias');await symlink(f.workspace,alias,process.platform==='win32'?'junction':'dir');
  const receipt=await captureTerminalStartup({workspace:alias,startDirectory:alias});assert.equal(receipt.workspace.canonical,await realpath(f.workspace));await assertTerminalStartup(receipt);
  await rm(alias);await symlink(f.other,alias,process.platform==='win32'?'junction':'dir');await assert.rejects(assertTerminalStartup(receipt),changed);
});

for(const [label,mutate] of [
  ['null',()=>null],['version',r=>({...r,version:2})],['missing start',r=>({...r,startDirectory:null})],
  ['relative path',r=>({...r,workspace:{...r.workspace,configured:'relative'}})],['zero inode',r=>({...r,workspace:{...r.workspace,ino:'0'}})],
  ['unknown inode',r=>({...r,workspace:{...r.workspace,ino:undefined}})],['zero birth time',r=>({...r,workspace:{...r.workspace,birthtimeNs:'0'}})],
  ['numeric identity',r=>({...r,workspace:{...r.workspace,dev:1}})],['oversized identity',r=>({...r,workspace:{...r.workspace,ino:'1'.repeat(41)}})],
  ['signed identity',r=>({...r,workspace:{...r.workspace,dev:'-1'}})],['noncanonical decimal',r=>({...r,workspace:{...r.workspace,ino:'01'}})]
])test('receipt schema rejects '+label,async t=>{const f=await fixture(t),receipt=await captureTerminalStartup({workspace:f.workspace,startDirectory:f.workspace});assert.throws(()=>terminalStartupReceipt(mutate(receipt)),changed);});

test('receipt copies and freezes nested values and enforces supplied launch paths',async t=>{
  const f=await fixture(t),mutable=structuredClone(await captureTerminalStartup({workspace:f.workspace,startDirectory:f.home})),receipt=terminalStartupReceipt(mutable);mutable.workspace.ino='7';assert.notEqual(receipt.workspace.ino,'7');assert.ok(Object.isFrozen(receipt.workspace));
  assert.throws(()=>terminalStartupReceipt(receipt,{workspace:f.other}),changed);assert.throws(()=>terminalStartupReceipt(receipt,{startDirectory:f.other}),changed);
});

test('receipt rejects missing directories and files without asking approval',async t=>{
 const f=await fixture(t);for(const value of [path.join(f.root,'missing'),path.join(f.workspace,'marker.txt')])await assert.rejects(captureTerminalStartup({workspace:value,startDirectory:value}),changed);
});

for(const target of ['workspace','home'])for(const key of ['dev','ino','birthtimeNs'])test('unavailable '+target+' '+key+' identity prevents approval and native loading',async t=>{
  const f=await fixture(t);let approvals=0,loads=0;const r=await registry(t,f,{approve:async()=>{approvals++;return true;},load:async()=>{loads++;return r.backend;}}),original=fs.lstat;
  t.mock.method(fs,'lstat',async(directory,options)=>{const info=await original(directory,options);if(String(directory)===f[target]&&options?.bigint)Object.assign(info,{[key]:key==='dev'?-1n:0n});return info;});syncBuiltinESMExports();
  try{await assert.rejects(r.terminals.open({conversationId:'synthetic',startIn:target==='workspace'?'workspace':'home'},{owner:'user'}),changed);assert.equal(approvals,0);assert.equal(loads,0);assert.equal(r.terminals.sessions.size,0);}
  finally{t.mock.restoreAll();syncBuiltinESMExports();}
});

for(const stage of ['approval','load','last-check'])for(const target of ['workspace','home'])test('registry rejects '+target+' replacement during '+stage,async t=>{
  const f=await fixture(t);let changedOnce=false,checks=0;
  const move=async()=>{if(!changedOnce){changedOnce=true;await replace(f[target]);}};
  const r=await registry(t,f,{approve:async()=>{if(stage==='approval')await move();return true;},load:async()=>{if(stage==='load')await move();return r.backend;},check:async({operation})=>{if(operation==='open'&&++checks===2&&stage==='last-check')await move();}});
  const session=await opened(r,target==='home'?{}:{startIn:'workspace'},target==='home'?{owner:'user'}:{owner:'agent'});
  assert.equal(session.status,'error');assert.match(session.error,changed);assert.equal(r.backend.spawns.length,0);
});

for(const where of ['workspace','home','alias','reopen'])test('stable '+where+' startup preserves canonical cwd, ownership and private receipt',async t=>{
  const f=await fixture(t);let project=f.workspace;
  if(where==='alias'){project=path.join(f.root,'alias');await symlink(f.workspace,project,process.platform==='win32'?'junction':'dir');}
  let asked;const r=await registry(t,f,{getContext:async()=>({workspace:project,permissionMode:'ask'}),approve:async request=>{asked=request;return true;}});
  const args=where==='home'?{}:{startIn:'workspace'};
  if(where==='reopen'){const previous='pty:'+randomUUID();r.terminals.sessions.set(previous,{id:previous,conversationId:'synthetic',owner:'user',workspace:project,startDirectory:f.workspace,cwd:f.home,status:'exited',title:'Recovered',disposables:[]});args.restore=previous;}
  const session=await opened(r,args,{owner:where==='workspace'||where==='alias'?'agent':'user'}),expected=await realpath(where==='home'||where==='reopen'?f.home:project);
  assert.equal(session.status,'running');assert.equal(r.backend.spawns.length,1);assert.equal(r.backend.spawns[0].options.cwd,expected);assert.equal(asked.startDirectory,expected);
  assert.equal(r.backend.spawns[0].options.exominaStartup.version,1);assert.equal(r.backend.spawns[0].options.exominaStartup.startDirectory.canonical,expected);
  assert.doesNotMatch(JSON.stringify(await r.terminals.list('synthetic')),/birthtimeNs|exominaStartup|\"ino\"/);
  await r.terminals.input({conversationId:'synthetic',id:session.id,text:'bounded'});assert.deepEqual(r.backend.writes,['bounded']);
});

test('reopened-folder replacement during approval is rejected',async t=>{
 const f=await fixture(t),r=await registry(t,f,{approve:async()=>{await replace(f.home);return true;}}),previous='pty:'+randomUUID();r.terminals.sessions.set(previous,{id:previous,conversationId:'synthetic',owner:'user',cwd:f.home,status:'exited',disposables:[]});
 const session=await opened(r,{restore:previous},{owner:'user'});assert.equal(session.status,'error');assert.equal(r.backend.spawns.length,0);
});

for(const stage of ['approval','load'])for(const mutation of ['selection','same-target-alias','cancel','decline'])test('registry '+mutation+' during '+stage+' cannot produce a late spawn',async t=>{
  const f=await fixture(t);let r;const act=async()=>{if(mutation==='selection')r.setWorkspace(f.other);if(mutation==='same-target-alias'){const alias=path.join(f.root,'alias');await symlink(f.workspace,alias,process.platform==='win32'?'junction':'dir');r.setWorkspace(alias);}if(mutation==='cancel')r.terminals.stopConversation('synthetic');};
  r=await registry(t,f,{approve:async()=>{if(stage==='approval')await act();return mutation!=='decline';},load:async()=>{if(stage==='load')await act();return r.backend;}});
  const session=await opened(r);assert.notEqual(session.status,'running');assert.equal(r.backend.spawns.length,0);
});

for(const legacy of [false,true])for(const target of ['workspace','startDirectory'])test((legacy?'legacy ingress':'receipt')+' host rejects '+target+' replacement during loading',async t=>{
  const f=await fixture(t),b=binding(f);if(target==='startDirectory')b.startDirectory=f.home;
  const receipt=await captureTerminalStartup(b);let h;
  h=await hosted(t,f,{load:async()=>{await replace(target==='workspace'?f.workspace:f.home);return h.backend;}});await h.client.init();
  await assert.rejects(h.client.request('spawn',{binding:b,...(legacy?{}:{startup:receipt})}),changed);assert.equal(h.backend.spawns.length,0);assert.equal(h.host.sessions.size,0);
});

test('client captures before host initialization rather than silently accepting a replacement',async t=>{
  const f=await fixture(t),h=await hosted(t,f),init=h.client.init.bind(h.client);h.client.init=async()=>{await replace(f.workspace);return init();};
  await assert.rejects(h.client.native.spawn(null,null,{exomina:binding(f)}),changed);assert.equal(h.backend.spawns.length,0);assert.equal(h.host.sessions.size,0);
});

test('client snapshots binding and supplied receipt before awaiting host initialization',async t=>{
  const f=await fixture(t),h=await hosted(t,f),b=binding(f),receipt=structuredClone(await captureTerminalStartup(b)),init=h.client.init.bind(h.client);h.client.init=async()=>{b.startDirectory=f.other;receipt.startDirectory.ino='7';return init();};
  const pty=await h.client.native.spawn(null,null,{exomina:b,exominaStartup:receipt});assert.equal(h.backend.spawns.length,1);assert.equal(h.backend.spawns[0].options.cwd,await realpath(f.workspace));await pty.kill();
});

for(const mutation of ['selection','cancel','policy'])test('registry rechecks '+mutation+' after remote host initialization before requesting spawn',async t=>{
  const f=await fixture(t),h=await hosted(t,f),init=h.client.init.bind(h.client);let r,revoked=false;
  r=await registry(t,f,{load:async()=>h.client.native,check:()=>{if(revoked)throw Error('Revoked during startup');}});
  h.client.init=async()=>{if(mutation==='selection')r.setWorkspace(f.other);if(mutation==='cancel')r.terminals.stopConversation('synthetic');if(mutation==='policy')revoked=true;return init();};
  const session=await opened(r);assert.notEqual(session.status,'running');assert.equal(h.backend.spawns.length,0);assert.equal(h.host.sessions.size,0);
});

for(const stop of ['stopConversation','stopAgentConversation'])test(stop+' cancels pending folder preparation before a session ID exists',async t=>{
  const f=await fixture(t);let release;const entered=new Promise(resolve=>release=resolve);let continueHome;const pendingHome=new Promise(resolve=>continueHome=resolve);
  const r=await registry(t,f,{getHomeDirectory:async()=>{release();return pendingHome;}});
  // Agents use workspace directly, so delay their context lookup instead.
  if(stop==='stopAgentConversation')r.terminals.getContext=async()=>{release();await pendingHome;return {workspace:f.workspace};};
  const opening=r.terminals.open({conversationId:'synthetic'},{owner:stop==='stopAgentConversation'?'agent':'user'});await entered;r.terminals[stop]('synthetic');continueHome(f.home);
  await assert.rejects(opening,/stopped before opening/);assert.equal(r.terminals.sessions.size,0);assert.equal(r.backend.spawns.length,0);
});

for(const mutation of ['selection','directory','policy'])test('late '+mutation+' invalidation closes the exact returned child before publishing running',async t=>{
  const f=await fixture(t);let r,revoked=false,kills=0;
  r=await registry(t,f,{check:()=>{if(revoked)throw Error('Revoked during startup');},killTree:async pty=>{kills++;pty.kill();},load:async()=>({spawn:async(...args)=>{const pty=r.backend.spawn(...args);if(mutation==='selection')r.setWorkspace(f.other);if(mutation==='directory')await replace(f.workspace);if(mutation==='policy')revoked=true;return pty;}})});
  const session=await opened(r);assert.equal(session.status,'error');assert.equal(kills,1);assert.equal(session.pty,null);assert.equal(r.terminals.busy,false);
});

test('a failed late-child stop retains its exact handle and blocks update handoff until a confirmed exit',async t=>{
  const f=await fixture(t);let r,failed=true;
  r=await registry(t,f,{killTree:async pty=>{if(failed)throw Error('Injected stop failure');pty.kill();},load:async()=>({spawn:async(...args)=>{const pty=r.backend.spawn(...args);r.setWorkspace(f.other);return pty;}})});
  const session=await opened(r);assert.equal(session.status,'error');assert.match(session.error,/could not be stopped/);assert.equal(session.pty,r.backend.spawns[0].pty);assert.equal(r.terminals.busy,true);assert.deepEqual(r.terminals.blockingIds(),[session.id]);
  session.cwd=f.workspace;await assert.rejects(r.terminals.open({conversationId:'synthetic',restore:session.id}),/still running/);
  for(let i=0;i<24;i++){const id='pty:'+randomUUID();r.terminals.sessions.set(id,{id,status:'exited',disposables:[]});}
  failed=false;const later=await opened(r);assert.equal(r.terminals.sessions.get(session.id),session,'history pruning retains an unconfirmed live child');
  await r.terminals.stopForUpdate([session.id,later.id],{timeoutMs:100});assert.equal(r.terminals.busy,false);
});

test('client refuses an old host before sending spawn and still permits existing-session operations',async t=>{
  const f=await fixture(t),client=new ExecutionClient({root:f.root}),requests=[];client.init=async()=>{client.identity={features:['update-hold']};return client;};client.request=async method=>{requests.push(method);};
  await assert.rejects(client.native.spawn(null,null,{exomina:binding(f)}),/does not support.*folder|restart.*terminal host/i);assert.deepEqual(requests,[]);await client.request('list');assert.deepEqual(requests,['list']);client.close();
});

test('host rejects malformed supplied receipts without legacy recapture or native loading',async t=>{
  const f=await fixture(t);let loads=0;const h=await hosted(t,f,{load:async()=>{loads++;return h.backend;}});await h.client.init();
  for(const startup of [null,{},false,{version:2}])await assert.rejects(h.client.request('spawn',{binding:binding(f),startup}),changed);
  assert.equal(loads,0);assert.equal(h.backend.spawns.length,0);assert.equal(h.host.sessions.size,0);
});

test('a lost spawn reply still closes the exact host child and leaves no unowned shell',async t=>{
  const f=await fixture(t),h=await hosted(t,f),request=h.client.request.bind(h.client),b=binding(f);
  h.client.request=async(method,...args)=>{const value=await request(method,...args);if(method==='spawn')throw Error('Injected lost spawn reply');return value;};
  await assert.rejects(h.client.native.spawn(null,null,{exomina:b}),/lost spawn reply/);
  assert.equal(h.backend.spawns.length,1);assert.equal(h.host.sessions.get(b.id).pty,null);
});

test('explicit duplicate spawn rejection never closes the existing exact session',async t=>{
  const f=await fixture(t),h=await hosted(t,f),b=binding(f),pty=await h.client.native.spawn(null,null,{exomina:b});
  await assert.rejects(h.client.native.spawn(null,null,{exomina:b}),error=>error.code==='EXECUTION_REJECTED');assert.equal(h.backend.spawns.length,1);assert.ok(h.host.sessions.get(b.id).pty);await pty.kill();
});

test('a lost reply and failed cleanup keep the host-owned record recoverable for explicit Stop after reattach',async t=>{
  const f=await fixture(t);let failed=true;const h=await hosted(t,f,{killTree:async pty=>{if(failed)throw Error('Injected cleanup failure');pty.kill();}}),request=h.client.request.bind(h.client),b=binding(f),calls=[];
  h.client.request=async(method,...args)=>{calls.push(method);const value=await request(method,...args);if(method==='spawn')throw Error('Injected lost spawn reply');return value;};
  await assert.rejects(h.client.native.spawn(null,null,{exomina:b}),error=>/not confirmed.*Reopen Exomina/.test(error.message)&&error.message.includes(b.id));
  assert.deepEqual(calls,['spawn','close']);assert.ok(h.host.sessions.get(b.id).pty);h.client.request=request;
  const restored=await registry(t,f);await restored.terminals.adopt(await h.client.existing(),record=>h.client.proxy(record));assert.deepEqual(restored.terminals.openIds(),[b.id]);
  failed=false;await restored.terminals.stopForUpdate([b.id],{timeoutMs:2000});assert.equal(h.host.sessions.get(b.id).pty,null);assert.equal(restored.terminals.busy,false);
});

test('transport loss after a host spawn retains exact ownership through authenticated reattachment',async t=>{
  const f=await fixture(t),h=await hosted(t,f),request=h.client.request.bind(h.client),b=binding(f);
  h.client.request=async(method,...args)=>{const value=await request(method,...args);if(method==='spawn'){h.client.close();throw Error('Injected transport loss after spawn');}return value;};
  await assert.rejects(h.client.native.spawn(null,null,{exomina:b}),error=>/not confirmed/.test(error.message)&&error.message.includes(b.id));assert.ok(h.host.sessions.get(b.id).pty);
  const next=new ExecutionClient({root:path.join(f.root,'host')});f.cleanup.push(()=>next.close());await next.connect(h.descriptor);
  const restored=await registry(t,f);await restored.terminals.adopt(await next.existing(),record=>next.proxy(record));assert.deepEqual(restored.terminals.openIds(),[b.id]);
  await restored.terminals.stopForUpdate([b.id],{timeoutMs:2000});assert.equal(h.host.sessions.get(b.id).pty,null);
});

test('stable registry-client-host startup binds the original aliases and keeps receipts out of persistence',async t=>{
  const f=await fixture(t),h=await hosted(t,f),alias=path.join(f.root,'alias');await symlink(f.workspace,alias,process.platform==='win32'?'junction':'dir');
  const r=await registry(t,f,{getContext:async()=>({workspace:alias}),load:async()=>h.client.native});const session=await opened(r);assert.equal(session.status,'running');assert.equal(h.backend.spawns.length,1);assert.equal(h.backend.spawns[0].options.cwd,await realpath(f.workspace));
  await r.terminals.input({conversationId:'synthetic',id:session.id,text:'ordered'});assert.deepEqual(h.backend.writes,['ordered']);await session.pty.kill();
  await h.host.close();assert.doesNotMatch(await readFile(path.join(f.root,'host','session-index.json'),'utf8'),/birthtimeNs|\"ino\"|exominaStartup/);
});

test('runtime copy includes the shared startup module needed by its imported host and registry',()=>{assert.ok(EXECUTION_RUNTIME_MODULES.includes('terminal-startup.mjs'));});
