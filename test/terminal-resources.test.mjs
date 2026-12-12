import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp,rm,readFile,copyFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID,randomBytes} from 'node:crypto';
import {capturePtyLifecycle,ptyDidExit,ptyResourceStatus,stopOwnedPty,terminatePtyTree} from '../desktop/terminal-resources.mjs';
import {TerminalPtySessions} from '../desktop/terminal-pty.mjs';
import {startExecutionHost} from '../desktop/execution-host.mjs';
import {ExecutionClient} from '../desktop/execution-client.mjs';
import {executionEndpoint} from '../desktop/execution-protocol.mjs';
import {EXECUTION_RUNTIME_MODULES} from '../desktop/execution-runtime.mjs';
import {spawnLogin} from '../desktop/provider-login.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function until(predicate){const end=Date.now()+5000;while(!await predicate()){if(Date.now()>=end)throw Error('Lifecycle fixture timed out');await new Promise(resolve=>setTimeout(resolve,10));}}
function fake(){
 const events=new EventEmitter(),calls={dispose:0,input:0,output:0,nativeKill:0,kill:0,close:0,tree:0};
 const connection={_worker:{terminate(){}},dispose(){calls.dispose++;}};
 const input={destroy(){calls.input++;}},output={destroy(){calls.output++;}};
 const pty={pid:12345,_agent:{_useConpty:true,_useConptyDll:false,_conoutSocketWorker:connection,_inSocket:input,_outSocket:output,_pty:7,_ptyNative:{kill(id){assert.equal(id,7);calls.nativeKill++;}}},
  _close(){calls.close++;},onData(cb){events.on('data',cb);return {dispose:()=>events.off('data',cb)};},onExit(cb){events.on('exit',cb);return {dispose:()=>events.off('exit',cb)};},write(text){events.emit('data',text);},resize(){},kill(){calls.kill++;events.emit('exit',{exitCode:0});}};
 return {pty,calls,connection,input,output,data:text=>events.emit('data',text),exit:event=>events.emit('exit',event||{exitCode:0})};
}
function capture(f,options={}){capturePtyLifecycle(f.pty,{platform:'win32',version:'1.1.0',backend:'windows-conpty',...options});}

test('only public exit releases exact captured resources, exactly once',async()=>{
 const f=fake();capture(f);assert.deepEqual([f.calls.dispose,f.calls.input,f.calls.output],[0,0,0]);
 f.pty._agent={_conoutSocketWorker:{dispose(){throw Error('substituted');}},_inSocket:{destroy(){throw Error('substituted');}},_outSocket:{destroy(){throw Error('substituted');}}};
 ptyDidExit(f.pty);ptyDidExit(f.pty);capture(f);await stopOwnedPty(f.pty,{killTree:()=>{throw Error('post-exit PID kill');}});
 assert.deepEqual(f.calls,{dispose:1,input:1,output:1,nativeKill:0,kill:0,close:0,tree:0});assert.equal(ptyResourceStatus(f.pty).exited,true);
});

for(const [name,change,options] of [
 ['unknown spawn backend',()=>{},{backend:'unknown'}],['non-Windows',()=>{},{platform:'linux'}],['version mismatch',()=>{},{version:'2.0.0'}],['remote',f=>{f.pty.remote=true;},{}],
 ['no private adapter',f=>{delete f.pty._agent;},{}],['legacy backend',f=>{f.pty._agent._useConpty=false;},{}],['bundled backend',f=>{f.pty._agent._useConptyDll=true;},{}],
 ['missing worker',f=>{f.connection._worker=null;},{}],['missing output disposal',f=>{f.output.destroy=null;},{}]
])test('unsupported '+name+' never partially releases private resources',()=>{
 const f=fake();change(f);capture(f,options);const result=ptyDidExit(f.pty);assert.equal(result.supported,false);assert.equal(result.exited,true);assert.deepEqual([f.calls.dispose,f.calls.input,f.calls.output],[0,0,0]);
});

test('throwing and rejected disposal cannot suppress other resource releases or exit state',async()=>{
 for(const asynchronous of [false,true]){
  const f=fake();f.connection.dispose=()=>{f.calls.dispose++;if(asynchronous)return Promise.reject(Error('private failure'));throw Error('private failure');};
  f.input.destroy=()=>{f.calls.input++;throw Error('input failure');};capture(f);ptyDidExit(f.pty);await tick();
  assert.deepEqual([f.calls.dispose,f.calls.input,f.calls.output],[1,1,1]);assert.equal(ptyResourceStatus(f.pty).warnings.length,2);
  await stopOwnedPty(f.pty,{killTree:()=>{throw Error('post-exit kill');}});assert.equal(f.calls.kill,0);
 }
});

test('exit while asynchronous tree Stop is pending prevents native/fallback killing',async()=>{
 const f=fake();capture(f);let release;
 const stopping=stopOwnedPty(f.pty,{platform:'win32',killTree:()=>{f.calls.tree++;return new Promise(resolve=>release=resolve);}});
 assert.equal(stopOwnedPty(f.pty),stopping);await tick();ptyDidExit(f.pty);release();await stopping;
 assert.deepEqual(f.calls,{dispose:1,input:1,output:1,nativeKill:0,kill:0,close:0,tree:1});
});

test('exit before scheduled Stop work prevents even the tree request',async()=>{
 const f=fake();capture(f);const stopping=stopOwnedPty(f.pty,{platform:'win32',killTree:()=>{f.calls.tree++;}});ptyDidExit(f.pty);await stopping;assert.equal(f.calls.tree,0);assert.equal(f.calls.kill,0);
});

test('live Stop shares connection disposal with later exit and never repeats native kill',async()=>{
 const f=fake();capture(f);const options={platform:'win32',killTree:()=>{f.calls.tree++;}};
 await Promise.all([stopOwnedPty(f.pty,options),stopOwnedPty(f.pty,options)]);
 assert.deepEqual([f.calls.tree,f.calls.close,f.calls.nativeKill,f.calls.dispose,f.calls.input,f.calls.output],[1,1,1,1,0,0]);
 ptyDidExit(f.pty);await stopOwnedPty(f.pty,options);assert.deepEqual([f.calls.tree,f.calls.nativeKill,f.calls.dispose,f.calls.input,f.calls.output],[1,1,1,1,1]);
});

test('a synchronous exit during native close prevents the subsequent native kill',async()=>{
 const f=fake();f.pty._close=()=>{f.calls.close++;ptyDidExit(f.pty);};capture(f);await stopOwnedPty(f.pty,{platform:'win32',killTree:()=>{}});assert.equal(f.calls.nativeKill,0);assert.equal(f.calls.dispose,1);
});

test('failed tree Stop preserves resources and permits an explicit later request without automatic retry',async()=>{
 const f=fake();capture(f);const stopping=stopOwnedPty(f.pty,{platform:'win32',killTree:()=>{f.calls.tree++;throw Error('tree failure');}});
 await assert.rejects(stopping,/tree failure/);await tick();assert.equal(f.calls.tree,1);assert.equal(f.calls.dispose,0);assert.equal(ptyResourceStatus(f.pty).exited,false);
 await stopOwnedPty(f.pty,{platform:'win32',killTree:()=>{f.calls.tree++;}});assert.equal(f.calls.tree,2);assert.equal(f.calls.nativeKill,1);ptyDidExit(f.pty);assert.equal(f.calls.dispose,1);
});

test('a throwing native close is never repeated by a later Stop',async()=>{
 const f=fake();f.pty._agent._ptyNative.kill=()=>{f.calls.nativeKill++;throw Error('native failure');};capture(f);
 await assert.rejects(stopOwnedPty(f.pty,{platform:'win32',killTree:()=>{f.calls.tree++;}}),/native failure/);
 await assert.rejects(stopOwnedPty(f.pty),/native failure/);assert.equal(f.calls.tree,1);assert.equal(f.calls.nativeKill,1);ptyDidExit(f.pty);assert.equal(f.calls.dispose,1);
});

test('remote Stop uses the remote protocol once, never local resources or PID',async()=>{
 const f=fake();f.pty.remote=true;capture(f);await Promise.all([stopOwnedPty(f.pty,{killTree:()=>{throw Error('local PID');}}),stopOwnedPty(f.pty)]);assert.equal(f.calls.kill,1);assert.equal(f.calls.dispose,0);
});

test('registry exit retains final output/status and leaves another live terminal untouched',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'exomina-resource-registry-'));let terminals;
 try{
  const fakes=[];terminals=new TerminalPtySessions({getContext:async()=>({workspace:root}),approve:async()=>true,load:async()=>({spawn(){const f=fake();capture(f);fakes.push(f);return f.pty;}}),killTree:async pty=>pty.kill()});
  const open=async()=>{const value=await terminals.open({conversationId:'synthetic',startIn:'workspace'});await terminals.sessions.get(value.id).ready;return value.id;};
  const first=await open(),second=await open();fakes[0].data('final-output\u{1f642}');fakes[0].exit({exitCode:23});
  const read=await terminals.read({conversationId:'synthetic',id:first});assert.equal(read.text,'final-output\u{1f642}');assert.equal(read.status,'exited');assert.equal(read.exitCode,23);assert.equal(fakes[0].calls.dispose,1);
  assert.deepEqual(terminals.openIds(),[second]);assert.equal(fakes[1].calls.dispose,0);await terminals.input({conversationId:'synthetic',id:second,text:'still live'});
  const next=await terminals.read({conversationId:'synthetic',id:second});assert.equal(next.text,'still live');fakes[1].exit();assert.equal(fakes[1].calls.dispose,1);
 }finally{terminals?.close();await rm(root,{recursive:true,force:true});}
});

test('authenticated host preserves live detach/reattach, final transcript and ended history while releasing resources',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'exomina-resource-host-')),token=randomBytes(32).toString('hex'),nonce=randomUUID(),endpoint=executionEndpoint(root),fakes=[];
 let host;const first=new ExecutionClient({root}),second=new ExecutionClient({root});
 try{
  host=await startExecutionHost({root,endpoint,token,nonce,load:async()=>({spawn(){const f=fake();capture(f);fakes.push(f);return f.pty;}}),killTree:async pty=>pty.kill(),idleMs:100000});
  const descriptor={version:1,token,nonce,endpoint,pid:process.pid};await first.connect(descriptor);
  const binding={id:'pty:'+randomUUID(),conversationId:'synthetic',owner:'user',workspace:root,startDirectory:root,cols:100,rows:30};
  const pty=await first.native.spawn(null,null,{exomina:binding});await pty.setKeepAlive(true);await pty.write('before ');await first.detach();
  await tick();assert.equal(fakes[0].calls.dispose,0);assert.equal(host.sessions.get(binding.id).status,'running');
  await second.connect(descriptor);await second.request('input',{...binding,text:'after\u{1f642}'});fakes[0].data(' final');fakes[0].exit({exitCode:7});
  const read=await second.request('read',binding);assert.equal(read.text,'before after\u{1f642} final');assert.equal(read.status,'exited');assert.equal(read.exitCode,7);assert.equal(read.live,false);assert.equal(fakes[0].calls.dispose,1);
  second.close();await host.close();
  const saved=JSON.parse(await readFile(path.join(root,'transcripts',binding.id.slice(4)+'.json'),'utf8'));assert.equal(saved.text,read.text);
  const index=JSON.parse(await readFile(path.join(root,'session-index.json'),'utf8'));assert.equal(index[0].status,'exited');assert.equal(index[0].exitCode,7);assert.doesNotMatch(JSON.stringify(index),/conout|worker|resources/);
 }finally{first.close();second.close();await host?.close();await rm(root,{recursive:true,force:true});}
});

test('shared login consumer marks natural exit before cleanup without killing an exited PID',async()=>{
 const f=fake();capture(f);const child=await spawnLogin('synthetic',[],{cwd:'synthetic',env:{}},async()=>({spawn:()=>f.pty}),pty=>stopOwnedPty(pty,{killTree:()=>{throw Error('post-exit PID');}}));
 let output='';child.stdout.on('data',data=>{output+=data;});const closed=new Promise(resolve=>child.once('close',resolve));
 f.data('synthetic final');f.exit({exitCode:0});await closed;assert.equal(output,'synthetic final');assert.equal(child.exitCode,0);assert.equal(f.calls.dispose,1);assert.equal(f.calls.kill,0);assert.equal(f.calls.nativeKill,0);
});

test('the declared private runtime module copy can import the real host with all dependencies',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'exomina-resource-runtime-'));
 try{
  const desktop=path.join(root,'desktop');await mkdir(desktop);
  for(const file of EXECUTION_RUNTIME_MODULES)await copyFile(new URL('../desktop/'+file,import.meta.url),path.join(desktop,file));
  const {pathToFileURL}=await import('node:url');const module=await import(pathToFileURL(path.join(desktop,'execution-host.mjs')).href);assert.equal(typeof module.startExecutionHost,'function');
 }finally{await rm(root,{recursive:true,force:true});}
});


test('a failed pending tree request cannot turn an already observed exit into a Stop failure',async()=>{
 const f=fake();capture(f);let reject;
 const stopping=stopOwnedPty(f.pty,{platform:'win32',killTree:()=>new Promise((_resolve,no)=>reject=no)});await tick();ptyDidExit(f.pty);reject(Error('late tree error'));
 await stopping;assert.equal(f.calls.nativeKill,0);assert.equal(f.calls.dispose,1);
});

test('registry ignores a late stop failure after the exact child has exited',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'exomina-resource-late-stop-'));let terminals,reject;const f=fake();capture(f);
 try{
  terminals=new TerminalPtySessions({getContext:async()=>({workspace:root}),approve:async()=>true,load:async()=>({spawn:()=>f.pty}),killTree:()=>new Promise((_resolve,no)=>reject=no)});
  const opened=await terminals.open({conversationId:'synthetic',startIn:'workspace'}),session=terminals.sessions.get(opened.id);await session.ready;
  await terminals.stop({conversationId:'synthetic',id:opened.id});f.exit({exitCode:12});reject(Error('late stop error'));await session.termination;
  const read=await terminals.read({conversationId:'synthetic',id:opened.id});assert.equal(read.status,'stopped');assert.equal(read.exitCode,12);assert.equal(read.error,null);assert.equal(terminals.busy,false);
 }finally{terminals?.close();await rm(root,{recursive:true,force:true});}
});

test('authenticated host ignores a late stop rejection after recording exact-child exit',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'exomina-resource-host-stop-')),token=randomBytes(32).toString('hex'),nonce=randomUUID(),endpoint=executionEndpoint(root),f=fake();capture(f);
 let host,reject;const client=new ExecutionClient({root});
 try{
  host=await startExecutionHost({root,endpoint,token,nonce,load:async()=>({spawn:()=>f.pty}),killTree:()=>new Promise((_resolve,no)=>reject=no),idleMs:100000});
  await client.connect({version:1,token,nonce,endpoint,pid:process.pid});const binding={id:'pty:'+randomUUID(),conversationId:'synthetic',owner:'user',workspace:root,startDirectory:root,cols:100,rows:30};
  await client.native.spawn(null,null,{exomina:binding});const stopping=client.request('close',binding);stopping.catch(()=>{});await until(()=>!!reject);f.exit({exitCode:13});reject(Error('late stop error'));
  await stopping;const value=await client.request('read',binding);assert.equal(value.status,'stopped');assert.equal(value.exitCode,13);assert.equal(value.live,false);
 }finally{client.close();await host?.close();await rm(root,{recursive:true,force:true});}
});


test('a partially throwing _close is never repeated by a later Stop',async()=>{
 const f=fake();f.pty._close=()=>{f.calls.close++;throw Error('partial close');};capture(f);
 const options={platform:'win32',killTree:()=>{f.calls.tree++;}};await assert.rejects(stopOwnedPty(f.pty,options),/partial close/);await assert.rejects(stopOwnedPty(f.pty,options),/partial close/);
 assert.equal(f.calls.tree,1);assert.equal(f.calls.close,1);assert.equal(f.calls.nativeKill,0);ptyDidExit(f.pty);assert.equal(f.calls.dispose,1);
});

for(const missing of ['close','handle','kill'])test('exit release support does not claim native Stop support without '+missing,async()=>{
 const f=fake();if(missing==='close')delete f.pty._close;if(missing==='handle')f.pty._agent._pty=undefined;if(missing==='kill')delete f.pty._agent._ptyNative.kill;capture(f);
 assert.equal(ptyResourceStatus(f.pty).supported,true);assert.equal(ptyResourceStatus(f.pty).nativeStopSupported,false);
 await stopOwnedPty(f.pty,{platform:'win32',killTree:()=>{}});assert.equal(f.calls.kill,1);assert.equal(f.calls.nativeKill,0);ptyDidExit(f.pty);assert.equal(f.calls.dispose,1);
});

for(const [code,signal,succeeds] of [[0,null,true],[1,null,false],[null,'SIGTERM',false]])test('taskkill completion code '+code+' signal '+signal+' is interpreted truthfully',async()=>{
 let request;const stopping=terminatePtyTree(12345,{spawnProcess:(file,args,options)=>{request={file,args,options};const child=new EventEmitter();setImmediate(()=>child.emit('exit',code,signal));return child;}});
 if(succeeds)await stopping;else await assert.rejects(stopping,/process tree did not close/);
 assert.deepEqual(request.args,['/PID','12345','/T','/F']);assert.equal(request.options.shell,false);
});

test('failure to launch taskkill is retained as a Stop failure',async()=>{
 await assert.rejects(terminatePtyTree(12345,{spawnProcess:()=>{const child=new EventEmitter();setImmediate(()=>child.emit('error',Error('spawn denied')));return child;}}),/spawn denied/);
});
