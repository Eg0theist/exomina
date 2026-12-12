import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import path from 'node:path';
import {qualifyAppUsageDelivery} from '../scripts/qa-app-usage-delivery.mjs';

test('production App retains current usage across delayed bootstrap and refresh replies',
  {timeout: 60000}, async () => {
    const report=await qualifyAppUsageDelivery();
    assert.equal(report.passed,true,JSON.stringify(report));
    assert.deepEqual(report.errors,[]);
    assert.equal(Object.keys(report.checks).length,7);
    assert.ok(Object.values(report.checks).every(Boolean));
    assert.equal(report.closed,true);

    const saved = JSON.parse(await readFile(path.join(report.output, 'report.json'), 'utf8'));
    assert.equal(saved.passed, true);
    assert.equal(saved.closed, true);
    assert.deepEqual(saved.checks, report.checks);
    assert.deepEqual(await readdir(report.output), ['report.json']);
  });
