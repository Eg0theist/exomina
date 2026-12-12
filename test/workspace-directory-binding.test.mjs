import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {syncBuiltinESMExports} from 'node:module';
import {AsyncLocalStorage} from 'node:async_hooks';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {TerminalSessions} from '../desktop/terminal-sessions.mjs';

const unpack=result=>JSON.parse(result.content[0].text);
const linkType=process.platform==='win32'?'junction':'dir';
const changed=/changed|review.*folder|verify.*folder/i;

async function fixture(t,{realShell=false}={}){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-directory-binding-'));
 const workspace=path.join(root,'workspace'),dataDir=path.join(root,'data'),other=path.join(root,'other');
 for(const dir of [workspace,dataDir,other])await fs.mkdir(dir);
 const target=path.join(workspace,'chosen');await fs.mkdir(target);
 await fs.writeFile(path.join(workspace,'reviewed.txt'),'REVIEWED_ROOT');
 await fs.writeFile(path.join(target,'reviewed.txt'),'REVIEWED_TARGET');
 const settings={workspace},requests=[],spawns=[];let approve=async()=>true;
 const spawnImpl=(executable,args,options)=>{
  spawns.push({executable,args,cwd:options.cwd});
  const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.pid=0;child.exitCode=null;child.signalCode=null;child.kill=()=>true;
  setImmediate(()=>{child.stdout.end('SYNTHETIC_OUTPUT');child.stderr.end();child.exitCode=0;child.emit('close',0,null);});return child;
 };
 const tools=new WorkspaceTools({dataDir,getSettings:()=>settings,approve:async request=>{requests.push(request);return approve(request);},...(!realShell?{spawnImpl}:{})});
 t.after(async()=>{tools.close();await fs.rm(root,{recursive:true,force:true});});
 const replace=async directory=>{const retained=directory+'-retained';await fs.rename(directory,retained);await fs.mkdir(directory);await fs.writeFile(path.join(directory,'substitute.txt'),'SUBSTITUTED_DIRECTORY');return retained;};
 const relink=async(alias,destination)=>{await fs.rm(alias);await fs.symlink(destination,alias,linkType);};
 return {root,workspace,dataDir,other,target,settings,tools,requests,spawns,replace,relink,approve(fn){approve=fn;}};
}
const command=f=>f.tools.shell({command:'SYNTHETIC_SUBMITTED',timeoutSeconds:5},'synthetic');
const list=(f,value='chosen')=>f.tools.call('workspace_list',{path:value},'synthetic');

async function patchFs(t,method,replace,work){
 const original=fs[method];t.mock.method(fs,method,replace(original));syncBuiltinESMExports();
 try{return await work();}finally{t.mock.restoreAll();syncBuiltinESMExports();}
}

for(const kind of ['shell-root','list-root','list-target']){
 test(kind+' rejects a same-path directory replacement during approval',async t=>{
  const f=await fixture(t),directory=kind==='list-target'?f.target:f.workspace;let retained;
  f.approve(async()=>{retained=await f.replace(directory);return true;});
  await assert.rejects(kind==='shell-root'?command(f):list(f,kind==='list-root'?'.':'chosen'),changed);
  assert.equal(f.requests.length,1);assert.equal(f.spawns.length,0);
  assert.match(await fs.readFile(path.join(retained,'reviewed.txt'),'utf8'),/^REVIEWED_/);
  assert.equal(await fs.readFile(path.join(directory,'substitute.txt'),'utf8'),'SUBSTITUTED_DIRECTORY');
 });
}

test('listing also binds the root when the original target is moved back into a replacement root',async t=>{
 const f=await fixture(t);
 f.approve(async()=>{const retained=await f.replace(f.workspace);await fs.rename(path.join(retained,'chosen'),f.target);return true;});
 await assert.rejects(list(f),changed);
});

test('listing cannot publish entries if its target is replaced while readdir is pending',async t=>{
 const f=await fixture(t);let replaced=false;
 await patchFs(t,'readdir',native=>async function(directory,...rest){
  if(String(directory)===f.target&&!replaced){replaced=true;await f.replace(f.target);}
  return native(directory,...rest);
 },()=>assert.rejects(list(f),changed));
 assert.equal(replaced,true);
});

test('listing cannot publish an old result after its directory was replaced during readdir completion',async t=>{
 const f=await fixture(t);let replaced=false;
 await patchFs(t,'readdir',native=>async function(directory,...rest){
  const result=await native(directory,...rest);
  if(String(directory)===f.target&&!replaced){replaced=true;await f.replace(f.target);}
  return result;
 },()=>assert.rejects(list(f),changed));
 assert.equal(replaced,true);
});

test('listing cannot publish after the root was replaced and the original target moved back during IO',async t=>{
 const f=await fixture(t);let replaced=false;
 await patchFs(t,'readdir',native=>async function(directory,...rest){
  const result=await native(directory,...rest);
  if(String(directory)===f.target&&!replaced){replaced=true;const retained=await f.replace(f.workspace);await fs.rename(path.join(retained,'chosen'),f.target);}
  return result;
 },()=>assert.rejects(list(f),changed));
 assert.equal(replaced,true);
});

for(const kind of ['shell','list']){
 test(kind+' rejects a canonical directory replaced by a link before approval settles',async t=>{
  const f=await fixture(t);
  f.approve(async()=>{await fs.rename(f.workspace,f.workspace+'-retained');await fs.symlink(f.other,f.workspace,linkType);return true;});
  await assert.rejects(kind==='shell'?command(f):list(f,'.'),changed);
  assert.equal(f.spawns.length,0);
 });

 test(kind+' rejects a configured workspace selection changed to a different alias of the same folder',async t=>{
  const f=await fixture(t),alias=path.join(f.root,'selected');await fs.symlink(f.workspace,alias,linkType);
  f.approve(async()=>{f.settings.workspace=alias;return true;});
  await assert.rejects(kind==='shell'?command(f):list(f,'.'),changed);
  assert.equal(f.spawns.length,0);
 });

 test(kind+' accepts a stable configured workspace alias',async t=>{
  const f=await fixture(t),alias=path.join(f.root,'selected');await fs.symlink(f.workspace,alias,linkType);f.settings.workspace=alias;
  const result=unpack(await(kind==='shell'?command(f):list(f)));
  assert.equal(f.requests.length,1);
  if(kind==='shell'){assert.equal(result.exitCode,0);assert.equal(f.spawns[0].cwd,f.workspace);}
  else assert.deepEqual(result,[{name:'reviewed.txt',kind:'file'}]);
 });

 test(kind+' rejects a configured workspace alias redirected during approval',async t=>{
  const f=await fixture(t),alias=path.join(f.root,'selected');await fs.symlink(f.workspace,alias,linkType);f.settings.workspace=alias;
  f.approve(async()=>{await f.relink(alias,f.other);return true;});
  await assert.rejects(kind==='shell'?command(f):list(f,'.'),changed);assert.equal(f.spawns.length,0);
 });

 test(kind+' preserves a declined decision without IO after it',async t=>{
  const f=await fixture(t);f.approve(async()=>false);let reads=0;
  await patchFs(t,'readdir',native=>async(...args)=>{reads++;return native(...args);},()=>assert.rejects(kind==='shell'?command(f):list(f),/declined/));
  assert.equal(reads,0);assert.equal(f.spawns.length,0);assert.equal(f.requests.length,1);
 });

 test(kind+' accepts ordinary child create, remove and content edits during approval',async t=>{
  const f=await fixture(t);
  f.approve(async()=>{await fs.writeFile(path.join(f.target,'new.txt'),'CHILD');await fs.unlink(path.join(f.workspace,'reviewed.txt'));await fs.writeFile(path.join(f.target,'reviewed.txt'),'EDITED');return true;});
  const result=unpack(await(kind==='shell'?command(f):list(f)));
  if(kind==='shell')assert.equal(result.exitCode,0);
  else assert.deepEqual(result.map(entry=>entry.name).sort(),['new.txt','reviewed.txt']);
 });

 test(kind+' rejects directory identity changes made during post-approval private validation',async t=>{
  const f=await fixture(t);let granted=false,replaced=false;
  f.approve(async()=>{granted=true;return true;});
  const exclude=f.tools.excludePrivate.bind(f.tools);
  f.tools.excludePrivate=async directory=>{await exclude(directory);if(granted&&!replaced){replaced=true;await f.replace(f.workspace);}};
  await assert.rejects(kind==='shell'?command(f):list(f,'.'),changed);
  assert.equal(replaced,true);assert.equal(f.spawns.length,0);
 });

 test(kind+' still rejects private roots added during approval',async t=>{
  const f=await fixture(t);f.approve(async()=>{f.tools.privateDirs.push(f.workspace);return true;});
  await assert.rejects(kind==='shell'?command(f):list(f),/account stores|outside/i);assert.equal(f.spawns.length,0);
 });
}

test('stable linked listing keeps its lexical approval path and canonical entries',async t=>{
 const f=await fixture(t),alias=path.join(f.workspace,'choice');await fs.symlink(f.target,alias,linkType);
 assert.deepEqual(unpack(await list(f,'choice')),[{name:'reviewed.txt',kind:'file'}]);
 assert.equal(f.requests[0].detail,alias);
});

test('a lexical target alias redirected at IO still reads only the captured canonical directory',async t=>{
 const f=await fixture(t),alias=path.join(f.workspace,'choice');await fs.symlink(f.target,alias,linkType);let redirected=false;
 const result=await patchFs(t,'readdir',native=>async function(directory,...rest){
  if(String(directory)===f.target&&!redirected){redirected=true;await f.relink(alias,f.other);}
  return native(directory,...rest);
 },()=>list(f,'choice'));
 assert.equal(redirected,true);assert.deepEqual(unpack(result),[{name:'reviewed.txt',kind:'file'}]);
});

for(const identity of ['ino','dev','birthtimeNs']){
 test('unavailable '+identity+' identity prevents shell approval and spawn',async t=>{
  const f=await fixture(t);
  await patchFs(t,'lstat',native=>async function(directory,options){
   const info=await native(directory,options);
   if(String(directory)===f.workspace&&options?.bigint)Object.assign(info,{[identity]:identity==='dev'?-1n:0n});
   return info;
  },()=>assert.rejects(command(f),changed));
  assert.equal(f.requests.length,0);assert.equal(f.spawns.length,0);
 });
}

test('root replacement during initial identity capture fails before approval',async t=>{
 const f=await fixture(t);let replaced=false;
 await patchFs(t,'lstat',native=>async function(directory,options){
  const info=await native(directory,options);
  if(String(directory)===f.workspace&&options?.bigint&&!replaced){replaced=true;await f.replace(f.workspace);}
  return info;
 },()=>assert.rejects(command(f),changed));
 assert.equal(replaced,true);assert.equal(f.requests.length,0);assert.equal(f.spawns.length,0);
});

test('cancelled shell approval remains cancelled even after folder replacement and late grant',async t=>{
 const f=await fixture(t),controller=new AbortController();let release,entered;
 const waiting=new Promise(resolve=>entered=resolve);
 f.approve(()=>{entered();return new Promise(resolve=>release=resolve);});
 const pending=f.tools.shell({command:'SYNTHETIC_SUBMITTED'},'synthetic',{signal:controller.signal});pending.catch(()=>{});
 await waiting;controller.abort();await assert.rejects(pending,error=>error.code==='TERMINAL_CANCELLED');
 await f.replace(f.workspace);release(true);await new Promise(resolve=>setImmediate(resolve));assert.equal(f.spawns.length,0);
});

test('same-root concurrent chat scopes remain independent of UI settings',async t=>{
 const f=await fixture(t),scope=new AsyncLocalStorage(),pending=new Map();
 await fs.mkdir(path.join(f.other,'chosen'));await fs.writeFile(path.join(f.other,'chosen','other.txt'),'OTHER');
 f.tools.getSettings=()=>({workspace:scope.getStore()?.workspace||f.settings.workspace});
 f.approve(request=>new Promise(resolve=>pending.set(request.conversationId,resolve)));
 const first=scope.run({workspace:f.workspace},()=>f.tools.call('workspace_list',{path:'chosen'},'first'));
 const second=scope.run({workspace:f.other},()=>f.tools.call('workspace_list',{path:'chosen'},'second'));
 first.catch(()=>{});second.catch(()=>{});
 try{
  const deadline=Date.now()+5000;while(pending.size<2){assert.ok(Date.now()<deadline);await new Promise(resolve=>setImmediate(resolve));}
  f.settings.workspace=f.dataDir;pending.get('second')(true);pending.get('first')(true);
  assert.deepEqual(unpack(await first),[{name:'reviewed.txt',kind:'file'}]);assert.deepEqual(unpack(await second),[{name:'other.txt',kind:'file'}]);
 }finally{for(const grant of pending.values())grant(false);await Promise.allSettled([first,second]);}
});

test('a fresh explicit request can use a newly reviewed replacement directory',async t=>{
 const f=await fixture(t);let replaced=false;
 f.approve(async()=>{if(!replaced){replaced=true;await f.replace(f.workspace);}return true;});
 await assert.rejects(command(f),changed);assert.equal(f.spawns.length,0);
 assert.equal(unpack(await command(f)).exitCode,0);assert.equal(f.spawns.length,1);assert.equal(f.requests.length,2);
});

test('a real foreground command still reads the expected marker in a stable aliased workspace',async t=>{
 const f=await fixture(t,{realShell:true}),alias=path.join(f.root,'selected');await fs.symlink(f.workspace,alias,linkType);f.settings.workspace=alias;
 const submitted=process.platform==='win32'?"Get-Content reviewed.txt; (Get-Location).Path":"cat reviewed.txt; pwd";
 const value=unpack(await f.tools.shell({command:submitted,timeoutSeconds:10},'synthetic'));
 assert.equal(value.exitCode,0);assert.equal(value.timedOut,false);assert.equal(value.cancelled,false);
 assert.match(value.output,/REVIEWED_ROOT/);assert.ok(value.output.includes(f.workspace));
 assert.equal(f.requests.length,1);assert.equal(f.requests[0].input.command,submitted);assert.equal(f.requests[0].input.cwd,f.workspace);
 t.diagnostic('Actual foreground shell observed REVIEWED_ROOT and expected canonical cwd, one approval, exit 0.');
});

test('direct-terminal composition records an error for the replaced root and permits a fresh command',async t=>{
 const f=await fixture(t);let replaced=false;
 const terminal=new TerminalSessions({getContext:async()=>({workspace:f.settings.workspace}),execute:(args,context)=>f.tools.shell(args,context.conversationId,{...context,expectedWorkspace:context.workspace}),cancel:key=>f.tools.cancel(key)});
 t.after(()=>terminal.close());
 f.approve(async()=>{if(!replaced){replaced=true;await f.replace(f.workspace);}return true;});
 const settle=async()=>{const deadline=Date.now()+5000;while(terminal.busy){assert.ok(Date.now()<deadline,'direct command must settle');await new Promise(resolve=>setImmediate(resolve));}};
 await terminal.start({conversationId:'synthetic',command:'FIRST_SUBMITTED'});await settle();
 const failed=(await terminal.list('synthetic')).entries[0];
 assert.equal(failed.status,'error');assert.match(failed.error,changed);assert.equal(failed.command,'FIRST_SUBMITTED');assert.equal(failed.output,'');assert.equal(f.spawns.length,0);
 await terminal.start({conversationId:'synthetic',command:'FRESH_SUBMITTED'});await settle();
 const complete=(await terminal.list('synthetic')).entries[1];
 assert.equal(complete.status,'complete');assert.equal(complete.command,'FRESH_SUBMITTED');assert.equal(complete.output,'SYNTHETIC_OUTPUT');assert.equal(f.spawns.length,1);
});

test('listing target replacement during initial identity capture fails before approval',async t=>{
 const f=await fixture(t);let replaced=false;
 await patchFs(t,'lstat',native=>async function(directory,options){
  const info=await native(directory,options);
  if(String(directory)===f.target&&options?.bigint&&!replaced){replaced=true;await f.replace(f.target);}
  return info;
 },()=>assert.rejects(list(f),changed));
 assert.equal(replaced,true);assert.equal(f.requests.length,0);
});

for(const identity of ['ino','dev','birthtimeNs']){
 test('unavailable listing target '+identity+' identity prevents approval',async t=>{
  const f=await fixture(t);
  await patchFs(t,'lstat',native=>async function(directory,options){
   const info=await native(directory,options);
   if(String(directory)===f.target&&options?.bigint)Object.assign(info,{[identity]:identity==='dev'?-1n:0n});
   return info;
  },()=>assert.rejects(list(f),changed));
  assert.equal(f.requests.length,0);
 });
}
