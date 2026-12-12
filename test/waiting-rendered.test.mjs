import test from 'node:test';
import assert from 'node:assert/strict';
import {stat} from 'node:fs/promises';
import {qualifyWaitingChanges} from '../scripts/qa-waiting-adoption.mjs';

test('built app qualifies task, project, archive, search and Notes lifecycle journeys', {timeout:240000}, async()=>{
  const report=await qualifyWaitingChanges();
  assert.equal(report.passed,true,JSON.stringify({error:report.error,checks:report.checks,errors:report.errors}));
  assert.deepEqual(Object.keys(report.checks),['taskRetirement','projectSchedules','importedContext','librarySearch','notesToolbarLifecycle']);
  assert.equal(report.scratchRemoved,true);
  await assert.rejects(stat(report.output),{code:'ENOENT'});
});
