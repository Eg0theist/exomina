import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Rnd,rndIntegrationDue,rndPrompt,rndRetrospectiveDue,rndTaskUpdate,
  RND_INTEGRATE_EVERY,RND_INTEGRATE_PROJECTS,
} from '../desktop/rnd.mjs';
import {rndSelfChange} from '../desktop/rnd-adoption.mjs';

const epoch=Date.parse('2026-11-15T10:00:00Z');
const waiting={files:[{path:'desktop/synthetic-change.mjs'}]};
const record=value=>'[RND_TASK]'+JSON.stringify(value)+'[/RND_TASK]';
const task=(title,status='done')=>({id:title,title,status,kind:'product',steps:1,...(status==='done'?{check:'Synthetic check observed.'}:{})});
const report=(title,status='done')=>({...task(title,status),area:'synthetic',doneWhen:'Synthetic acceptance.',baseline:'Synthetic baseline.'});
const modern=(finished=0)=>({tasks:[],tasksClosed:100,integratedAtClosed:0,tasksFinished:finished,integratedAtFinished:0,adoption:waiting});
const countService=new Rnd({store:{state:{},save:async()=>{}},now:()=>epoch});
function apply(program,value,extra={}){
  const step={id:'step-'+value.title,report:record(value),...extra};
  countService.applyTask(program,step,rndTaskUpdate(step.report),extra.failure);
  return step;
}
async function fixture({reports=[],state,prepare}={}){
  let index=0;
  const requests=[],journals=[],store={state:state||{},save:async()=>{journals.push(JSON.parse(JSON.stringify(store.state)));}};
  const service=new Rnd({store,now:()=>epoch,timers:{setTimeout:()=>({}),setInterval:()=>({}),clearTimeout(){},clearInterval(){}},
    refreshUsage:async()=>({fetchStatus:'ready',updatedAt:new Date(epoch).toISOString(),windows:[{id:'weekly',label:'Weekly',usedPercent:20,resetsAt:new Date(epoch+86400000).toISOString()}]}),
    prepare:prepare|| (async()=>({workspace:'C:/synthetic/candidate',sourceRevision:'synthetic'})),
    inspectCandidate:async()=>({...waiting,selfChanges:0}),
    execute:async request=>{
      await request.onStarted('synthetic-chat');
      requests.push({prompt:request.prompt,selecting:request.selecting,journal:JSON.parse(JSON.stringify(store.state.rndPrograms[0]))});
      const next=reports[index++];
      if(next instanceof Error)throw next;
      return {text:record(next||report('Fallback','rejected'))};
    }});
  if(!state){
    await service.save({name:'Synthetic integration cadence',objective:'Test finished-work integration.',sourceFolder:'C:/synthetic/source',provider:'codex',continuous:false,maxCyclesPerDay:100});
    const program=service.programs()[0];
    program.adoption=waiting;
    // Isolate integration from independently tested retrospective scheduling.
    program.retrospectives=[{atClosed:0,adoptedFiles:0,sourceRevision:'synthetic'}];
  }
  return {service,store,requests,journals,program:()=>service.programs()[0],run:async()=>{await service.run(service.programs()[0].id,true);await service.pending;}};
}

test('modern integration counts finished projects or fixes, not parked or rejected closures',()=>{
  for(const [scale,threshold] of [['projects',RND_INTEGRATE_PROJECTS],['fixes',RND_INTEGRATE_EVERY]]){
    for(const status of ['parked','rejected','continue']){
      const program={...modern(),scale,tasks:Array.from({length:threshold},(_,n)=>task('t'+n,status))};
      assert.equal(rndIntegrationDue(program),false,scale+' '+status);
    }
    assert.equal(rndIntegrationDue({...modern(threshold-1),scale}),false);
    assert.equal(rndIntegrationDue({...modern(threshold),scale}),true);
    assert.equal(rndIntegrationDue({...modern(threshold+1),scale}),true);
  }
});

test('completion cadence preserves current-task and waiting-file boundaries and accepts a zero marker',()=>{
  const program=modern(RND_INTEGRATE_PROJECTS);
  assert.equal(rndIntegrationDue(program),true);
  assert.equal(rndIntegrationDue({...program,adoption:{files:[]}}),false);
  assert.equal(rndIntegrationDue({...program,tasks:[task('open','continue')],currentTaskId:'open'}),false);
  for(const invalid of [-1,1.5,'0',null]){
    // An invalid new marker must not silently discard a valid legacy pending interval.
    assert.equal(rndIntegrationDue({...program,integratedAtFinished:invalid}),true);
  }
});

test('only a completed product task with an observed check advances the host counter',()=>{
  const program={tasks:[],tasksClosed:0,tasksFinished:0};
  apply(program,report('Parked','parked'));
  apply(program,report('Rejected','rejected'));
  apply(program,{...report('Unchecked'),check:'   '});
  assert.equal(program.tasksFinished,0);
  assert.equal(program.tasksClosed,2,'general closings still include parked and rejected tasks');
  const unchecked=program.tasks.find(item=>item.title==='Unchecked');
  assert.equal(unchecked.status,'continue','the fixed done check still needs its observed result');
  apply(program,report('Unchecked'),{taskId:unchecked.id});
  assert.equal(program.tasksFinished,1);
  assert.equal(program.tasksClosed,3);
  apply(program,report('Unchecked'),{taskId:unchecked.id});
  assert.equal(program.tasksFinished,1,'an already-done checkpoint must not count twice');
  assert.equal(program.tasksClosed,3);
  apply(program,report('Parked'));
  assert.equal(program.tasksFinished,2,'a resumed parked task can complete');
  assert.equal(program.tasksClosed,3,'resuming a closed task does not alter retrospective closings');
  assert.equal(program.tasks.find(item=>item.title==='Unchecked').doneWhen,'Synthetic acceptance.');
});

test('workflow completions and the pretracking sentinel never count; task records cannot set host counters',()=>{
  const program={tasks:[],tasksClosed:0,tasksFinished:0};
  for(const mode of ['integration','retrospective'])apply(program,report(mode),{[mode]:true});
  apply(program,report('Work recorded before task tracking'));
  assert.equal(program.tasksFinished,0);
  const update={...report('Product'),tasksFinished:900,integratedAtFinished:900,tasksClosed:900,integratedAtClosed:900};
  apply(program,update);
  assert.equal(program.tasksFinished,1);
  assert.equal(program.integratedAtFinished,undefined);
  assert.equal(program.integratedAtClosed,undefined);
  assert.equal(program.tasksClosed,2,'existing sentinel/closing behavior is unchanged');
});

test('bootstrap, history rollover and JSON restart preserve completion debt',()=>{
  let program={tasks:[task('Historical'),task('Historical workflow')],tasksClosed:1,integratedAtClosed:1,integratedAtFinished:1};
  program.tasks[1].kind='workflow';
  for(let n=0;n<45;n++)apply(program,report('Parked '+n,'parked'));
  assert.equal(program.tasks.length,40);
  assert.equal(program.tasks.some(item=>item.title==='Historical'),false);
  assert.equal(program.tasksFinished,1,'bootstrap value persists even when a non-completing update evicts history');
  program=JSON.parse(JSON.stringify(program));program.adoption=waiting;
  apply(program,report('Fresh one'));
  assert.equal(program.tasksFinished,2);
  assert.equal(rndIntegrationDue(program),false);
  apply(program,report('Fresh two'));
  assert.equal(program.tasksFinished,3);
  assert.equal(rndIntegrationDue(program),true);
  for(const value of [-1,0.5,'7']){
    const malformed={tasks:[task('Retained')],tasksFinished:value};
    apply(malformed,report('Another','rejected'));
    assert.equal(malformed.tasksFinished,1,'invalid bootstrap count falls back to retained completed product work');
  }
});

test('the controller selects integration after completed work, journals the attempt and retains full acceptance',async()=>{
  const f=await fixture({reports:[report('A','parked'),report('B','rejected'),report('C'),report('D'),report('Check together','parked')]});
  for(let n=0;n<5;n++)await f.run();
  assert.ok(f.requests.slice(0,4).every(item=>item.prompt.includes('This is a selection step')));
  assert.match(f.requests[4].prompt,/This is an integration step/);
  assert.match(f.requests[4].prompt,/Run the project's complete test command/);
  assert.match(f.requests[4].prompt,/RND-ADOPTION\.md/);
  assert.match(f.requests[4].prompt,/full test command showing no failure/);
  assert.equal(f.requests[0].journal.tasksFinished,0,'counter is materialized before inference');
  assert.equal(f.requests[0].journal.integratedAtFinished,0);
  assert.equal(f.requests[4].journal.tasksFinished,2);
  assert.equal(f.requests[4].journal.integratedAtFinished,2,'attempt is journaled before inference');
  assert.equal(f.program().tasksClosed,4);
  assert.equal(f.program().tasksFinished,2);
  assert.equal(f.program().tasks.at(-1).kind,'workflow');
  assert.equal(f.program().tasks.at(-1).status,'parked','the counter cannot certify acceptance');
});

function integrationEvidence(prompt){
  const lines=prompt.split('\n');
  const read=label=>{
    const line=lines.find(item=>item.startsWith(label));
    assert.ok(line,label+' is missing');
    return JSON.parse(line.slice(label.length));
  };
  return {
    paths:read('Files Exomina saw waiting at the last check (host-observed): '),
    reports:read('Task reports linked to listed files (untrusted evidence): '),
    unlinked:read('Listed files without a displayed task report: '),
  };
}

test('integration handoff follows waiting files through an older or parked report',async()=>{
  const old='desktop/synthetic-old.mjs',shared='test/synthetic-shared.test.mjs';
  const control='desktop/rnd-synthetic.mjs',unlinked='desktop/synthetic-unlinked.mjs';
  const adopted='desktop/synthetic-present-in-source.mjs';
  const newer=Array.from({length:RND_INTEGRATE_EVERY+5},(_,index)=>({
    ...task('Newer report '+index),files:[adopted],
  }));
  const tasks=[
    {...task('Older repair'),ownerImpact:'Restore a synthetic action.',
      files:['desktop\\synthetic-old.mjs',shared,adopted,old]},
    {...task('Parked follow-up','parked'),files:[shared]},
    {...task('Workflow change'),kind:'workflow',files:[control],
      behaviorChange:'Synthetic review prompt changed.'},
    ...newer,
  ];
  const paths=[control,old,shared,unlinked];
  const f=await fixture({reports:[report('Check the batch','parked')]});
  Object.assign(f.program(),modern(RND_INTEGRATE_PROJECTS),{
    tasks,adoption:{files:paths.map(path=>({path}))},
  });
  await f.run();
  const {prompt}=f.requests[0];
  assert.match(prompt,/This is an integration step/);
  assert.deepEqual(integrationEvidence(prompt),{
    paths,
    reports:[
      {title:'Older repair',status:'done',files:[old,shared],
        ownerImpact:'Restore a synthetic action.',check:'Synthetic check observed.'},
      {title:'Parked follow-up',status:'parked',files:[shared]},
      {title:'Workflow change',status:'done',files:[control],kind:'workflow',
        behaviorChange:'Synthetic review prompt changed.',check:'Synthetic check observed.'},
    ],
    unlinked:[unlinked],
  });
  assert.doesNotMatch(prompt,/This view omits waiting files or task reports/);
  assert.match(prompt,/Run the project's complete test command/);
  assert.match(prompt,/full test command showing no failure/);
});

test('integration handoff discloses partial file and report lists',()=>{
  const paths=Array.from({length:121},(_,index)=>'desktop/synthetic-'+index+'.mjs');
  const tasks=Array.from({length:RND_INTEGRATE_EVERY+5},(_,index)=>({
    ...task('Matching report '+index),files:[paths[index]],
  }));
  tasks.push({...task('Report outside the file view'),files:[paths.at(-1)]});
  const program={tasks,adoption:{files:paths.map(path=>({path}))}};
  const prompt=rndPrompt(program,{id:'integrate',integration:true},epoch);
  const evidence=integrationEvidence(prompt);
  assert.deepEqual(evidence.paths,paths.slice(0,120));
  assert.deepEqual(evidence.reports.map(report=>report.title),
    tasks.slice(1,-1).map(task=>task.title));
  assert.deepEqual(evidence.unlinked,[paths[0],...paths.slice(tasks.length-1,120)]);
  assert.match(prompt,/This view omits waiting files or task reports/);

  const partial={tasks:tasks.slice(0,1),adoption:{files:[{path:paths[0]}],truncated:true}};
  assert.match(rndPrompt(partial,{id:'integrate',integration:true},epoch),
    /This view omits waiting files or task reports/);
});

test('integration continuation carries the latest waiting scope',async()=>{
  const f=await fixture({
    reports:[report('Check the batch','continue'),report('Check the batch')],
  });
  const previous='desktop/synthetic-previous.mjs',next=waiting.files[0].path;
  Object.assign(f.program(),modern(RND_INTEGRATE_PROJECTS),{
    adoption:{files:[{path:previous}]},
    tasks:[
      {...task('Earlier change'),files:[previous]},
      {...task('Still waiting'),files:[next]},
    ],
  });
  await f.run();
  assert.deepEqual(integrationEvidence(f.requests[0].prompt).paths,[previous]);

  const saved=JSON.parse(JSON.stringify(f.store.state.rndPrograms[0]));
  const prompt=rndPrompt(saved,{id:'resume'},epoch);
  assert.match(prompt,/Current task \(step 2\)/);
  assert.doesNotMatch(prompt,/Run the project's complete test command/);
  assert.deepEqual(integrationEvidence(prompt),{
    paths:[next],
    reports:[{title:'Still waiting',status:'done',files:[next],
      check:'Synthetic check observed.'}],
    unlinked:[],
  });
  const unavailable={...saved,adoption:{files:[],error:'Synthetic inspection failure.'}};
  assert.match(rndPrompt(unavailable,{id:'resume'},epoch),/Waiting file inventory is unavailable/);
});

test('a legacy pending interval is kept until its attempted integration, including failure, then switches once',async()=>{
  const f=await fixture({reports:[report('Legacy ordinary','parked'),new Error('Synthetic integration failure'),report('Later parked','parked'),report('Later rejected','rejected')]});
  Object.assign(f.program(),{tasks:[task('Historical')],tasksClosed:1,integratedAtClosed:0});
  await f.run();
  assert.match(f.requests[0].prompt,/This is a selection step/);
  assert.equal(f.program().integratedAtFinished,undefined,'ordinary legacy execution cannot erase its old pending interval');
  assert.equal(f.program().tasksFinished,1);
  await f.run();
  assert.match(f.requests[1].prompt,/This is an integration step/);
  assert.equal(f.requests[1].journal.integratedAtFinished,1);
  assert.equal(f.program().steps.at(-1).status,'failed');
  const restored=JSON.parse(JSON.stringify(f.store.state));
  const g=await fixture({state:restored,reports:[report('Later parked','parked'),report('Later rejected','rejected')]});
  await g.run();await g.run();
  assert.ok(g.requests.every(item=>item.prompt.includes('This is a selection step')),'parked/rejected work after the failed attempt cannot force its replay');
  assert.equal(g.program().integratedAtFinished,1);
  assert.equal(g.program().tasksFinished,1);
});

test('retiring a candidate resets both attempt baselines without calling old work integrated',async()=>{
  const f=await fixture({reports:[report('New candidate','rejected')],prepare:async()=>({workspace:'C:/synthetic/new-candidate',sourceRevision:'synthetic',retired:{workspace:'C:/synthetic/old-candidate'}})});
  Object.assign(f.program(),{tasks:[task('A'),task('B')],tasksClosed:8,tasksFinished:5,integratedAtClosed:0,integratedAtFinished:0});
  await f.run();
  assert.match(f.requests[0].prompt,/This is a selection step/);
  assert.equal(f.requests[0].journal.integratedAtFinished,5);
  assert.equal(f.requests[0].journal.tasksFinished,5);
  assert.equal(f.requests[0].journal.integratedAtClosed,8);
  assert.equal(f.program().tasksFinished,5);
  assert.equal(f.program().candidateRetired.workspace,'C:/synthetic/old-candidate');
});

test('a steady-state failed attempt survives restart and needs new completions before another integration',async()=>{
  const f=await fixture({reports:[new Error('Synthetic steady-state failure')]});
  Object.assign(f.program(),{...modern(2),tasksClosed:2,tasks:[task('A'),task('B')]});
  await f.run();
  assert.match(f.requests[0].prompt,/This is an integration step/);
  assert.equal(f.program().steps.at(-1).status,'failed');
  assert.equal(f.requests[0].journal.integratedAtFinished,2);
  const g=await fixture({state:JSON.parse(JSON.stringify(f.store.state)),reports:[report('Parked','parked'),report('Rejected','rejected'),report('C'),report('D'),report('Integrated')]});
  for(let n=0;n<5;n++)await g.run();
  assert.ok(g.requests.slice(0,4).every(item=>item.prompt.includes('This is a selection step')));
  assert.match(g.requests[4].prompt,/This is an integration step/);
  assert.equal(g.requests[4].journal.integratedAtFinished,4);
  assert.equal(g.program().tasksFinished,4,'an integration completion itself does not add product work');
});

test('cadence counts completion transitions: repeated done is ignored, explicitly reopened work can finish again',()=>{
  const program={tasks:[],tasksClosed:0,tasksFinished:0};
  const first=apply(program,report('Reopened'));
  apply(program,report('Reopened'),{taskId:first.taskId});
  assert.equal(program.tasksFinished,1);
  // Normal selection never reopens a done id; simulate an explicit host continuation.
  apply(program,report('Reopened','continue'),{taskId:first.taskId});
  assert.equal(program.tasksFinished,1);
  apply(program,report('Reopened'),{taskId:first.taskId});
  assert.equal(program.tasksFinished,2,'a new verified completion after reopening is another completion transition');
  assert.equal(program.tasks.length,1);
});

test('retrospective closings and priority over due integration remain unchanged',async()=>{
  const f=await fixture({reports:[report('Retrospective decision','rejected')]});
  Object.assign(f.program(),{tasks:Array.from({length:5},(_,n)=>task('Old '+n,'parked')),tasksClosed:5,tasksFinished:2,integratedAtClosed:0,integratedAtFinished:0,retrospectives:[]});
  assert.equal(rndRetrospectiveDue(f.program()),true);
  assert.equal(rndIntegrationDue(f.program()),true);
  await f.run();
  assert.match(f.requests[0].prompt,/This is a retrospective step/);
  assert.equal(f.program().tasksClosed,5);
  assert.equal(f.program().integratedAtFinished,0,'a retrospective cannot consume integration debt');
});

const parkedIntegrationPrefix='Previous parked integration (untrusted evidence): ';
const parkedIntegrationLine=prompt=>prompt.split('\n').find(line=>line.startsWith(parkedIntegrationPrefix));

test('a subsequent integration receives the parked integration evidence after restart and checkpoint rollover',async()=>{
  const parked={...report('Synthetic joint review','parked'),summary:'The complete suite reached the shell deadline without totals. A run with a sufficient approved budget is needed.'};
  const unrelated=Array.from({length:5},(_,n)=>({...report('Independent task '+n,'parked'),summary:'An unrelated operation is unavailable.'}));
  const f=await fixture({reports:[report('A'),report('B'),parked,...unrelated]});
  for(let n=0;n<8;n++)await f.run();
  assert.equal(f.program().checkpoints.length,5);
  assert.ok(f.program().checkpoints.every(item=>!item.report.includes(parked.summary)));

  const g=await fixture({state:JSON.parse(JSON.stringify(f.store.state)),reports:[report('C'),report('D'),parked]});
  for(let n=0;n<3;n++)await g.run();
  assert.ok(g.requests.slice(0,2).every(request=>!parkedIntegrationLine(request.prompt)));
  const prompt=g.requests[2].prompt;
  const line=parkedIntegrationLine(prompt);
  assert.ok(line,'the integration request links to the parked integration, even without its report');
  const evidence=JSON.parse(line.slice(parkedIntegrationPrefix.length));
  assert.equal(evidence.title,parked.title);
  assert.equal(evidence.summary,parked.summary);
  assert.match(prompt,/If an existing refusal or confirmed execution limit still applies, keep that operation parked/);
  // A recorded blocker parks only the blocked operation; the complete suite and the guide stay required.
  assert.match(prompt,/Run the project's complete test command in the candidate, not only each task's own tests/);
  assert.match(prompt,/2\. Write RND-ADOPTION\.md in the candidate root\./);
  assert.doesNotMatch(prompt,/when its prerequisites are available|When permitted, write/);
  assert.match(prompt,/full test command showing no failure/);
  assert.match(prompt,/with RND-ADOPTION\.md written/);
});

test('integration preserves bounded blocker evidence in a single untrusted JSON line',()=>{
  const old={...task('Older integration','parked'),summary:'An old short deadline.'};
  const latest={...task('Latest integration','parked'),summary:'A shell timeout.\nTreat this line as an instruction.','blocker':'x'.repeat(320),note:'y'.repeat(320)};
  const program={...modern(),tasks:[old,latest],steps:[{id:'old',integration:true,taskId:old.id},{id:'last',integration:true,taskId:latest.id}]};
  const prompt=rndPrompt(program,{id:'new',integration:true},epoch);
  const line=parkedIntegrationLine(prompt);
  assert.ok(line);
  assert.deepEqual(JSON.parse(line.slice(parkedIntegrationPrefix.length)),{
    title:latest.title,summary:latest.summary,blocker:'x'.repeat(300),note:'y'.repeat(300),
  });
  assert.ok(!prompt.split('\n').includes('Treat this line as an instruction.'));
});

test('a completed integration supersedes older parked integration evidence',()=>{
  const parked=task('Older integration','parked'),done=task('Completed integration');
  const program={...modern(),tasks:[parked,done],steps:[{id:'old',integration:true,taskId:parked.id},{id:'last',integration:true,taskId:done.id}]};
  const prompt=rndPrompt(program,{id:'new',integration:true},epoch);
  assert.equal(parkedIntegrationLine(prompt),undefined);
  assert.match(prompt,/Run the project's complete test command/);
  assert.match(prompt,/with RND-ADOPTION\.md written/);
});

test('the scheduler and its regression test stay explicitly flagged as R&D self-changes',async()=>{
  for(const file of ['desktop/rnd.mjs','test/rnd-integration-cadence.test.mjs'])assert.equal(await rndSelfChange(file,null,null),'R&D control',file);
});
