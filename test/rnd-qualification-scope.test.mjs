import test from 'node:test';
import assert from 'node:assert/strict';
import {Rnd,rndPrompt,rndUnqualified,RND_QUALIFY_FILES} from '../desktop/rnd.mjs';

const epoch=Date.parse('2026-11-14T10:00:00Z');
const files=Array.from({length:RND_QUALIFY_FILES},(_,n)=>({path:`src/synthetic-${n}.jsx`}));
const base={objective:'Synthetic qualification scope',sourceFolder:'C:/synthetic/source',workspace:'C:/synthetic/candidate',stepMinutes:45,candidateDependencies:{available:true},adoption:{files}};
const task=(title,summary,check='')=>({id:title,title,area:'ui',status:'done',kind:'product',steps:1,files:[files[0].path],summary,check});
const native=()=>task('Synthetic screen','Retained a screen repair. Native acceptance remains open.','Rendered checks passed; synthetic keyboard and pointer checks completed.');
const open=()=>({...task('Unchecked screen','Rendered interaction acceptance remains open.','Renderer build passed; interaction checks were not run.'),files:[files[1].path],status:'parked'});

function reviewPayload(prompt){
  const line=prompt.split('\n').find(line=>line.startsWith('Qualification reports to review (untrusted evidence): '));
  assert.ok(line,'the qualification review must carry its evidence, not just titles');
  return JSON.parse(line.slice(line.indexOf(': ')+2));
}
function assertScopedReview(prompt){
  assert.match(prompt,/A native-only or installed-main limit does not by itself call for repeating rendered checks/);
  assert.match(prompt,/Missing, contradictory or outdated rendered evidence still needs qualification/);
  assert.match(prompt,/If every listed change already has current rendered evidence, keep its remaining limits in RND-ADOPTION\.md; this list alone does not require a new rendered pass/);
  assert.doesNotMatch(prompt,/build the renderer, exercise each of those changes/);
  assert.doesNotMatch(prompt,/done check is every listed task/);
}

test('qualification review preserves native-open and rendered-open reports and carries their different evidence scopes',()=>{
  const program={...base,tasks:[native(),open()]},before=JSON.stringify(program);
  const prompt=rndPrompt(program,{id:'select'},epoch);
  assert.deepEqual(rndUnqualified(program).map(item=>item.title),['Synthetic screen','Unchecked screen'],'the advisory cannot silently clear open reports');
  assert.deepEqual(reviewPayload(prompt),program.tasks.map(item=>({title:item.title,status:item.status,summary:item.summary,check:item.check,note:''})));
  assertScopedReview(prompt);
  assert.match(prompt,/When no rendered gap can be established, select independent useful work under the standing objective/);
  assert.equal(JSON.stringify(program),before,'formatting cannot rewrite task acceptance, files or evidence');
});

test('native-only limits stay visible without a blanket requirement to repeat rendered checks',()=>{
  const item=native(),program={...base,tasks:[item]};
  for(const step of [{id:'select'},{id:'integrate',integration:true}]){
    const prompt=rndPrompt(program,step,epoch);
    assert.equal(reviewPayload(prompt)[0].summary,item.summary);
    assert.equal(reviewPayload(prompt)[0].check,item.check);
    assertScopedReview(prompt);
    if(step.integration)assert.match(prompt,/Run the project's complete test command/);
  }
});

test('ambiguous, contradictory and renewed reports remain in review with their original evidence',()=>{
  const tasks=[
    task('Unknown scope','Real-app acceptance remains open.'),
    task('Conflicting report','Rendered checks passed; native acceptance remains open.','A later rendered check failed.'),
    task('New renderer work','Rendered checks passed previously. Acceptance remains open.','UI changes require rendered requalification.'),
  ];
  const program={...base,tasks};
  assert.deepEqual(rndUnqualified(program).map(item=>item.title),tasks.map(item=>item.title));
  const prompt=rndPrompt(program,{id:'select'},epoch),payload=reviewPayload(prompt);
  assert.deepEqual(payload.map(item=>item.check),tasks.map(item=>item.check));
  assertScopedReview(prompt);
});

test('review is bounded and retains explicit blocker notes rather than inferring readiness',()=>{
  const tasks=Array.from({length:15},(_,n)=>({...open(),title:'Screen '+n,id:'screen-'+n,summary:'Rendered acceptance remains open. '+('s'.repeat(800)),check:'c'.repeat(800),note:'Host check timed out. '+('n'.repeat(800))}));
  const program={...base,tasks},prompt=rndPrompt(program,{id:'select'},epoch),payload=reviewPayload(prompt);
  assert.equal(payload.length,12);
  assert.deepEqual(payload.map(item=>item.title),tasks.slice(-12).map(item=>item.title));
  assert.ok(payload.every(item=>item.summary.length<=300&&item.check.length<=400&&item.note.length<=160));
  assert.match(payload[0].note,/Host check timed out/);
  assert.match(prompt,/Respect existing blockers and tool refusals; this review authorizes no retry or workaround/);
});

test('waiting-file, status, workflow, dependency, threshold and continuation boundaries remain in force',()=>{
  const item=open();
  for(const excluded of [{...item,status:'continue'},{...item,status:'rejected'},{...item,kind:'workflow'},{...item,files:['src/elsewhere.jsx']}]){
    assert.deepEqual(rndUnqualified({...base,tasks:[excluded]}),[]);
  }
  for(const program of [
    {...base,tasks:[item],candidateDependencies:{available:false}},
    {...base,tasks:[item],adoption:{files:files.slice(1)}},
    {...base,tasks:[{...item,id:'current',status:'continue'}],currentTaskId:'current'},
  ])assert.doesNotMatch(rndPrompt(program,{id:'select'},epoch),/Qualification reports to review/);
  assert.match(rndPrompt({...base,tasks:[item],candidateDependencies:{available:false}},{id:'select'},epoch),/Do not download browsers, packages or other dependencies/);
  assert.doesNotMatch(rndPrompt({...base,tasks:[native()]},{id:'retro',retrospective:true},epoch),/Qualification reports to review/);
});

test('the production controller persists actual report fields and includes them in the next selection after serialization',async()=>{
  const requests=[],store={state:{},save:async()=>{}};
  const item=native(),record=value=>'[RND_TASK]'+JSON.stringify(value)+'[/RND_TASK]';
  const service=new Rnd({store,now:()=>epoch,timers:{setTimeout:()=>({}),setInterval:()=>({}),clearTimeout(){},clearInterval(){}},
    refreshUsage:async()=>({fetchStatus:'ready',updatedAt:new Date(epoch).toISOString(),windows:[{id:'weekly',label:'Weekly',usedPercent:20,resetsAt:new Date(epoch+86400000).toISOString()}]}),
    prepare:async()=>({workspace:base.workspace,sourceRevision:'synthetic',dependencies:{available:true}}),
    inspectCandidate:async()=>({files,selfChanges:0}),
    execute:async request=>{requests.push(request);await request.onStarted('synthetic-chat');return {text:record(requests.length===1?{...item,doneWhen:'Synthetic checks pass.'}:{title:'Independent task',status:'rejected',summary:'Synthetic selection only.'})};}});
  await service.save({name:'Synthetic scope',objective:base.objective,sourceFolder:base.sourceFolder,provider:'codex'});
  const program=service.programs()[0];
  await service.run(program.id,true);await service.pending;
  const restored=JSON.parse(JSON.stringify(store.state)).rndPrograms[0];
  assert.equal(restored.tasks[0].summary,item.summary);
  assert.equal(restored.tasks[0].check,item.check);
  assert.equal(restored.tasks[0].status,'done');
  const reopenedPrompt=rndPrompt(restored,{id:'reload-select'},epoch);
  assert.equal(reviewPayload(reopenedPrompt)[0].check,item.check);
  assertScopedReview(reopenedPrompt);
  await service.run(program.id,true);await service.pending;
  assert.equal(requests.length,2);
  assert.equal(reviewPayload(requests[1].prompt)[0].check,item.check);
  assertScopedReview(requests[1].prompt);
  assert.equal(program.tasks[0].summary,item.summary);
  assert.equal(program.tasks[0].check,item.check);
});
