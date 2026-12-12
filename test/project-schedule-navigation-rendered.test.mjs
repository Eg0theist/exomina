import assert from 'node:assert/strict';
import test from 'node:test';
import { qualifyProjectScheduleNavigation } from '../scripts/qa-project-schedule-navigation.mjs';

test('Library project schedules show saved facts and focus the exact task without starting work', { timeout: 145000 }, async () => {
  const caseIds = [
    'hourly-intent', 'once-instant', 'quiet-without-chat', 'report-saved', 'running-no-report-yet',
    'same-task-name-across-projects', 'same-name-within-project', 'cadence-refreshed', 'reassigned-task',
    'archived-task-disappears', 'compact-long-label', 'orphaned-legacy-task'
  ];
  const report = await qualifyProjectScheduleNavigation({ caseIds });
  assert.equal(report.rows.length, caseIds.length * 4);
  const openJourneys = report.rows.filter(row => row.goal === 'open');
  assert.ok(openJourneys.length > 0);
  assert.ok(openJourneys.every(row => row.focused && row.focusVisible));
  assert.equal(report.externalRequests, 0);
  assert.deepEqual(report.window, { visible: false, offscreen: true });
});
