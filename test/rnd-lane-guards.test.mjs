import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {RND_FULL_SUITE_SECONDS,rndFullSuiteCommand,rndUnchangedTestScripts} from '../desktop/rnd-execution.mjs';
import {rndIntegrationStep} from '../desktop/rnd.mjs';
import {ProviderManager} from '../desktop/providers.mjs';
import {nativeInstallerQaSkip} from './support/native-installer-qa.mjs';

const scripts={pretest:'node scripts/pretest.mjs',test:'node --test test/*.test.mjs'};

async function lane(t,{candidateScripts=scripts}={}){
  const root=await mkdtemp(path.join(os.tmpdir(),'exomina-rnd-lane-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const source=path.join(root,'source'),candidate=path.join(root,'candidate');
  await mkdir(source);await mkdir(candidate);await mkdir(path.join(root,'app-data'));
  await writeFile(path.join(source,'package.json'),JSON.stringify({scripts}));
  await writeFile(path.join(candidate,'package.json'),JSON.stringify({scripts:candidateScripts}));
  const spawned=[];
  const spawnImpl=(executable,args,options)=>{
    const child=new EventEmitter();
    child.stdout=new PassThrough();child.stderr=new PassThrough();
    child.pid=undefined;child.exitCode=null;child.signalCode=null;child.kill=()=>{};
    spawned.push({executable,args,options});
    setImmediate(()=>{child.exitCode=0;child.stdout.end();child.stderr.end();child.emit('close',0,null);});
    return child;
  };
  let current=null;
  const tools=new WorkspaceTools({dataDir:path.join(root,'app-data'),getSettings:()=>({workspace:candidate}),approve:async()=>true,spawnImpl,rndLane:()=>current});
  const run=async(command,rnd)=>{
    current=rnd;const events=[];
    await tools.shell({command,timeoutSeconds:600},'rnd-chat',{onEvent:event=>events.push(event)});
    return {timeout:events.find(event=>event.type==='start').timeoutSeconds,env:spawned.at(-1).options.env};
  };
  return {run,source,candidate};
}

test('only the exact complete test command qualifies for the longer window',()=>{
  for(const command of ['npm test','npm.cmd test',' npm  run test ','npm.cmd run test'])assert.equal(rndFullSuiteCommand(command),true,command);
  for(const command of ['npm test -- --grep x','npm test && del x','node --test','npm run build','npm test; npm run package','',null])assert.equal(rndFullSuiteCommand(command),false,String(command));
});

test('an integration lane runs the unchanged suite for ten minutes and everything else for at most 120 seconds',async t=>{
  const f=await lane(t);
  const integration={fullSuite:true,sourceFolder:f.source};
  assert.equal((await f.run('npm test',integration)).timeout,RND_FULL_SUITE_SECONDS);
  assert.equal((await f.run('npm run build',integration)).timeout,120);
  assert.equal((await f.run('npm test',{fullSuite:false,sourceFolder:f.source})).timeout,120);
  assert.equal((await f.run('npm test',null)).timeout,120);
});

test('an edited test script never receives the longer window',async t=>{
  const f=await lane(t,{candidateScripts:{...scripts,test:'node scripts/anything-for-ten-minutes.mjs'}});
  assert.equal((await f.run('npm test',{fullSuite:true,sourceFolder:f.source})).timeout,120);
  assert.equal(await rndUnchangedTestScripts(f.candidate,path.join(f.candidate,'missing')),false);
  assert.equal(await rndUnchangedTestScripts(f.candidate,''),false);
});

test('R&D commands carry the R&D marker; ordinary chat commands do not',async t=>{
  const f=await lane(t);
  assert.equal((await f.run('Write-Output synthetic',{fullSuite:false,sourceFolder:f.source})).env.EXOMINA_RND_STEP,'1');
  assert.equal((await f.run('Write-Output synthetic',null)).env.EXOMINA_RND_STEP,undefined);
});

test('native installer QA skips under the R&D marker and runs for the owner on Windows',()=>{
  assert.equal(nativeInstallerQaSkip({},'linux'),'Windows only');
  assert.match(nativeInstallerQaSkip({EXOMINA_RND_STEP:'1'},'win32'),/owner adoption and packaging/);
  assert.equal(nativeInstallerQaSkip({},'win32'),false);
});

test('integration steps and the tasks they open qualify; retrospectives and product tasks do not',()=>{
  const program={retrospectives:[{taskId:'retro'}]};
  assert.equal(rndIntegrationStep(program,{integration:true},null),true);
  assert.equal(rndIntegrationStep(program,{},{id:'merge',kind:'workflow'}),true);
  assert.equal(rndIntegrationStep(program,{},{id:'retro',kind:'workflow'}),false);
  assert.equal(rndIntegrationStep(program,{},{id:'fix',kind:'product'}),false);
  assert.equal(rndIntegrationStep(program,{},null),false);
});

test('a model missing from the connection list is named as unavailable, not as a reasoning setting',async()=>{
  const providers=Object.create(ProviderManager.prototype);
  providers.modelCache=new Map();
  providers.modelsFor=async()=>[{id:'listed-model',isDefault:true,efforts:[{id:'low'},{id:'max'}]}];
  await assert.rejects(providers.validateEffort('codex','retired-model','max'),error=>error.code==='MODEL_UNAVAILABLE'&&/"retired-model" is not in this connection's current model list/.test(error.message));
  await assert.rejects(providers.validateEffort('codex','listed-model','ultra'),/does not support that reasoning setting/);
  assert.equal(await providers.validateEffort('codex','listed-model','max'),'max');
});

test('a model the connection no longer lists leaves R&D waiting without parking a task or counting a failure',async()=>{
  const {Rnd}=await import('../desktop/rnd.mjs');
  const epoch=Date.parse('2026-11-20T15:00:00Z');let now=epoch,n=0;
  const timers={jobs:[],setTimeout(fn,ms){const job={fn,ms};this.jobs.push(job);return job;},setInterval(fn,ms){const job={fn,ms};this.jobs.push(job);return job;},clearTimeout(job){job.cleared=true;},clearInterval(job){job.cleared=true;}};
  const store={state:{},save:async()=>{}};
  const reading=()=>({fetchStatus:'ready',updatedAt:new Date(now).toISOString(),windows:[{id:'primary',label:'Session',usedPercent:20,resetsAt:new Date(now+4*3600000).toISOString()},{id:'secondary',label:'Weekly',usedPercent:30,resetsAt:new Date(now+4*86400000).toISOString()}]});
  const record='Did work.\n[RND_TASK]'+JSON.stringify({title:'Parser fix',area:'parsing',status:'continue',summary:'Parser fix state',ideas:[]})+'[/RND_TASK]';
  const execute=async request=>{n++;await request.onStarted('chat-1');return n===1?{conversationId:'chat-1',text:record,savePoint:true}:{conversationId:'chat-1',text:'',error:'The model "retired-model" is not in this connection\'s current model list. Choose an available model.',modelUnavailable:true};};
  const service=new Rnd({store,now:()=>now,timers,refreshUsage:async()=>reading(),prepare:async()=>({workspace:'C:/candidates/one',sourceRevision:'baseline'}),execute,cancel:()=>{}});
  await service.save({name:'Improve this project',objective:'Find useful reliability improvements and test them.',sourceFolder:'C:/projects/source',provider:'codex',continuous:true});
  const program=service.view().programs[0];
  await service.toggle(program.id,true);await service.run(program.id);await service.pending;
  now+=60000;await service.tick();await service.pending;
  const p=service.view().programs[0];
  assert.equal(n,2);
  assert.equal(p.enabled,true);assert.equal(p.status,'waiting');assert.equal(p.consecutiveFailures,0);
  assert.match(p.reason,/not in this connection's current model list.*No task was parked/);
  assert.equal(p.tasks[0].status,'continue');
  assert.equal(Date.parse(p.nextRunAt)-now,30*60000);
});
