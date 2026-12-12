import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareAppOperation } from '../desktop/app-control-contract.mjs';
import {
  classifyRunLimitError, loadRunLimitCases, runLimitRecord, seedRunLimitCase, unchangedScheduleFields
} from './support/schedule-run-limit-fixture.mjs';

const fixture = JSON.parse(await loadRunLimitCases());

for (const direction of ['forward', 'reverse']) {
  test('schedule run-limit replay in ' + direction + ' order', async suite => {
    const cases = direction === 'forward' ? fixture.cases : [...fixture.cases].reverse();
    for (const journey of cases) {
      await suite.test(journey.id, async () => {
        const { state, work, task: initial, now, base, counters } = await seedRunLimitCase(fixture, journey);
        let task = initial;
        const outcomes = [], expected = [];
        for (const [action, argument, want] of journey.steps) {
          const before = JSON.stringify(state);
          const saved = task && structuredClone(task);
          const startsBefore = counters.starts;
          let result, plannedCap = null, drift = [];
          try {
            if (action === 'tool') {
              const { delivery, recipient, ...toolBase } = base;
              const args = task ? { id: task.id, ...argument } : { ...toolBase, ...argument };
              const plan = prepareAppOperation('schedule.save', args, state, { now });
              assert.equal(plan.method, 'schedules.save');
              if (task) assert.equal(plan.payload.id, task.id);
              plannedCap = plan.payload.maxRuns ?? null;
              task = await work.saveSchedule(plan.payload);
              if (saved) {
                assert.equal(task.id, saved.id);
                drift = unchangedScheduleFields(saved, task, argument);
              }
              result = 'saved';
            } else if (action === 'run') {
              result = (await work.run(task.id, true)).status;
            } else if (action === 'resume') {
              await work.toggle(task.id, true);
              result = 'enabled';
            } else {
              assert.fail('Invalid matrix action ' + action);
            }
          } catch (error) {
            if (error instanceof assert.AssertionError) throw error;
            result = classifyRunLimitError(error);
          }
          const rejected = typeof want === 'string' || argument === 'limit';
          const expectedRecord = Array.isArray(want) ? want : runLimitRecord(saved);
          const expectedResult = typeof want === 'string' ? want : action === 'tool' ? 'saved' : argument;
          outcomes.push({
            action, result, record: runLimitRecord(task), plannedCap, drift,
            starts: counters.starts - startsBefore,
            ...(rejected ? { untouched: JSON.stringify(state) === before } : {})
          });
          expected.push({
            action, result: expectedResult, record: expectedRecord,
            plannedCap: action === 'tool' && !rejected ? expectedRecord[1] : null, drift: [],
            starts: ['quiet', 'complete'].includes(expectedResult) ? 1 : 0,
            ...(rejected ? { untouched: true } : {})
          });
        }
        assert.deepEqual(outcomes, expected);
        assert.equal(counters.deliveries + counters.notifications, 0);
      });
    }
  });
}
