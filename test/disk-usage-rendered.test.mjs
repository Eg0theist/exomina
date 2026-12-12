import test from 'node:test';
import assert from 'node:assert/strict';
import {qualifyDiskUsage} from '../scripts/qa-disk-usage.mjs';

test('rendered storage measurement qualifies incomplete sizes and permits explicit recovery',{timeout:120000},async()=>{
 const report=await qualifyDiskUsage({visuals:process.env.EXOMINA_DISK_USAGE_VISUALS==='1'});
 console.log('QA_REPORT '+JSON.stringify(report));
 assert.equal(report.passed,true,JSON.stringify(report,null,2));
 assert.equal(report.build?.productionRenderer,true);
 assert.equal(Object.keys(report.checks).length,5);
});
