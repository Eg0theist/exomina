import test from 'node:test';
import assert from 'node:assert/strict';
import {readdir} from 'node:fs/promises';
import {qualifyActivityReopen} from '../scripts/qa-activity-reopen.mjs';

test('a long saved reply reopens with its original question and work timeline',
  {timeout: 90_000}, async t => {
    const report = await qualifyActivityReopen();
    assert.equal(report.passed, true, JSON.stringify(report));
    assert.deepEqual(await readdir(report.output), ['report.json']);
    t.diagnostic(JSON.stringify(report));
  });
