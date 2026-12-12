import test from 'node:test';
import assert from 'node:assert/strict';
import {Rnd,rndPrompt,rndTaskUpdate,rndTrackRecord} from '../desktop/rnd.mjs';

const epoch=Date.parse('2026-11-13T00:00:00Z');
const input={name:'Synthetic workflow metrics',objective:'Describe evidence accurately.',sourceFolder:'C:/synthetic/source',provider:'codex',continuous:false};
const record=value=>'[RND_TASK]'+JSON.stringify(value)+'[/RND_TASK]';
const done=(id,review)=>({id,title:id,status:'done',steps:1,...(review===undefined?{}:{review})});

test('a declined helper note counts as authored notes without claiming a helper reviewed the task',()=>{
  const update=rndTaskUpdate(record({title:'Synthetic task',status:'done',check:'Synthetic check passed.',review:'The helper request was declined; no contribution returned.'}));
  const metrics=rndTrackRecord({tasks:[{...update,steps:1}]});
  assert.equal(metrics.finishedWithReviewNotes,1);
  assert.equal(Object.hasOwn(metrics,'finishedWithHelperReview'),false,'the misleading helper-review assertion must be retired');
  assert.equal(update.review,'The helper request was declined; no contribution returned.','review prose remains available to read');
  assert.deepEqual(metrics.outcomes,{done:1,rejected:0,parked:0,continue:0});
});

test('review-note coverage preserves the old population and counting behavior without inferring helper outcomes',()=>{
  const tasks=[done('positive','A critique was considered.'),done('unavailable','Review was unavailable.'),done('empty',''),done('missing'),{id:'open',title:'Open',status:'continue',steps:1,review:'Draft review notes.'},{id:'parked',title:'Parked',status:'parked',steps:1,review:'Investigation notes.'}];
  const metrics=rndTrackRecord({tasks});
  assert.equal(metrics.finishedWithReviewNotes,2);
  assert.equal(Object.hasOwn(metrics,'finishedWithHelperReview'),false);
  assert.equal(metrics.tasks,6);
  assert.deepEqual(metrics.outcomes,{done:4,rejected:0,parked:1,continue:1});
  assert.equal(metrics.stepsPerFinishedTask,1);
  assert.equal(metrics.stepsOnRejectedOrParked,1);
});

test('a retrospective explains current and legacy labels without rewriting the previous snapshot',()=>{
  const priorMetrics={tasks:1,finishedWithHelperReview:1};
  const previous={at:'2026-11-12T00:00:00Z',atClosed:5,metrics:priorMetrics,taskId:'prior'};
  const tasks=[done('prior','No helper was used.')];
  const latest={at:'2026-11-13T00:00:00Z',atClosed:10,metrics:rndTrackRecord({tasks})};
  const program={...input,workspace:'C:/synthetic/candidate',tasks,retrospectives:[previous,latest]};
  const before=JSON.stringify(program);
  const prompt=rndPrompt(program,{id:'new',retrospective:true},epoch);
  assert.match(prompt,/"finishedWithReviewNotes":1/);
  assert.match(prompt,/"finishedWithHelperReview":1/,'the historical snapshot stays as recorded');
  assert.match(prompt,/finishedWithReviewNotes counts finished tasks with nonempty review notes/);
  assert.match(prompt,/Older snapshots called this finishedWithHelperReview/);
  assert.match(prompt,/neither name establishes that a helper responded or reviewed the work/);
  assert.equal(JSON.stringify(program),before,'formatting the retrospective does not migrate or mutate stored evidence');
});

test('the controller records the corrected metric in its next host retrospective snapshot',async()=>{
  const requests=[],store={state:{},save:async()=>{}};
  const service=new Rnd({store,now:()=>epoch,timers:{setTimeout:()=>({}),setInterval:()=>({}),clearTimeout(){},clearInterval(){}},
    refreshUsage:async()=>({fetchStatus:'ready',updatedAt:new Date(epoch).toISOString(),windows:[{id:'weekly',label:'Weekly',usedPercent:20,resetsAt:new Date(epoch+86400000).toISOString()}]}),
    prepare:async()=>({workspace:'C:/synthetic/candidate',sourceRevision:'synthetic'}),
    execute:async request=>{requests.push(request);await request.onStarted('synthetic-chat');return {text:record({title:'Synthetic retrospective',area:'r&d workflow',status:'rejected',summary:'No further change needed.'})};}});
  await service.save(input);
  const program=service.programs()[0];
  program.tasks=Array.from({length:5},(_,n)=>done('task-'+n,n===0?'No helper contribution was available.':undefined));
  await service.run(program.id,true);await service.pending;
  assert.equal(requests.length,1);
  assert.equal(program.steps[0].retrospective,true);
  const snapshot=program.retrospectives[0].metrics;
  assert.equal(snapshot.finishedWithReviewNotes,1);
  assert.equal(Object.hasOwn(snapshot,'finishedWithHelperReview'),false);
  assert.match(requests[0].prompt,/"finishedWithReviewNotes":1/);
  assert.match(requests[0].prompt,/neither name establishes that a helper responded or reviewed the work/);
  const reopened=JSON.parse(JSON.stringify(store.state));
  assert.deepEqual(reopened.rndPrograms[0].retrospectives[0].metrics,snapshot,'the metric survives ordinary serialization');
});
