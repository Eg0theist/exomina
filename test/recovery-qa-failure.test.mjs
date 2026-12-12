import assert from 'node:assert/strict';
import { readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { _electron } from 'playwright';
import { qualifySaveWindow } from '../scripts/qa-save-window.mjs';
import { qualifyWorkspaceChoices } from '../scripts/qa-workspace-choices.mjs';

const caseFailure = 'Synthetic next recovery case failed';
const drainFailure = 'Synthetic recovery journal drain failed';

async function replayFailure(t, {
  run, prefix, firstCase, isNextCase, rejectDrain = false,
}) {
  let output, exit, closes = 0;
  const launch = _electron.launch.bind(_electron);
  t.mock.method(_electron, 'launch', async options => {
    const scratch = path.dirname(options.args[0]);
    const owned = path.basename(scratch) === 'scratch' ? path.dirname(scratch) : scratch;
    assert.equal(path.dirname(owned), path.resolve(tmpdir()));
    assert.ok(path.basename(owned).startsWith(prefix));
    output = owned;
    const app = await launch(options);
    app.process().once('exit', (code, signal) => {
      exit = {code, signal};
    });
    const close = app.close.bind(app);
    t.mock.method(app, 'close', () => {
      closes++;
      return close();
    });
    const evaluate = app.evaluate.bind(app);
    if (rejectDrain) {
      await app.firstWindow();
      await evaluate((_electron, message) => {
        const drain = globalThis.qa.close.bind(globalThis.qa);
        globalThis.qa.close = async () => {
          await drain();
          throw Error(message);
        };
      }, drainFailure);
    }
    t.mock.method(app, 'evaluate', (callback, argument) => {
      if (isNextCase(argument)) {
        throw Error(caseFailure);
      }
      return evaluate(callback, argument);
    });
    return app;
  });
  t.after(() => {
    if (exit) {
      return rm(output, {recursive: true, force: true});
    }
  });

  const report = await run();
  const entries = await readdir(output).catch(error => {
    if (error.code === 'ENOENT') {
      return [];
    }
    throw error;
  });
  t.diagnostic(JSON.stringify({
    checks: Object.keys(report.checks),
    error: report.error?.split('\n')[0],
    closeError: report.closeError,
    closes,
    exit,
    entries,
  }));
  assert.equal(closes, 1);
  assert.deepEqual(exit, {code: 0, signal: null});
  assert.equal(report.passed, false);
  assert.deepEqual(report.errors, []);
  assert.match(report.error, new RegExp(caseFailure));
  assert.deepEqual(Object.keys(report.checks), [firstCase]);
  assert.equal(report.checks[firstCase].passed, true);
  assert.ok(entries.includes('report.json'), 'the failure should survive the command output');
  const saved = JSON.parse(await readFile(path.join(output, 'report.json'), 'utf8'));
  assert.deepEqual(saved, JSON.parse(JSON.stringify(report)));
  assert.equal(saved.childExitConfirmed, true);
  assert.deepEqual(saved.childExit, exit);
  if (rejectDrain) {
    assert.match(saved.closeError, new RegExp(drainFailure));
    assert.equal(saved.scratchRemoved, false);
    assert.deepEqual(entries.sort(), ['report.json', 'scratch']);
  } else {
    assert.equal(saved.closeError, undefined);
    assert.equal(saved.scratchRemoved, true);
    assert.deepEqual(entries, ['report.json']);
  }
}

test('Workspace Choices preserves a completed journey after the next fails', {
  timeout: 110_000,
}, t => replayFailure(t, {
  run: qualifyWorkspaceChoices,
  prefix: 'exomina-workspace-choices-',
  firstCase: 'globalSuccess',
  isNextCase: argument => argument?.cancel === true,
}));

test('Save Window preserves its journey and the separate journal drain failure', {
  timeout: 150_000,
}, t => replayFailure(t, {
  run: qualifySaveWindow,
  prefix: 'exomina-save-window-',
  firstCase: 'singleHistory',
  isNextCase: argument => Array.isArray(argument) && argument[0] === 100,
  rejectDrain: true,
}));
