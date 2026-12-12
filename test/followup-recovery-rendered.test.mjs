import test from 'node:test';
import assert from 'node:assert/strict';
import {stat} from 'node:fs/promises';
import {qualifyFollowupRecovery} from '../scripts/qa-followup-recovery.mjs';

test('built app preserves held follow-ups through reopen, copy, discard, Stop and save rejection', {timeout:240000}, async()=>{
  const report=await qualifyFollowupRecovery();
  assert.equal(report.passed,true,JSON.stringify({error:report.error,checks:report.checks,errors:report.errors}));
  assert.deepEqual(Object.keys(report.checks),['restartHeld','delayedCopy','explicitDiscard','waitingReturn','stopAdmission','unconfirmedSave','positiveDelivery']);
  assert.deepEqual(report.errors,[]);
  assert.deepEqual(report.backend.blocked,[]);
  assert.equal(report.windowsHidden,true);
  assert.equal(report.scratchRemoved,true);
  await assert.rejects(stat(report.output),{code:'ENOENT'});
});
