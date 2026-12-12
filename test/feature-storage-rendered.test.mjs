import test from 'node:test';
import assert from 'node:assert/strict';
import {stat} from 'node:fs/promises';
import {qualifyFeatureStorage} from '../scripts/qa-feature-storage.mjs';

test('feature storage bridge preserves committed edits through failures and replacement',{timeout:90000},async()=>{
  const report=await qualifyFeatureStorage();
  assert.equal(report.passed,true,JSON.stringify(report));
  assert.deepEqual(Object.keys(report.checks),['acknowledgedReopen','failedWrite','pendingRead','concurrentBridge','updateDuringSave','previewIsolation']);
  assert.ok(Object.values(report.checks).every(check=>check.passed));
  assert.equal(report.scratchRemoved,true);await assert.rejects(stat(report.output),{code:'ENOENT'});
});
