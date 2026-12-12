import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
async function setup(t,approve=async()=>true){const dataDir=await mkdtemp(path.join(os.tmpdir(),'exomina-workspace-'));const workspace=path.join(dataDir,'workspace');await mkdir(workspace);t.after(()=>rm(dataDir,{recursive:true,force:true}));return {dataDir,workspace,tools:new WorkspaceTools({dataDir,getSettings:()=>({workspace}),approve})};}
test('approved workspace writes back up existing files and support Unicode pagination',async t=>{const {tools,workspace}=await setup(t);await writeFile(path.join(workspace,'note.txt'),'original');const result=JSON.parse((await tools.call('workspace_write',{path:'note.txt',text:'Grüße 世界'},'run')).content[0].text);assert.equal(await readFile(result.backup,'utf8'),'original');const read=JSON.parse((await tools.call('workspace_read',{path:'note.txt',offset:0,limit:5},'run')).content[0].text);assert.equal(read.text,'Grüße');assert.equal(read.nextOffset,5);});
test('denied writes do not modify files',async t=>{const {tools,workspace}=await setup(t,async()=>false);await writeFile(path.join(workspace,'note.txt'),'original');await assert.rejects(tools.call('workspace_write',{path:'note.txt',text:'changed'},'run'),/declined/);assert.equal(await readFile(path.join(workspace,'note.txt'),'utf8'),'original');});
test('workspace traversal and app-owned credentials stay out of file operations',async t=>{const {tools,dataDir}=await setup(t);await assert.rejects(tools.target('../api-connections.json'),/outside/);const appRootTools=new WorkspaceTools({dataDir,getSettings:()=>({workspace:dataDir}),approve:async()=>true});await assert.rejects(appRootTools.target('api-connections.json',true),/account stores/);});
test('separated account profiles cannot become accessible through a parent workspace',async t=>{const {dataDir,workspace}=await setup(t);const accounts=path.join(workspace,'accounts');await mkdir(accounts);await writeFile(path.join(accounts,'synthetic.json'),'synthetic');const tools=new WorkspaceTools({dataDir,privateDirs:[accounts],getSettings:()=>({workspace}),approve:async()=>true});await assert.rejects(tools.target('accounts/synthetic.json'),/account stores/);});
test('junction aliases cannot read or write a private account tree inside an ancestor workspace',async t=>{const {dataDir,workspace}=await setup(t);const accounts=path.join(workspace,'accounts');await mkdir(accounts);await writeFile(path.join(accounts,'synthetic.json'),'synthetic');await symlink(accounts,path.join(workspace,'alias'),'junction');const tools=new WorkspaceTools({dataDir,privateDirs:[accounts],getSettings:()=>({workspace}),approve:async()=>true});await assert.rejects(tools.target('alias/synthetic.json'),/account stores/);await assert.rejects(tools.target('alias/new.txt',true),/account stores/);});
test('a junction cannot carry a file write outside the selected workspace',async t=>{const {tools,workspace,dataDir}=await setup(t);const outside=path.join(dataDir,'outside');await mkdir(outside);await symlink(outside,path.join(workspace,'escape'),'junction');await assert.rejects(tools.target('escape/leak.txt',true),/link outside/);});
test('a missing account profile leaves unrelated workspace files usable',async t=>{const {dataDir,workspace}=await setup(t);const tools=new WorkspaceTools({dataDir,privateDirs:[path.join(dataDir,'missing-accounts')],getSettings:()=>({workspace}),approve:async()=>true});assert.equal(await tools.target('new.txt',true),path.join(workspace,'new.txt'));});
test('a dangling junction is not mistaken for an ordinary missing write directory',async t=>{const {tools,workspace,dataDir}=await setup(t);await symlink(path.join(dataDir,'absent'),path.join(workspace,'dangling'),'junction');await assert.rejects(tools.target('dangling/new.txt',true),/link/);});
test('approved terminal commands use the workspace and preserve Unicode output',async t=>{const {tools,workspace}=await setup(t);const result=JSON.parse((await tools.call('workspace_shell',{command:"[Console]::WriteLine('Grüße 世界'); [Console]::WriteLine((Get-Location).Path)",timeoutSeconds:10},'run')).content[0].text);assert.equal(result.exitCode,0);assert.ok(result.output.includes('Grüße 世界'));assert.ok(result.output.includes(workspace));tools.close();});
test('terminal denial prevents execution and approval receives the exact command classification',async t=>{let request;const {tools,workspace}=await setup(t,async value=>{request=value;return false;});const command="Set-Content -LiteralPath '.\\should-not-exist.txt' -Value 'synthetic'";await assert.rejects(tools.call('workspace_shell',{command},'blocked'),/declined/);assert.deepEqual(request.action,{kind:'execute',tool:'workspace_shell',target:command});assert.equal(request.input.cwd,workspace);await assert.rejects(readFile(path.join(workspace,'should-not-exist.txt')),error=>error.code==='ENOENT');});
test('terminal refuses a private account directory before requesting approval',async t=>{const {dataDir,workspace}=await setup(t);const accounts=path.join(workspace,'accounts');await mkdir(accounts);let asked=false;const tools=new WorkspaceTools({dataDir,privateDirs:[accounts],getSettings:()=>({workspace:accounts}),approve:async()=>{asked=true;return true;}});await assert.rejects(tools.call('workspace_shell',{command:"Write-Output 'synthetic'"},'blocked'),/account stores/);assert.equal(asked,false);});
test('terminal refuses a changed workspace after approval instead of borrowing the old grant',async t=>{const {dataDir,workspace}=await setup(t);const alternate=path.join(dataDir,'other-workspace');await mkdir(alternate);let selected=workspace;const tools=new WorkspaceTools({dataDir,getSettings:()=>({workspace:selected}),approve:async()=>{selected=alternate;return true;}});await assert.rejects(tools.call('workspace_shell',{command:"Write-Output 'synthetic'"},'changed'),/workspace changed/);});
test('terminal does not inherit Muse credentials or incompatible PowerShell module paths',async t=>{const keys=['META_API_KEY','MUSE_AUTH_PATH','UNRELATED_ACCESS_TOKEN','PSModulePath'];const original=Object.fromEntries(keys.map(key=>[key,process.env[key]]));for(const key of keys)process.env[key]='EXOMINA_SYNTHETIC_VALUE';try{const {tools}=await setup(t);const command=keys.filter(key=>key!=='PSModulePath').map(key=>`if(Test-Path 'Env:${key}'){throw 'Synthetic environment leaked'}`).join('; ')+"; if($env:PSModulePath -like '*EXOMINA_SYNTHETIC_VALUE*'){throw 'Synthetic module path leaked'}; Write-Output EXOMINA_ENV_CLEAN";const result=JSON.parse((await tools.call('workspace_shell',{command,timeoutSeconds:10},'clean')).content[0].text);assert.equal(result.exitCode,0);assert.match(result.output,/EXOMINA_ENV_CLEAN/);tools.close();}finally{for(const key of keys){if(original[key]===undefined)delete process.env[key];else process.env[key]=original[key];}}});

test('direct terminal observers receive Unicode output before cancellation and use an independent process key',async t=>{
  const {tools,workspace}=await setup(t),controller=new AbortController(),events=[];
  const answer=await tools.shell({command:"Write-Output 'Grüße streamed'; Start-Sleep -Seconds 15; Write-Output 'SHOULD_NOT_RUN'",timeoutSeconds:20},'chat',{processKey:'direct-command',signal:controller.signal,onEvent:event=>{events.push(event);if(event.type==='output'&&event.text.includes('Grüße'))controller.abort();}});
  const value=JSON.parse(answer.content[0].text);assert.equal(value.cancelled,true);assert.match(value.output,/Grüße streamed/);assert.doesNotMatch(value.output,/SHOULD_NOT_RUN/);assert.equal(events[0].cwd,workspace);assert.equal(tools.processes.has('direct-command'),false);tools.close();
});

test('stopping a pending terminal approval cannot execute after a late approval answer',async t=>{
  let answer;const {tools,workspace}=await setup(t,()=>new Promise(resolve=>answer=resolve)),controller=new AbortController();
  const task=tools.shell({command:"Set-Content -LiteralPath 'late-command.txt' -Value 'synthetic'"},'chat',{processKey:'pending',signal:controller.signal});
  while(!answer)await new Promise(resolve=>setImmediate(resolve));controller.abort();await assert.rejects(task,/stopped/);answer(true);await new Promise(resolve=>setImmediate(resolve));await assert.rejects(readFile(path.join(workspace,'late-command.txt')),error=>error.code==='ENOENT');assert.equal(tools.processes.size,0);tools.close();
});

test('direct command admission workspace cannot be retargeted before its first shell check',async t=>{
  const {dataDir,workspace}=await setup(t);const alternate=path.join(dataDir,'changed-workspace');await mkdir(alternate);let asked=false;
  const tools=new WorkspaceTools({dataDir,getSettings:()=>({workspace:alternate}),approve:async()=>{asked=true;return true;}});
  await assert.rejects(tools.shell({command:"Write-Output 'SHOULD_NOT_RUN'"},'chat',{processKey:'retargeted',expectedWorkspace:workspace}),/workspace changed after/);
  assert.equal(asked,false);assert.equal(tools.processes.size,0);tools.close();
});

test('a timed-out command returns even when descendants keep its output pipes open',async t=>{
  const {EventEmitter}=await import('node:events');const {PassThrough}=await import('node:stream');
  const {dataDir,workspace}=await setup(t);let killed=0;
  // A shell whose pipes stay open after the tree kill: 'close' never fires.
  const spawnImpl=(file)=>{if(/taskkill/i.test(String(file))){killed++;const k=new EventEmitter();return k;}const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.pid=4242;child.exitCode=null;child.signalCode=null;child.kill=()=>{};setImmediate(()=>child.stdout.write('started\n'));return child;};
  const tools=new WorkspaceTools({dataDir,getSettings:()=>({workspace}),approve:async()=>true,platform:'win32',spawnImpl});tools.stopGraceMs=50;
  const started=Date.now();
  const result=JSON.parse((await tools.call('workspace_shell',{command:'Start-Sleep 999',timeoutSeconds:1},'run')).content[0].text);
  assert.equal(result.timedOut,true);assert.match(result.abandoned,/stopped waiting/);assert.match(result.output,/started/);
  assert.ok(killed>=1,'the process tree was asked to stop first');assert.ok(Date.now()-started<5000);
  assert.equal(tools.processes.size,0);
});

test('a command that closes normally is unaffected by the stop grace period',async t=>{
  const {tools}=await setup(t);tools.stopGraceMs=10;
  const result=JSON.parse((await tools.call('workspace_shell',{command:"Write-Output 'done'"},'run')).content[0].text);
  assert.equal(result.exitCode,0);assert.equal(result.abandoned,undefined);assert.match(result.output,/done/);
});
