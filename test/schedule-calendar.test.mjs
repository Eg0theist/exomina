import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {calendarCases,transitionCases} from './support/schedule-calendar-cases.mjs';

// Separate processes keep the host's time zone and parallel tests untouched.
for (const zone of Object.keys(calendarCases)) {
  const child = spawnSync(process.execPath, [fileURLToPath(new URL('./support/schedule-calendar-probe.mjs',import.meta.url)),zone], {
    env:{...process.env,TZ:zone}, encoding:'utf8', timeout:15000, windowsHide:true,
  });
  test(`${zone}: production calendar probe completes`, () => {
    assert.ifError(child.error);
    assert.equal(child.status,0,child.stderr);
  });
  if (child.status !== 0 || child.error) continue;
  const {results,lifecycles} = JSON.parse(child.stdout);
  test(`${zone}: declared cases are all observed`,()=>{
    assert.equal(results.length,calendarCases[zone].length);
    assert.equal(lifecycles.length,transitionCases[zone]?9:0);
  });
  for (const result of results) test(`${zone}: ${result.name}`, () => {
    assert.equal(result.error,undefined);
    assert.equal(result.actual,result.expected,JSON.stringify(result));
    if (!['once'].includes(result.task.frequency)) assert.ok(Date.parse(result.actual)>Date.parse(result.after));
  });
  for (const result of lifecycles) test(`${zone}: Workbench ${result.name}`,()=>assert.equal(result.error,undefined,result.error));
}
