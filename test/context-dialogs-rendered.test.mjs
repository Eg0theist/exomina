import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readdir, readFile} from 'node:fs/promises';
import path from 'node:path';
import {qualifyContextDialogs} from '../scripts/qa-context-dialogs.mjs';

test('context dialogs contain keyboard interaction and retain explicit data operations',{timeout:120000},async()=>{
  const report=await qualifyContextDialogs({onVisual:process.env.EXOMINA_CONTEXT_DIALOG_VISUALS==='1'?visual=>console.log('QA_VISUAL '+JSON.stringify(visual)):undefined});
  console.log('QA_REPORT '+JSON.stringify(report));
  assert.equal(report.passed,true,JSON.stringify(report,null,2));
  assert.equal(report.build?.productionRenderer,true);
  for (const check of [
    'context-meter-retained', 'context-meter-final-cut', 'context-meter-reopens',
  ]) {
    assert.equal(report.checks[check]?.passed, true, check);
  }
  const expectedFiles = ['report.json', ...report.screens.map(item => path.basename(item.file))];
  assert.deepEqual(
    (await readdir(report.output)).sort(), expectedFiles.sort(),
    'successful QA keeps evidence only'
  );
  const saved = JSON.parse(await readFile(path.join(report.output, 'report.json'), 'utf8'));
  assert.equal(saved.passed, true);
  assert.deepEqual(saved.screens, report.screens);
  for (const shot of saved.screens) {
    const bytes = await readFile(shot.file);
    assert.equal(bytes.length, shot.bytes);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), shot.sha256);
  }
  for(const size of ['wide','compact'])for(const dialog of ['export','transfer','preview','add']){
    for(const behavior of ['initial-focus','tab-contained','settings-shortcut-contained','new-chat-contained','background-preserved','pointer-contained','layout','focus-return','escape']){
      assert.equal(report.checks[size+'-'+dialog+'-'+behavior]?.passed,true,size+' '+dialog+' '+behavior);
    }
  }
  for(const size of ['wide','compact'])assert.equal(report.checks[size+'-add-backdrop-focus-return']?.passed,true,size+' add backdrop focus return');
  for(const behavior of ['pending-export-stays-open','export-failure-preserves-selections','explicit-export-retry-exact','pending-transfer-stays-open','transfer-explicit-preview-no-commit','context-failure-preserves-first-page','context-explicit-retry-retains-pages','context-select-all-confined','memory-draft-and-page-preserved','memory-dismiss-reopen-retains-draft','memory-padding-does-not-dismiss','memory-content-drag-does-not-dismiss','memory-backdrop-retains-draft','memory-submit-exact','no-page-errors','no-live-dispatch'])assert.equal(report.checks[behavior]?.passed,true,behavior);
});
