import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {providerFixture,deferred} from './support/provider-workspace-fixture.mjs';
import {captureRunWorkspace,assertRunWorkspace,bindWorkspaceRequest,parentRunWorkspace} from '../desktop/run-workspace.mjs';

const changed=error=>error.code==='runWorkspaceChanged';
for(const provider of ['claude','codex']){
 test(`${provider} uses the canonical admitted project for stable aliases`,async t=>{
  const f=await providerFixture(t),work=f.manager.run(f.request(provider));
  if(provider==='codex'){await f.started.promise;f.complete();}
  await work;const calls=f.calls.filter(row=>['claude-spawn','thread/start','turn/start'].includes(row.kind));
  assert.ok(calls.length);for(const call of calls){assert.equal(call.cwd,f.first);assert.equal(call.resolved,f.first);}
 });
 test(`${provider} rejects a substituted alias at request admission before project dispatch`,async t=>{
  const f=await providerFixture(t);f.manager.beforeRequest=f.redirect;
  await assert.rejects(f.manager.run(f.request(provider)),changed);
  assert.equal(f.calls.some(row=>['claude-spawn','thread/start','turn/start'].includes(row.kind)),false);
  assert.equal(f.manager.requests.size,0);assert.equal(f.manager.active.size,0);
 });
}
test('Claude rechecks after the final executable await and releases its auth gate on rejection',async t=>{
 const f=await providerFixture(t);f.manager.claudeFreshAt=0;f.manager.claudeStatus=async()=>({connected:true});f.onExecutable(f.redirect);
 await assert.rejects(f.manager.run(f.request()),changed);assert.equal(f.calls.length,0);assert.equal(f.manager.claudeAuthWait,null);
});
test('Codex rejects project replacement between thread creation and turn dispatch',async t=>{
 const f=await providerFixture(t);f.onThread(f.redirect);
 await assert.rejects(f.manager.run(f.request('codex')),changed);
 assert.equal(f.calls.filter(row=>row.kind==='thread/start').length,1);assert.equal(f.calls.some(row=>row.kind==='turn/start'),false);
});
test('Codex permission recovery cannot recapture a substituted project for a fresh thread',async t=>{
 const f=await providerFixture(t);f.mismatchedResume();f.onThread(f.redirect);
 await assert.rejects(f.manager.run(f.request('codex',{sessionId:'old',recoveryPrompt:'Synthetic completed work'})),changed);
 assert.equal(f.calls.filter(row=>row.kind==='thread/resume').length,1);assert.equal(f.calls.some(row=>['thread/start','turn/start'].includes(row.kind)),false);
});
test('Codex rejects live steer after substitution without claiming the existing turn stopped',async t=>{
 const f=await providerFixture(t),work=f.manager.run(f.request('codex'));await f.started.promise;
 await f.redirect();await assert.rejects(f.manager.steer('synthetic',{prompt:'Synthetic follow-up'}),changed);
 assert.equal(f.calls.some(row=>row.kind==='turn/steer'||row.kind==='turn/interrupt'),false);
 assert.ok(f.manager.active.has('synthetic'));f.complete();await work;
});
test('a caller cannot replace the snapshotted workspace while the request meter yields',async t=>{
 const f=await providerFixture(t),request=f.request();f.manager.beforeRequest=async()=>{request.workspace=f.second;};
 await f.manager.run(request);assert.equal(f.calls.find(row=>row.kind==='claude-spawn').cwd,f.first);
});
test('directory replacement at the same canonical pathname permanently invalidates its run',async t=>{
 const f=await providerFixture(t),binding=await f.capture(),retired=path.join(f.root,'retired');
 await fs.rename(f.first,retired);await fs.mkdir(f.first);
 await assert.rejects(assertRunWorkspace(binding),changed);
 await fs.rmdir(f.first);await fs.rename(retired,f.first);
 await assert.rejects(assertRunWorkspace(binding),changed);
 const fresh=await f.capture();await assertRunWorkspace(fresh);
});
test('ordinary content edits, file creation and stable plain folders preserve a binding',async t=>{
 const f=await providerFixture(t);f.settings.workspace=f.first;const binding=await f.capture();
 await fs.writeFile(path.join(f.first,'work.txt'),'Synthetic work');await fs.mkdir(path.join(f.first,'new-folder'));
 await assertRunWorkspace(binding);await fs.writeFile(path.join(f.first,'work.txt'),'More synthetic work');await assertRunWorkspace(binding);
});
test('an observed selection switch invalidates the token even after the selection is restored',async t=>{
 const f=await providerFixture(t),binding=await f.capture();f.settings.workspace=f.second;
 await assert.rejects(assertRunWorkspace(binding),changed);f.settings.workspace=f.alias;await assert.rejects(assertRunWorkspace(binding),changed);
});
test('failed private exclusion invalidates capture without publishing a binding',async t=>{
 const f=await providerFixture(t);await assert.rejects(captureRunWorkspace({workspace:f.first,exclude:async()=>{throw Error('Synthetic excluded root');}}),error=>changed(error)&&error.cause.message==='Synthetic excluded root');
});
test('concurrent verification cannot revive a binding invalidated by another check',async t=>{
 const entered=deferred(),release=deferred();let hold=false;
 const f=await providerFixture(t,{exclude:async()=>{if(hold){entered.resolve();await release.promise;}}}),binding=await f.capture();hold=true;
 const earlier=assertRunWorkspace(binding),rejected=assert.rejects(earlier,changed);await entered.promise;
 f.settings.workspace=f.second;await assert.rejects(assertRunWorkspace(binding),changed);f.settings.workspace=f.alias;release.resolve();await rejected;
});
test('Stop during a directory verification prevents a late native dispatch',async t=>{
 const entered=deferred(),release=deferred();let hold=false;
 const f=await providerFixture(t,{exclude:async()=>{if(hold){entered.resolve();await release.promise;}}}),binding=await f.capture();hold=true;
 const work=f.manager.run(f.request('claude',{workspaceBinding:binding})),rejected=assert.rejects(work,/Stopped/);await entered.promise;
 f.manager.cancel('synthetic');release.resolve();await rejected;assert.equal(f.calls.length,0);
});
test('parent work retains one opaque binding and refuses ended or missing parents',async t=>{
 const f=await providerFixture(t),binding=await f.capture(),parent={workspaceBinding:binding,cancelled:false};
 assert.equal(parentRunWorkspace(parent),binding);assert.equal((await bindWorkspaceRequest({workspace:f.alias,workspaceBinding:binding})).workspace,f.first);
 assert.throws(()=>parentRunWorkspace({...parent,cancelled:true}),/parent project task/);assert.throws(()=>parentRunWorkspace({}),/captured project/);
 await assert.rejects(bindWorkspaceRequest({workspace:f.second,workspaceBinding:binding}),changed);
 await assert.rejects(bindWorkspaceRequest({},async()=>({workspace:f.first,assert:async()=>{}})),changed);
});

test('Claude auth renewal retry retains the original project binding',async t=>{
 const f=await providerFixture(t),original=f.manager.runOnce.bind(f.manager);let attempts=0;
 f.manager.runOnce=async options=>{attempts++;if(attempts===1)throw Object.assign(Error('OAuth session expired'),{noOutput:true});return original(options);};
 f.manager.beforePrepare=f.redirect;
 await assert.rejects(f.manager.run(f.request('claude',{noAuthRetry:false})),changed);
 assert.equal(attempts,2);assert.equal(f.calls.length,0);assert.equal(f.manager.authRetries.size,0);
});
test('Stop during the final Codex directory check prevents turn dispatch',async t=>{
 const entered=deferred(),release=deferred();let hold=false;
 const f=await providerFixture(t,{exclude:async()=>{if(hold){entered.resolve();await release.promise;}}});f.onThread(async()=>{hold=true;});
 const work=f.manager.run(f.request('codex')),rejected=assert.rejects(work,/Stopped/);await entered.promise;
 f.manager.cancel('synthetic');release.resolve();await rejected;assert.equal(f.calls.some(row=>row.kind==='turn/start'),false);
});
test('a retired native turn cannot receive a follow-up after a delayed workspace check',async t=>{
 const entered=deferred(),release=deferred();let hold=false;
 const f=await providerFixture(t,{exclude:async()=>{if(hold){entered.resolve();await release.promise;}}}),work=f.manager.run(f.request('codex'));await f.started.promise;hold=true;
 const delivery=f.manager.steer('synthetic',{prompt:'Synthetic late question'});await entered.promise;f.complete();await work;release.resolve();
 assert.equal(await delivery,false);assert.equal(f.calls.some(row=>row.kind==='turn/steer'),false);
});
test('capture rechecks selected folder after asynchronous private exclusion',async t=>{
 const f=await providerFixture(t);
 await assert.rejects(captureRunWorkspace({workspace:f.alias,getWorkspace:()=>f.settings.workspace,exclude:async()=>{f.settings.workspace=f.second;}}),changed);
});

test('a Claude transport failure during a project check rejects the pending follow-up with its original cause',async t=>{
 const entered=deferred(),release=deferred(),ready=deferred();let hold=false;
 const f=await providerFixture(t,{exclude:async()=>{if(hold){entered.resolve();await release.promise;}}});f.onSpawn(child=>setImmediate(()=>ready.resolve(child)));
 const work=f.manager.run(f.request('claude')),failed=assert.rejects(work,/Synthetic checked pipe failure/),child=await ready.promise;hold=true;
 const delivery=f.manager.steer('synthetic',{prompt:'Synthetic pending question'}),rejected=assert.rejects(delivery,/Synthetic checked pipe failure/);await entered.promise;
 child.stdout.emit('error',Error('Synthetic checked pipe failure'));await failed;release.resolve();await rejected;
 assert.equal(f.manager.active.size,0);
});
