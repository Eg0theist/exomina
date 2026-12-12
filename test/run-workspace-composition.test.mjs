import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {AsyncLocalStorage} from 'node:async_hooks';
import {syncBuiltinESMExports} from 'node:module';
import {providerFixture,deferred} from './support/provider-workspace-fixture.mjs';
import {captureRunWorkspace,withRunWorkspace,resolveRunWorkspace,parentRunWorkspace,assertRunWorkspace,approveRunWorkspace} from '../desktop/run-workspace.mjs';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {createWorkspaceInputTarget,readWorkspaceInput} from '../desktop/workspace-file-input.mjs';
import {runWithFallback} from '../desktop/model-preferences.mjs';
import {LiveFollowups} from '../desktop/live-followups.mjs';
import {ImageSupport} from '../desktop/image-support.mjs';

const changed=error=>error.code==='runWorkspaceChanged';
test('preparation and actual shared file tools receive the same canonical root as the native launch',async t=>{
 const f=await providerFixture(t),context=new AsyncLocalStorage(),binding=await f.capture();
 await fs.writeFile(path.join(f.first,'project.txt'),'FIRST_PROJECT');await fs.writeFile(path.join(f.second,'project.txt'),'SECOND_PROJECT');
 const tools=new WorkspaceTools({dataDir:f.dataDir,getSettings:()=>({workspace:context.getStore()?.workspace||f.second}),approve:async()=>true});
 const resolveTarget=createWorkspaceInputTarget({workspaceTools:tools,workspace:binding.workspace,run:operation=>context.run({workspace:binding.workspace},operation)});
 const input=await withRunWorkspace(binding,()=>readWorkspaceInput('project.txt',{resolveTarget,maxBytes:100}));assert.equal(input.bytes.toString(),'FIRST_PROJECT');
 await f.manager.run(f.request('claude',{workspaceBinding:binding,prompt:input.bytes.toString()}));assert.equal(f.calls[0].cwd,binding.workspace);
 await f.redirect();let reads=0;await assert.rejects(withRunWorkspace(binding,()=>{reads++;return tools.read({path:'project.txt'},'synthetic');}),changed);assert.equal(reads,0);
});
test('a project change during read-only preparation prevents its result from being consumed',async t=>{
 const f=await providerFixture(t),binding=await f.capture();let prepared=false,consumed=false;
 await assert.rejects(withRunWorkspace(binding,async root=>{assert.equal(root,f.first);prepared=true;await f.redirect();return 'earlier project input';}).then(()=>{consumed=true;}),changed);
 assert.equal(prepared,true);assert.equal(consumed,false);assert.equal(f.calls.length,0);
});
for(const redirect of [false,true])test(`fallback ${redirect?'rejects a changed project':'retains the admitted project'} without recapture`,async t=>{
 const f=await providerFixture(t),binding=await f.capture(),seen=[];
 f.manager.adapters.set('grok',{run:async(options)=>{seen.push(options.workspaceBinding);throw Object.assign(Error('Synthetic usage exhausted'),{usageLimited:true});},close(){}});
 const work=runWithFallback({initial:{provider:'grok',model:'synthetic'},enabled:true,candidates:()=>[{provider:'claude',model:'synthetic'}],onSwitch:async()=>{if(redirect)await f.redirect();},run:target=>f.manager.run(f.request(target.provider,{workspaceBinding:binding}))});
 if(redirect){await assert.rejects(work,changed);assert.equal(f.calls.length,0);}else{await work;assert.equal(f.calls[0].cwd,f.first);}
 assert.deepEqual(seen,[binding]);
});
test('the app resolver retains bindings for non-composer entry points and stops delayed child requests',async t=>{
 const f=await providerFixture(t),run={cancelled:false},runs=new Map([['parent',run]]),options={conversationId:'parent',workspace:f.alias};
 const dependencies={getRun:id=>runs.get(id),getWorkspace:()=>f.settings.workspace,defaultWorkspace:f.first,exclude:async()=>{}};
 const binding=await resolveRunWorkspace(options,dependencies);assert.equal(run.workspaceBinding,binding);assert.equal(parentRunWorkspace(run),binding);
 assert.equal(await resolveRunWorkspace(options,dependencies),binding);
 runs.delete('parent');await assert.rejects(assertRunWorkspace(binding),error=>error.code==='runWorkspaceStopped');
 runs.set('parent',{cancelled:false});const fresh=await resolveRunWorkspace(options,dependencies);assert.notEqual(fresh,binding);await assertRunWorkspace(fresh);
});
test('concurrent chats have separate selection and lifecycle provenance',async t=>{
 const f=await providerFixture(t),runs=new Map([['a',{cancelled:false}],['b',{cancelled:false}]]),folders=new Map([['a',f.first],['b',f.second]]);
 const dependencies={getRun:id=>runs.get(id),getWorkspace:id=>folders.get(id),defaultWorkspace:f.first};
 const [a,b]=await Promise.all(['a','b'].map(id=>resolveRunWorkspace({conversationId:id,workspace:folders.get(id)},dependencies)));
 folders.set('a',f.second);await assert.rejects(assertRunWorkspace(a),changed);await assertRunWorkspace(b);
});
test('a stopped owner is rechecked after an asynchronous project observation',async t=>{
 const f=await providerFixture(t),entered=deferred(),release=deferred();let live=true,hold=false;
 const binding=await captureRunWorkspace({workspace:f.alias,isActive:()=>live,exclude:async()=>{if(hold){entered.resolve();await release.promise;}}});hold=true;
 const check=assert.rejects(assertRunWorkspace(binding),error=>error.code==='runWorkspaceStopped');await entered.promise;live=false;release.resolve();await check;
 live=true;await assert.rejects(assertRunWorkspace(binding),error=>error.code==='runWorkspaceStopped');
});
test('inert title sessions use their known internal directory while project sessions retain exclusions',async t=>{
 const f=await providerFixture(t);let exclusions=0;
 const dependencies={getRun:()=>null,defaultWorkspace:f.first,isInert:id=>id==='silent-owned',exclude:async()=>{exclusions++;throw Error('Synthetic excluded root');}};
 const inert=await resolveRunWorkspace({conversationId:'silent-owned',workspace:f.dataDir},dependencies);await assertRunWorkspace(inert);assert.equal(exclusions,0);
 await assert.rejects(resolveRunWorkspace({conversationId:'ordinary',workspace:f.dataDir},dependencies),changed);assert.equal(exclusions,1);
});
for(const field of ['ino','dev','birthtimeNs'])test(`capture rejects unsupported ${field} identity rather than relabeling it as proof`,async t=>{
 const f=await providerFixture(t),original=fs.lstat;t.after(()=>{fs.lstat=original;syncBuiltinESMExports();});
 fs.lstat=async(...args)=>{const info=await original(...args);return args[0]===f.first?Object.assign(info,{[field]:field==='dev'?-1n:0n}):info;};syncBuiltinESMExports();
 await assert.rejects(f.capture(),changed);
});
test('live follow-up preparation, side answer and native delivery reuse the parent binding',async t=>{
 const f=await providerFixture(t),binding=await f.capture(),run={workspaceBinding:binding,message:{id:'reply',content:'Synthetic project task'},cancelled:false},chat={messages:[]},seen=[];
 const followups=new LiveFollowups({getRun:()=>run,getChat:()=>chat,save:async()=>{},emit:()=>{},stop:()=>{},prepare:async payload=>{
  const parent=parentRunWorkspace(run);await withRunWorkspace(parent,async()=>{});return {selection:{provider:'claude',model:'synthetic'},workspaceBinding:parent,prompt:payload.text,readOnlyTools:true};
 },steer:async()=>{seen.push('steer');await assertRunWorkspace(binding);return false;},execute:async request=>{seen.push('answer');return f.manager.run(f.request('claude',{conversationId:request.conversationId,workspaceBinding:parentRunWorkspace(run)}));}});
 await followups.send({conversationId:'parent',text:'Synthetic status question',provider:'claude'});await followups.settle('parent');assert.deepEqual(seen.sort(),['answer','steer']);assert.equal(f.calls[0].cwd,f.first);
 await f.redirect();await assert.rejects(followups.send({conversationId:'parent',text:'Synthetic second question',provider:'claude'}),changed);assert.equal(f.calls.length,1);
});
test('delegated image requests retain the parent project through approval and usage waits',async t=>{
 const f=await providerFixture(t),binding=await f.capture(),run={workspaceBinding:binding},requests=[];let host;
 const meta={id:'a'.repeat(64),mimeType:'image/png',bytes:3};
 host=new ImageSupport({assets:{put:async()=>meta},getRun:()=>run,getWorkspace:()=>f.second,isConnected:()=>true,checkUsage:async()=>true,approve:async()=>true,publish:async()=>{},getProviders:()=>({run:async options=>{requests.push(options);host.handle({type:'chat.image.generated',conversationId:options.conversationId,dataBase64:'synthetic',mimeType:'image/png'});}})});
 await host.call('image_generate',{prompt:'Synthetic square'},'parent');assert.equal(requests.length,1);assert.equal(requests[0].workspaceBinding,binding);assert.equal(requests[0].workspace,f.first);
});

for(const approved of [false,true])test('approval '+(approved?'rejects changed projects':'preserves declines')+' across an asynchronous answer',async t=>{
 const f=await providerFixture(t),binding=await f.capture();let answers=0;
 const work=approveRunWorkspace(binding,async()=>{answers++;await f.redirect();return {approved,scope:approved?'once':'deny'};});
 if(approved)await assert.rejects(work,changed);else assert.deepEqual(await work,{approved:false,scope:'deny'});
 assert.equal(answers,1);assert.equal(f.calls.length,0);
});
test('a replaced directory during initial capture cannot publish a mixed-generation binding',async t=>{
 const f=await providerFixture(t),retired=path.join(f.root,'retired');let replaced=false;
 await assert.rejects(captureRunWorkspace({workspace:f.alias,exclude:async()=>{if(!replaced){replaced=true;await fs.rename(f.first,retired);await fs.mkdir(f.first);}}}),changed);
});
