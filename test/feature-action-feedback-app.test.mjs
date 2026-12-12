import test from 'node:test';
import assert from 'node:assert/strict';
import {stat} from 'node:fs/promises';
import {qualifyFeatureHostRecovery} from '../scripts/qa-feature-host-recovery.mjs';
import {runFeatureActionFeedbackJourneys} from '../scripts/qa-feature-action-feedback.mjs';
import {withRenderedFailureDiagnostics} from '../scripts/qa-report-diagnostics.mjs';

test('built App keeps feature action outcomes visible, independent and truthful',{timeout:110000},async()=>{
  const report=await qualifyFeatureHostRecovery({wholeApp:true,exercise:runFeatureActionFeedbackJourneys});
  await withRenderedFailureDiagnostics(report,async()=>{
  assert.equal(report.passed,true,JSON.stringify(report));assert.equal(report.actionFeedback.passed,true);
  assert.ok(Object.values(report.checks).every(check=>check.passed));assert.deepEqual(report.errors,[]);
  assert.equal(report.process.servicesDrained,true);assert.equal(report.process.launcherExitObserved,true);assert.equal(report.process.writerAbsent,true);
  assert.equal(report.process.forcedQuitRequested,undefined);assert.equal(report.scratchRemoved,true);
  await assert.rejects(stat(report.output),{code:'ENOENT'});
  },{label:'feature-action-feedback-app'});
});
