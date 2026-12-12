import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {featureInputBackend,INPUT_FEATURE_ID} from '../scripts/qa-feature-input-backend.mjs';
import {DIRECTORY_PREVIEW_MARKER} from '../scripts/qa-feature-directory-preview.mjs';

test('input fixture rejects mutated directories and retains exact directory-backed preview isolation',async t=>{
 const root=await mkdtemp(path.join(tmpdir(),'exomina-directory-preview-qa-'));let qa;
 t.after(async()=>{
  try{await qa?.close();}catch(error){t.diagnostic('Synthetic directory fixture retained because service drain failed: '+root);throw error;}
  await rm(root,{recursive:true,force:true});
 });
 qa=await featureInputBackend({root});
 const installed=qa.packages.record(INPUT_FEATURE_ID),approve=qa.packages.approve,exclude=qa.packages.exclude;
 const retained=qa.packages.prepare([{name:'exomina-feature.json',text:JSON.stringify({id:'unrelated-panel',name:'Unrelated panel',description:'Retained fixture preview',version:'1.0.0',apiVersion:1,panel:'panel.html'})},{name:'panel.html',text:'<p>Retain this unrelated preview</p>'}],'other-chat');
 const retainedCandidate=qa.packages.candidate(retained.previewId,'other-chat');
 const mount=await qa.sandbox.mount({id:INPUT_FEATURE_ID,placement:'page'});
 await qa.sandbox.call(mount.token,'storage.set',{key:'board',value:'retained installed data'});qa.sandbox.unmount(mount.token);
 for(const mode of ['aliasRedirect','workspaceSwitch','directoryReplace']){
  const receipt=await qa.directoryTrial(mode);
  assert.equal(receipt.mode,mode);assert.equal(receipt.rejected,true);assert.equal(receipt.mutationApplied,true);assert.equal(receipt.approvalCalls,1);
  assert.equal(receipt.previewsBefore,1);assert.equal(receipt.previewsAfter,1);
  assert.equal(qa.packages.candidate(retained.previewId,'other-chat'),retainedCandidate);
  assert.equal(qa.packages.approve,approve);assert.equal(qa.packages.exclude,exclude);
  assert.equal(qa.packages.previewsFor('content-hit').length,0);assert.equal(qa.packages.record(INPUT_FEATURE_ID),installed);
 }
 const receipt=await qa.preview(),candidate=qa.packages.candidate(receipt.previewId,'content-hit');
 assert.equal(candidate.inline,false);assert.equal(candidate.root,await realpath(candidate.root));assert.equal(receipt.exactSource,true);
 assert.equal(candidate.manifest.version,'1.2.0');assert.equal(installed.manifest.version,'1.0.0');
 const source=await qa.packages.source({previewId:receipt.previewId},'content-hit');
 assert.ok(source.files.find(file=>file.name==='page.html').text.includes(DIRECTORY_PREVIEW_MARKER));
 await assert.rejects(qa.packages.source({previewId:receipt.previewId},'other-chat'),/belongs/);
 assert.equal(await qa.fresh(),'retained installed data');
 assert.equal(qa.packages.approve,approve);assert.equal(qa.packages.exclude,exclude);
});
