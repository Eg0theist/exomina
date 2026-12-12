import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {featurePreviewColdBackend,COLD_PREVIEW_ID,COLD_PREVIEW_OWNER,COLD_INSTALLED_VALUE} from '../scripts/qa-feature-preview-cold-backend.mjs';

async function fixture(t){
 const root=await mkdtemp(path.join(tmpdir(),'exomina-preview-cold-unit-'));let qa;
 t.after(async()=>{await qa?.close();await rm(root,{recursive:true,force:true});});
 qa=await featurePreviewColdBackend({root});
 return {get qa(){return qa;},root,async reopen(){await qa.close();qa=await featurePreviewColdBackend({root,resume:true});return qa;}};
}
test('pending directory previews restore original canonical source without seed or alias reuse',async t=>{
 const f=await fixture(t),before=await f.qa.receipt(),durable=await f.qa.durable();
 assert.equal(before.seedCalls,4);
 await f.qa.alterForCold();await f.reopen();
 const after=await f.qa.receipt();assert.equal(after.seedCalls,0);assert.equal(after.seedId,before.seedId);
 assert.deepEqual(after.previews.stable,before.previews.stable);
 assert.equal(after.previews.changed,null);assert.equal(after.previews.missing,null);
 assert.equal(after.generation,before.generation);assert.equal(after.board,COLD_INSTALLED_VALUE);
 assert.deepEqual(await f.qa.durable(),durable);
});
test('cold preview storage is sample-only and retired mounts cannot reach a new registry',async t=>{
 const f=await fixture(t),id=f.qa.seed.previews.stable.previewId;
 const mount=await f.qa.sandbox.mount({previewId:id,owner:COLD_PREVIEW_OWNER,placement:'card'});
 await f.qa.sandbox.call(mount.token,'storage.set',{key:'board',value:'sample before restart'});
 assert.equal((await f.qa.receipt()).board,COLD_INSTALLED_VALUE);
 await f.qa.alterForCold();await f.reopen();
 assert.deepEqual(await f.qa.assertRejected(mount.token),{changedRejected:true,missingRejected:true,otherOwnerRejected:true,retiredRejected:true});
 const restored=await f.qa.sandbox.mount({previewId:id,owner:COLD_PREVIEW_OWNER,placement:'page'});
 assert.equal(await f.qa.sandbox.call(restored.token,'storage.get',{key:'board'}),null);
});
test('activation of a restored preview copies reviewed bytes and preserves installed data',async t=>{
 const f=await fixture(t),expected=f.qa.seed.previews.stable;
 await f.qa.alterForCold();await f.reopen();
 await f.qa.invoke('features.activate',{previewId:expected.previewId,conversationId:COLD_PREVIEW_OWNER});
 const source=await f.qa.installedSource();assert.equal(source.digest,expected.digest);assert.deepEqual(source.files,expected.files);
 assert.equal((await f.qa.receipt()).board,COLD_INSTALLED_VALUE);
 const generation=f.qa.packages.record(COLD_PREVIEW_ID).generation;await f.reopen();
 assert.equal(f.qa.packages.record(COLD_PREVIEW_ID).generation,generation);assert.deepEqual(await f.qa.installedSource(),source);
 assert.equal((await f.qa.receipt()).previews.stable,null);
});
test('resume cannot quietly recreate a missing seed fixture',async t=>{
 const root=await mkdtemp(path.join(tmpdir(),'exomina-preview-cold-missing-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await assert.rejects(featurePreviewColdBackend({root,resume:true}),{code:'ENOENT'});
 await assert.rejects(readFile(path.join(root,'features','registry.json')),{code:'ENOENT'});
});
