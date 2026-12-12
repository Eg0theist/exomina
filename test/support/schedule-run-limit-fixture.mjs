import { readFile } from 'node:fs/promises';
import { Workbench } from '../../desktop/workbench.mjs';
import { WATCH_QUIET } from '../../desktop/schedule-watch.mjs';

export const loadRunLimitCases = () => readFile(new URL('schedule-run-limit-cases.json', import.meta.url), 'utf8');

export function runLimitRecord(task) {
  return task ? [task.intervalMinutes ?? null, task.maxRuns ?? null, task.runsStarted ?? null, task.enabled] : null;
}

export function classifyRunLimitError(error) {
  if (error.message.includes('reached its run limit')) return 'limit';
  if (error.message.includes('limit from 1 to 100')) return 'invalid-limit';
  if (error.message.includes('Named sites apply only to a watch')) return 'sites';
  return error.message;
}

const comparableFields = [
  'name', 'prompt', 'provider', 'model', 'effort', 'permissionMode', 'projectId', 'conversationId',
  'frequency', 'time', 'day', 'onceAt', 'watch', 'watchSites', 'catchUp', 'reportTaskId', 'delivery', 'recipient'
];

export function unchangedScheduleFields(before, after, edit = {}) {
  return comparableFields.filter(field => !Object.hasOwn(edit, field)
    && JSON.stringify(before[field]) !== JSON.stringify(after[field]));
}

export async function seedRunLimitCase(fixture, journey, store = { state: { settings: {} } }) {
  const { state } = store;
  const counters = { writes: 0, starts: 0, deliveries: 0, notifications: 0 };
  const base = { ...fixture.base, projectId: 'fixture-project' };
  const now = () => new Date(fixture.clock);
  Object.assign(state, {
    projects: [{ id: base.projectId, name: 'Synthetic project', instructions: 'Review the synthetic evidence.' }],
    prompts: [], schedules: [], workflowRuns: [], conversations: [], automationArchives: [], agentTriggers: []
  });
  store.save = async () => { counters.writes++; };
  const work = new Workbench({
    store, now,
    execute: async task => {
      counters.starts++;
      return { text: task.watch ? WATCH_QUIET : 'Synthetic completion' };
    },
    deliver: async () => { counters.deliveries++; },
    found: () => { counters.notifications++; }
  });
  if (journey.task?.reportTaskId) {
    const report = await work.saveSchedule({
      ...base, name: 'Synthetic shared report watch', frequency: 'interval', intervalMinutes: 60, watch: true
    });
    report.id = journey.task.reportTaskId;
  }
  let task = null;
  if (journey.task) {
    task = await work.saveSchedule({ ...base, name: journey.id, ...journey.task });
    if (Object.hasOwn(journey.task, 'runsStarted')) task.runsStarted = journey.task.runsStarted;
    if (journey.legacyMissingCap) delete task.maxRuns;
  }
  return { state, work, task, now, base, counters };
}
