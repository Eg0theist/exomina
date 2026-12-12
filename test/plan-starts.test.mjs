import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../desktop/store.mjs';
import {PlanStarts,PLAN_START,assertPlanStart,assertPlanChatIdle,bindPlanStart,bindPlanExecution,finishPlanExecution} from '../desktop/plan-starts.mjs';
import {persistTurnStart} from '../desktop/followup-queue.mjs';
const gate=()=>{let resolve;const promise=new Promise(yes=>{resolve=yes;});return {promise,resolve};};
function fixture(){const plan={id:'plan',phase:'running'},step={id:'step'};let current=plan;const starts=new PlanStarts({current:()=>current}),attempt=starts.begin(plan,step,'worker',{running:true}),payload={[PLAN_START]:attempt};return {plan,step,starts,attempt,payload,replace:()=>{current={...plan};}};}

for(const reason of ['pause','close','remove','replace'])test('start capability rejects '+reason+' independently of mutable phase',()=>{
 const f=fixture();assertPlanStart(f.payload);
 if(reason==='pause')f.starts.revokePlan(f.plan.id);else if(reason==='close')f.starts.close();else if(reason==='remove')f.starts.forget(f.plan.id);else f.replace();
 f.plan.phase='running';assert.throws(()=>assertPlanStart(f.payload),/stopped/);
});

test('ordinary and string-spoofed IPC payloads have no internal capability',async()=>{
 for(const payload of [{},{planStart:{assert(){throw Error('Spoof');}}},{PLAN_START:{assert(){throw Error('Spoof');}}}]){
  assertPlanStart(payload);assertPlanChatIdle({...payload,conversationId:'busy'},()=>true);bindPlanStart(payload,{cancel(){assert.fail('ordinary send must not bind');}});finishPlanExecution(payload);
  const calls=[];await persistTurnStart(payload,{save:async()=>calls.push('save'),sync:async()=>calls.push('sync')});assert.deepEqual(calls,['save','sync']);
 }
 const f=fixture();assert.deepEqual(structuredClone(f.payload),{});
});

test('plan revision cannot become a live follow-up to a different active turn',()=>{
 const f=fixture(),payload={...f.payload,conversationId:'worker-chat'};
 assert.throws(()=>assertPlanChatIdle(payload,()=>true),/already running.*No follow-up/);
 assertPlanChatIdle(payload,()=>false);assertPlanChatIdle(f.payload,()=>true);
});

test('pending startup survives execution completion until caller registration settles',()=>{
 const f=fixture();finishPlanExecution(f.payload);assert.equal(f.starts.pending('plan'),true);
 assert.throws(()=>f.starts.begin(f.plan,f.step,'worker',{running:true}),/pending/);
 f.attempt.settle();assert.equal(f.starts.pending('plan'),false);
 assert.equal(f.starts.bound('plan',f.step,'worker'),false);
});

test('settling startup retains provider authority until explicit execution completion',()=>{
 const f=fixture();f.attempt.settle();assertPlanStart(f.payload);finishPlanExecution(f.payload);
 assert.throws(()=>assertPlanStart(f.payload),/stopped/);
});

test('revocation cancels only the bound execution, not a newer turn on the same chat',()=>{
 const f=fixture(),oldRun={},newRun={},active=new Map([['shared-chat',oldRun]]);let cancels=0;
 bindPlanExecution(f.payload,{conversationId:'shared-chat',run:oldRun,active,cancel:()=>{cancels++;}});
 f.attempt.settle();active.set('shared-chat',newRun);f.starts.revokePlan('plan');f.attempt.cancel();
 assert.equal(cancels,0);assert.equal(active.get('shared-chat'),newRun);assert.throws(()=>assertPlanStart(f.payload),/stopped/);
});

test('one bound execution is cancelled once even across repeated stop and close',()=>{
 const f=fixture();let cancels=0;bindPlanStart(f.payload,{cancel:()=>{cancels++;}});
 f.starts.revokeStep('plan',f.step);f.starts.revokePlan('plan');f.starts.close();f.attempt.cancel();assert.equal(cancels,1);
});

test('finished execution releases its cancellation closure but releases active binding',()=>{
 const f=fixture();let cancels=0;bindPlanStart(f.payload,{cancel:()=>{cancels++;}});f.attempt.settle();finishPlanExecution(f.payload);
 assert.equal(!!f.starts.bound('plan',f.step,'worker'),false);assert.equal(f.attempt.execution,null);f.starts.revokePlan('plan');assert.equal(cancels,0);
});

test('the entire plan is revoked before reentrant cancellation callbacks and cancellation faults',()=>{
 const f=fixture(),other=f.starts.begin(f.plan,{id:'other'},'worker',{running:true});let otherCancelled=false;
 bindPlanStart(f.payload,{cancel:()=>{assert.throws(()=>other.assert(),/stopped/);throw Error('Synthetic cancel failure');}});
 bindPlanStart({[PLAN_START]:other},{cancel:()=>{otherCancelled=true;}});f.starts.revokePlan('plan');assert.equal(otherCancelled,true);
});

test('a late binding is cancelled and rejected after revocation',()=>{
 const f=fixture();let cancels=0;f.starts.revokePlan('plan');
 assert.throws(()=>bindPlanStart(f.payload,{cancel:()=>{cancels++;}}),/stopped/);assert.equal(cancels,1);
});

test('new explicit attempt owns its key while old completion cannot clear it',()=>{
 const f=fixture();f.attempt.settle();const next=f.starts.begin(f.plan,f.step,'worker',{running:true});
 f.attempt.settle();f.attempt.finishExecution();assert.equal(f.starts.pending('plan'),true);next.assert();assert.throws(()=>f.attempt.assert(),/stopped/);
 next.settle();assert.equal(f.starts.pending('plan'),false);
});

for(const journal of [false,true])for(const boundary of ['save','sync'])test('plan stop through real '+(journal?'journal':'snapshot')+' '+boundary+' preserves saved input without provider dispatch',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-plan-stop-'));const store=new Store(dir,{journal,workspace:path.join(dir,'workspace')});
 t.after(async()=>{await store.queue?.catch(()=>{});await rm(dir,{recursive:true,force:true});});await store.init();
 const f=fixture(),chat=store.create('fixture');chat.messages.push({role:'user',content:'Synthetic accepted request'},{role:'assistant',content:''});
 const held=gate(),reached=gate();let providers=0,syncs=0;
 const pending=persistTurnStart(f.payload,{save:async()=>{await store.save({recent:true});if(boundary==='save'){reached.resolve();await held.promise;}},sync:async()=>{syncs++;reached.resolve();await held.promise;}});
 const refused=assert.rejects(pending,/stopped/);await reached.promise;f.starts.revokePlan('plan');held.resolve();await refused;
 assert.throws(()=>{assertPlanStart(f.payload);providers++;},/stopped/);assert.equal(providers,0);assert.equal(syncs,boundary==='save'?0:1);
 const reopened=new Store(dir,{journal,workspace:path.join(dir,'workspace')});await reopened.init();assert.equal(reopened.conversation(chat.id).messages[0].content,'Synthetic accepted request');
});

for(const boundary of ['save','sync'])test('startup '+boundary+' rejection keeps revocation and does not schedule a retry',async()=>{
 const f=fixture();let saves=0,syncs=0;await assert.rejects(persistTurnStart(f.payload,{save:async()=>{saves++;if(boundary==='save')throw Error('Synthetic save failure');},sync:async()=>{syncs++;throw Error('Synthetic sync failure');}}),/Synthetic/);
 f.starts.revokePlan('plan');f.attempt.settle();assert.throws(()=>assertPlanStart(f.payload),/stopped/);assert.equal(saves,1);assert.equal(syncs,boundary==='save'?0:1);
});
