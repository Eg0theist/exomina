import test from 'node:test';
import assert from 'node:assert/strict';
import {readdir} from 'node:fs/promises';
import {qualifyBrowserSession} from '../scripts/qa-browser-session.mjs';
test('closed browser sessions stay blank across two native App processes',async t=>{
 const report=await qualifyBrowserSession();
 t.diagnostic('Synthetic report: '+report.output+'/report.json');
 assert.equal(report.passed,true,JSON.stringify(report,null,2));
 assert.deepEqual((await readdir(report.output)).sort(), [
  'before-restart.jpg',
  'report.json',
  'restored-closed-wide.jpg',
  'retained-tabs-compact.jpg',
 ]);
});
