import test from 'node:test';
import assert from 'node:assert/strict';
import {stat} from 'node:fs/promises';
import {qualifyClaudeStreamObservations} from '../scripts/qa-claude-stream-observations.mjs';

test('built App renders live and reopened Claude stream observations without inventing complete accounting',{timeout:90000},async()=>{
  const report=await qualifyClaudeStreamObservations();
  assert.equal(report.passed,true,JSON.stringify(report));
  assert.deepEqual(Object.keys(report.checks),['liveDeduplicatedObservations','persistedInterruptedObservation','boundedSavedHistory','narrowLayout','oldHistory','unknownIdentity']);
  assert.ok(Object.values(report.checks).every(check=>check.passed));
  assert.deepEqual(report.errors,[]);
  assert.equal(report.childExitConfirmed, true);
  assert.deepEqual(report.childExit, {code: 0, signal: null});
  assert.equal(report.scratchRemoved,true);
  await assert.rejects(stat(report.output),{code:'ENOENT'});
});
