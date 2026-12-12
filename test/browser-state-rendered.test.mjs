import test from 'node:test';
import assert from 'node:assert/strict';
import {readdir} from 'node:fs/promises';
import {runBrowserStateQa} from '../scripts/qa-browser-state.mjs';

test('live native browser state preserves exact evidence and current action guards',{timeout:65000},async t=>{
  const report=await runBrowserStateQa();
  t.diagnostic(JSON.stringify(report));
  assert.equal(report.exitCode,0,report.failure);
  assert.equal(report.passed,true,report.failure);
  assert.equal(report.measurements.questions,24);
  assert.equal(report.measurements.combinedMatches,24);
  assert.ok(report.measurements.additionalExact>=2);
  for(const name of ['readsPreserveTargets','sameSharedSourceThroughCdp','hiddenSyntheticSession','nativeCheckboxTransitions','nativeRadioSemantics','summaryOwnership','customStatesRemainDeclaredHtml','metadataDoesNotReadValues','boundedNativeStates','paginationAndFreshSelectors','approvalAndDisabledGuards','nativePresentationInspected']){
    await t.test(name,()=>assert.equal(report.checks[name],true));
  }
  assert.deepEqual((await readdir(report.output)).sort(), ['native-state.png', 'report.json']);
});
