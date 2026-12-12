import assert from 'node:assert/strict';
import { lstat } from 'node:fs/promises';
import test from 'node:test';
import { qualifyScheduleRunLimits } from '../scripts/qa-schedule-run-limits.mjs';

test('the built Library shows the effective run limit and preserves an edited schedule', { timeout: 110000 }, async () => {
  const caseIds = [
    'counted-ordinary-60', 'continuous-60', 'partial-hourly-name-and-sites', 'exhausted-short-to-hourly',
    'compatibility-no-stored-cap', 'validation-reject-explicit-zero', 'exhausted-at-maximum'
  ];
  const report = await qualifyScheduleRunLimits({ caseIds, orders: ['forward'] });
  assert.equal(report.passed, true);
  assert.equal(report.closed, true);
  await assert.rejects(lstat(report.output), { code: 'ENOENT' });
  assert.equal(report.rows.length, caseIds.length * 2);
  assert.ok(report.rows.every(row => row.initialMatch && row.draftMatch && row.routeMatch && row.focusKept));
  const exhausted = report.rows.filter(row => row.id === 'exhausted-at-maximum');
  assert.equal(exhausted.length, 2);
  for (const { initial, draft, reopen } of exhausted) {
    for (const observation of [initial, draft, reopen]) {
      assert.match(observation.text, /largest available run limit of 100/);
      assert.doesNotMatch(observation.text, /Raise the run limit/);
    }
  }
  assert.equal(report.externalRequests, 0);
  assert.deepEqual(report.window, { visible: false, offscreen: true });
});
