import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,mkdir,rm,readFile} from 'node:fs/promises';
import {randomUUID,randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {TerminalPtySessions,stopPtyTree} from '../desktop/terminal-pty.mjs';
import {ptyResourceStatus} from '../desktop/terminal-resources.mjs';
import {startExecutionHost} from '../desktop/execution-host.mjs';
import {ExecutionClient} from '../desktop/execution-client.mjs';
import {executionEndpoint} from '../desktop/execution-protocol.mjs';

// Observe only resources belonging to this smoke's own PTYs. There are no
// process scans, real profiles, provider requests or package changes.
assert.equal(process.platform,'win32');
const nativeVersion=createRequire(import.meta.url)('@lydell/node-pty/package.json').version;
assert.equal(nativeVersion,'1.1.0');
const module=await import('@lydell/node-pty'),native=module.default||module;
const root=await mkdtemp(path.join(tmpdir(),'exomina-terminal-exit-'));
const workspace=path.join(root,'project'),home=path.join(root,'home'),hostRoot=path.join(root,'host');
const resources=[],observations=[],hostRecords=[],stops=new WeakMap();
let terminals,host,client,fixtureRemoved=false,containmentReleases=0;
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(predicate,label,ms=12000){const end=Date.now()+ms;while(!predicate()){if(Date.now()>=end)throw Error('Terminal exit check timed out: '+label);await delay(20);}}
function stopOwned(pty){if(pty.remote)return stopPtyTree(pty);if(!stops.has(pty))stops.set(pty,Promise.resolve().then(()=>stopPtyTree(pty)));return stops.get(pty);}
function released(record){return record.workerExitObserved&&record.sockets.every(socket=>socket.closed);}
const backend={spawn(shell,args,options){
 const child=native.spawn(shell,args,{...options,env:{...options.env,HOME:home,USERPROFILE:home,APPDATA:path.join(home,'roaming'),LOCALAPPDATA:path.join(home,'local'),TEMP:root,TMP:root,TMPDIR:root}});
 const record={child,exit:null,workerExitObserved:false};resources.push(record);
 child.onExit(event=>{record.exit=event;});
 const connection=child._agent?._conoutSocketWorker,worker=connection?._worker,sockets=[child._agent?._inSocket,child._agent?._outSocket];
 assert.equal(typeof connection?.dispose,'function');assert.equal(typeof worker?.once,'function');
 for(const socket of sockets)assert.equal(typeof socket?.destroy,'function');
 Object.assign(record,{connection,worker,sockets});
 worker.once('exit',code=>{record.workerExitObserved=true;record.workerExitCode=code;});
 return child;
}};
let failure;
try{
 await mkdir(workspace);await mkdir(home);
 for(const route of ['direct','host']){
  if(route==='host'){
   const token=randomBytes(32).toString('hex'),nonce=randomUUID(),endpoint=executionEndpoint(hostRoot);
   host=await startExecutionHost({root:hostRoot,endpoint,token,nonce,load:async()=>backend,killTree:stopOwned,idleMs:100000});
   client=new ExecutionClient({root:hostRoot});await client.connect({version:1,token,nonce,endpoint,pid:process.pid});
  }
  terminals=new TerminalPtySessions({getContext:async()=>({workspace,permissionMode:'ask'}),getHomeDirectory:async()=>home,approve:async()=>true,load:async()=>route==='host'?client.native:backend,killTree:stopOwned});
  for(const mode of ['natural','stop']){
  const opened=await terminals.open({conversationId:'synthetic-exit',cols:300,rows:30,startIn:'workspace'},{owner:'agent'});
  const session=terminals.sessions.get(opened.id);await session.ready;assert.equal(session.status,'running',session.error);
  const record=resources.at(-1),prefix='FINAL_'+randomBytes(8).toString('hex')+'_';
  // Expected full marker is absent from the echoed command.
  const tailPrefix='TAIL_'+randomBytes(8).toString('hex')+'_';
  const tailLines=Array.from({length:128},(_,index)=>tailPrefix+String(index).padStart(3,'0')+'_'+('Ω中🙂'.repeat(24)));
  const tail='for($i=0;$i -lt 128;$i++){ [Console]::WriteLine(("'+tailPrefix+'"+$i.ToString("D3")+"_"+(([string][char]937+[char]20013+[char]::ConvertFromUtf32(128578))*24))) }; ';
  const command=tail+'[Console]::WriteLine(("'+prefix+'" + (21*2))); '+(mode==='natural'?'exit 0':'')+'\r';
  await terminals.input({conversationId:session.conversationId,id:session.id,text:command});
  if(mode==='stop'){await until(()=>session.buffer.includes(prefix+'42'),'output before Stop');await terminals.stop({conversationId:session.conversationId,id:session.id});}
  await until(()=>!session.pty,'public exit');
  const read=await terminals.read({conversationId:session.conversationId,id:session.id});
  const end=Date.now()+3000;while(!released(record)&&Date.now()<end)await delay(20);
  observations.push({route,mode,status:read.status,exitCode:read.exitCode,finalOutput:read.text.includes(prefix+'42'),unicodeTailLinesMatched:tailLines.filter(line=>read.text.includes(line)).length,workerExited:record.workerExitObserved,socketsClosed:record.sockets.map(socket=>socket.closed),releasedByProduction:released(record),lifecycle:ptyResourceStatus(record.child)});
  if(route==='host')hostRecords.push({id:session.id,marker:prefix+'42',tailLines,observation:observations.at(-1)});
  }
  terminals.close();terminals=null;
 }
 client?.close();await host?.close();
 const savedIndex=JSON.parse(await readFile(path.join(hostRoot,'session-index.json'),'utf8'));
 for(const item of hostRecords){const saved=JSON.parse(await readFile(path.join(hostRoot,'transcripts',item.id.slice(4)+'.json'),'utf8'));const metadata=savedIndex.find(record=>record.id===item.id);item.observation.savedTranscriptPreserved=saved.text.includes(item.marker)&&item.tailLines.every(line=>saved.text.includes(line))&&metadata.status===item.observation.status&&metadata.exitCode===item.observation.exitCode;}
}catch(error){failure=error;}
finally{
 terminals?.close();client?.close();await host?.close();
 for(const record of resources)if(!record.exit)await stopOwned(record.child);
 await until(()=>resources.every(record=>record.exit),'failure containment shell exit',5000);
 for(const record of resources)if(!released(record)){
  containmentReleases++;
  // Failure containment only. It cannot make a successful qualification.
  record.connection.dispose();for(const socket of record.sockets)socket.destroy();
  await until(()=>released(record),'failure containment adapter release',5000);
 }
 await rm(root,{recursive:true,force:true});fixtureRemoved=true;
}
const report={scope:'Production direct registry and authenticated host; synthetic Windows ConPTY. Owned JS workers/sockets only; independent native-helper/HPCON state unverified.',nativeVersion,observations,containmentReleases,fixtureRemoved,forcedExit:false,unrefUsed:false};
console.log('TERMINAL_EXIT_REPORT '+JSON.stringify(report));
if(failure)throw failure;
assert.equal(observations.length,4);
for(const item of observations){assert.equal(item.status,item.mode==='natural'?'exited':'stopped');if(item.mode==='natural')assert.equal(item.exitCode,0);assert.equal(item.finalOutput,true);assert.equal(item.unicodeTailLinesMatched,128);if(item.route==='host')assert.equal(item.savedTranscriptPreserved,true);assert.equal(item.releasedByProduction,true,`${item.route} retained its worker or sockets after public exit`);}
assert.equal(containmentReleases,0,'Failure containment never counts as production release.');
