import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {waitingBackend} from '../scripts/qa-waiting-backend.mjs';

const fixture=async check=>{
  const output=await mkdtemp(path.join(os.tmpdir(),'exomina-waiting-resume-unit-'));
  const opened=new Set(),errors=[];
  const close=async backend=>{if(opened.has(backend)){await backend.close();opened.delete(backend);}};
  try{await check(path.join(output,'data'),async options=>{const backend=await waitingBackend({emit:()=>{},...options});opened.add(backend);return backend;},close);}
  catch(error){errors.push(error);}
  const results=await Promise.allSettled([...opened].map(close));
  errors.push(...results.filter(result=>result.status==='rejected').map(result=>result.reason));
  try{await rm(output,{recursive:true,force:true,maxRetries:0});}catch(error){errors.push(error);}
  if(errors.length===1)throw errors[0];if(errors.length>1)throw new AggregateError(errors,'Fixture checks or cleanup failed');
};

test('waiting resume requires an existing fixture marker instead of reseeding',async()=>{
  await fixture(async(profile,open)=>{await assert.rejects(open({profile,resume:true}),{code:'ENOENT'});});
});

test('waiting resume preserves exact fixture identities, deleted tasks and acknowledged edits',async()=>{
  await fixture(async(profile,open,close)=>{
    const first=await open({profile});
    const ids=first.ids,note=first.notes.view().notes[0],noteId=note.id;
    await first.workbench.saveProject({...first.workbench.project(ids.project),instructions:'Distinct saved project café 🛰'});
    await first.notes.update({...note,text:'Distinct saved note 🧭'});
    await first.workbench.remove('schedules',ids.retiring);
    const chat=first.store.conversation('content-hit');chat.messages[0].content='Persisted restart search 🛰';
    await first.store.save();await close(first);
    const marker=JSON.parse(await readFile(path.join(profile,'qa-waiting-fixture.json'),'utf8'));
    assert.deepEqual(marker.ids,ids);assert.equal(marker.noteId,noteId);
    const second=await open({profile,resume:true});
    assert.deepEqual(second.ids,ids);assert.equal(second.notes.view().notes[0].id,noteId);
    assert.equal(second.workbench.project(ids.project).instructions,'Distinct saved project café 🛰');
    assert.equal(second.notes.view().notes[0].text,'Distinct saved note 🧭');
    assert.equal(second.store.state.schedules.some(task=>task.id===ids.retiring),false);
    assert.equal(second.store.state.agentTriggers.find(trigger=>trigger.id===ids.trigger).enabled,false);
    assert.equal(second.store.conversation('content-hit').messages[0].content,'Persisted restart search 🛰');
    assert.equal(second.store.state.projects.length,1);assert.equal(second.store.state.schedules.length,2);
    assert.equal(second.store.state.scratchpad.notes.length,1);
  });
});

for(const corruption of ['version','state','note'])test('waiting resume rejects missing or invalid '+corruption+' without reseeding',async()=>{
 await fixture(async(profile,open,close)=>{
  const first=await open({profile});
  if(corruption==='note'){first.store.state.scratchpad.notes=[];await first.store.save();}
  await close(first);
  if(corruption==='version'){
   const file=path.join(profile,'qa-waiting-fixture.json'),marker=JSON.parse(await readFile(file,'utf8'));
   marker.version=99;await writeFile(file,JSON.stringify(marker));
  }
  if(corruption==='state')await rm(path.join(profile,'state.json'));
  await assert.rejects(open({profile,resume:true}),corruption==='state'?{code:'ENOENT'}:{code:'ERR_ASSERTION'});
 });
});
