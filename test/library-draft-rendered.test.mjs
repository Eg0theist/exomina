import test from 'node:test';
import assert from 'node:assert/strict';
import {stat} from 'node:fs/promises';
import {qualifyLibraryDrafts} from '../scripts/qa-library-drafts.mjs';

test('Library saves preserve the current editor across delayed writes, refreshes and navigation', {timeout:180000}, async()=>{
  const report=await qualifyLibraryDrafts();
  assert.equal(report.passed,true,JSON.stringify({checks:report.checks,errors:report.errors,failure:report.failure,closeError:report.closeError,cleanupError:report.cleanupError,output:report.output},null,2));
  assert.equal(report.scratchRemoved,true);
  await assert.rejects(stat(report.output),{code:'ENOENT'});
});
