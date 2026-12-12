import test from 'node:test';
import assert from 'node:assert/strict';
import {stat} from 'node:fs/promises';
import {qualifyWorkspaceChoices} from '../scripts/qa-workspace-choices.mjs';

test('built App folder and shared-file controls preserve current work and project state',{timeout:110000},async()=>{
  const report=await qualifyWorkspaceChoices();
  assert.equal(report.passed,true,JSON.stringify({error:report.error,checks:report.checks,errors:report.errors}));
  assert.deepEqual(Object.keys(report.checks),['globalSuccess','globalCancel','globalWorkStarted','projectSuccess','projectCancel-open','projectCancel-trust','projectReplaced','sharedFilesAndRemoval','sharedFilesCancel','sharedFilesFolderChanged','globalSaveFailure','globalSaveRetry']);
  assert.equal(report.childExitConfirmed,true);assert.equal(report.scratchRemoved,true);
  await assert.rejects(stat(report.output),{code:'ENOENT'});
});
