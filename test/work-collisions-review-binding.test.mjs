import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {CoordinatedWorkPlans} from '../desktop/work-plan-coordinator.mjs';
import {workPlanStore} from './support/work-plan-store.mjs';

async function fixture(taskWorkspaces){
 const root=await mkdtemp(path.join(os.tmpdir(),'collision-binding-')),calls=[],store=workPlanStore({conversations:[],workflowRuns:[]});
 const c=new CoordinatedWorkPlans({store,recoveryDirectory:root,taskWorkspaces,providerReady:()=>true,isActive:()=>false,send:async r=>{calls.push(r);const id='review'+calls.length;store.state.conversations.push({id,messages:[{role:'assistant',content:'result'}]});return {conversationId:id};}});
 const p=await c.create({name:'p',goal:'g',steps:[{name:'a',prompt:'a',provider:'codex',after:'independent',writeScope:['src/**']},{name:'b',prompt:'b',provider:'codex',after:'independent',writeScope:['docs']}]});
 for(const [step,id] of [[p.steps[0],'w1'],[p.steps[1],'w2']]){step.conversationId=id;step.attempted=true;store.state.conversations.push({id,messages:[{role:'assistant',content:'result of '+id}]});}
 p.phase='running';
 return {root,c,p,calls,done:async()=>{c.close();await rm(root,{recursive:true,force:true});}};
}

test('steps in managed coding workspaces report their changed files, and an overlap reaches the review',async()=>{
 const changed={w1:[{path:'src/a.mjs'}],w2:[{path:'src/a.mjs'}]};
 const f=await fixture({status:id=>changed[id]?{id}:null,changedPaths:async id=>changed[id]});
 try{
  await f.c.launchReview(f.p,f.p.steps[0]);
  assert.deepEqual(f.p.steps[0].changedPaths.map(item=>item.path),['src/a.mjs']);
  assert.doesNotMatch(f.calls[0].text,/File collision warning/);
  await f.c.launchReview(f.p,f.p.steps[1]);
  assert.ok(f.p.collisions.some(record=>record.kind==='overlap'));
  assert.ok(f.p.collisions.some(record=>record.kind==='out_of_scope'));
  assert.match(f.calls[1].text,/File collision warning/);
 }finally{await f.done();}
});

test('a step outside a managed workspace claims nothing, and a failed file check never blocks the review',async()=>{
 const none=await fixture({status:()=>null,changedPaths:async()=>{throw Error('must not be called');}});
 try{await none.c.launchReview(none.p,none.p.steps[0]);assert.equal(none.p.steps[0].changedPaths,undefined);assert.equal((none.p.collisions||[]).length,0);assert.equal(none.calls.length,1);}finally{await none.done();}
 const broken=await fixture({status:id=>({id}),changedPaths:async()=>{throw Error('git unavailable');}});
 try{await broken.c.launchReview(broken.p,broken.p.steps[0]);assert.equal(broken.calls.length,1);assert.ok(broken.p.events.some(event=>event.kind==='changed files unavailable'&&/git unavailable/.test(event.detail)));}finally{await broken.done();}
});
