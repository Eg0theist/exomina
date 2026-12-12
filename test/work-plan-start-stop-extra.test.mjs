import test from 'node:test';
import assert from 'node:assert/strict';
import {CoordinatedWorkPlans} from '../desktop/work-plan-coordinator.mjs';
import {workPlanStore} from './support/work-plan-store.mjs';
import {assertPlanStart,bindPlanStart,finishPlanExecution} from '../desktop/plan-starts.mjs';
const gate=()=>{let resolve;const promise=new Promise(yes=>{resolve=yes;});return {promise,resolve};};
const input=()=>({name:'Synthetic pause plan',goal:'Review synthetic evidence',steps:[{name:'Worker',prompt:'Read fixture',provider:'fixture',after:'independent'},{name:'Next',prompt:'Use accepted result',provider:'fixture',after:'previous'}]});
async function fixture(t,{kind='worker',stage='prepare',human=false,failAfterBind=false}={}){
 const held=gate(),reached=gate(),active=new Map(),calls=[],cancelled=[];let holding=false,bookkeeping=false,saveFault=false;
 const store=workPlanStore({conversations:[],projects:[]},async()=>{if(saveFault)throw Error('Synthetic pause save refused');if(stage==='handoff'&&holding&&bookkeeping){reached.resolve();await held.promise;}});
 const plans=new CoordinatedWorkPlans({store,providerReady:()=>true,isActive:id=>active.has(id),cancel:id=>{cancelled.push(id);active.delete(id);},send:async request=>{
  const review=request.text.includes('[WORK_PLAN_COORDINATOR]'),revision=request.text.includes('requests a revision'),matches=kind===(review?'review':revision?'revision':'worker');
  const id=request.conversationId||'child-'+(calls.length+1),run={request};calls.push({id,review,revision,request});
  if(holding&&matches&&stage==='prepare'){reached.resolve();await held.promise;}
  assertPlanStart(request);let chat=store.state.conversations.find(c=>c.id===id);if(!chat){chat={id,messages:[]};store.state.conversations.push(chat);}chat.messages.push({role:'assistant',content:review?JSON.stringify({action:'accept',reason:'Synthetic assessment',checks:['Fixture only']}):'Synthetic worker result'});
  active.set(id,run);bindPlanStart(request,{conversationId:id,cancel:()=>{if(active.get(id)===run){cancelled.push(id);active.delete(id);}}});
  if(holding&&matches&&stage==='ack'){reached.resolve();await held.promise;}
  if(holding&&matches&&failAfterBind){try{assertPlanStart(request);}catch(error){finishPlanExecution(request);throw error;}}if(holding&&matches)bookkeeping=true;return {conversationId:id};
 }});
 t.after(()=>{held.resolve();plans.close();});const p=await plans.create({...input(),...(human?{reviewMode:'human'}:{})});
 if(kind!=='worker'){await plans.run({id:p.id});for(const call of calls)finishPlanExecution(call.request);active.clear();if(kind==='revision'){p.steps[0].revisionDue=true;p.steps[0].feedback='Synthetic revision';}}
 holding=true;const pending=human?plans.start({id:p.id,stepId:p.steps[0].id}):kind==='worker'?plans.run({id:p.id}):plans.pump(p.id);
 // Capture the rejection before releasing a held manual start.
 const settled=pending.then(value=>({value}),error=>({error}));await reached.promise;
 return {p,plans,active,calls,cancelled,store,release:held.resolve,settled,failSave:()=>{saveFault=true;},clearFault:()=>{saveFault=false;}};
}

for(const kind of ['worker','review','revision'])for(const action of ['pause','close'])test(action+' revokes '+kind+' while its active child acknowledgement is held',async t=>{
 const f=await fixture(t,{kind,stage:'ack'}),count=f.calls.length;assert.equal(f.active.size,1);
 if(action==='pause')await f.plans.pause({id:f.p.id});else f.plans.close();
 assert.equal(f.active.size,0,'bound child cancelled before acknowledgement');assert.equal(f.cancelled.length,1);
 f.release();await f.settled;assert.equal(f.active.size,0);assert.equal(f.calls.length,count,'no dependent or duplicate');assert.equal(f.cancelled.length,1);
});

for(const kind of ['worker','review','revision'])test('pause-save failure still revokes pending '+kind+' startup',async t=>{
 const f=await fixture(t,{kind});f.failSave();await assert.rejects(f.plans.pause({id:f.p.id}),/save refused/);f.clearFault();f.release();await f.settled;
 assert.equal(f.active.size,0);assert.equal(f.calls.length,kind==='worker'?1:2);assert.equal(f.p.phase,'paused');
});

for(const kind of ['worker','review'])test('pending '+kind+' handoff cannot be removed or resumed after pause',async t=>{
 const f=await fixture(t,{kind,stage:'handoff'});const count=f.calls.length;
 // Persistence is intentionally held only for startup bookkeeping; stop save proceeds.
 const original=f.store.save;f.store.save=async()=>{};await f.plans.pause({id:f.p.id});f.store.save=original;
 await assert.rejects(f.plans.remove({id:f.p.id}),/Stop/);await assert.rejects(f.plans.run({id:f.p.id}),/pending/);
 f.release();await f.settled;assert.equal(f.calls.length,count);assert.equal(f.active.size,0);assert.equal(f.plans.planStarts.pending(f.p.id),false);
});

test('only explicit resume starts work proven withdrawn before activation',async t=>{
 const f=await fixture(t);await f.plans.pause({id:f.p.id});f.release();await f.settled;const count=f.calls.length;
 assert.equal(f.p.steps[0].attempted,undefined);await f.plans.run({id:f.p.id});assert.equal(f.calls.length,count+1);assert.equal(f.p.phase,'running');
});

test('human Stop revokes a step before its pending sender obtains an ID',async t=>{
 const f=await fixture(t,{human:true});await f.plans.stop({id:f.p.id,stepId:f.p.steps[0].id});f.release();const result=await f.settled;
 assert.match(result.error.message,/stopped/);assert.equal(f.active.size,0);assert.equal(f.calls.length,1);assert.equal(f.p.steps[0].attempted,undefined);await f.plans.start({id:f.p.id,stepId:f.p.steps[0].id});assert.equal(f.calls.length,2);
});

test('forgetting a linked source revokes prepared starts before awaiting persistence',async t=>{
 const f=await fixture(t);f.p.source={conversationId:'source',title:'Synthetic source',text:'Fixture'};
 await f.plans.forgetChat('source');f.release();await f.settled;assert.equal(f.active.size,0);assert.equal(f.p.source,undefined);assert.equal(f.p.phase,'paused');assert.equal(f.calls.length,1);
});

test('a late acknowledgement cannot cancel a newer turn on the revision chat',async t=>{
 const f=await fixture(t,{kind:'revision',stage:'ack'});const id=f.calls.at(-1).id;
 await f.plans.pause({id:f.p.id});const newer={owner:'new independent user turn'};f.active.set(id,newer);
 f.release();await f.settled;assert.equal(f.active.get(id),newer);assert.equal(f.cancelled.length,1);
});

for(const human of [false,true])test('explicit '+(human?'Stop':'Pause')+' cancels a manually continued child after its original execution finished',async t=>{
 const f=await fixture(t,{human,stage:'ack'});f.release();await f.settled;const call=f.calls.at(-1),id=call.id;
 finishPlanExecution(call.request);f.active.set(id,{owner:'explicitly continued child'});
 if(human)await f.plans.stop({id:f.p.id,stepId:f.p.steps[0].id});else await f.plans.pause({id:f.p.id});
 assert.equal(f.active.has(id),false);assert.equal(f.cancelled.at(-1),id);
});

for(const kind of ['worker','review'])test('revoked '+kind+' retains its activated chat after turn admission fails before acknowledgement',async t=>{
 const f=await fixture(t,{kind,stage:'ack',failAfterBind:true}),id=f.calls.at(-1).id;
 await f.plans.pause({id:f.p.id});f.release();await f.settled;
 assert.equal(kind==='review'?f.p.steps[0].review.conversationId:f.p.steps[0].conversationId,id);
 assert.ok(f.store.state.conversations.some(c=>c.id===id));assert.equal(f.active.size,0);
 if(kind==='worker')assert.equal(f.p.steps[0].requestUncertain,true);assert.equal(f.p.phase,'paused');
});
test('human recovery retains the activated chat when cancellation rejects unacknowledged admission',async t=>{
 const f=await fixture(t,{human:true,stage:'ack',failAfterBind:true}),id=f.calls.at(-1).id;
 await f.plans.stop({id:f.p.id,stepId:f.p.steps[0].id});f.release();const result=await f.settled;
 assert.match(result.error.message,/stopped/);assert.equal(f.p.steps[0].conversationId,id);assert.equal(f.p.steps[0].attempted,true);assert.equal(f.active.size,0);
});
