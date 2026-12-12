import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {syncBuiltinESMExports} from 'node:module';
import {providerFixture,deferred} from './support/provider-workspace-fixture.mjs';
import {assertRunWorkspace,savedRunSession,rememberRunSession} from '../desktop/run-workspace.mjs';
import {planSharedContext} from '../desktop/shared-context.mjs';
import {Store} from '../desktop/store.mjs';

const changed=error=>error.code==='runWorkspaceChanged';
test('selection changes during the final realpath await reject before handoff',async t=>{
 const f=await providerFixture(t),binding=await f.capture(),entered=deferred(),release=deferred(),original=fs.realpath;let aliasReads=0;
 t.after(()=>{fs.realpath=original;syncBuiltinESMExports();});
 fs.realpath=async(...args)=>{const result=await original(...args);if(args[0]===f.alias&&++aliasReads===2){entered.resolve();await release.promise;}return result;};syncBuiltinESMExports();
 const check=assert.rejects(assertRunWorkspace(binding),changed);await entered.promise;f.settings.workspace=f.second;release.resolve();await check;
});
test('legacy sessions without provenance plan full shared context and start a fresh native thread',async t=>{
 const f=await providerFixture(t),binding=await f.capture(),chat={sessions:{codex:'legacy'},contextSent:{codex:{session:'legacy',hashes:{},turns:1}}};
 const sessionId=savedRunSession(chat,'codex',binding);assert.equal(sessionId,undefined);
 const plan=planSharedContext(chat,'codex',sessionId,{memory:'Complete synthetic shared context'});assert.equal(plan.current,false);assert.equal(plan.text,'Complete synthetic shared context');
 f.onTurn(f.complete);const result=await f.manager.run(f.request('codex',{workspaceBinding:binding,sessionId,prompt:plan.text}));rememberRunSession(chat,'codex',result.sessionId,binding);
 assert.equal(f.calls.some(row=>row.kind==='thread/resume'),false);assert.equal(f.calls.filter(row=>row.kind==='thread/start').length,1);assert.equal(savedRunSession(chat,'codex',binding),result.sessionId);
});
test('matching provenance permits stable native resume with the same canonical directory',async t=>{
 const f=await providerFixture(t),binding=await f.capture(),chat={};rememberRunSession(chat,'codex','saved-native',binding);
 const next=await f.capture();f.onTurn(f.complete);await f.manager.run(f.request('codex',{workspaceBinding:next,sessionId:savedRunSession(chat,'codex',next)}));
 assert.equal(f.calls.filter(row=>row.kind==='thread/resume').length,1);assert.equal(f.calls.some(row=>row.kind==='thread/start'),false);assert.equal(f.calls.find(row=>row.kind==='turn/start').cwd,f.first);
});
test('the normal session selection composition never resumes project A while starting project B',async t=>{
 const f=await providerFixture(t),chat={};f.onTurn(f.complete);
 const first=await f.capture(),initial=await f.manager.run(f.request('codex',{workspaceBinding:first}));rememberRunSession(chat,'codex',initial.sessionId,first);
 f.settings.workspace=f.second;const second=await f.capture(),sessionId=savedRunSession(chat,'codex',second);assert.equal(sessionId,undefined);
 const result=await f.manager.run(f.request('codex',{workspaceBinding:second,sessionId}));rememberRunSession(chat,'codex',result.sessionId,second);
 assert.equal(f.calls.some(row=>row.kind==='thread/resume'),false);assert.deepEqual(f.calls.filter(row=>row.kind==='turn/start').map(row=>row.cwd),[f.first,f.second]);
});
test('same pathname with a new directory generation cannot inherit a native session',async t=>{
 const f=await providerFixture(t),chat={},before=await f.capture();rememberRunSession(chat,'claude','earlier-native',before);
 await fs.rename(f.first,path.join(f.root,'retired'));await fs.mkdir(f.first);const after=await f.capture();assert.equal(savedRunSession(chat,'claude',after),undefined);
 await f.manager.run(f.request('claude',{workspaceBinding:after,sessionId:savedRunSession(chat,'claude',after)}));assert.equal(f.calls[0].cwd,f.first);
});
test('a different stable alias to the same canonical directory may reuse its receipt',async t=>{
 const f=await providerFixture(t),chat={},before=await f.capture();rememberRunSession(chat,'claude','same-directory',before);f.settings.workspace=f.first;
 const after=await f.capture();assert.equal(savedRunSession(chat,'claude',after),'same-directory');await fs.writeFile(path.join(f.first,'ordinary.txt'),'Synthetic edit');
 const edited=await f.capture();assert.equal(savedRunSession(chat,'claude',edited),'same-directory');
});
test('receipts are bound to the returned native ID and provider/lane, with no raw project path',async t=>{
 const f=await providerFixture(t),binding=await f.capture(),chat={};rememberRunSession(chat,'codex','actual-native',binding);
 assert.equal(savedRunSession(chat,'codex:chat',binding),undefined);assert.ok(!JSON.stringify(chat.sessionWorkspaces).includes(f.root));
 assert.match(chat.sessionWorkspaces.codex.project,/^[a-f0-9]{64}$/);chat.sessions.codex='substituted-native';assert.equal(savedRunSession(chat,'codex',binding),undefined);
 rememberRunSession(chat,'codex',undefined,binding);assert.equal(chat.sessions.codex,undefined);assert.equal(chat.sessionWorkspaces.codex,undefined);
});
for(const journal of [false,true])test(`session project receipts survive a fresh Store reopen (${journal?'journal':'snapshot'})`,async t=>{
 const f=await providerFixture(t),binding=await f.capture(),directory=path.join(f.root,'store'),store=new Store(directory,{workspace:f.first,journal});await store.init();
 const chat=store.create('claude');rememberRunSession(chat,'claude','persisted-native',binding);await store.save();
 const fresh=new Store(directory,{workspace:f.first,journal});await fresh.init();assert.equal(savedRunSession(fresh.conversation(chat.id),'claude',binding),'persisted-native');
 f.settings.workspace=f.second;const different=await f.capture();assert.equal(savedRunSession(fresh.conversation(chat.id),'claude',different),undefined);
});
test('Codex returned effective directory must still agree with a provenance-qualified resume',async t=>{
 const f=await providerFixture(t),binding=await f.capture(),chat={};rememberRunSession(chat,'codex','fixture-thread',binding);
 const rpc=f.manager.rpc,original=rpc.request;rpc.request=async(method,params)=>{const result=await original(method,params);return method==='thread/resume'?{...result,cwd:f.second}:result;};
 await assert.rejects(f.manager.run(f.request('codex',{workspaceBinding:binding,sessionId:savedRunSession(chat,'codex',binding),recoveryPrompt:'Synthetic completed-work checkpoint'})),error=>error.code==='codexPermissionMismatch');
 assert.equal(f.calls.some(row=>row.kind==='turn/start'),false);
});
