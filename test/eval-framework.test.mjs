import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {existsSync} from 'node:fs';
// The model cases are kept beside the source and are not part of every copy of it.
const evalModule=new URL('../evals/model-cases/eval.mjs',import.meta.url),available=existsSync(evalModule);
const {grade,aggregateResults,validateCase,loadCase}=available?await import(evalModule.href):{};
const it=available?test:test.skip;
it('parse, transport and grader failures are harness errors, never model lows',()=>{
 const spec={grading:{checks:[{id:'one',field:'a',match:'yes'}]}};
 for(const r of [grade(spec,'bad'),grade(spec,'{}',{transportError:'offline'}),grade({grading:{checks:[{id:'x',field:'a',match:'['}]}},'{}')]){
  assert.equal(r.harness.status,'error');assert.equal(r.score,null);
  assert.equal(aggregateResults([{...r,runType:'live'}]).runs,0);
 }
});
it('only live healthy results aggregate',()=>{
 const r={passed:true,harness:{status:'ok'}};
 assert.deepEqual(aggregateResults(['selftest','simulated','legacy-unverified','live'].map(runType=>({...r,runType}))),{runs:1,passed:1});
});
it('broken fixture and unexercised criteria fail loudly in temporary case',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'eval-fixture-'));
 try{
  const spec={id:'fixture',reference:'ref',knownWrong:[{file:'wrong',fails:['one']}],grading:{checks:[{id:'one',field:'a',match:'yes'}]}};
  await writeFile(path.join(dir,'ref'),'{"a":"yes"}');await writeFile(path.join(dir,'wrong'),'{"a":"yes"}');
  await assert.rejects(validateCase({dir,spec}),/wrong fixture|unexercised/);
  await writeFile(path.join(dir,'wrong'),'{"a":"no"}');
  await validateCase({dir,spec});
  spec.grading.checks.push({id:'unused',field:'a',reject:'never'});
  await assert.rejects(validateCase({dir,spec}),/unexercised criterion: unused/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
it('revision binds grading criteria and implementation on load',async()=>{
 const a=await loadCase('installer-first-failure'),b=await loadCase('installer-root-cause');
 assert.match(a.spec.grader.revision,/^[a-f0-9]{64}$/);assert.notEqual(a.spec.grader.revision,b.spec.grader.revision);
});
