import test from 'node:test';
import assert from 'node:assert/strict';
import {stat} from 'node:fs/promises';
import {qualifyFeaturePreviewCold} from '../scripts/qa-feature-preview-cold.mjs';
import {withRenderedFailureDiagnostics} from '../scripts/qa-report-diagnostics.mjs';

test('built App restores reviewed folder previews across cold processes and activates exact source',{timeout:120000},async()=>{
 const report=await qualifyFeaturePreviewCold();
 await withRenderedFailureDiagnostics(report,async()=>{
  assert.equal(report.passed,true,JSON.stringify(report));
  assert.equal(report.launches.length,3);assert.deepEqual(report.launches.map(row=>row.seedCalls),[4,0,0]);
  assert.equal(new Set(report.launches.map(row=>row.writerPid)).size,3);
  assert.equal(new Set(report.launches.map(row=>row.browserProfile)).size,3);
  assert.ok(report.launches.every(row=>row.closed&&row.servicesDrained&&row.launcherExitObserved&&row.writerAbsent));
  assert.deepEqual(Object.keys(report.checks),['initial-card','restoration','rejections','cold-card','cold-page','cold-panel','activation','installedReopen','installed-page']);
  assert.ok(Object.values(report.checks).every(row=>row.passed));
  assert.deepEqual(report.captures.map(row=>row.name),['initial-card','cold-card','cold-page','cold-panel','installed-page']);
  assert.ok(report.captures.every(row=>row.passed&&row.samples===292));
  assert.equal(report.checks.rejections.retiredRejected,true);assert.equal(report.checks.rejections.otherOwnerRejected,true);
  assert.deepEqual(report.errors,[]);assert.equal(report.scratchRemoved,true);
  await assert.rejects(stat(report.output),{code:'ENOENT'});
  console.log(JSON.stringify({journey:'directory-preview-cold',build:report.build,launches:report.launches.map(({number,seedCalls,closed})=>({number,seedCalls,closed})),checks:report.checks,captures:report.captures}));
 },{label:'feature-preview-cold-app'});
});
test('a frozen image cannot qualify a restored preview even when cold data and input succeed',{timeout:90000},async()=>{
 const report=await qualifyFeaturePreviewCold({freezeColdPaint:true});
 await withRenderedFailureDiagnostics(report,async()=>{
  assert.equal(report.passed,false,JSON.stringify(report));assert.match(report.error,/Relaunch paint (?:capture )?timed out/);
  assert.equal(report.stage,'cold-card');assert.equal(report.launches.length,2);
  assert.equal(report.checks.restoration.passed,true);assert.equal(report.checks['cold-card'].passed,true);
  assert.deepEqual(report.captures.map(row=>row.name),['initial-card']);
  assert.ok(report.launches.every(row=>row.closed));assert.deepEqual(report.errors,[]);assert.equal(report.scratchRemoved,true);
  await assert.rejects(stat(report.output),{code:'ENOENT'});
 },{label:'feature-preview-cold-app:frozen-cold'});
});
