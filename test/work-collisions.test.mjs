import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile,mkdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {normalizeScope,scopeContains,collisions} from '../desktop/work-collisions.mjs';
import {CoordinatedWorkPlans} from '../desktop/work-plan-coordinator.mjs';
import {workPlanStore} from './support/work-plan-store.mjs';
import {TaskWorkspaces} from '../desktop/task-workspaces.mjs';
const exec=promisify(execFile);
const temp=()=>mkdtemp(path.join(os.tmpdir(),'collision-test-'));
function fixture(root){const calls=[],store=workPlanStore({conversations:[],workflowRuns:[]});
 const c=new CoordinatedWorkPlans({store,recoveryDirectory:root,providerReady:()=>true,isActive:()=>false,send:async r=>{calls.push(r);const id='chat'+calls.length;store.state.conversations.push({id,messages:[{role:'assistant',content:'result'}]});return {conversationId:id};}});
 return {c,store,calls};
}
async function plan(c){return c.create({name:'p',goal:'g',steps:[{name:'a',prompt:'a',provider:'codex',after:'independent',writeScope:['src/**']},{name:'b',prompt:'b',provider:'codex',after:'independent',writeScope:['src']},{name:'integrate',prompt:'review',provider:'codex',after:'all',writeScope:[]}]});}
test('scope normalization rejects escapes and matches bounded prefixes and globs',()=>{
 assert.deepEqual(normalizeScope(['./src\\a','src/a']),['src/a']);
 for(const v of ['/abs','C:\\abs','../a','a/../b','\\\\host\\share'])assert.throws(()=>normalizeScope([v]));
 assert.ok(scopeContains(['src/**/*.mjs'],'src/a.mjs'));assert.ok(scopeContains(['src/**/*.mjs'],'src/a/b.mjs'));assert.ok(!scopeContains(['src'],'src2/a'));
 const records=collisions([{id:'a',writeScope:['src'],changedPaths:[{path:'elsewhere'}]},{id:'b',writeScope:['elsewhere']}]);
 assert.equal(records[0].kind,'out_of_scope');assert.equal(records[1].kind,'overlap');
});
test('two outcomes collide before integration, review must acknowledge exact warning, duplicate events do nothing',async()=>{
 const root=await temp();try{const {c,store,calls}=fixture(root),p=await plan(c),[a,b,i]=p.steps;
 for(const s of [a,b])await c.recordWorkerOutcome({id:p.id,stepId:s.id,eventId:s.id,changedPaths:[{path:'src/a.mjs'}]});
 assert.equal(p.collisions[0].kind,'overlap');assert.equal(await c.recordWorkerOutcome({id:p.id,stepId:a.id,eventId:a.id,changedPaths:[]}),false);assert.equal(a.changedPaths.length,1);
 a.accepted=b.accepted={text:'done'};p.phase='running';await assert.rejects(c.launchWorker(p,i),/acknowledge/);assert.equal(calls.length,0);
 delete a.accepted;a.conversationId='worker';store.state.conversations.push({id:'worker',messages:[{role:'assistant',content:'result'}]});
 await c.launchReview(p,a);assert.match(calls[0].text,/File collision warning/);const review=store.state.conversations.at(-1);
 review.messages[0].content=JSON.stringify({action:'accept',reason:'checked',checks:['read diff']});
 await assert.rejects(c.applyReview(p,a),/acknowledge/);assert.equal(a.accepted,undefined);
 review.messages[0].content=JSON.stringify({action:'accept',reason:'checked',checks:['read diff'],collisionAcknowledgement:c.collisionSignature(p)});
 await c.applyReview(p,a);await c.launchWorker(p,i);assert.equal(calls.length,2);c.close();
 }finally{await rm(root,{recursive:true,force:true});}
});
test('failed work manifest survives; unknown and sending effects block replacement without replay; current scope enters prompt',async()=>{
 const root=await temp();try{const {c,store,calls}=fixture(root),p=await plan(c),s=p.steps[0];
 const effect={id:'effect',taskId:s.id,delivery:{status:'sending'}};store.state.workflowRuns.push(effect);
 await c.recordWorkerOutcome({id:p.id,stepId:s.id,eventId:'failed',failed:true,workspace:root,changedPaths:[{path:'src/a'}],report:'inspect partial result'});
 const file=path.join(root,createHash('sha256').update(s.id).digest('hex')+'.json');
 assert.equal(JSON.parse(await readFile(file,'utf8')).lastReport,'inspect partial result');
 for(const status of ['sending','unknown']){effect.delivery.status=status;await assert.rejects(c.prepareReplacement({id:p.id,stepId:s.id}),{stopReason:'uncertain_effect'});}
 assert.equal(calls.length,0);assert.equal(effect.delivery.status,'unknown');
 effect.delivery={status:'confirmed',receipt:{type:'human_report',resolution:'delivered',evidence:'checked recipient'}};
 s.writeScope=['src/narrow'];await c.prepareReplacement({id:p.id,stepId:s.id});p.phase='running';await c.launchWorker(p,s);
 assert.match(calls[0].text,/src\/narrow/);assert.match(calls[0].text,/inspect partial result/);assert.equal(effect.delivery.status,'confirmed');c.close();
 }finally{await rm(root,{recursive:true,force:true});}
});
test('managed git changes include committed, dirty, deleted and untracked paths; unresolved recovery prevents clean cleanup',async()=>{
 const root=await temp();try{const repository=path.join(root,'repo');await mkdir(repository);const git=args=>exec('git',args,{cwd:repository,windowsHide:true});
 await git(['init']);await git(['config','core.autocrlf','false']);await writeFile(path.join(repository,'a'),'base');await writeFile(path.join(repository,'deleted'),'base');await git(['add','.']);await git(['-c','user.name=Test','-c','user.email=test@example.invalid','commit','-m','base']);
 const chat={id:'chat'},manager=new TaskWorkspaces({root:path.join(root,'tasks'),getChat:()=>chat,getWorkspace:()=>repository,save:async()=>{},approve:async()=>true});
 const w=await manager.create('chat');await writeFile(path.join(w.folder,'a'),'changed');await writeFile(path.join(w.folder,'new'),'new');await rm(path.join(w.folder,'deleted'));
 const changes=await manager.changedPaths('chat');assert.deepEqual(changes.map(c=>c.path),['a','deleted','new']);assert.match(changes[0].sha256,/^[a-f0-9]{64}$/);assert.equal(changes[1].sha256,undefined);
 await manager.retainFailure('chat',{taskId:'task',report:'partial'});
 await exec('git',['add','.'],{cwd:w.folder});await exec('git',['-c','user.name=Test','-c','user.email=test@example.invalid','commit','-m','partial'],{cwd:w.folder});
 assert.equal((await manager.changedPaths('chat')).length,3);
 await assert.rejects(manager.remove('chat'),/Unresolved recovery/);assert.equal(await readFile(path.join(w.folder,'a'),'utf8'),'changed');
 await manager.resolveRecovery('chat');await manager.remove('chat');assert.equal(chat.taskWorkspace,undefined);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('coordinator distinguishes request limits, unavailable providers and explicit permission refusals',async()=>{
 for(const reason of ['limit_reached','provider_failure','permission_refused']){
 const {c}=fixture('unused'),p=await plan(c);if(reason==='limit_reached')p.requestCount=p.maxRequests;else if(reason==='provider_failure')c.providerReady=()=>false;else c.send=async()=>{throw Object.assign(Error('permission refused'),{code:'PERMISSION_DENIED'});};
 await c.run({id:p.id});assert.equal(p.phase,'paused');assert.equal(p.stopReason,reason);c.close();
 }
});
