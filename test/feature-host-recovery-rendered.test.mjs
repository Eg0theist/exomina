import test from 'node:test';
import assert from 'node:assert/strict';
import {stat} from 'node:fs/promises';
import {qualifyFeatureHostRecovery} from '../scripts/qa-feature-host-recovery.mjs';
import {withRenderedFailureDiagnostics} from '../scripts/qa-report-diagnostics.mjs';

test('feature Library isolates unreadable controls and recovers saved choices',{timeout:90000},async()=>{
  const report=await qualifyFeatureHostRecovery();
  await withRenderedFailureDiagnostics(report,async()=>{
  assert.equal(report.passed,true,JSON.stringify(report));
  assert.deepEqual(Object.keys(report.checks),['unavailableScreen','sharedStorage','explicitRecovery','recheckNavigation','healthyControlReopen','recoveredSurfaces']);
  assert.ok(Object.values(report.checks).every(check=>check.passed));
  assert.deepEqual(report.errors,[]);
  assert.equal(report.process.servicesDrained,true);
  assert.equal(report.process.launcherExitObserved,true);
  assert.equal(report.process.writerAbsent,true);
  assert.equal(report.scratchRemoved,true);
  await assert.rejects(stat(report.output),{code:'ENOENT'});
  },{label:'feature-host-recovery-rendered'});
});

test('a rejected feature fixture drain still closes owned Electron before disposal',{timeout:90000},async()=>{
  const report=await qualifyFeatureHostRecovery({failDrain:true});
  await withRenderedFailureDiagnostics(report,async()=>{
  assert.equal(report.passed,false,JSON.stringify(report));
  assert.equal(Object.keys(report.checks).length,6);
  assert.ok(Object.values(report.checks).every(check=>check.passed));
  assert.match(report.closeError,/Synthetic fixture drain failure/);
  assert.equal(report.process.launcherExitObserved,true);
  assert.equal(report.process.writerAbsent,true);
  assert.equal(report.process.forcedQuitRequested,undefined);
  assert.equal(report.scratchRemoved,true);
  await assert.rejects(stat(report.output),{code:'ENOENT'});
  },{label:'feature-host-recovery-rendered:drain-negative'});
});
