import test from 'node:test';
import assert from 'node:assert/strict';
import {qualifyTriggerObservations} from '../scripts/qa-trigger-observations.mjs';

test('watcher uncertainty reaches the production-built review inbox at both sizes',{timeout:90000},async()=>{
  const result=await qualifyTriggerObservations();
  assert.equal(result.passed,true,JSON.stringify(result,null,2));
  assert.equal(result.checks.length,2);assert.ok(result.checks.every(x=>x.passed));assert.equal(result.scratchRemoved,true);
});
