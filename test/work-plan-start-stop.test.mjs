import test from 'node:test';
import assert from 'node:assert/strict';
import {CoordinatedWorkPlans} from '../desktop/work-plan-coordinator.mjs';
import {workPlanStore} from './support/work-plan-store.mjs';
import {assertPlanStart,bindPlanStart} from '../desktop/plan-starts.mjs';

const input=()=>({name:'Synthetic lifecycle plan',goal:'Inspect synthetic evidence',steps:[
 {name:'Investigate',prompt:'Read fixture evidence',provider:'fixture',after:'independent'},
 {name:'Synthesis',prompt:'Summarize accepted evidence',provider:'fixture',after:'previous'}]});
const turn=()=>new Promise(resolve=>setImmediate(resolve));
const gate=()=>{let resolve;const promise=new Promise(yes=>{resolve=yes;});return {promise,resolve};};
async function fixture(t,{review=false,stage='prepare',revision=false}={}){
 const store=workPlanStore({conversations:[],projects:[]}),active=new Set(),sent=[],activated=[],cancels=[];
 const held=gate(),reached=gate();let sequence=0;
 const plans=new CoordinatedWorkPlans({store,providerReady:()=>true,isActive:id=>active.has(id),
  cancel:id=>{cancels.push(id);active.delete(id);},send:async request=>{
   const isReview=request.text.includes('[WORK_PLAN_COORDINATOR]'),id='synthetic-'+(++sequence);
   sent.push({id,review:isReview});
   if(stage==='prepare'&&isReview===review){reached.resolve();await held.promise;}
   assertPlanStart(request);
   store.state.conversations.push({id,messages:[{role:'assistant',content:isReview?JSON.stringify({action:'accept',reason:'Synthetic evidence checked.',checks:['Controlled fixture only.']}):'Synthetic worker result'}]});
   active.add(id);bindPlanStart(request,{conversationId:id,cancel:()=>{if(active.has(id)){cancels.push(id);active.delete(id);}}});activated.push(id);if(stage==='ack'&&isReview===review){reached.resolve();await held.promise;}return {conversationId:id};
  }});
 t.after(()=>{held.resolve();plans.close();});const plan=await plans.create(input());
 // A finished worker allows the next pump to prepare a coordinator.
 if(review||revision){await plans.run({id:plan.id});active.clear();}if(revision){plan.steps[0].revisionDue=true;plan.steps[0].feedback='Synthetic correction';}
 const pending=review||revision?plans.pump(plan.id):plans.run({id:plan.id});await reached.promise;
 return {store,plans,plan,active,sent,activated,cancels,pending,release:held.resolve};
}

for(const review of [false,true]){
 test('pausing during '+(review?'coordinator':'worker')+' preparation prevents late activation',async t=>{
  const f=await fixture(t,{review});await f.plans.pause({id:f.plan.id});const before=f.activated.length;
  f.release();await f.pending;await turn();
  t.diagnostic(JSON.stringify({review,activatedAfterPause:f.activated.length-before,active:f.active.size,cancels:f.cancels.length}));
  assert.equal(f.activated.length,before,'a returned pause must revoke startup before activation');
  assert.equal(f.active.size,0);
 });
 test('closing during '+(review?'coordinator':'worker')+' preparation fences activation',async t=>{
  const f=await fixture(t,{review});f.plans.close();f.release();await f.pending;await turn();
  t.diagnostic(JSON.stringify({review,activeAfterClose:f.active.size,cancels:f.cancels.length}));
  assert.equal(f.active.size,0,'closed controller must not leave a late child active');
 });
}

test('a paused plan cannot be removed while coordinator startup remains unresolved',async t=>{
 const f=await fixture(t,{review:true});await f.plans.pause({id:f.plan.id});
 const removal=await Promise.allSettled([f.plans.remove({id:f.plan.id})]);
 f.release();await f.pending;
 t.diagnostic(JSON.stringify({removed:!f.store.state.workPlans.includes(f.plan),pendingReview:!!f.plan.steps[0].review}));
 assert.equal(removal[0].status,'rejected');assert.ok(f.store.state.workPlans.includes(f.plan));
});
