import test from 'node:test';
import assert from 'node:assert/strict';
import {stat} from 'node:fs/promises';
import {qualifyArchiveFidelity} from '../scripts/qa-archive-fidelity.mjs';

test('built archive screen preserves suffix search, previews, provenance and rendered file exports',{timeout:150000},async()=>{
 const report=await qualifyArchiveFidelity();
 assert.equal(report.passed,true,JSON.stringify({error:report.error,checks:report.checks,errors:report.errors,view:report.view}));
 assert.deepEqual(Object.keys(report.checks),['ftsSuffix','fallbackSuffix','farMatch','jsonFileExport','markdownFileExport']);
 assert.equal(report.scratchRemoved,true);await assert.rejects(stat(report.output),{code:'ENOENT'});
});
