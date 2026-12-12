import test from 'node:test';
import assert from 'node:assert/strict';
import {readdir} from 'node:fs/promises';
import {runBrowserControlsQa} from '../scripts/qa-browser-controls.mjs';

test('shared browser control discovery and trusted actions in hidden Chromium',{timeout:90000},async t=>{
  const report=await runBrowserControlsQa();
  t.diagnostic(JSON.stringify(report));
  assert.equal(report.exitCode,0,report.failure);
  assert.equal(report.passed,true,report.failure);
  for(const name of ['semanticControlsNamesPrivacyAndVisibility','sharedSourceThroughCdp','freshSelectorsRetirePreviousRead','trustedDisclosureOpenItemAndClose','trustedNamedFieldEditorCheckboxAndTab','complexEditorFailsVerification','domOnlyClickIsNegativeControl','trustedInputAndApprovalGuardsPreserved','boundedControlListsAndCandidateScan','boundedNamesReferencesDepthAndSharedBudget','textPaginationStillReassembles','hiddenSurfaceAndInspectedFixtureReady']){
    await t.test(name,()=>assert.equal(report.checks[name],true));
  }
  assert.deepEqual((await readdir(report.output)).sort(), ['fixture.png', 'report.json']);
});
