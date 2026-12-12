import test from 'node:test';
import assert from 'node:assert/strict';
import fs, {mkdtemp,mkdir,writeFile,rename,symlink,unlink,rm} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {Workers} from '../desktop/workers.mjs';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';

const image='example.invalid/reviewed@sha256:'+'a'.repeat(64);
const command='printf SYNTHETIC_APPROVED';
const changedCommand='printf SYNTHETIC_CHANGED';
const request=()=>({action:'run',id:'docker',command,timeoutSeconds:45});
async function fixture(t,{folder='alias/mount',writable=false,backend='docker'}={}){
 const base=await mkdtemp(path.join(tmpdir(),'exomina-worker-project-'));
 let workers;
 t.after(async()=>{workers?.close();await rm(base,{recursive:true,force:true});});
 const project=path.join(base,'project'),other=path.join(base,'other'),dataDir=path.join(base,'private'),installed=path.join(base,'installed');
 const first=path.join(project,'first'),second=path.join(project,'second'),alias=path.join(project,'alias');
 for(const directory of [dataDir,installed,other,path.join(first,'mount'),path.join(second,'mount')])await mkdir(directory,{recursive:true});
 await symlink(first,alias,process.platform==='win32'?'junction':'dir');
 const executables={docker:path.join(installed,'docker.exe'),ssh:path.join(installed,'ssh.exe')};
 for(const file of Object.values(executables))await writeFile(file,'synthetic inert runtime; never executed');
 const settings={workspace:project},approvals=[],spawns=[];
 const tools=new WorkspaceTools({dataDir,getSettings:()=>settings,approve:async()=>{throw Error('Unexpected shared approval');}});
 workers=new Workers({dir:path.join(dataDir,'workers'),workspaceTools:tools,
  executableCandidates:kind=>[executables[kind]],
  approve:async approval=>{approvals.push(approval);return true;},
  spawnImpl:(file,args,options)=>{
   const mount=args.find(value=>value.startsWith('type=bind,source='));
   const source=mount?.slice('type=bind,source='.length).split(',target=')[0];
   spawns.push({file,args:[...args],options,source,actual:source?realpathSync(source):undefined});
   const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();
   child.kill=()=>queueMicrotask(()=>child.emit('close',null,'SIGTERM'));
   queueMicrotask(()=>child.emit('close',0,null));return child;
  }});
 await workers.init();
 await workers.save(backend==='docker'?{id:'docker',name:'Synthetic build',backend,image,folder,writable}:{id:'docker',name:'Synthetic remote',backend,host:'user@example.test',directory:'/srv/synthetic'});
 const redirect=async destination=>{await unlink(alias);await symlink(destination,alias,process.platform==='win32'?'junction':'dir');};
 return {base,project,other,dataDir,installed,first,second,alias,executables,settings,approvals,spawns,tools,workers,redirect};
}
function duringApproval(f,change){
 const approve=f.workers.approve.bind(f.workers);
 f.workers.approve=async approval=>{await approve(approval);await change(approval);return true;};
}
function duringExecutableRecheck(f,change){
 const recheck=f.workers.recheckExecutable.bind(f.workers);
 f.workers.recheckExecutable=async(...args)=>{await recheck(...args);await change();};
}
async function refused(f,pattern=/project.*changed|workspace.*changed|mount.*changed/i){
 await assert.rejects(f.workers.call(request(),'synthetic-chat'),pattern);
 assert.equal(f.spawns.length,0,'a rejected binding never reaches spawn');
 assert.equal(f.workers.running.size,0);
}

test('worker rejects ancestor junction substitution while approval is open',async t=>{
 const f=await fixture(t);
 duringApproval(f,()=>f.redirect(f.second));
 await refused(f);
});
test('worker rejects plain mount replacement at the same pathname during approval',async t=>{
 const f=await fixture(t,{folder:'first/mount'});
 duringApproval(f,async()=>{await rename(path.join(f.first,'mount'),path.join(f.first,'old-mount'));await mkdir(path.join(f.first,'mount'));});
 await refused(f);
});
test('worker rechecks the mount after executable verification rather than trusting its earlier check',async t=>{
 const f=await fixture(t);
 duringExecutableRecheck(f,()=>f.redirect(f.second));
 await refused(f);
});

test('a rejected redirect leaves an explicit newly reviewed job usable',async t=>{
 const f=await fixture(t),approve=f.workers.approve.bind(f.workers);
 duringApproval(f,()=>f.redirect(f.second));await refused(f);
 f.workers.approve=approve;
 const result=await f.workers.call(request(),'synthetic-chat');
 assert.equal(result.exitCode,0);assert.equal(f.spawns.length,1);
 const reviewed=JSON.parse(f.approvals.at(-1).detail),canonical=realpathSync(path.join(f.second,'mount'));
 assert.equal(reviewed.localProject,canonical);assert.equal(f.spawns[0].source,canonical);
});

for(const writable of [false,true]){
 for(const folder of ['first/mount','alias/mount']){
  test('stable '+folder+' has one canonical reviewed mount with '+(writable?'write':'read-only')+' access',async t=>{
   const f=await fixture(t,{folder,writable});
   const result=await f.workers.call(request(),'synthetic-chat');
   assert.equal(result.exitCode,0);assert.equal(f.spawns.length,1);assert.equal(f.approvals.length,1);
   const detail=JSON.parse(f.approvals[0].detail),launch=f.spawns[0],canonical=realpathSync(path.join(f.first,'mount'));
   assert.equal(detail.localProject,canonical);assert.equal(launch.source,canonical);assert.equal(launch.actual,canonical);assert.equal(launch.options.cwd,canonical);
   assert.deepEqual(launch.args,detail.invocation.args);assert.equal(launch.file,detail.invocation.file);
   assert.equal(detail.access,writable?'read/write':'read only');
   assert.equal(launch.args.find(value=>value.startsWith('type=bind')),'type=bind,source='+canonical+',target=/workspace'+(writable?'':',readonly'));
   assert.equal(detail.command,command);assert.equal(detail.timeoutSeconds,45);
   assert.equal(f.approvals[0].requireConfirmation,true);
  });
 }
}

for(const phase of ['approval','executable verification']){
 test('worker rejects a changed workspace selection during '+phase,async t=>{
  const f=await fixture(t,{folder:'first/mount'});
  const change=()=>{f.settings.workspace=f.other;};
  if(phase==='approval')duringApproval(f,change);else duringExecutableRecheck(f,change);
  await refused(f);
 });
 test('worker rejects same-path workspace directory replacement during '+phase,async t=>{
  const f=await fixture(t,{folder:'first/mount'});
  const change=async()=>{await rename(f.project,path.join(f.base,'old-project'));await mkdir(path.join(f.first,'mount'),{recursive:true});};
  if(phase==='approval')duringApproval(f,change);else duringExecutableRecheck(f,change);
  await refused(f);
 });
 test('worker rejects same-path mount directory replacement during '+phase,async t=>{
  const f=await fixture(t,{folder:'first/mount'});
  const change=async()=>{await rename(path.join(f.first,'mount'),path.join(f.first,'old-mount'));await mkdir(path.join(f.first,'mount'));};
  if(phase==='approval')duringApproval(f,change);else duringExecutableRecheck(f,change);
  await refused(f);
 });
}

test('workspace aliases bind the original canonical project rather than later alias targets',async t=>{
 const f=await fixture(t,{folder:'first/mount'}),workspaceAlias=path.join(f.base,'workspace-alias');
 await symlink(f.project,workspaceAlias,process.platform==='win32'?'junction':'dir');f.settings.workspace=workspaceAlias;
 const secondProject=path.join(f.other,'first','mount');await mkdir(secondProject,{recursive:true});
 duringApproval(f,async()=>{await unlink(workspaceAlias);await symlink(f.other,workspaceAlias,process.platform==='win32'?'junction':'dir');});
 await refused(f);
});

test('stable workspace alias and equivalent path spelling keep ordinary jobs working',async t=>{
 const f=await fixture(t,{folder:'first/mount'}),workspaceAlias=path.join(f.base,'workspace-alias');
 await symlink(f.project,workspaceAlias,process.platform==='win32'?'junction':'dir');
 f.settings.workspace=workspaceAlias;
 duringApproval(f,()=>{f.settings.workspace=path.join(workspaceAlias,'..','workspace-alias')+path.sep;});
 await f.workers.call(request(),'synthetic-chat');
 assert.equal(f.spawns[0].source,realpathSync(path.join(f.first,'mount')));
});

test('ordinary content churn inside the mount does not revoke directory identity',async t=>{
 const f=await fixture(t,{folder:'first/mount'}),file=path.join(f.first,'mount','content.txt');
 duringApproval(f,async()=>{await writeFile(file,'approved ordinary project work');await unlink(file);await mkdir(path.join(f.first,'mount','new-directory'));});
 const result=await f.workers.call(request(),'synthetic-chat');assert.equal(result.exitCode,0);assert.equal(f.spawns.length,1);
});

for(const phase of ['approval','executable verification','final target validation']){
 test('worker configuration replacement during '+phase+' cannot affect the admitted invocation',async t=>{
  const f=await fixture(t,{folder:'first/mount'});
  const change=()=>f.workers.save({id:'docker',name:'Changed',backend:'docker',image,folder:'second/mount',writable:true});
  if(phase==='approval')duringApproval(f,change);
  else if(phase==='executable verification')duringExecutableRecheck(f,change);
  else{
   const fileTarget=f.tools.fileTarget.bind(f.tools);let calls=0;
   f.tools.fileTarget=async(...args)=>{const value=await fileTarget(...args);if(++calls===2)await change();return value;};
  }
  await refused(f,/configuration changed/i);
 });
}

test('mutating submitted command and timeout during preparation never changes reviewed or executed values',async t=>{
 const f=await fixture(t,{folder:'first/mount'}),args=request(),resolve=f.workers.resolveExecutable.bind(f.workers);
 f.workers.resolveExecutable=async(...values)=>{const binding=await resolve(...values);args.command=changedCommand;args.timeoutSeconds=1;args.id='changed';return binding;};
 await f.workers.call(args,'synthetic-chat');
 const detail=JSON.parse(f.approvals[0].detail);
 assert.equal(detail.command,command);assert.equal(detail.timeoutSeconds,45);assert.equal(detail.invocation.args.at(-1),command);
 assert.equal(f.approvals[0].input.command,command);assert.equal(f.approvals[0].input.id,'docker');assert.equal(f.spawns[0].args.at(-1),command);
});

test('worker snapshots primitive configuration before asynchronous preparation',async t=>{
 const f=await fixture(t,{folder:'first/mount'}),resolve=f.workers.resolveExecutable.bind(f.workers),original=f.workers.configs[0];
 f.workers.resolveExecutable=async(...values)=>{const binding=await resolve(...values);original.image='example.invalid/changed@sha256:'+'b'.repeat(64);original.writable=true;return binding;};
 await refused(f,/configuration changed/i);
 if(f.approvals.length){const detail=JSON.parse(f.approvals[0].detail);assert.equal(detail.worker.image,image);assert.equal(detail.worker.writable,false);assert.equal(detail.access,'read only');}
});

test('workspace selection changed inside final target resolution is rejected before spawn',async t=>{
 const f=await fixture(t,{folder:'first/mount'}),fileTarget=f.tools.fileTarget.bind(f.tools);let calls=0;
 f.tools.fileTarget=async(...args)=>{const result=await fileTarget(...args);if(++calls===2)f.settings.workspace=f.other;return result;};
 await refused(f);
});

for(const phase of ['initial','approval']){
 test('a final mount link stays refused at '+phase+' validation',async t=>{
  const f=await fixture(t,{folder:'first/mount'});
  const replace=async()=>{await rename(path.join(f.first,'mount'),path.join(f.first,'saved'));await symlink(path.join(f.second,'mount'),path.join(f.first,'mount'),process.platform==='win32'?'junction':'dir');};
  if(phase==='initial')await replace();else duringApproval(f,replace);
  await refused(f,/plain project directory|links|junctions|changed/i);
 });
}

test('canonical Docker mount arguments reject commas reached through an ancestor alias',async t=>{
 const f=await fixture(t),comma=path.join(f.project,'with,comma');
 await mkdir(path.join(comma,'mount'),{recursive:true});await f.redirect(comma);
 await refused(f,/commas/);assert.equal(f.approvals.length,0);
});

for(const destination of ['outside','private']){
 test('redirecting an ancestor into '+destination+' data never launches a worker',async t=>{
  const f=await fixture(t),target=destination==='outside'?f.other:f.dataDir;
  await mkdir(path.join(target,'mount'));duringApproval(f,()=>f.redirect(target));
  await refused(f,/outside|private|account|changed/i);
 });
}

test('a mount that includes private app data is refused',async t=>{
 const f=await fixture(t,{folder:'.'});
 f.tools.privateDirs.push(path.join(f.first,'mount','private-child'));await mkdir(f.tools.privateDirs[0]);
 await refused(f,/private data|account stores/);assert.equal(f.approvals.length,0);
});

test('unusable directory identities fail closed rather than reverting to pathname comparison',async t=>{
 const f=await fixture(t,{folder:'first/mount'}),stat=fs.stat,lstat=fs.lstat;
 const change=original=>async(file,...args)=>{const info=await original(file,...args);if(realpathSync(String(file))===realpathSync(path.join(f.first,'mount')))return new Proxy(info,{get:(object,key)=>key==='ino'?0n:Reflect.get(object,key)});return info;};
 fs.stat=change(stat);fs.lstat=change(lstat);syncBuiltinESMExports();
 try{await refused(f,/identity|identit|verify/i);}finally{fs.stat=stat;fs.lstat=lstat;syncBuiltinESMExports();}
 assert.equal(f.approvals.length,0);
});

test('denied and aborted reviewed mounts never reach spawn',async t=>{
 const f=await fixture(t,{folder:'first/mount'});
 f.workers.approve=async()=>false;await refused(f,/declined/);
 const controller=new AbortController();f.workers.approve=async()=>{controller.abort();return true;};
 await assert.rejects(f.workers.call(request(),'synthetic-chat',{signal:controller.signal}),/stopped/);assert.equal(f.spawns.length,0);
});

test('SSH remains mount-free while preserving its admitted command and installed executable',async t=>{
 const f=await fixture(t,{backend:'ssh'}),args=request(),resolve=f.workers.resolveExecutable.bind(f.workers);
 f.tools.fileTarget=async()=>{throw Error('SSH must not resolve a local mount');};
 f.workers.resolveExecutable=async(...values)=>{const result=await resolve(...values);args.command=changedCommand;args.timeoutSeconds=1;return result;};
 const result=await f.workers.call(args,'synthetic-chat');assert.equal(result.exitCode,0);
 const detail=JSON.parse(f.approvals[0].detail);assert.equal(detail.localProject,undefined);assert.equal(detail.timeoutSeconds,45);assert.equal(detail.command,command);
 assert.equal(f.spawns[0].options.cwd,undefined);assert.equal(f.spawns[0].file,f.executables.ssh);assert.equal(f.spawns[0].source,undefined);
 assert.equal(f.spawns[0].args.at(-1),"cd -- '/srv/synthetic' && "+command);
});
