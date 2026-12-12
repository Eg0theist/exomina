import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {featureRelaunchBackend,assertRelaunchReceipt,RELAUNCH_ID,UNREADABLE_ID,damagedRelaunchText} from '../scripts/qa-feature-relaunch-backend.mjs';

async function fixture(work){const root=await mkdtemp(path.join(tmpdir(),'exomina-relaunch-backend-test-'));try{await work(root);}finally{await rm(root,{recursive:true,force:true});}}
test('cold resume requires an existing marker and never creates a fixture',()=>fixture(async root=>{
 await assert.rejects(featureRelaunchBackend({root,resume:true}),{code:'ENOENT'});
 await assert.rejects(readFile(path.join(root,'relaunch-fixture.json')),{code:'ENOENT'});
}));
test('cold resume requires a registry and never rebuilds it from the fixture marker',()=>fixture(async root=>{
 const qa=await featureRelaunchBackend({root});await qa.close();
 const registry=path.join(root,'features','registry.json');await rm(registry);
 await assert.rejects(featureRelaunchBackend({root,resume:true}),{code:'ENOENT'});
 await assert.rejects(readFile(registry),{code:'ENOENT'});
}));
test('seed cannot silently overwrite an existing fixture',()=>fixture(async root=>{
 const qa=await featureRelaunchBackend({root});try{await assert.rejects(featureRelaunchBackend({root}),/seed must never overwrite/);}finally{await qa.close();}
}));
test('cold resume rejects lost package identities before opening the shell',()=>fixture(async root=>{
 const qa=await featureRelaunchBackend({root});await qa.close();
 const marker=path.join(root,'relaunch-fixture.json'),original=await readFile(marker,'utf8');
 await writeFile(marker,JSON.stringify({...JSON.parse(original),generations:{}}));
 await assert.rejects(featureRelaunchBackend({root,resume:true}),/Both original package identities/);
 await writeFile(marker,original);const registry=path.join(root,'features','registry.json');await writeFile(registry,'{}');
 await assert.rejects(featureRelaunchBackend({root,resume:true}),/Cold registry must contain/);
 assert.equal(await readFile(registry,'utf8'),'{}');
}));
test('real cold services preserve acknowledged controls, rejected writes and malformed bytes',()=>fixture(async root=>{
 let qa=await featureRelaunchBackend({root});
 await qa.sandbox.setAccess(RELAUNCH_ID,{key:'notes',on:false,autoTasks:true});
 await qa.sandbox.setLimits(RELAUNCH_ID,{aiPerDay:7,tasksPerDay:4});
 await qa.sandbox.setPlacement(RELAUNCH_ID,{page:true,panel:false});
 const mount=await qa.sandbox.mount({id:RELAUNCH_ID,placement:'page'});await qa.sandbox.call(mount.token,'storage.set',{key:'board',value:'saved before cold reopen'});
 const expected=await qa.receipt(),before=await qa.durable();
 qa.failNextControlWrite();await assert.rejects(qa.sandbox.setLimits(RELAUNCH_ID,{aiPerDay:19}),/Synthetic relaunch/);
 assert.equal((await qa.durable()).host.sha256,before.host.sha256);await qa.close();
 qa=await featureRelaunchBackend({root,resume:true});
 try{
  assert.equal(qa.seedCalls,0);assertRelaunchReceipt(await qa.receipt(),expected);
  assert.equal((await qa.durable()).host.sha256,before.host.sha256);
  assert.equal(await readFile(qa.damagedFile,'utf8'),damagedRelaunchText);
  assert.ok((await qa.sandbox.hostView(UNREADABLE_ID)).error);
  const token=await qa.tokenProbe(mount.token);assert.equal(token.value,expected.board);
 }finally{await qa.close();}
}));
test('cold receipt oracle rejects lost durable controls despite an earlier correct cache',()=>fixture(async root=>{
 let qa=await featureRelaunchBackend({root});await qa.sandbox.setLimits(RELAUNCH_ID,{aiPerDay:7,tasksPerDay:4});
 const mount=await qa.sandbox.mount({id:RELAUNCH_ID,placement:'page'});await qa.sandbox.call(mount.token,'storage.set',{key:'board',value:'committed'});
 const expected=await qa.receipt(),host=qa.hostFile;await qa.close();
 await writeFile(host,'{}');
 qa=await featureRelaunchBackend({root,resume:true});
 try{const cold=await qa.receipt();assert.throws(()=>assertRelaunchReceipt(cold,expected),/Cold controls/);}
 finally{await qa.close();}
}));
test('cold receipt oracle rejects lost own data through a real fresh read',()=>fixture(async root=>{
 let qa=await featureRelaunchBackend({root});await qa.sandbox.setLimits(RELAUNCH_ID,{aiPerDay:7,tasksPerDay:4});
 const mount=await qa.sandbox.mount({id:RELAUNCH_ID,placement:'page'});await qa.sandbox.call(mount.token,'storage.set',{key:'board',value:'committed'});
 const expected=await qa.receipt(),store=qa.sandbox.storeFile(RELAUNCH_ID);await qa.close();
 await writeFile(store,JSON.stringify({board:'lost'}));
 qa=await featureRelaunchBackend({root,resume:true});
 try{const cold=await qa.receipt();assert.throws(()=>assertRelaunchReceipt(cold,expected),/Cold own data/);}finally{await qa.close();}
}));
