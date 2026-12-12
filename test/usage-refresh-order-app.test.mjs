import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import path from 'node:path';
import {qualifyUsageRefreshOrder} from '../scripts/qa-usage-refresh-order.mjs';

test('rendered Usage preserves current figures across late polls and allows retry',
 {timeout: 60000}, async () => {
  const images = new Map();
  const report = await qualifyUsageRefreshOrder({
   async onVisual({label, path: file}) {
    images.set(label, await readFile(file));
   }
  });
  assert.equal(report.passed, true, JSON.stringify(report));
  assert.deepEqual(report.errors, []);
  assert.equal(Object.keys(report.checks).length, 9);
  assert.ok(Object.values(report.checks).every(Boolean));
  assert.equal(report.calls.length, 9);
  assert.equal(report.calls.filter(call => call.details === true).length, 6);
  assert.equal(report.checks.incompleteReadLeavesStaleFigures, true);
  assert.equal(report.checks.incompleteReadAllowsSidebarRetry, true);
  assert.deepEqual(report.images.map(image => image.label), [
   'current-sidebar', 'recovered-settings'
  ]);
  for (const image of report.images) {
   const bytes = await readFile(image.path);
   assert.deepEqual(bytes.subarray(0, 2), Buffer.from([0xff, 0xd8]));
   assert.deepEqual(bytes, images.get(image.label));
  }
  assert.deepEqual(JSON.parse(await readFile(path.join(report.output, 'report.json'), 'utf8')),
   report);
  assert.deepEqual((await readdir(report.output)).sort(), [
   'current-sidebar.jpg', 'recovered-settings.jpg', 'report.json'
  ]);
 });
