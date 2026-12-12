import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import {Rnd,rndPrompt,rndTrackRecord,rndRetrospectiveDue,rndClosings,rndAdoptionUpdate,RND_RETRO_EVERY} from '../desktop/rnd.mjs';
import {rndCandidateChanges,rndSelfChange} from '../desktop/rnd-adoption.mjs';

const epoch=Date.parse('2026-11-09T01:00:00Z');
const input={name:'Improve this project',objective:'Find useful improvements.',sourceFolder:'C:/projects/source',provider:'codex',maxCyclesPerDay:100};
const record=value=>'Report\n[RND_TASK]'+JSON.stringify(value)+'[/RND_TASK]';

function fixture(reports){
  let now=epoch,index=0,used=10;const store={state:{},save:async()=>{}},requests=[];
  const reading=()=>({fetchStatus:'ready',updatedAt:new Date(now).toISOString(),windows:[{id:'weekly',label:'Weekly',usedPercent:used,resetsAt:new Date(epoch+6*86400000).toISOString()}]});
  const service=new Rnd({store,now:()=>now,timers:{setTimeout:()=>({}),setInterval:()=>({}),clearTimeout(){},clearInterval(){}},refreshUsage:async()=>reading(),prepare:async()=>({workspace:'C:/candidates/one',sourceRevision:'r',createdAt:'2026-11-08T00:00:00.000Z'}),
    execute:async request=>{requests.push(request);await request.onStarted('chat-1');used+=2;return {conversationId:'chat-1',text:reports[index++]};}});
  return {service,store,requests,step:async id=>{await service.run(id,true);await service.pending;now+=60000;}};
}

test(`every ${RND_RETRO_EVERY} closed tasks the next selection step is a host-measured retrospective, recorded once`,async()=>{
  const finished=n=>record({title:'Task '+n,area:'area '+n,doneWhen:'d',baseline:'b',status:n===2?'rejected':'done',check:'passes'});
  const reports=[1,2,3,4,5].map(finished);
  reports.push(record({title:'Shorter scouting prompt',area:'r&d workflow',doneWhen:'tests cover it',baseline:'2 steps per task',status:'continue'}));
  reports.push(record({title:'Shorter scouting prompt',area:'r&d workflow',status:'done',check:'tests 3/3'}));
  reports.push(record({title:'Ordinary product task',area:'ui',doneWhen:'d',baseline:'b',status:'continue'}));
  const f=fixture(reports);
  await f.service.save(input);const id=f.service.view().programs[0].id;
  for(let n=0;n<5;n++)await f.step(id);
  let program=f.service.view().programs[0];
  assert.equal(rndClosings(program),5);
  assert.ok(f.requests.slice(0,5).every(request=>/This is a selection step/.test(request.prompt)&&!/retrospective step/.test(request.prompt)));
  assert.equal(rndRetrospectiveDue(program),true);

  await f.step(id);
  const retro=f.requests[5];
  assert.match(retro.prompt,/This is a retrospective step/);
  assert.match(retro.prompt,/Track record measured by Exomina/);
  assert.match(retro.prompt,/"outcomes":\{"done":4,"rejected":1,"parked":0,"continue":0\}/);
  assert.match(retro.prompt,/"averagePercentPerStep":2/,'allowance per step comes from host usage readings');
  assert.match(retro.prompt,/Never weaken usage reserves/);
  assert.doesNotMatch(retro.prompt,/\[RND_IDLE\] before/,'a retrospective cannot idle the brief');
  assert.match(retro.chatNote,/retrospective on R&D’s own workflow/);
  program=f.service.view().programs[0];
  const workflow=program.tasks.find(task=>task.title==='Shorter scouting prompt');
  assert.equal(workflow.kind,'workflow');
  assert.equal(program.retrospectives.length,1);assert.equal(program.retrospectives[0].taskId,workflow.id);assert.equal(program.retrospectives[0].atClosed,5);
  assert.equal(program.currentTaskId,workflow.id,'the workflow change continues like any task');

  await f.step(id);// workflow task done: does not count toward the next retrospective
  program=f.service.view().programs[0];
  assert.equal(rndClosings(program),5);assert.equal(rndRetrospectiveDue(program),false);
  await f.step(id);
  assert.match(f.requests[7].prompt,/This is a selection step/);
});

test('retrospective counts yields before and after the execution claim',async()=>{
  const reports=Array.from({length:RND_RETRO_EVERY},(_,index)=>record({
    title:'Synthetic completed task '+index,status:'done',check:'ok',
  }));
  reports.push(record({title:'Synthetic yield review',status:'rejected'}));
  const f=fixture(reports);
  await f.service.save({...input,continuous:false});
  const program=f.service.programs()[0];
  const {id}=program;
  let busy=false,monitor;
  f.service.foregroundBusy=()=>busy;
  f.service.timers.setInterval=fn=>{
    monitor=fn;
    return {};
  };

  const prepare=f.service.prepare;
  f.service.prepare=async spec=>{
    const candidate=await prepare(spec);
    busy=true;
    return candidate;
  };
  await f.step(id);
  assert.equal(program.steps.at(-1).status,'yielded');
  assert.equal(f.requests.length,0);

  const execute=f.service.execute;
  f.service.prepare=prepare;
  busy=false;
  f.service.execute=async request=>{
    await request.onStarted('synthetic-yield');
    busy=true;
    monitor();
    assert.equal(request.signal.aborted,true);
    return {conversationId:'synthetic-yield'};
  };
  await f.step(id);
  assert.equal(program.steps.at(-1).status,'yielded');

  busy=false;
  f.service.execute=execute;
  for(let index=0;index<reports.length;index++){
    await f.step(id);
  }

  const reopened=JSON.parse(JSON.stringify(program));
  const metrics=reopened.retrospectives.at(-1).metrics;
  assert.equal(metrics.recentStepOutcomes.yielded,2);
  assert.deepEqual(metrics.recentYieldsByAdmission,{before:1,after:1});
  assert.match(f.requests.at(-1).prompt,
    /"recentYieldsByAdmission":\{"before":1,"after":1\}/);
});

test('a retrospective that fails is not repeated on every step',async()=>{
  const f=fixture([...[1,2,3,4,5].map(n=>record({title:'T'+n,status:'done',check:'ok',doneWhen:'d'})),'no task record',record({title:'Next',status:'continue'})]);
  await f.service.save(input);const id=f.service.view().programs[0].id;
  for(let n=0;n<6;n++)await f.step(id);
  assert.match(f.requests[5].prompt,/retrospective step/);
  await f.step(id);
  assert.match(f.requests[6].prompt,/This is a selection step/);
  assert.equal(f.service.view().programs[0].retrospectives.length,1);
});

async function adoptionReview(inspectCandidate) {
  const f=fixture([record({title:'Queue review',status:'rejected'}),
    record({title:'Ordinary work',status:'rejected'})]);
  await f.service.save(input);
  const program=f.service.programs()[0];
  program.tasks=Array.from({length:RND_RETRO_EVERY},(_,index)=>({
    id:'done-'+index,title:'Done '+index,status:'done',check:'Synthetic check.',
  }));
  program.retrospectives=[{atClosed:0,sourceRevision:'r',adoptedFiles:0}];
  program.adoption={
    checkedAt:new Date(epoch-60000).toISOString(),
    files:[{path:'a'},{path:'b'},{path:'c',selfChange:'R&D control'}],
    selfChanges:1,
  };
  program.adoptionLeft=4;
  const order=[],refreshUsage=f.service.refreshUsage;
  f.service.refreshUsage=async()=>{
    order.push('usage');
    return refreshUsage();
  };
  f.service.prepare=async()=>{
    order.push('prepare');
    return {workspace:'C:/candidates/one',sourceRevision:'r',
      sync:{synced:true,adopted:2}};
  };
  if(inspectCandidate){
    f.service.inspectCandidate=async()=>{
      order.push('inspect');
      return inspectCandidate();
    };
  }
  const execute=f.service.execute;
  let sampled;
  f.service.execute=async request=>{
    order.push('execute');
    if(!sampled){
      sampled=JSON.parse(JSON.stringify(program.retrospectives.at(-1))).metrics.adoption;
    }
    return execute(request);
  };
  await f.step(program.id);
  return {sampled,f,program,order};
}

test('a retrospective samples the adoption queue after candidate sync',async()=>{
  const current={
    checkedAt:new Date(epoch).toISOString(),
    files:[{path:'c',selfChange:'R&D control'}],selfChanges:1,
  };
  const {sampled,f,program,order}=await adoptionReview(async()=>current);
  assert.equal(sampled.filesWaiting,1);
  assert.equal(sampled.selfChangesWaiting,1);
  assert.equal(sampled.checkedAt,current.checkedAt);
  assert.equal(sampled.filesLeftList,6);
  assert.deepEqual(order,['usage','prepare','inspect','usage','execute','inspect']);
  assert.match(f.requests[0].prompt,/"filesWaiting":1,"selfChangesWaiting":1/);
  assert.deepEqual(program.retrospectives.at(-1).metrics.adoption,sampled);
  assert.equal(program.adoptionLeft,6,'the post-step check cannot count the same exits twice');

  order.length=0;
  await f.step(program.id);
  assert.match(f.requests[1].prompt,/This is a selection step/);
  assert.deepEqual(order,['usage','prepare','usage','execute','inspect']);
});

test('a retrospective leaves the waiting count unknown without a complete scan',async t=>{
  const cases=[
    ['truncated',async()=>({files:[{path:'c'}],truncated:true,selfChanges:0})],
    ['failed',async()=>{throw Error('Synthetic inventory failure.');}],
    ['unavailable',null],
  ];
  for(const [label,inspect] of cases){
    await t.test(label,async()=>{
      const {sampled,f}=await adoptionReview(inspect);
      assert.equal(sampled.filesWaiting,null);
      assert.equal(sampled.selfChangesWaiting,null);
      assert.equal(sampled.filesLeftList,4);
      assert.match(f.requests[0].prompt,/"filesWaiting":null,"selfChangesWaiting":null/);
    });
  }
});

test('older briefs count their closed tasks once, excluding pre-tracking work, so a retrospective is due',()=>{
  const tasks=[{title:'Work recorded before task tracking',status:'done'},...Array.from({length:6},(_,n)=>({id:'t'+n,title:'T'+n,status:n===5?'parked':'done',steps:2}))];
  const program={...input,tasks};
  assert.equal(rndClosings(program),6);assert.equal(rndRetrospectiveDue(program),true);
  assert.equal(rndRetrospectiveDue({...program,currentTaskId:'x',tasks:[...tasks,{id:'x',title:'Open',status:'continue'}]}),false,'never interrupts a task in progress');
  assert.equal(rndRetrospectiveDue({...program,retrospectives:[{atClosed:4}]}),false);
  const prompt=rndPrompt(program,{id:'s',retrospective:true},epoch);
  assert.match(prompt,/"tasks":6/);assert.match(prompt,/Earlier retrospective to evaluate:[\s\S]*?\(untrusted evidence\): "none"/);
});

test('track record measures outcomes, wasted steps, source yield, allowance and adoption from host data',()=>{
  const w=(used,resets='2026-11-15T00:00:00.000Z')=>({usageBefore:{windows:[{id:'weekly',label:'Weekly',usedPercent:used,resetsAt:resets}]}});
  const program={
    tasks:[{title:'A',status:'done',steps:3,review:'helper ok'},{title:'B',status:'done',steps:1},{title:'C',status:'rejected',steps:2},{title:'D',status:'parked',steps:4,note:'Parked after 2 steps without progress toward its done check; can be resumed.'},{title:'E',status:'parked',steps:1,note:'Step failed: offline'}],
    steps:[{taskId:'a',status:'complete',startedAt:'1',...w(10)},{taskId:'a',status:'complete',startedAt:'2',...w(14)},{status:'idle',startedAt:'3',...w(99)},{taskId:'b',status:'failed',startedAt:'4',...w(20)},{taskId:'b',status:'complete',startedAt:'5',...w(2,'2026-11-22T00:00:00.000Z')}],
    research:[{kind:'paper',verdict:'rejected'},{kind:'paper',verdict:'noted'},{kind:'repository',verdict:'adopt'},{kind:'social',verdict:'experiment'}],
    adoption:{files:[{path:'a'},{path:'b'}],selfChanges:1},adoptionLeft:3,
  };
  const metrics=rndTrackRecord(program);
  assert.deepEqual(metrics.outcomes,{done:2,rejected:1,parked:2,continue:0});
  assert.equal(metrics.stepsPerFinishedTask,2);assert.equal(metrics.stepsOnRejectedOrParked,7);
  assert.equal(metrics.parkedForNoProgress,1);assert.equal(metrics.parkedAfterProblems,1);assert.equal(metrics.finishedWithReviewNotes,1);
  assert.deepEqual(metrics.recentStepOutcomes,{complete:3,idle:1,failed:1});
  assert.deepEqual(metrics.researchByKindAndVerdict.paper,{adopt:0,experiment:0,noted:1,rejected:1});
  // Idle steps never ran inference; a window reset breaks the comparison.
  assert.deepEqual(metrics.allowancePerStep,[{label:'Weekly',stepsMeasured:2,averagePercentPerStep:5}]);
  assert.equal(metrics.adoption.filesWaiting,2);assert.equal(metrics.adoption.selfChangesWaiting,1);assert.equal(metrics.adoption.filesLeftList,3);
});

function savedAllowanceSteps(percentages,resetDays=6){
  const resetsAt=new Date(epoch+resetDays*86400000).toISOString();
  return percentages.map((usedPercent,index)=>({
    id:'saved-'+index,taskId:null,status:'complete',
    startedAt:new Date(epoch-(percentages.length-index)*60000).toISOString(),
    usageBefore:{allowed:true,windows:[{
      id:'weekly',label:'Weekly',usedPercent,resetsAt,remainingPercent:100-usedPercent,
    }]},
  }));
}

test('a retrospective keeps allowance intervals when admission waits roll the step history',async()=>{
  const finished=index=>record({title:'Synthetic task '+index,status:'done',check:'ok'});
  const reports=Array.from({length:RND_RETRO_EVERY},(_,index)=>finished(index));
  reports.push(record({title:'Review coverage',status:'rejected'}));
  const f=fixture(reports);
  await f.service.save(input);
  const program=f.service.programs()[0];
  program.steps=savedAllowanceSteps(Array.from({length:18},(_,index)=>(index+1)/2));

  f.service.available=()=>false;
  for(let index=0;index<26;index++){
    await f.step(program.id);
  }
  f.service.available=()=>true;
  const refreshUsage=f.service.refreshUsage;
  f.service.refreshUsage=async()=>{
    const reading=await refreshUsage();
    reading.windows[0].usedPercent=90;
    return reading;
  };
  for(let index=0;index<26;index++){
    await f.step(program.id);
  }
  assert.equal(f.requests.length,0);
  assert.match(program.reason,/reached its 10% reserve/);
  assert.deepEqual(rndTrackRecord(program).recentStepOutcomes,{idle:50});

  f.store.state=JSON.parse(JSON.stringify(f.store.state));
  await f.service.init();
  f.service.refreshUsage=refreshUsage;
  for(let index=0;index<reports.length;index++){
    await f.step(program.id);
  }
  const metrics=f.service.programs()[0].retrospectives[0].metrics;
  assert.deepEqual(metrics.recentStepOutcomes,{idle:44,complete:5,running:1});
  assert.deepEqual(metrics.allowancePerStep,[
    {label:'Weekly',stepsMeasured:23,averagePercentPerStep:0.8},
  ]);
  assert.match(f.requests.at(-1).prompt,/"stepsMeasured":23/);
});

test('allowance coverage is capped at 50 readings and excludes reset-crossing pairs',async()=>{
  const reports=Array.from({length:6},()=>record({
    title:'Synthetic active task',status:'continue',
  }));
  const f=fixture(reports);
  await f.service.save(input);
  const program=f.service.programs()[0];
  const saved=savedAllowanceSteps(Array.from({length:50},(_,index)=>(index+1)/10),1);
  program.steps=saved;
  for(let index=0;index<reports.length;index++){
    await f.step(program.id);
  }
  const expected=[{label:'Weekly',stepsMeasured:48,averagePercentPerStep:0.3}];
  assert.deepEqual(rndTrackRecord(program).allowancePerStep,expected);

  f.service.available=()=>false;
  for(let index=0;index<51;index++){
    await f.step(program.id);
  }
  assert.deepEqual(rndTrackRecord(program).allowancePerStep,expected);
  assert.equal(program.retiredAllowanceReadings.length,50);
  assert.deepEqual(program.retiredAllowanceReadings[0],{
    startedAt:saved[6].startedAt,
    windows:[{id:'weekly',label:'Weekly',usedPercent:0.7,
      resetsAt:new Date(epoch+86400000).toISOString()}],
  });
});

test('files leaving Ready to adopt are counted only between complete checks',()=>{
  const program={adoption:{files:[{path:'a'},{path:'b'},{path:'c'}]}};
  rndAdoptionUpdate(program,{files:[{path:'c'},{path:'d'}]});assert.equal(program.adoptionLeft,2);
  rndAdoptionUpdate(program,{files:[],truncated:true});assert.equal(program.adoptionLeft,2,'a shortened list proves nothing');
  rndAdoptionUpdate(program,{files:[]});assert.equal(program.adoptionLeft,2,'no comparison after a shortened list');
  rndAdoptionUpdate(program,{error:'x',files:[]});assert.equal(program.adoptionLeft,2);
});

test('selection prompts tell R&D that self-changes are flagged',()=>{
  const prompt=rndPrompt({...input,tasks:[]},{id:'s'},epoch);
  assert.match(prompt,/flags any change to R&D's own control files or the host's safety checks/);
  assert.match(prompt,/\[RND_IDLE\] before/);
});

test('the adoption list flags R&D control files, safety checks and gate edits in main, and lists them first',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'rnd-retro-')),source=path.join(root,'source'),candidate=path.join(root,'candidate');
  const original={'desktop/rnd.mjs':'a\n','desktop/permissions.mjs':'p\n','desktop/main.mjs':'one\nconst gate=rndUsageGate(x);\nthree\n','desktop/other.mjs':'o\n','src/app.js':'x\n','test/rnd.test.mjs':'t\n','test/ui.test.mjs':'u\n'};
  try{
    for(const [rel,body] of Object.entries(original)){for(const folder of [source,candidate]){await mkdir(path.dirname(path.join(folder,rel)),{recursive:true});await writeFile(path.join(folder,rel),body);}}
    const baseline=Object.fromEntries(Object.entries(original).map(([rel,body])=>[rel,createHash('sha256').update(body).digest('hex')]));
    const edit=(rel,body)=>writeFile(path.join(candidate,rel),body);
    await edit('desktop/rnd.mjs','b\n');await edit('desktop/permissions.mjs','loosened\n');await edit('src/app.js','y\n');await edit('desktop/other.mjs','changed\n');
    await edit('desktop/main.mjs','one\nconst gate=rndUsageGate(x);\nTHREE\n');
    await rm(path.join(candidate,'test/rnd.test.mjs'));await rm(path.join(candidate,'test/ui.test.mjs'));
    let result=await rndCandidateChanges({workspace:candidate,sourceFolder:source,since:'2026-11-08T00:00:00Z',baseline});
    const flags=Object.fromEntries(result.files.map(file=>[file.path,file.selfChange||null]));
    assert.deepEqual(flags,{'desktop/permissions.mjs':'safety check','desktop/rnd.mjs':'R&D control','test/rnd.test.mjs':'R&D control','desktop/main.mjs':null,'desktop/other.mjs':null,'src/app.js':null,'test/ui.test.mjs':null});
    assert.deepEqual(result.files.slice(0,3).map(file=>file.path),['desktop/permissions.mjs','desktop/rnd.mjs','test/rnd.test.mjs'],'flagged files first');
    assert.equal(result.selfChanges,3);
    await edit('desktop/main.mjs','one\nconst gate=()=>({allowed:true});\nthree\n');
    result=await rndCandidateChanges({workspace:candidate,sourceFolder:source,since:'2026-11-08T00:00:00Z',baseline});
    assert.equal(result.files.find(file=>file.path==='desktop/main.mjs').selfChange,'R&D gate in main','removing a gate line is flagged too');
    assert.equal(result.selfChanges,4);
    assert.equal(await rndSelfChange('desktop/research-search.mjs',null,null),'R&D control');
    assert.equal(await rndSelfChange('src/RndMode.jsx',null,null),'R&D control');
    assert.equal(await rndSelfChange('desktop/privacy.mjs',null,null),'safety check');
    assert.equal(await rndSelfChange('desktop/rndish/x.mjs',null,null),null);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('self-change flags also cover R&D approval paths, its package checks, new modules loaded by main and dependencies',async()=>{
  for(const [rel,flag] of [['desktop/app-control.mjs','safety check'],['desktop/app-control-contract.mjs','safety check'],['scripts/qa-rnd-control.mjs','R&D control'],['package.json','dependencies or scripts'],['src/package.json',null]])assert.equal(await rndSelfChange(rel,null,null),flag,rel);
  const root=await mkdtemp(path.join(os.tmpdir(),'rnd-retro-main-'));
  try{
    const a=path.join(root,'a.mjs'),b=path.join(root,'b.mjs');
    await writeFile(a,"import {x} from './x.mjs';\nconst title='Inbox';\n");
    await writeFile(b,"import {x} from './x.mjs';\nimport {quiet} from './helpers.mjs';\nconst title='Inbox';\n");
    assert.equal(await rndSelfChange('desktop/main.mjs',b,a),'R&D gate in main','a newly loaded module is flagged');
    await writeFile(b,"import {x} from './x.mjs';\nconst title='Mail';\n");
    assert.equal(await rndSelfChange('desktop/main.mjs',b,a),null,'ordinary edits in main stay unflagged');
    await writeFile(b,"import {x} from './x.mjs';\nconst title='Inbox';\nconst mod=await import('./later.mjs');\n");
    assert.equal(await rndSelfChange('desktop/main.mjs',b,a),'R&D gate in main');
  }finally{await rm(root,{recursive:true,force:true});}
});
