import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,mkdir,readFile,writeFile,rm,lstat} from 'node:fs/promises';
import {prepareRndWorkspace,syncRndCandidate,linkRndDependencies} from '../desktop/rnd-workspace.mjs';
import {rndPrompt,rndUnqualified,RND_QUALIFY_FILES} from '../desktop/rnd.mjs';

const run=promisify(execFile);
const id='11111111-2222-4333-8444-555555555555';
async function fixture(t,{packages=true}={}){
  const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-rnd-deps-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const source=path.join(dir,'source'),root=path.join(dir,'managed');
  await mkdir(path.join(source,'desktop'),{recursive:true});
  await writeFile(path.join(source,'desktop','uses.mjs'),"import value from 'sample-package';\nconsole.log(value);\n");
  if(packages){
    await mkdir(path.join(source,'node_modules','sample-package'),{recursive:true});
    await writeFile(path.join(source,'node_modules','sample-package','package.json'),'{"name":"sample-package","version":"1.0.0","type":"module","exports":"./index.js"}\n');
    await writeFile(path.join(source,'node_modules','sample-package','index.js'),"export default 'from the source packages';\n");
  }
  const program={id,sourceFolder:source};
  const prepared=await prepareRndWorkspace({root,program,checkSpace:async()=>{}});
  return {dir,source,root,program:{...program,workspace:prepared.workspace},candidate:prepared.workspace};
}

test('installed packages resolve from the candidate through a link beside it, never inside it',async t=>{
  const f=await fixture(t);
  await assert.rejects(run(process.execPath,[path.join(f.candidate,'desktop','uses.mjs')]),/sample-package/,'without the link the candidate cannot load packages');
  assert.deepEqual(await linkRndDependencies({root:f.root,program:f.program}),{available:true,created:true});
  assert.equal((await lstat(path.join(f.root,'node_modules'))).isSymbolicLink(),true);
  await assert.rejects(lstat(path.join(f.candidate,'node_modules')),{code:'ENOENT'});
  const {stdout}=await run(process.execPath,[path.join(f.candidate,'desktop','uses.mjs')]);
  assert.equal(stdout.trim(),'from the source packages');
  assert.deepEqual(await linkRndDependencies({root:f.root,program:f.program}),{available:true,created:false});
});

test('the candidate still refreshes with the link present, and removing the candidate leaves the source packages alone',async t=>{
  const f=await fixture(t);
  await linkRndDependencies({root:f.root,program:f.program});
  await writeFile(path.join(f.source,'desktop','uses.mjs'),'// changed in the source\n');
  const result=await syncRndCandidate({root:f.root,program:f.program});
  assert.equal(result.synced,true);assert.equal(result.updated,1);
  assert.equal((await prepareRndWorkspace({root:f.root,program:f.program,checkSpace:async()=>{}})).reused,true);
  // Something installed inside the candidate stays there.
  await mkdir(path.join(f.candidate,'node_modules','stray'),{recursive:true});
  await rm(f.candidate,{recursive:true,force:true});
  assert.match(await readFile(path.join(f.source,'node_modules','sample-package','index.js'),'utf8'),/from the source packages/);
  await assert.rejects(lstat(path.join(f.source,'node_modules','stray')),{code:'ENOENT'});
});

test('no link is made without source packages, over a folder Exomina did not create, or for another source',async t=>{
  const bare=await fixture(t,{packages:false});
  const none=await linkRndDependencies({root:bare.root,program:bare.program});
  assert.equal(none.available,false);assert.match(none.reason,/no installed packages/);
  await assert.rejects(lstat(path.join(bare.root,'node_modules')),{code:'ENOENT'});

  const own=await fixture(t);
  await mkdir(path.join(own.root,'node_modules'));
  const kept=await linkRndDependencies({root:own.root,program:own.program});
  assert.equal(kept.available,false);assert.match(kept.reason,/did not create/);

  const first=await fixture(t),second=await fixture(t);
  await linkRndDependencies({root:first.root,program:first.program});
  const other=await linkRndDependencies({root:first.root,program:{...first.program,sourceFolder:second.source}});
  assert.equal(other.available,false);assert.match(other.reason,/another source/);
});

const base={id,objective:'Improve',sourceFolder:'C:\\source',workspace:'C:\\candidate',stepMinutes:45,scale:'projects',steps:[]};
const finished=(title,files,summary)=>({title,area:'x',status:'done',steps:1,kind:'product',nature:'requested',files,summary,check:'tests passed'});
const linked={available:true,reason:''};

test('with packages available R&D is told to build and render interface work; without them the old limit stands',()=>{
  const prompt=rndPrompt({...base,candidateDependencies:linked},{id:'s'});
  assert.match(prompt,/is not done on module tests alone: build the renderer/);
  assert.match(prompt,/must not create, install, update or delete packages/);
  assert.match(prompt,/never the owner's profile, accounts or real model requests/);
  assert.doesNotMatch(prompt,/say so in the report as an adoption check/);
  const without=rndPrompt({...base,candidateDependencies:{available:false,reason:'The source has no installed packages.'}},{id:'s'});
  assert.match(without,/say so in the report as an adoption check\. Installed packages are not available to this candidate \(The source has no installed packages\.\)/);
  assert.match(rndPrompt(base,{id:'s'}),/say so in the report as an adoption check\. Keep evidence/);
});

test('integration is finished when only tests needing files the candidate never gets still fail',()=>{
  const tasks=[finished('Search stays responsive',['src/ChatSidebar.jsx'],'Module checks pass; rendered acceptance remains open.')];
  const prompt=rndPrompt({...base,tasks,adoption:{files:[{path:'src/ChatSidebar.jsx'}]},integratedAtClosed:0,candidateDependencies:linked},{id:'s',integration:true});
  assert.match(prompt,/doneWhen to the full test command showing no failure other than tests that need files the candidate is never given/);
  assert.match(prompt,/the status is done, not parked/);
  assert.match(prompt,/still list a look at the real app as open \(untrusted evidence\): \["Search stays responsive"\]/);
  assert.doesNotMatch(prompt,/doneWhen to the full test command passing/);
});

test('unqualified work means finished tasks with files still waiting whose report leaves the real app open',()=>{
  const tasks=[
    finished('Waiting and unseen',['src/A.jsx'],'Rendered acceptance remains open.'),
    finished('Waiting and seen',['src/B.jsx'],'Rendered check observed the new control working.'),
    finished('Already adopted',['src/C.jsx'],'Rendered acceptance remains open.'),
    {...finished('Workflow step',['src/A.jsx'],'Real-app checks remain open.'),kind:'workflow'}
  ];
  const program={...base,tasks,adoption:{files:[{path:'src\\A.jsx'},{path:'src/B.jsx'}]}};
  assert.deepEqual(rndUnqualified(program).map(task=>task.title),['Waiting and unseen']);
});

test('once a pile is waiting unseen, selection is steered to qualifying it before adding more',()=>{
  const files=Array.from({length:RND_QUALIFY_FILES},(_,index)=>({path:`src/f${index}.jsx`}));
  const tasks=[finished('Waiting and unseen',['src/f0.jsx'],'Rendered acceptance remains open.')];
  const pile={...base,tasks,adoption:{files},candidateDependencies:linked};
  const prompt=rndPrompt(pile,{id:'s'});
  assert.match(prompt,/Qualification comes first this time: 30 changed files are waiting/);
  assert.match(prompt,/\["Waiting and unseen"\]/);
  assert.doesNotMatch(rndPrompt({...pile,adoption:{files:files.slice(1)}},{id:'s'}),/Qualification comes first/,'a small pile does not trigger it');
  assert.doesNotMatch(rndPrompt({...pile,candidateDependencies:null},{id:'s'}),/Qualification comes first/,'it cannot be asked without the means to render');
  assert.doesNotMatch(rndPrompt({...pile,tasks:[finished('Seen',['src/f0.jsx'],'Rendered check observed it working.')]},{id:'s'}),/Qualification comes first/);
  const current={...pile,tasks:[...tasks,{id:'now',title:'In progress',area:'y',status:'continue',steps:1,kind:'product'}],currentTaskId:'now'};
  assert.doesNotMatch(rndPrompt(current,{id:'s'}),/Qualification comes first/,'a task in progress continues');
});
