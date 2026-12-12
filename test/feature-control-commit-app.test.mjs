import test from 'node:test';
import assert from 'node:assert/strict';
import {stat} from 'node:fs/promises';
import {qualifyFeatureHostRecovery} from '../scripts/qa-feature-host-recovery.mjs';
import {withRenderedFailureDiagnostics} from '../scripts/qa-report-diagnostics.mjs';

test('built App preserves acknowledged feature controls on failed saves and accepts explicit retries',{timeout:90000},async()=>{
  const report=await qualifyFeatureHostRecovery({wholeApp:true,controlCommitJourneys:true,stopJourneys:true});
  await withRenderedFailureDiagnostics(report,async()=>{
  assert.equal(report.passed,true,JSON.stringify(report));
  assert.deepEqual(Object.keys(report.controlCommit),['access','automaticTasks','limits','placement','automation','freshReopen']);
  assert.ok(Object.values(report.controlCommit).every(check=>check.passed));
  assert.equal(report.controlCommit.limits.failedSaveRestoredValue,true);
  assert.ok(Object.values(report.checks).every(check=>check.passed));
  assert.deepEqual(Object.keys(report.stop),['saveFailure','restartFailure','success']);
  assert.ok(Object.values(report.stop).every(check=>check.passed&&check.signalAborted&&check.invocations===1&&check.restarts===1));
  assert.equal(report.stop.saveFailure.reopened.enabled,true);
  assert.equal(report.stop.restartFailure.reopened.enabled,false);
  assert.equal(report.stop.success.reopened.enabled,false);
  assert.deepEqual(report.errors,[]);
  assert.equal(report.process.servicesDrained,true);
  assert.equal(report.process.launcherExitObserved,true);
  assert.equal(report.process.writerAbsent,true);
  assert.equal(report.process.forcedQuitRequested,undefined);
  assert.equal(report.scratchRemoved,true);
  await assert.rejects(stat(report.output),{code:'ENOENT'});
  },{label:'feature-control-commit-app'});
});
