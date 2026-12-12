import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {mkdtemp,mkdir,writeFile,readFile,symlink,access,utimes,rm} from 'node:fs/promises';
import {removeQaOutput,pruneQaOutputs} from '../scripts/qa-output-cleanup.mjs';

const exists=file=>access(file).then(()=>true,()=>false);
async function fixture(){
  const work=await mkdtemp(path.join(os.tmpdir(),'qa-cleanup-')),target=path.join(work,'candidate');
  await mkdir(target);await writeFile(path.join(target,'Exomina.exe'),'package');
  return {work,target,done:()=>rm(work,{recursive:true,force:true})};
}

test('removing a QA output detaches junctions and keeps the linked package intact',async()=>{
  const {work,target,done}=await fixture();
  try{
    const output=path.join(work,'qa-update-handoff-abc123');
    await mkdir(path.join(output,'install/App/nested'),{recursive:true});
    await writeFile(path.join(output,'install/App/Exomina.exe'),'copy');
    await symlink(target,path.join(output,'install/App/resources'),'junction');
    await symlink(target,path.join(output,'install/App/nested/deep'),'junction');
    assert.equal(await removeQaOutput(output,{work}),true);
    assert.equal(await exists(output),false);
    assert.equal(await readFile(path.join(target,'Exomina.exe'),'utf8'),'package');
    assert.equal(await removeQaOutput(output,{work}),false);
  }finally{await done();}
});

test('only QA output folders directly inside the work folder can be removed',async()=>{
  const {work,target,done}=await fixture();
  try{
    for(const bad of [target,path.join(work,'nested','qa-x'),path.join(work,'..','qa-x'),path.join(work,'qa-x','..','candidate')])
      await assert.rejects(removeQaOutput(bad,{work}),/not a QA output/);
    const linked=path.join(work,'qa-linked');await symlink(target,linked,'junction');
    await assert.rejects(removeQaOutput(linked,{work}),/linked QA output/);
    assert.equal(await readFile(path.join(target,'Exomina.exe'),'utf8'),'package');
  }finally{await done();}
});

test('pruning removes only old outputs with the named prefixes',async()=>{
  const {work,done}=await fixture();
  try{
    const old=Date.now()/1000-8*24*3600;
    for(const name of ['qa-update-candidate-old','qa-update-handoff-old','qa-update-candidate-new','qa-other-old']){await mkdir(path.join(work,name));if(name.endsWith('old'))await utimes(path.join(work,name),old,old);}
    const removed=await pruneQaOutputs(['qa-update-candidate-','qa-update-handoff-'],{work});
    assert.deepEqual(removed.sort(),['qa-update-candidate-old','qa-update-handoff-old']);
    assert.equal(await exists(path.join(work,'qa-update-candidate-new')),true);
    assert.equal(await exists(path.join(work,'qa-other-old')),true);
  }finally{await done();}
});
