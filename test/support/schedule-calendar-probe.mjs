import {nextOccurrence} from '../../desktop/workbench.mjs';
import {calendarCases} from './schedule-calendar-cases.mjs';
import {lifecycleChecks} from './schedule-calendar-lifecycle.mjs';

const zone = process.argv[2];
if (!Object.hasOwn(calendarCases, zone)) throw Error('Unknown synthetic zone.');
if (Intl.DateTimeFormat().resolvedOptions().timeZone !== zone) throw Error(`TZ not applied: ${zone}`);
const results = calendarCases[zone].map(([name, after, task, expected]) => {
  try { return {name, after, task, expected, actual:nextOccurrence(task,new Date(after))}; }
  catch (error) { return {name, after, task, expected, error:error.message}; }
});
const lifecycles = await lifecycleChecks(zone);
process.stdout.write(JSON.stringify({zone,results,lifecycles}));
