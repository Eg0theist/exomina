import test from 'node:test';
import assert from 'node:assert/strict';
import {qualifyFeatureDraftTarget} from '../scripts/qa-feature-draft-target.mjs';

test('Feature draft replies keep the originating chat visit and composer focus',{timeout:90000},async()=>{
  const selected = [
    'edit-while-waiting', 'saved-chat-switch', 'return-to-origin',
    'fresh-new-chat-visit', 'close-panel', 'page-completion',
  ];
  const report = await qualifyFeatureDraftTarget({widths:[1060],selected});
  assert.equal(report.scratchRemoved,true,JSON.stringify(report));
  assert.deepEqual(report.cells.map(cell=>cell.journey),selected);
  for (const cell of report.cells) {
    assert.equal(cell.error,undefined,JSON.stringify(cell));
    assert.equal(cell.closeErrors,undefined,JSON.stringify(cell));
    assert.equal(cell.checks[cell.journey].correct,true,JSON.stringify(cell));
    assert.deepEqual(cell.errors,[]);
    assert.deepEqual(cell.backend.forbidden,[]);
    assert.deepEqual(cell.backend.executions,[]);
    assert.deepEqual(cell.backend.requests,[]);
    assert.deepEqual(cell.process,{servicesDrained:true,launcherExitObserved:true,writerAbsent:true});
  }
});
