import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {SkillLibrary} from '../desktop/skill-library.mjs';
async function fixture(t){
 const dir=await mkdtemp(path.join(os.tmpdir(),'usage-e-'));
 const config={dir,getChat:id=>({id,private:id==='private'}),approve:async()=>true};
 const lib=await new SkillLibrary(config).init();t.after(async()=>{await lib.queue;await rm(dir,{recursive:true,force:true});});
 const skill=(await lib.call({action:'create',name:'Old name',description:'d',instructions:'i'},'a')).skill;
 return {lib,skill,config,dir};
}
test('one load stores dimensions only; rename/miss reporting and deletion survive reload',async t=>{
 const {lib,skill,config,dir}=await fixture(t);
 const marker='NEVER_STORE_ARGUMENT_83';await lib.call({action:'read',id:skill.id},'a',{arguments:marker,argumentLength:marker.length,provider:'p',model:'m'});await lib.queue;
 assert.equal(lib.state.usage.length,1);assert.equal(lib.state.usage[0].argumentLength,marker.length);
 assert.ok(!(await readFile(path.join(dir,'library.json'),'utf8')).includes(marker));
 await lib.call({action:'revise',id:skill.id,baseRevision:1,name:'New name'},'a');
 await lib.recordUsage('a',{name:'Old name'});await lib.recordUsage('a',{name:'Absent'});
 const report=lib.reportUsage('a',{missingThreshold:1});assert.equal(report.mostUsed[0].count,1);
 assert.deepEqual(report.missing.find(x=>x.name==='old name').renamedSkillIds,[skill.id]);assert.deepEqual(report.missing.find(x=>x.name==='absent').renamedSkillIds,[]);
 await assert.rejects(lib.call({action:'read',id:skill.id},'private'),/non-private/);
 await lib.deleteScopeSkills({kind:'chat',id:'a'});const reload=await new SkillLibrary(config).init();assert.deepEqual(reload.state.usage,[]);assert.deepEqual(reload.state.skills,[]);
});
test('read does not wait for persistence; rejection is caught and counted',async t=>{
 const {lib,skill}=await fixture(t);let release;lib.writeState=()=>new Promise((_,reject)=>{release=reject;});
 const read=lib.call({action:'read',id:skill.id},'a');
 const result=await Promise.race([read,new Promise(resolve=>setTimeout(()=>resolve('blocked'),100))]);
 // Release even on failure so the fixture can clean up.
 while(!release)await new Promise(resolve=>setTimeout(resolve,1));
 release(Error('disk'));await lib.queue;
 assert.notEqual(result,'blocked');assert.equal(lib.usageFailures,1);
});
test('load drops malformed usage rows without dropping valid records',async t=>{
 const {lib,skill,config,dir}=await fixture(t);await lib.recordUsage('a',{skillId:skill.id,revision:1});
 const state=structuredClone(lib.state),row=state.usage[0];
 state.usage.push({...row,arguments:'secret'},{...row,revision:99},{...row,argumentLength:-1},{...row,scope:{kind:'all'}},{...row,timestamp:'bad'});
 await writeFile(path.join(dir,'library.json'),JSON.stringify(state));
 const reload=await new SkillLibrary(config).init();assert.equal(reload.state.usage.length,1);
});
