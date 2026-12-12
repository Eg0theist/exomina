import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import path from 'node:path';
import {qualifyPlanStartStop} from '../scripts/qa-work-plan-start-stop.mjs';

test('rendered work plans expose Pause and Stop during startup and retain explicit recovery',
  {timeout: 45000}, async () => {
    const report = await qualifyPlanStartStop();
    assert.equal(report.passed, true, JSON.stringify(report));
    assert.deepEqual(report.afterPause, {
      sent: 1, activated: 0, providers: 0, active: 0, pending: false, phase: 'paused',
    });
    assert.deepEqual(report.humanAfterStop, {
      sent: 2, activated: 0, providers: 0, active: 0, pending: false,
    });
    assert.equal(Object.keys(report.checks).length, 11);
    assert.ok(Object.values(report.checks).every(Boolean));
    assert.deepEqual(report.errors, []);

    const captures = ['human-interrupted.png', 'paused-startup.png'];
    assert.deepEqual((await readdir(report.output)).sort(), [...captures, 'report.json']);
    for (const name of captures) {
      const png = await readFile(path.join(report.output, name));
      assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a', name);
    }
    const onDisk = JSON.parse(await readFile(path.join(report.output, 'report.json'), 'utf8'));
    assert.deepEqual(onDisk, report);
  });
