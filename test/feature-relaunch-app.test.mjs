import test from 'node:test';
import assert from 'node:assert/strict';
import {stat} from 'node:fs/promises';
import {qualifyFeatureRelaunch} from '../scripts/qa-feature-relaunch.mjs';
import {withRenderedFailureDiagnostics} from '../scripts/qa-report-diagnostics.mjs';
test('built App keeps acknowledged feature controls, Stop, data and recovery across cold processes',{timeout:110000},async()=>{
 const report=await qualifyFeatureRelaunch();
 await withRenderedFailureDiagnostics(report,async()=>{
  assert.equal(report.passed,true,JSON.stringify(report));
  assert.equal(report.launches.length,3);assert.deepEqual(report.launches.map(row=>row.seedCalls),[2,0,0]);
  assert.equal(new Set(report.launches.map(row=>row.writerPid)).size,3);
  assert.equal(new Set(report.launches.map(row=>row.browserProfile)).size,3);
  assert.ok(report.launches.every(row=>row.closed&&row.servicesDrained&&row.launcherExitObserved&&row.writerAbsent&&!row.forced));
  assert.ok(report.launches.slice(1).every(row=>row.diskUnchangedAtResume));
  assert.deepEqual(Object.keys(report.checks),['board1','stop','controls','rejected1','disabledTick','tokens','board2','recovery','rejected2','thirdLaunch']);
  assert.ok(Object.values(report.checks).every(check=>check.passed));
  assert.equal(report.captures.length,6);assert.ok(report.captures.every(row=>row.passed&&row.samples===292));
  assert.equal(report.checks.stop.starts,1);assert.equal(report.checks.disabledTick.launches,0);
  assert.deepEqual(report.errors,[]);assert.equal(report.scratchRemoved,true);
  await assert.rejects(stat(report.output),{code:'ENOENT'});
 },{label:'feature-relaunch-app'});
});
test('a frozen pre-caption capture cannot qualify a cold feature view',{timeout:45000},async()=>{
 const report=await qualifyFeatureRelaunch({freezeRelaunchPaint:true});
 await withRenderedFailureDiagnostics(report,async()=>{
  assert.equal(report.passed,false,JSON.stringify(report));assert.match(report.error,/Relaunch paint timed out/);
  assert.equal(report.checks.board1.passed,true);assert.equal(report.captures,undefined);
  assert.equal(report.launches.length,1);assert.equal(report.launches[0].closed,true);
  assert.equal(report.scratchRemoved,true);await assert.rejects(stat(report.output),{code:'ENOENT'});
 },{label:'feature-relaunch-app:frozen-paint'});
});
