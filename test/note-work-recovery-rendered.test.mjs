import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir, rm} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright';
import {qualifyNoteWorkRecovery} from '../scripts/qa-note-work-recovery.mjs';

test('Notes work save failures pause safely, recover without execution and resume explicitly',
  {timeout: 180000}, async () => {
    const report = await qualifyNoteWorkRecovery();
    assert.equal(report.passed, true, JSON.stringify(report, null, 2));
    assert.deepEqual(await readdir(report.output), ['report.json']);
    const onDisk = JSON.parse(await readFile(path.join(report.output, 'report.json'), 'utf8'));
    assert.deepEqual(onDisk, report);
  });

test('Notes work QA reports launch failure and keeps the generated fixture',
  {timeout: 30000}, async t => {
    const failure = new Error('Synthetic Notes work QA launch failure');
    const launch = t.mock.method(_electron, 'launch', async () => {
      throw failure;
    });

    const report = await qualifyNoteWorkRecovery();
    assert.equal(launch.mock.callCount(), 1);
    assert.equal(report.passed, false);
    assert.match(report.failure, /Synthetic Notes work QA launch failure/);
    const onDisk = JSON.parse(await readFile(path.join(report.output, 'report.json'), 'utf8'));
    assert.deepEqual(onDisk, report);
    const scratch = path.join(report.output, 'scratch');
    assert.deepEqual((await readdir(scratch)).sort(), ['launcher.cjs', 'launcher.cjs.json', 'profile', 'renderer']);
    assert.match(await readFile(path.join(scratch, 'renderer', 'index.html'), 'utf8'), /entry\.js/);
    await rm(report.output, {recursive: true, force: true});
  });
