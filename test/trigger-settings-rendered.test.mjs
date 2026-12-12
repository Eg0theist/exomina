import test from 'node:test';
import assert from 'node:assert/strict';
import {stat} from 'node:fs/promises';
import {qualifyTriggerSettings} from '../scripts/qa-trigger-settings.mjs';

test('folder-trigger Settings preserves owning drafts, folder results and current status', {timeout:240000},async()=>{
  const report=await qualifyTriggerSettings();
  assert.equal(report.passed,true,JSON.stringify({checks:report.checks,errors:report.errors,failure:report.failure,output:report.output},null,2));
  assert.equal(report.scratchRemoved,true);
  await assert.rejects(stat(report.output),{code:'ENOENT'});
});
