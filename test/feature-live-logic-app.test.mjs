import test from 'node:test';
import assert from 'node:assert/strict';
import {stat} from 'node:fs/promises';
import {qualifyFeatureHostRecovery} from '../scripts/qa-feature-host-recovery.mjs';
import {withRenderedFailureDiagnostics} from '../scripts/qa-report-diagnostics.mjs';

test('built App Stop retires actual logic frames despite save failure; real rerun and negative control',{timeout:120000},async()=>{
  const report=await qualifyFeatureHostRecovery({wholeApp:true,controlCommitJourneys:true,liveLogicJourneys:true});
  await withRenderedFailureDiagnostics(report,async()=>{
  assert.equal(report.passed,true,JSON.stringify(report));
  assert.deepEqual(Object.keys(report.liveLogic),['failedOffSave','savedOff','explicitRerun','withheldRestart']);
  assert.ok(Object.values(report.liveLogic).every(check=>check.passed));
  assert.ok(Object.values(report.checks).every(check=>check.passed));
  assert.ok(Object.values(report.controlCommit).every(check=>check.passed));
  assert.equal(report.liveLogic.withheldRestart.oracleRejected,true);
  assert.deepEqual(report.errors,[]);
  assert.equal(report.process.servicesDrained,true);
  assert.equal(report.process.launcherExitObserved,true);
  assert.equal(report.process.writerAbsent,true);
  assert.equal(report.process.forcedQuitRequested,undefined);
  assert.equal(report.scratchRemoved,true);
  await assert.rejects(stat(report.output),{code:'ENOENT'});
  },{label:'feature-live-logic-app'});
});
