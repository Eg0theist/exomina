import test from 'node:test';
import assert from 'node:assert/strict';
import {qualifyDraftRecovery} from '../scripts/qa-draft-recovery.mjs';

test('draft persistence is on by default, survives hidden App restarts for saved and new chats, and keeps newer input explicit', {timeout:150000},async()=>{
 const result=await qualifyDraftRecovery();
 console.log('DRAFT_QA_REPORT '+JSON.stringify(result));
 assert.equal(result.passed,true,result.failure||result.closeFailure||JSON.stringify(result.checks));
 assert.equal(result.exact,3);assert.equal(result.total,3);
 for(const name of ['defaultEnabledInSettings','newChatDraftRestoredAfterRestart','inSessionNavigationPreservesText','acknowledgedClearSurvivesAnotherRestart','compactGeometry','newerInputCannotBeOverwritten','failedClearPreservesTextWithoutRetry','explicitRecoveryKeepsNewerInput','explicitOptOutClearsSavedRecords','noAutomaticSends'])assert.equal(result.checks[name],true,name);
 assert.equal(result.checks.uncertainOptOutStopsWrites, true);
 assert.equal(result.checks.uncertainOptOutReopensOff, true);
 assert.deepEqual(result.errors,[]);
});
