import test from 'node:test';
import assert from 'node:assert/strict';
import {stat} from 'node:fs/promises';
import {qualifySaveWindow} from '../scripts/qa-save-window.mjs';

test('built App accepts typing and Library actions during real large-history journal saves',{timeout:150000},async()=>{
  const report=await qualifySaveWindow();
  assert.equal(report.passed,true,JSON.stringify({error:report.error,checks:report.checks,errors:report.errors}));
  assert.deepEqual(Object.keys(report.checks),['singleHistory','manyHistories']);
  assert.equal(report.scratchRemoved,true);
  await assert.rejects(stat(report.output),{code:'ENOENT'});
});
