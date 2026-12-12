import test from 'node:test';
import assert from 'node:assert/strict';
import {readdir, readFile} from 'node:fs/promises';
import path from 'node:path';
import {qualifyNextPromptText} from '../scripts/qa-next-prompt-text.mjs';

test('production App preserves literal suggestion syntax and restores stopped fragments',{timeout:90000},async()=>{
 const report=await qualifyNextPromptText();
 assert.equal(report.passed,true,JSON.stringify(report));
 assert.deepEqual(report.errors,[]);
 assert.equal(Object.keys(report.checks).length,19);
 assert.equal(report.closed,true);
 assert.deepEqual(await readdir(report.output), ['report.json']);
 const disk = JSON.parse(await readFile(path.join(report.output, 'report.json'), 'utf8'));
 assert.equal(JSON.stringify(disk), JSON.stringify(report));
});
