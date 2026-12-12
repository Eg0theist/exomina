import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Rnd,rndSpec,rndPrompt,rndScale,rndStallLimit,rndTaskUpdate,rndIntegrationDue,RND_STALL_STEPS,RND_INTEGRATE_PROJECTS,RND_DEFAULTS} from '../desktop/rnd.mjs';
import {RequestGuard,RequestLimitError} from '../desktop/request-guard.mjs';

const input={name:'Improve this project',objective:'Find useful improvements and test them.',sourceFolder:'C:/projects/source',provider:'codex'};
const base={id:'p',...input,workspace:'C:/candidate',stepMinutes:45,steps:[]};
const done=title=>({id:title,title,area:'x',status:'done',nature:'requested',steps:1});

function assertCheckpointPlan(prompt){
  assert.ok(prompt.includes(`checkpoint task record's "plan" field`));
  assert.ok(prompt.includes('A separate plan file is optional unless the task expressly requires one.'));
  assert.ok(prompt.includes('Required evidence still needs its checks and approvals. Existing refusals still apply.'));
}

test('a brief works on projects unless it is set to fixes, and a save point may be up to three hours',()=>{
  assert.equal(RND_DEFAULTS.scale,'projects');
  assert.equal(rndSpec(input).scale,'projects');
  assert.equal(rndSpec({...input,scale:'fixes'}).scale,'fixes');
  assert.equal(rndScale({}),'projects','briefs saved before the choice existed are projects');
  assert.throws(()=>rndSpec({...input,scale:'everything'}));
  assert.equal(rndSpec({...input,stepMinutes:180}).stepMinutes,180);
  assert.throws(()=>rndSpec({...input,stepMinutes:181}));
});

test('a project selection asks for multi-step work with a plan and states that only the reserve limits usage',()=>{
  const projects=rndPrompt(base,{id:'s'},0),fixes=rndPrompt({...base,scale:'fixes'},{id:'s'},0);
  assert.match(projects,/Task size for this brief: projects/);
  assert.match(projects,/no allowance limit per task or per step/);
  assert.match(projects,/checks before every tool call/);
  assert.match(projects,/numbered milestones/);
  assert.ok(projects.includes('Before building, set the milestones in the conversation.'));
  assertCheckpointPlan(projects);
  assert.doesNotMatch(fixes,/Task size for this brief: projects/);
  assert.doesNotMatch(fixes,/A separate plan file is optional/);
  assert.match(fixes,/ambitious work is welcome/);
});

test('a project keeps its plan in the task record across checkpoints and gets more room before it is parked',()=>{
  const plan='1. Measure (done: 42 ms). 2. Compare the new index. 3. Check migration.';
  const report='[RND_TASK]'+JSON.stringify({title:'Rebuild search',area:'search',status:'continue',doneWhen:'All fixture checks pass.',baseline:'42 ms.',plan})+'[/RND_TASK]';
  const controller=new Rnd({store:{state:{}},now:()=>0});
  const program={...base,tasks:[]};
  controller.applyTask(program,{id:'first',report},rndTaskUpdate(report));
  const restored=JSON.parse(JSON.stringify(program));
  const [task]=restored.tasks;
  assert.equal(task.plan,plan);
  const prompt=rndPrompt(restored,{id:'next'},0);
  assert.ok(prompt.includes(plan));
  assertCheckpointPlan(prompt);
  assert.match(prompt,/This is a project/);
  assert.match(prompt,/done check itself stays fixed/);
  assert.match(prompt,new RegExp(`after ${rndStallLimit(base)} such steps`));
  assert.ok(rndStallLimit(base)>RND_STALL_STEPS);
  assert.equal(rndStallLimit({scale:'fixes'}),RND_STALL_STEPS);
  const unplanned=rndPrompt({...restored,tasks:[{...task,plan:''}]},{id:'next'},0);
  assert.match(unplanned,/No plan is recorded yet/);
  assert.ok(unplanned.includes('Set the milestones in the conversation before building.'));
  assertCheckpointPlan(unplanned);
});

test('finished projects are checked together after two, not eight',()=>{
  const tasks=Array.from({length:RND_INTEGRATE_PROJECTS},(_,index)=>done('t'+index)),adoption={files:[{path:'src/a.js'}]};
  assert.equal(rndIntegrationDue({...base,tasks,adoption,integratedAtClosed:0}),true);
  assert.equal(rndIntegrationDue({...base,scale:'fixes',tasks,adoption,integratedAtClosed:0}),false);
});

test('R&D requests are counted but not refused by the background request limit; other kinds still are',async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'rnd-scale-'));
  try{
    const guard=await new RequestGuard({file:path.join(dir,'request-guard.json'),getLimits:()=>({background:{hour:2,day:2}}),writeDelay:0}).init();
    for(let i=0;i<50;i++)guard.check({provider:'codex',kind:'rnd'});
    assert.equal(guard.view().used.codex.rnd.day,50);
    guard.check({provider:'codex',kind:'background'});guard.check({provider:'codex',kind:'background'});
    assert.throws(()=>guard.check({provider:'codex',kind:'background'}),RequestLimitError);
    guard.check({provider:'codex',kind:'rnd'});
    await guard.close();
    const again=await new RequestGuard({file:path.join(dir,'request-guard.json'),getLimits:()=>({background:{hour:2,day:2}})}).init();
    assert.equal(again.view().used.codex.rnd.day,51,'counts survive a restart');
    assert.throws(()=>again.check({provider:'codex',kind:'background'}),RequestLimitError);
    await again.close();
  }finally{await rm(dir,{recursive:true,force:true});}
});
