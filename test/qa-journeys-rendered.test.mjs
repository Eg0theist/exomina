import test from 'node:test';
import assert from 'node:assert/strict';
import {stat} from 'node:fs/promises';
import {qualifyLibraryDrafts} from '../scripts/qa-library-drafts.mjs';
import {qualifyTriggerSettings} from '../scripts/qa-trigger-settings.mjs';

for(const [name,qualify,only,expected] of [
  ['Library single journey',qualifyLibraryDrafts,'projectsUnchanged',['projectsUnchanged']],
  ['Settings subset',qualifyTriggerSettings,['FolderDialogCancelled','UnchangedSave'],['UnchangedSave','FolderDialogCancelled']]
]){
  test(name+' reports exactly the requested rendered coverage',{timeout:60000},async()=>{
    const report=await qualify({only});
    assert.equal(report.passed,true,JSON.stringify(report,null,2));
    assert.deepEqual(report.selection.expected,expected);
    assert.deepEqual(Object.keys(report.checks),expected);
    assert.ok(Object.values(report.checks).every(check=>check.passed===true));
    assert.deepEqual(report.errors,[]);
    assert.equal(report.scratchRemoved,true);
    await assert.rejects(stat(report.output),{code:'ENOENT'});
  });
}
