import test from 'node:test';
import assert from 'node:assert/strict';
import {stat,lstat,rm} from 'node:fs/promises';
import {qualifyFeatureInput} from '../scripts/qa-feature-input.mjs';
import {withRenderedFailureDiagnostics} from '../scripts/qa-report-diagnostics.mjs';
import {assertFeatureQaTransport} from '../scripts/qa-feature-transport.mjs';

const stages=['initialPage','updatedPage','remountedPage','chatPanel','reopenedPanel','reenabledPage','previewCard','previewPage','previewPanel'];
const closed=async report=>{
 assert.equal(report.process.servicesDrained,true,JSON.stringify(report));
 assert.equal(report.process.launcherExitObserved,true);
 assert.equal(report.process.writerAbsent,true);
 assert.equal(report.scratchRemoved,true);
 await assert.rejects(stat(report.output),{code:'ENOENT'});
};
test('built App receives trusted feature input through page, panel, replacement and previews',{timeout:120000},async()=>{
 const report=await qualifyFeatureInput();
 await withRenderedFailureDiagnostics(report,async()=>{
 assert.equal(report.passed,true,JSON.stringify(report));
 assert.equal(report.dispatch.passed,true);
 assert.equal(report.dispatch.rejections.length,5);
 assert.equal(report.dispatch.durableUnchanged,true);
 assert.equal(report.dispatch.positive.bridgeSource,'ui');
 assertFeatureQaTransport(report.transport);
 assert.deepEqual(report.frameTransport,{passed:true,bridgeAbsent:true,allowedSameMount:true,blockedOtherMountNavigation:true,realAllowedRequest:true,directSubframeIpc:false});
 assert.deepEqual(Object.keys(report.checks),stages);
 assert.ok(stages.every(name=>report.checks[name].passed));
 assert.deepEqual(report.errors,[]);
 assert.deepEqual(Object.keys(report.directoryRejections),['aliasRedirect','workspaceSwitch','directoryReplace']);
 for(const probe of Object.values(report.directoryRejections)){
  assert.equal(probe.rejected,true);assert.equal(probe.mutationApplied,true);assert.equal(probe.approvalCalls,1);
  assert.equal(probe.previewsBefore,0);assert.equal(probe.previewsAfter,0);
 }
 assert.equal(report.directoryPreview.inline,false);assert.equal(report.directoryPreview.canonicalSource,true);
 assert.equal(report.directoryPreview.exactSource,true);assert.equal(report.directoryPreview.approvalCalls,1);
 assert.deepEqual(report.directorySurfaces.map(view=>view.stage),['previewCard','previewPage','previewPanel']);
 assert.ok(report.directorySurfaces.every(view=>view.marker===report.directoryPreview.marker));
 assert.equal(report.paintReceipts.length,stages.length);
 for(const name of stages){
  const receipts=report.pointerReceipts.filter(row=>row.stage===name);
  const firstOpen=name==='initialPage'||name==='previewCard';
  assert.deepEqual(receipts.map(row=>row.id),firstOpen?['text','save','read']:['read','text','save','read'],name);
  assert.ok(receipts.every(row=>row.documentId===report.checks[name].observation.documentId&&row.moves>=1),name);
 }
 assert.equal(new Set(stages.map(name=>report.checks[name].token)).size,stages.length);
 for(const name of ['retiredUpdate','retiredNavigation','retiredPanel'])assert.equal(report[name].rejected,true);
 for(const name of ['previewCard','previewPage','previewPanel'])assert.equal(report.checks[name].installedSaved,'page enabled '+report.trialId);
 for(const name of stages){
  const check=report.checks[name];
  assert.equal(check.visual.passed,true);
  assert.equal(check.visual.status,'Saved '+check.observation.expected);
  assert.equal(check.visual.readback,JSON.stringify(check.observation.expected));
  assert.equal(check.visual.samples,292);
  assert.equal(check.visual.token,check.token);
  assert.ok(check.visual.attempts>=1);
 }
 console.log(JSON.stringify({journey:'directory-backed-feature-input',directoryRejections:report.directoryRejections,directoryPreview:report.directoryPreview,surfaces:report.directorySurfaces,stages:stages.map(name=>({name,passed:report.checks[name].passed,saved:report.checks[name].observation.saved,visual:report.checks[name].visual,installedSaved:report.checks[name].installedSaved})),errors:report.errors}));
 await closed(report);
 },{label:'feature-input-app'});
});
test('a frozen pre-save image cannot qualify current acknowledged saves',{timeout:45000},async()=>{
 const report=await qualifyFeatureInput({freezeSavePaint:true});
 await withRenderedFailureDiagnostics(report,async()=>{
 assert.equal(report.passed,false,JSON.stringify(report));
 assertFeatureQaTransport(report.transport);
 assert.equal(report.currentStage,'initialPage');
 assert.deepEqual(Object.keys(report.checks),[]);
 assert.match(report.error,/Feature save paint .*timed out|Feature save paint .*deadline/);
 const current=report.frameObservations.find(frame=>frame.input?.saves===1);
 assert.ok(current);
 assert.equal(current.value,'page first '+report.trialId);
 assert.match(current.text,/Saved page first/);
 assert.equal(report.backend.saved.board,'page first '+report.trialId);
 assert.deepEqual(report.errors,[]);
 await closed(report);
 },{label:'feature-input-app:frozen-paint'});
});
test('DOM-only feature save cannot qualify pointer input even when fresh reopen succeeds',{timeout:45000},async()=>{
 const report=await qualifyFeatureInput({domOnly:true});
 await withRenderedFailureDiagnostics(report,async()=>{
 assert.equal(report.passed,false,JSON.stringify(report));
 assertFeatureQaTransport(report.transport);
 assert.equal(report.currentStage,'initialPage');
 assert.deepEqual(Object.keys(report.checks),[]);
 assert.match(report.error,/Trusted pointerdown did not reach text/);
 assert.equal(report.rejectedInput.saved,report.rejectedInput.expected);
 assert.equal(report.rejectedInput.status,'Saved '+report.rejectedInput.expected);
 assert.deepEqual(report.errors,[]);
 await closed(report);
 },{label:'feature-input-app:dom-negative'});
});
test('a rejected launch retains scratch when a partial launch cannot be observed',{timeout:15000},async()=>{
 let called=false,report;
 try{
  report=await qualifyFeatureInput({launchElectron:async()=>{called=true;throw Error('Synthetic launch rejection without an app handle');}});
  await withRenderedFailureDiagnostics(report,async()=>{
  assert.equal(called,true);assert.equal(report.passed,false);
  assert.match(report.error,/Synthetic launch rejection/);
  assert.equal(report.scratchRemoved,false);
  assert.match(report.cleanupUnverified,/partial-launch exit is unverified/);
  assert.ok((await stat(report.output)).isDirectory());
  },{label:'feature-input-app:launch-negative'});
 }finally{
  // This injected launcher never creates a child. Only the test can establish
  // that stronger condition and remove its own isolated temporary fixture.
  if(report){assert.equal((await lstat(report.output)).isSymbolicLink(),false);await rm(report.output,{recursive:true,force:true});}
 }
});
