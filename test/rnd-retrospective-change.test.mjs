import test from 'node:test';
import assert from 'node:assert/strict';
import {Rnd,rndPrompt} from '../desktop/rnd.mjs';

const epoch=Date.parse('2026-11-20T00:00:00Z');
const input={
  name:'Synthetic retrospective chain',objective:'Evaluate earlier workflow changes.',
  sourceFolder:'C:/synthetic/source',provider:'codex',maxCyclesPerDay:100,
};
const record=value=>'Synthetic report.\n[RND_TASK]'+JSON.stringify(value)+'[/RND_TASK]';
const product=title=>record({
  title,area:'synthetic '+title,doneWhen:'Synthetic check.',baseline:'Synthetic baseline.',
  status:'done',check:'Synthetic check passed.',
});
const workflow={
  title:'Synthetic workflow change',area:'r&d workflow',
  doneWhen:'Synthetic workflow tests pass.',baseline:'Synthetic metric was 3.',
  summary:'Synthetic workflow change is in progress.',
  files:['desktop/rnd.mjs','test/rnd-synthetic.test.mjs'],
};
const retained={
  title:workflow.title,status:'done',baseline:workflow.baseline,
  check:'Synthetic workflow tests passed.',summary:'Synthetic workflow change retained.',
  files:workflow.files,
};

// Only the earlier-review evidence line carries an object after this marker.
function evaluated(prompt){
  const marker='(untrusted evidence): ';
  const line=prompt.split('\n').find(item=>item.includes(marker+'{"at":'));
  assert.ok(line,'the earlier retrospective evidence is missing');
  return JSON.parse(line.slice(line.indexOf(marker)+marker.length));
}

function fixture(){
  let now=epoch;
  const state={revision:'r1',replies:[]},requests=[];
  const store={state:{},save:async()=>{}};
  const service=new Rnd({
    store,now:()=>now,
    timers:{setTimeout:()=>({}),setInterval:()=>({}),clearTimeout(){},clearInterval(){}},
    refreshUsage:async()=>({
      fetchStatus:'ready',updatedAt:new Date(now).toISOString(),
      windows:[{
        id:'weekly',label:'Weekly',usedPercent:10,
        resetsAt:new Date(epoch+6*86400000).toISOString(),
      }],
    }),
    prepare:async()=>({workspace:'C:/synthetic/candidate',sourceRevision:state.revision}),
    execute:async request=>{
      requests.push(request);
      await request.onStarted('synthetic-chat');
      const reply=state.replies.shift();
      if(typeof reply==='string'){
        return {conversationId:'synthetic-chat',text:reply};
      }
      return reply;
    },
  });
  const step=async(id,reply)=>{
    state.replies.push(reply);
    await service.run(id,true);
    await service.pending;
    now+=60000;
    return requests.at(-1);
  };
  return {service,state,step};
}

test('a retrospective evaluates the last retained change after rollover and a failed review',
  async()=>{
    const f=fixture();
    await f.service.save(input);
    const program=f.service.programs()[0];
    for(let index=0;index<5;index++){
      await f.step(program.id,product('Product '+index));
    }
    let request=await f.step(program.id,record({...workflow,status:'continue'}));
    assert.match(request.prompt,/This is a retrospective step/);
    request=await f.step(program.id,record({
      ...workflow,status:'done',check:retained.check,summary:retained.summary,
    }));
    assert.match(request.prompt,/Current task \(step 2\)/,'the workflow change finishes later');
    const [changed]=program.retrospectives;
    for(let index=0;index<40;index++){
      await f.step(program.id,product('Rollover '+index));
    }
    assert.equal(program.tasks.some(task=>task.title===workflow.title),false,
      'the ledger rolled the workflow task out');

    f.state.revision='r2';
    request=await f.step(program.id,{error:'Synthetic provider failure.'});
    assert.match(request.prompt,/This is a retrospective step/);
    const failed=program.retrospectives.at(-1);
    assert.equal(program.steps.at(-1).status,'failed');
    assert.equal(failed.taskId,undefined,'there is no task record for the failed step');
    for(let index=0;index<50;index++){
      await f.step(program.id,product('Later '+index));
    }
    assert.equal(program.steps.length,50,'step history stays bounded');
    assert.equal(program.steps.some(step=>step.id===failed.stepId),false);

    f.state.revision='r3';
    request=await f.step(program.id,record({
      title:'Synthetic second review',area:'r&d workflow',status:'rejected',
      summary:'No further change.',
    }));
    assert.match(request.prompt,/This is a retrospective step/);
    assert.deepEqual(evaluated(request.prompt),{
      at:changed.at,metrics:changed.metrics,change:retained,stepStatus:'complete',
      laterRetrospectives:[
        {at:failed.at,outcome:'ended without a task record',stepStatus:'failed'},
      ],
    });
    const reopened=JSON.parse(JSON.stringify(program));
    reopened.retrospectives.pop();
    reopened.retrospectives.push({at:'synthetic-next'});
    const prompt=rndPrompt(reopened,{id:'synthetic-next',retrospective:true},epoch);
    assert.deepEqual(evaluated(prompt).laterRetrospectives,
      evaluated(request.prompt).laterRetrospectives);
    assert.doesNotMatch(prompt,/Synthetic provider failure/);
    assert.equal(changed.metrics.tasks,5,'the comparison uses the snapshot before the change');
    assert.match(request.prompt,
      /Earlier retrospective to evaluate: the latest whose workflow change is done/);
  });

test('the earlier review prefers a done change and keeps legacy fallbacks',()=>{
  const metrics=tasks=>({tasks});
  const review=(at,extra)=>({at,atClosed:0,metrics:metrics(at.length),...extra});
  const task=(id,status)=>({
    id,title:'Review '+id,status,baseline:'Baseline '+id,check:'Check '+id,
    summary:'Summary '+id,files:['desktop/rnd.mjs'],kind:'workflow',
  });
  const prompt=program=>rndPrompt(program,{id:'current',retrospective:true},epoch);
  const program={
    ...input,
    tasks:[task('done','done'),task('rejected','rejected')],
    retrospectives:[
      review('A',{taskId:'done'}),review('BB',{taskId:'rejected'}),
      review('CCC'),review('current'),
    ],
  };
  const before=JSON.stringify(program);
  assert.deepEqual(evaluated(prompt(program)),{
    at:'A',metrics:metrics(1),
    change:{
      title:'Review done',status:'done',baseline:'Baseline done',check:'Check done',
      summary:'Summary done',files:['desktop/rnd.mjs'],
    },
    laterRetrospectives:[
      {at:'BB',outcome:'rejected'},{at:'CCC',outcome:'ended without a task record'},
    ],
  });
  assert.equal(JSON.stringify(program),before,'building the prompt does not mutate state');

  const stored={...retained,status:'continue'};
  const live={...program,tasks:[{...task('kept','done'),title:retained.title}]};
  live.retrospectives=[review('A',{taskId:'kept',change:stored}),review('current')];
  assert.equal(evaluated(prompt(live)).change.status,'done','the live task wins');
  live.tasks=[];
  assert.deepEqual(evaluated(prompt(live)).change,stored,'the stored copy outlives the task');

  const legacy={...input,tasks:[],retrospectives:[review('A',{taskId:'gone'}),review('current')]};
  assert.deepEqual(evaluated(prompt(legacy)),
    {at:'A',metrics:metrics(1),change:'not recorded'});
  const first={...input,tasks:[],retrospectives:[review('current')]};
  assert.match(prompt(first),/Earlier retrospective to evaluate:[\s\S]*?\(untrusted evidence\): "none"/);
});

test('retrospective evidence recovers terminal status from retained host history',()=>{
  const program={
    ...input,
    tasks:[],
    steps:[
      {id:'lost',status:'yielded',error:'Synthetic raw host error.'},
      {id:'pending',status:'running'},
    ],
    retrospectives:[
      {at:'A',change:retained},
      {at:'B',stepId:'lost'},
      {at:'C',stepId:'pending'},
      {at:'D',stepId:'gone',stepStatus:'Synthetic unrecognized label.'},
      {at:'current'},
    ],
  };
  const makePrompt=()=>rndPrompt(program,{id:'current',retrospective:true},epoch);
  const prompt=makePrompt();
  assert.deepEqual(evaluated(prompt).laterRetrospectives,[
    {at:'B',outcome:'ended without a task record',stepStatus:'yielded'},
    {at:'C',outcome:'ended without a task record'},
    {at:'D',outcome:'ended without a task record'},
  ]);
  assert.doesNotMatch(prompt,/Synthetic (raw host error|unrecognized label)/);

  program.retrospectives=[{at:'B',stepId:'lost'},{at:'current'}];
  assert.deepEqual(evaluated(makePrompt()),{
    at:'B',change:'not recorded',stepStatus:'yielded',
  });
});
