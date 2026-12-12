import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {mkdtemp,mkdir,readFile,writeFile,rm,readdir,stat} from 'node:fs/promises';
import {prepareRndWorkspace,syncRndCandidate,rndBaselineFile} from '../desktop/rnd-workspace.mjs';
import {rndPrompt,rndTaskUpdate,rndRetrospectiveDue,rndIntegrationDue,rndPossibleStreak,RND_RETRO_EVERY,RND_INTEGRATE_EVERY} from '../desktop/rnd.mjs';

const id='11111111-2222-4333-8444-555555555555';
const noSpace=async()=>{};
async function fixture(t,files){
  const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-rnd-fresh-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const source=path.join(dir,'source'),root=path.join(dir,'managed');
  for(const [rel,content] of Object.entries(files)){await mkdir(path.dirname(path.join(source,rel)),{recursive:true});await writeFile(path.join(source,rel),content);}
  const program={id,sourceFolder:source};
  const prepared=await prepareRndWorkspace({root,program,checkSpace:noSpace});
  const read=(base,rel)=>readFile(path.join(base,rel),'utf8').catch(error=>error.code==='ENOENT'?null:Promise.reject(error));
  return {dir,source,root,program:{...program,workspace:prepared.workspace},candidate:prepared.workspace,read,sync:()=>syncRndCandidate({root,program})};
}

test('untouched candidate files follow the source; candidate edits are kept',async t=>{
  const f=await fixture(t,{'a.js':'a1\n','b.js':'b1\n','gone.js':'x\n'});
  await writeFile(path.join(f.candidate,'b.js'),'b1 plus my change\n');
  await writeFile(path.join(f.source,'a.js'),'a2\n');
  await writeFile(path.join(f.source,'new.js'),'n1\n');
  await rm(path.join(f.source,'gone.js'));
  const result=await f.sync();
  assert.deepEqual({...result},{synced:true,updated:1,added:1,removed:1,adopted:0,behind:[]});
  assert.equal(await f.read(f.candidate,'a.js'),'a2\n');
  assert.equal(await f.read(f.candidate,'new.js'),'n1\n');
  assert.equal(await f.read(f.candidate,'gone.js'),null);
  assert.equal(await f.read(f.candidate,'b.js'),'b1 plus my change\n','R&D work is never overwritten');
  assert.deepEqual({...await f.sync()},{synced:true,updated:0,added:0,removed:0,adopted:0,behind:[]},'a second pass has nothing to do');
});

test('an edit the source now contains counts as adopted and stops being listed as behind',async t=>{
  const f=await fixture(t,{'a.js':'a1\n'});
  await writeFile(path.join(f.candidate,'a.js'),'a1 fixed\n');
  await writeFile(path.join(f.candidate,'added.js'),'mine\n');
  await writeFile(path.join(f.source,'a.js'),'a1 fixed\n');
  await writeFile(path.join(f.source,'added.js'),'mine\n');
  const result=await f.sync();
  assert.equal(result.adopted,2);assert.deepEqual(result.behind,[]);
  // Once adopted, the file is ordinary again: a later source change flows in.
  await writeFile(path.join(f.source,'a.js'),'a1 fixed, then changed\n');
  assert.equal((await f.sync()).updated,1);
  assert.equal(await f.read(f.candidate,'a.js'),'a1 fixed, then changed\n');
});

test('when both sides changed a file, the candidate keeps its version and receives the current source beside it',async t=>{
  const f=await fixture(t,{'src/a.js':'a1\n','b.js':'b1\n'});
  await writeFile(path.join(f.candidate,'src/a.js'),'a1 mine\n');
  await writeFile(path.join(f.source,'src/a.js'),'a2 theirs\n');
  await writeFile(path.join(f.candidate,'b.js'),'b mine\n');
  await rm(path.join(f.source,'b.js'));
  const result=await f.sync();
  assert.deepEqual(result.behind,['b.js','src/a.js']);
  assert.equal(await f.read(f.candidate,'src/a.js'),'a1 mine\n');
  assert.equal(await f.read(f.candidate,'.rnd-upstream/src/a.js'),'a2 theirs\n');
  // R&D carries its change across; the upstream copy disappears once the source matches or is adopted.
  await writeFile(path.join(f.source,'src/a.js'),'a1 mine\n');
  const later=await f.sync();
  assert.deepEqual(later.behind,['b.js']);assert.equal(later.adopted,1);
  assert.equal(await f.read(f.candidate,'.rnd-upstream/src/a.js'),null);
});

test('a candidate from before per-file hashes is set aside intact and replaced by a fresh snapshot',async t=>{
  const f=await fixture(t,{'a.js':'a1\n'});
  await writeFile(path.join(f.candidate,'a.js'),'old work\n');
  await rm(rndBaselineFile(f.root,id));
  assert.equal((await f.sync()).synced,false,'without hashes nothing can be compared');
  await writeFile(path.join(f.source,'a.js'),'a2\n');
  const prepared=await prepareRndWorkspace({root:f.root,program:f.program,checkSpace:noSpace});
  assert.equal(prepared.reused,false);assert.match(prepared.retired,/\.retired-\d{8}T\d{6}$/);
  assert.equal(await readFile(path.join(prepared.retired,'a.js'),'utf8'),'old work\n','the old candidate is kept under its new name');
  assert.equal(await f.read(f.candidate,'a.js'),'a2\n');
  assert.ok((await stat(rndBaselineFile(f.root,id))).size>0);
  assert.equal((await readdir(f.root)).filter(name=>name.includes('.retired-')).length,2,'folder and manifest');
  assert.equal((await prepareRndWorkspace({root:f.root,program:f.program,checkSpace:noSpace})).reused,true,'the fresh candidate is reused afterwards');
});

const done=(title,nature)=>({id:title,title,area:'x',status:'done',steps:1,...(nature?{nature}:{})});
const base={id,objective:'Improve',sourceFolder:'C:\\source',workspace:'C:\\candidate',stepMinutes:45,scale:'fixes',steps:[]};

test('the task record carries what a task rests on, its owner effect, behaviour change and files',()=>{
  const update=rndTaskUpdate('x [RND_TASK]{"title":"T","nature":"possible-defect","ownerImpact":"Nobody yet","behaviorChange":"Edits pause the task","files":["src/a.js",7,""],"status":"done"}[/RND_TASK]');
  assert.equal(update.nature,'possible-defect');assert.equal(update.ownerImpact,'Nobody yet');assert.equal(update.behaviorChange,'Edits pause the task');assert.deepEqual(update.files,['src/a.js']);
  assert.equal(rndTaskUpdate('[RND_TASK]{"title":"T","nature":"vibes"}[/RND_TASK]').nature,'');
});

test('after two code-reading fixes in the last six, selection must rest on something else',()=>{
  const few={...base,tasks:[done('a','requested'),done('b','possible-defect')]};
  assert.deepEqual(rndPossibleStreak(few),{window:2,possible:1,unrecorded:0});
  assert.match(rndPrompt(few,{id:'s'}),/allowed for at most 2 of any 6 finished tasks; 1 of the last 2 were/);
  const many={...base,tasks:[done('a','possible-defect'),done('b','performance'),done('c','possible-defect'),done('d')]};
  const prompt=rndPrompt(many,{id:'s'});
  assert.match(prompt,/2 of the last 4 finished tasks fixed defects found only by reading code\. This selection must rest on something else/);
  assert.match(prompt,/do not cut text out of source files/);assert.match(prompt,/Do not download browsers, packages/);
  assert.match(prompt,/"nature":"requested \| observed-defect/);
});

test('the prompt reports how the candidate was refreshed and which files need carrying across',()=>{
  const prompt=rndPrompt({...base,candidateSync:{synced:true,updated:3,added:1,removed:0,adopted:2,behind:['src/App.jsx']}},{id:'s'});
  assert.match(prompt,/3 files updated, 1 added, 0 removed, 2 of your edits found adopted/);
  assert.match(prompt,/\["src\/App\.jsx"\]/);assert.match(prompt,/\.rnd-upstream\//);
  assert.match(rndPrompt({...base,candidateSync:{synced:false,reason:'no record',behind:[]}},{id:'s'}),/cannot be refreshed from the source \(no record\)/);
  assert.doesNotMatch(rndPrompt(base,{id:'s'}),/Candidate freshness/);
});

test('a retrospective waits until adoption or a renewed candidate gives it something to measure',()=>{
  const tasks=Array.from({length:RND_RETRO_EVERY*2},(_,index)=>done('t'+index,'requested'));
  const program={...base,tasks,sourceRevision:'r1',adoptedFiles:0};
  assert.equal(rndRetrospectiveDue(program),true,'the first review needs no comparison');
  const reviewed={...program,retrospectives:[{atClosed:RND_RETRO_EVERY,adoptedFiles:0,sourceRevision:'r1'}]};
  assert.equal(rndRetrospectiveDue(reviewed),false,'nothing was adopted since the last review');
  assert.equal(rndRetrospectiveDue({...reviewed,adoptedFiles:4}),true);
  assert.equal(rndRetrospectiveDue({...reviewed,sourceRevision:'r2'}),true);
});

test('an integration step is due after enough finished tasks are waiting, and writes the adoption summary',()=>{
  const tasks=Array.from({length:RND_INTEGRATE_EVERY},(_,index)=>done('t'+index,'requested'));
  const waiting={files:[{path:'src/a.js'}]};
  assert.equal(rndIntegrationDue({...base,tasks,adoption:waiting}),false,'older briefs start counting from now');
  assert.equal(rndIntegrationDue({...base,tasks,adoption:waiting,integratedAtClosed:1}),false);
  assert.equal(rndIntegrationDue({...base,tasks,adoption:{files:[]},integratedAtClosed:0}),false,'nothing waiting');
  assert.equal(rndIntegrationDue({...base,tasks,adoption:waiting,integratedAtClosed:0}),true);
  const prompt=rndPrompt({...base,tasks,adoption:waiting,integratedAtClosed:0},{id:'s',integration:true});
  assert.match(prompt,/This is an integration step/);assert.match(prompt,/RND-ADOPTION\.md/);assert.match(prompt,/\["src\/a\.js"\]/);
  assert.doesNotMatch(prompt,/\[RND_IDLE\] before/);
});
