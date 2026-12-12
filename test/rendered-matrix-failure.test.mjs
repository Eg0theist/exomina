import assert from 'node:assert/strict';
import { readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { _electron as electron } from 'playwright';
import { qualifyNativeHelperDetails } from '../scripts/qa-native-helper-details.mjs';
import { qualifyScheduleRunLimits } from '../scripts/qa-schedule-run-limits.mjs';

function observeElectron(t, scratchFromLaunch, { setup, closeFailure } = {}) {
  const started = { closes: 0, exited: false };
  const launch = electron.launch.bind(electron);
  t.mock.method(electron, 'launch', async options => {
    const scratch = scratchFromLaunch(options);
    started.output = path.basename(scratch) === 'scratch' ? path.dirname(scratch) : scratch;
    assert.equal(path.dirname(started.output), path.resolve(tmpdir()));
    assert.match(path.basename(started.output), /^exomina-(helper-detail|run-limits)-/);
    const app = await launch(options);
    app.process().once('exit', () => { started.exited = true; });
    const close = app.close.bind(app);
    t.mock.method(app, 'close', async () => {
      started.closes++;
      await close();
      if (closeFailure) {
        throw closeFailure;
      }
    });
    setup?.(app);
    return app;
  });
  t.after(async () => {
    if (started.exited) {
      await rm(started.output, { recursive: true, force: true });
    }
  });
  return started;
}

async function failureReport(result, started) {
  assert.ok(result instanceof Error);
  assert.equal(started.closes, 1);
  assert.equal(started.exited, true);
  const report = JSON.parse(await readFile(path.join(started.output, 'report.json'), 'utf8'));
  assert.equal(report.passed, false);
  assert.equal(report.closed, true);
  assert.deepEqual(report.exit, { code: 0, signal: null });
  assert.equal(report.scratchRemoved, true);
  assert.match(report.fixtureSha256, /^[a-f\d]{64}$/);
  assert.deepEqual(await readdir(started.output), ['report.json']);
  return report;
}

test('helper details retains completed cases after a failure', { timeout: 60000 }, async t => {
  const started = observeElectron(t, options => options.env.EXOMINA_DESIGN_QA_DIR);
  const result = await qualifyNativeHelperDetails({
    smoke: true,
    onProgress(message) {
      if (message.startsWith('Opening removed-record ')) {
        throw Error('Synthetic helper detail case failure');
      }
    },
  }).catch(error => error);
  assert.match(result.message, /removed-record.*Synthetic helper detail case failure/);
  const report = await failureReport(result, started);
  assert.match(report.failure, /removed-record.*Synthetic helper detail case failure/);
  assert.deepEqual(report.runs.map(row => row.id), [
    'codex-collaboration', 'claude-continuation', 'ordinary-tool',
  ]);
});

test('schedule run limits keeps the case failure through a second close error', {
  timeout: 60000,
}, async t => {
  const caseId = 'continuous-60';
  const started = observeElectron(t, options => path.dirname(options.args[0]), {
    setup(app) {
      const evaluate = app.evaluate.bind(app);
      t.mock.method(app, 'evaluate', (callback, argument) => {
        if (argument === caseId) {
          throw Error('Synthetic schedule case failure');
        }
        return evaluate(callback, argument);
      });
    },
    closeFailure: Error('Synthetic close error after Electron exited'),
  });
  const result = await qualifyScheduleRunLimits({
    caseIds: ['counted-ordinary-60', caseId],
    orders: ['forward'],
  }).catch(error => error);
  assert.match(result.message, /continuous-60.*Synthetic schedule case failure/);
  const report = await failureReport(result, started);
  assert.match(report.failure, /continuous-60.*Synthetic schedule case failure/);
  assert.match(report.closeError, /Synthetic close error after Electron exited/);
  assert.deepEqual(report.rows.map(row => row.id), ['counted-ordinary-60']);
});
