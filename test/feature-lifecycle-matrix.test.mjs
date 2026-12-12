import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {FeaturePackages} from '../desktop/feature-packages.mjs';
import {FeatureSandbox} from '../desktop/feature-sandbox.mjs';
function files(id,version='1.0.0',worker=true){return [{name:'exomina-feature.json',text:JSON.stringify({id,name:id,description:'Lifecycle fixture',version,apiVersion:worker?1:2,...(worker?{worker:'logic.js',trust:'trusted-node'}:{app:{page:{file:'page.html'},script:'logic.js'},permissions:{notify:true}})})},{name:'logic.js',text:'// inert fixture'},{name:'page.html',text:'<p>fixture</p>'}];}
async function fixture(t){
 const root=await mkdtemp(path.join(os.tmpdir(),'feature-matrix-'));let servers=[],fail=false;
 const handlers=new Map(),stops=[];
 const external={status:[],async disconnect(id){stops.push(id);handlers.delete(id);this.status=this.status.filter(x=>x.id!==id);},async refresh(_owner,{serverIds}){
  for(const id of serverIds){const server=servers.find(s=>s.id===id);handlers.set(id,server.featureGeneration);if(fail){fail=false;throw Error('half registration');}this.status.push({id,connected:true});}
 }};
 const packages=await new FeaturePackages({root,approve:async()=>true,getServers:()=>servers,saveServers:async value=>{servers=value;},external}).init();
 t.after(async()=>{await packages.previewSaves;await rm(root,{recursive:true,force:true});});
 const install=async(id,version,worker=true)=>{const p=packages.prepare(files(id,version,worker),'chat');return packages.activate(p.previewId,'chat');};
 return {packages,handlers,stops,install,fail:()=>{fail=true;}};
}
test('two overlapping activations commit one generation and one handler',async t=>{
 const f=await fixture(t),p=f.packages.prepare(files('overlap'),'chat');
 const outcomes=await Promise.allSettled([f.packages.activate(p.previewId,'chat'),f.packages.activate(p.previewId,'chat')]);
 assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);assert.equal(f.handlers.size,1);
 assert.equal(f.handlers.get('pkg_overlap'),f.packages.records.overlap.generation);
});
test('failure halfway through registration leaves exactly previous generation and handlers',async t=>{
 const f=await fixture(t);await f.install('restore');const previous=f.packages.records.restore.generation;
 f.fail();await assert.rejects(f.install('restore','2.0.0'),/half registration/);
 assert.equal(f.packages.records.restore.generation,previous);assert.deepEqual([...f.handlers],[['pkg_restore',previous]]);
});
test('failed update of A never stops B',async t=>{
 const f=await fixture(t);await f.install('alpha');await f.install('beta');const before=f.handlers.get('pkg_beta');f.stops.length=0;
 f.fail();await assert.rejects(f.install('alpha','2.0.0'),/half registration/);
 assert.equal(f.handlers.get('pkg_beta'),before);assert.ok(!f.stops.includes('pkg_beta'));
});
test('old generation callback after rollback cannot perform an effect',async t=>{
 const f=await fixture(t);await f.install('sandbox','1.0.0',false);
 const effects=[],sandbox=new FeatureSandbox({packages:f.packages,notify:v=>effects.push(v)});
 await f.install('sandbox','2.0.0',false);const mount=await sandbox.mount({id:'sandbox',placement:'page'});
 await f.packages.change('sandbox','rollback','chat');
 await assert.rejects(sandbox.call(mount.token,'notify',{text:'late'}),/updated|turned off/);assert.deepEqual(effects,[]);
});
test('dependent teardown observes revoked tokens before notification and logic teardown',async t=>{
 const f=await fixture(t);await f.install('sandbox','1.0.0',false);
 const order=[],sandbox=new FeatureSandbox({packages:f.packages,emit:event=>{if(event.type==='feature.revoked'){assert.equal(sandbox.mounts.size,0);order.push('event');}}});
 const mounted=await sandbox.mount({id:'sandbox',placement:'page'}),mount=sandbox.mounts.get(mounted.token);
 sandbox.logic={revoked(tokens){assert.equal(mount.controller.signal.aborted,true);assert.equal(sandbox.mounts.has(tokens[0]),false);order.push('logic');}};
 mount.controller.signal.addEventListener('abort',()=>order.push('abort'));
 await f.packages.change('sandbox','disable','chat');sandbox.sync();
 assert.deepEqual(order,['abort','event','logic']);
});
