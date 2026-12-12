import test from 'node:test';
import assert from 'node:assert/strict';
import {qualifyVerifiedFolderWatch} from '../scripts/qa-verified-folder-watch.mjs';
test('a verified root failure reaches the current review UI and explicit reenable',{timeout:90000},async()=>{
 const report=await qualifyVerifiedFolderWatch({visuals:process.env.EXOMINA_QA_VISUALS==='1'});assert.equal(report.passed,true,JSON.stringify(report,null,2));assert.equal(report.checks.length,3);assert.ok(report.checks.every(x=>x.passed));assert.equal(report.scratchRemoved,true);
});
