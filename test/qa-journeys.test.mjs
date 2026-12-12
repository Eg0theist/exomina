import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import path from 'node:path';
import {createJourneySelection} from '../scripts/qa-journeys.mjs';
import {qualifyLibraryDrafts,LIBRARY_DRAFT_JOURNEYS} from '../scripts/qa-library-drafts.mjs';
import {qualifyTriggerSettings,TRIGGER_SETTINGS_JOURNEYS} from '../scripts/qa-trigger-settings.mjs';

test('unfiltered coverage requires every declared journey to start and finish',()=>{
  for(const only of [undefined,null]){
    const selection=createJourneySelection(['first','second'],only);
    assert.deepEqual(selection.expected,['first','second']);
    assert.throws(()=>selection.finish({}),/Missing: first, second/);
    assert.equal(selection.begin('first'),true);
    assert.throws(()=>selection.finish({first:{passed:true}}),/Missing: second/);
    // A fabricated result cannot substitute for invoking the selected journey.
    assert.throws(()=>selection.finish({first:{passed:true},second:{passed:true}}),/Missing: second/);
    assert.equal(selection.begin('second'),true);
    assert.equal(selection.finish({first:{passed:true},second:{passed:true}}),true);
  }
});
test('a single journey excludes others and requires its own successful result',()=>{
  const selection=createJourneySelection(['first','second'],'second');
  assert.deepEqual(selection.expected,['second']);
  assert.equal(selection.begin('first'),false);
  assert.equal(selection.begin('second'),true);
  assert.equal(selection.finish({second:{passed:false}}),false);
  assert.equal(selection.finish({second:{passed:1}}),false);
  assert.equal(selection.finish({second:{}}),false);
  assert.equal(selection.finish({second:{passed:true}}),true);
});
test('subset execution preserves fixture order and captures the request',()=>{
  const request=['third','first'];
  const selection=createJourneySelection(['first','second','third'],request);
  request.splice(0);
  assert.deepEqual(selection.expected,['first','third']);
  assert.throws(()=>selection.expected.push('second'),TypeError);
  assert.equal(selection.begin('first'),true);
  assert.equal(selection.begin('second'),false);
  assert.equal(selection.begin('third'),true);
  assert.equal(selection.finish({third:{passed:true},first:{passed:true}}),true);
});
test('coverage rejects unexpected results, unregistered code and repeated starts',()=>{
  const selection=createJourneySelection(['first','second'],'first');
  assert.throws(()=>selection.begin('typo'),/Unregistered.*typo/);
  assert.equal(selection.begin('first'),true);
  assert.throws(()=>selection.begin('first'),/started twice: first/);
  assert.throws(()=>selection.finish({first:{passed:true},second:{passed:true}}),/Unexpected: second/);
  assert.throws(()=>selection.finish({first:{passed:true},typo:{passed:true}}),/Unexpected: typo/);
  assert.equal(selection.finish({first:{passed:true}}),true);
});
test('inherited results do not count as completed checks',()=>{
  const selection=createJourneySelection(['first']);
  selection.begin('first');
  assert.throws(()=>selection.finish(Object.create({first:{passed:true}})),/Missing: first/);
});
test('empty, malformed, duplicate and partially unknown requests fail as a whole',()=>{
  for(const only of ['',[],[''],['first',''],['first',null],true,false,0,{},['first','first'],new Array(1)])
    assert.throws(()=>createJourneySelection(['first','second'],only),/Select a journey|duplicate/);
  for(const only of ['unknown',['first','unknown']])
    assert.throws(()=>createJourneySelection(['first','second'],only),/Unknown.*unknown.*Available: first, second/);
});
test('empty, sparse, malformed and duplicate journey registries cannot certify coverage',()=>{
  for(const names of [[],new Array(1),[''],['first','first'],['first',null],null,{}])
    assert.throws(()=>createJourneySelection(names),/unique, nonempty/);
});
for(const [label,qualify,names,valid] of [
  ['Library',qualifyLibraryDrafts,LIBRARY_DRAFT_JOURNEYS,'projectsUnchanged'],
  ['Settings',qualifyTriggerSettings,TRIGGER_SETTINGS_JOURNEYS,'UnchangedSave']
]){
  test(label+' real runner rejects invalid selections at admission without a rendered fixture',async()=>{
    assert.ok(Object.isFrozen(names));
    const started=performance.now();
    for(const only of ['',[],[''],['UnknownJourney'],[valid,'UnknownJourney'],[valid,valid],new Array(1),{},false]){
      await assert.rejects(qualify({only}),/Select a journey|Unknown rendered QA journey|duplicate journey names/);
    }
    // Diagnostic only; no machine-dependent timing requirement.
    console.log(label+' invalid-selector admission ms: '+(performance.now()-started).toFixed(2));
  });
}

for (const [label, qualify, only, leaf] of [
  ['Library Store', qualifyLibraryDrafts, 'projectsUnchanged', 'data'],
  ['Trigger Settings Store', qualifyTriggerSettings, 'UnchangedSave', 'data'],
  ['Trigger Settings watched folder', qualifyTriggerSettings, 'UnchangedSave', 'other-watched'],
]) {
  test(label + ' reports a setup failure and removes its scratch root', async t => {
    let scratch;
    const create = fs.mkdtemp;
    const patch = t.mock.method(fs, 'mkdtemp', async (...args) => {
      const directory = await create(...args);
      if (!scratch) {
        scratch = directory;
        await fs.writeFile(path.join(scratch, leaf), 'setup collision', {flag: 'wx'});
      }
      return directory;
    });
    syncBuiltinESMExports();
    try {
      const report = await qualify({only});
      assert.equal(report.output, scratch);
      assert.equal(report.passed, false);
      assert.match(report.failure, /\bEEXIST:.*\bmkdir\b/);
      assert.ok(report.failure.includes(path.join(scratch, leaf)), report.failure);
      assert.deepEqual(report.checks, {});
      assert.equal(report.build, undefined);
      assert.equal(report.scratchRemoved, true);
      assert.equal(report.cleanupError, undefined);
      await assert.rejects(fs.lstat(scratch), {code: 'ENOENT'});
    } finally {
      patch.mock.restore();
      syncBuiltinESMExports();
      // The failure runs on pre-fix code too, so remove any fixture it leaves.
      if (scratch) {
        await fs.rm(scratch, {recursive: true, force: true, maxRetries: 0});
      }
    }
  });
}
