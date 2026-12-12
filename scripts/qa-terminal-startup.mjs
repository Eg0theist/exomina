import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,mkdir,writeFile,realpath,rm,symlink} from 'node:fs/promises';
import {randomUUID,randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {TerminalPtySessions,stopPtyTree} from '../desktop/terminal-pty.mjs';
import {startExecutionHost} from '../desktop/execution-host.mjs';
import {ExecutionClient} from '../desktop/execution-client.mjs';
import {executionEndpoint} from '../desktop/execution-protocol.mjs';

// This is a startup smoke, with explicit disposal of its own native fixture
// adapter. It does not qualify the production adapter's natural-exit lifecycle.
if(process.platform!=='win32')throw Error('The native startup smoke requires Windows ConPTY.');
const nativeVersion=createRequire(import.meta.url)('@lydell/node-pty/package.json').version;
assert.equal(nativeVersion,'1.1.0','Review native fixture cleanup before changing the pinned adapter.');
const nativeModule=await import('@lydell/node-pty'),native=nativeModule.default||nativeModule;
const root=await mkdtemp(path.join(tmpdir(),'exomina-startup-native-'));
const workspace=path.join(root,'project'),home=path.join(root,'home'),alias=path.join(root,'alias'),hostRoot=path.join(root,'host');
const resources=[],observations=[],adapterCleanup=[],nativeStops=new WeakMap();
function stopOwned(pty){
 if(pty.remote)return stopPtyTree(pty);
 if(!nativeStops.has(pty))nativeStops.set(pty,Promise.resolve().then(()=>stopPtyTree(pty)));
 return nativeStops.get(pty);
}
let terminals,host,client,deadlineHit=false,fixtureRemoved=false;
async function until(predicate,label,ms=15000){
 const end=Date.now()+ms;
 while(!await predicate()){
  if(Date.now()>=end)throw Error('Native startup smoke timed out: '+label);
  await new Promise(resolve=>setTimeout(resolve,25));
 }
}
function ownedResources(child){
 // Keep the exact child even if a pinned adapter shape check rejects it.
 const record={child,exit:null};resources.push(record);
 child.onExit(event=>{record.exit=event;});
 const agent=child._agent,connection=agent?._conoutSocketWorker,worker=connection?._worker;
 assert.equal(typeof connection?.dispose,'function','Pinned output connection adapter is required.');
 assert.equal(typeof worker?.once,'function','Pinned output worker adapter is required.');
 const sockets=[agent._inSocket,agent._outSocket];
 for(const socket of sockets)assert.equal(typeof socket?.destroy,'function','Pinned owned socket adapter is required.');
 Object.assign(record,{connection,worker,sockets});
 record.workerExit=new Promise((resolve,reject)=>{worker.once('exit',resolve);worker.once('error',reject);});
 record.workerExit.catch(()=>{});
 record.socketCloses=sockets.map(socket=>socket.closed?Promise.resolve():new Promise(resolve=>socket.once('close',resolve)));
 return record;
}
const backend={spawn(shell,args,options){
 const child=native.spawn(shell,args,{...options,env:{...options.env,HOME:home,USERPROFILE:home,APPDATA:path.join(home,'roaming'),LOCALAPPDATA:path.join(home,'local'),TEMP:root,TMP:root,TMPDIR:root}});
 ownedResources(child);
 return child;
}};
async function releaseExitedAdapter(record,index){
 assert.ok(record.exit,'Only an observed exited native shell may use fixture disposal.');
 const before={workerRunning:record.worker.threadId!==-1,socketOpen:record.sockets.map(socket=>!socket.closed)};
 // Do not call public/native kill on an already-exited shell or address its
 // recycled PID. Dispose only the exact worker and sockets retained at spawn.
 record.connection.dispose();
 for(const socket of record.sockets)socket.destroy();
 const [workerExitCode]=await Promise.all([record.workerExit,...record.socketCloses]);
 assert.equal(record.worker.threadId,-1);
 assert.ok(record.sockets.every(socket=>socket.closed));
 adapterCleanup.push({index,shellExitCode:record.exit.exitCode,before,workerExitObserved:true,workerExitCode,socketsClosed:true});
}
const deadline=setTimeout(()=>{
 deadlineHit=true;terminals?.close();
 for(const record of resources)if(!record.exit)stopOwned(record.child).catch(()=>{});
},45000);
try{
 for(const dir of [workspace,home]){await mkdir(dir);await writeFile(path.join(dir,'marker.txt'),'reviewed');}
 await symlink(workspace,alias,'junction');
 for(const route of ['direct','host']){
  if(route==='host'){
   const token=randomBytes(32).toString('hex'),nonce=randomUUID(),endpoint=executionEndpoint(hostRoot);
   host=await startExecutionHost({root:hostRoot,endpoint,token,nonce,load:async()=>backend,killTree:stopOwned,idleMs:100000});
   client=new ExecutionClient({root:hostRoot});
   await client.connect({version:1,token,nonce,endpoint,pid:process.pid});
  }
  let approvals=0;
  terminals=new TerminalPtySessions({
   getContext:async()=>({workspace:alias,permissionMode:'ask'}),getHomeDirectory:async()=>home,
   approve:async()=>{approvals++;return true;},
   load:async()=>route==='host'?client.native:backend,killTree:stopOwned
  });
  for(const start of ['workspace','home']){
   const expectedCwd=await realpath(start==='workspace'?workspace:home);
   const opened=await terminals.open({conversationId:'synthetic-native-startup',cols:300,rows:30,startIn:start},{owner:start==='workspace'?'agent':'user'});
   const session=terminals.sessions.get(opened.id);
   await session.ready;
   assert.equal(session.status,'running',session.error);
   assert.equal(session.pty.remote===true,route==='host');
   assert.equal(session.startDirectory,expectedCwd);
   const nonce=randomBytes(8).toString('hex');
   const markerPrefix='MARKER_'+nonce+'_',cwdPrefix='CWD_'+nonce+'_';
   // The expected marker/cwd are not present in echoed input: the shell must
   // read the file and encode its actual Get-Location to produce them.
   // Wait for each real prompt. Keep input below one console row, even with
   // the prompt and working directory, and distinguish command and exit failures.
   const target={conversationId:session.conversationId,id:session.id};
   const stage=route+' '+start+' ';
   const promptCount=()=>session.buffer.split(']9;9;').length-1;
   await until(()=>promptCount()>0 && session.buffer.includes('PS '),stage+'prompt');
   async function submit(command,expected,label){
    const count=promptCount();
    await terminals.input({...target,text:command+'\r'});
    await until(()=>session.buffer.includes(expected),stage+label);
    await until(()=>promptCount()>count,stage+label+' prompt');
   }
   await submit("'"+markerPrefix+"' + (Get-Content -LiteralPath marker.txt -Raw)",markerPrefix+'reviewed','marker');
   await submit("'"+cwdPrefix+"' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($PWD.ProviderPath))",cwdPrefix+Buffer.from(expectedCwd,'utf8').toString('base64'),'cwd');
   await terminals.input({...target,text:'exit 0\r'});
   await until(()=>!session.pty,stage+'shell exit');
   const read=await terminals.read({conversationId:session.conversationId,id:session.id});
   assert.ok(read.text.includes(markerPrefix+'reviewed'),'The shell must read the reviewed marker.');
   assert.ok(read.text.includes(cwdPrefix+Buffer.from(expectedCwd,'utf8').toString('base64')),'The shell must report the canonical actual cwd.');
   assert.equal(read.exitCode,0);
   assert.equal(read.status,'exited');
   observations.push({route,start,status:read.status,exitCode:read.exitCode,reviewedMarkerObserved:true,canonicalMetadataCorrect:true,actualShellCwdCorrect:true});
  }
  assert.equal(approvals,2);
  terminals.close();terminals=null;
 }
}finally{
 clearTimeout(deadline);
 terminals?.close();
 client?.close();
 await host?.close();
 for(const record of resources)if(!record.exit)await stopOwned(record.child);
 await until(()=>resources.every(record=>record.exit),'owned native exit callbacks',5000);
 for(let index=0;index<resources.length;index++)await releaseExitedAdapter(resources[index],index);
 await rm(root,{recursive:true,force:true});fixtureRemoved=true;
}
assert.equal(deadlineHit,false,'Deadline cleanup must never count as a successful smoke.');
assert.equal(resources.length,4);
assert.equal(observations.length,4);
assert.equal(adapterCleanup.length,4);
const report={
 scope:'Windows PowerShell/ConPTY startup through production registry, direct backend and authenticated client/host; synthetic folders/environment. Explicit QA-owned worker/socket disposal follows shell exit. Production natural-exit resource cleanup, independent native-helper process state and installed/native UI acceptance are unverified.',
 nativeVersion,nativeSpawnCount:resources.length,observations,adapterCleanup,fixtureRemoved,
 forcedExit:false,unrefUsed:false,deadlineHit
};
// The discovered parent test additionally requires a natural exit, code 0,
// no timeout/signal and this single receipt after awaited fixture cleanup.
console.log('NATIVE_STARTUP_SMOKE '+JSON.stringify(report));
