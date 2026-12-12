import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFile, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {_electron as electron} from 'playwright';
import {qualifyClaudeStreamObservations} from '../scripts/qa-claude-stream-observations.mjs';
import {qualifyMcpSession} from '../scripts/qa-mcp-session.mjs';

const observationError = 'Synthetic capture observer stopped the journey';
const drainError = 'Synthetic drain acknowledgement failed';
const closeError = 'Synthetic close acknowledgement failed';

function watchElectron(t, prefix, failClose = false) {
  const started = {closeCalls: 0};
  const launch = electron.launch.bind(electron);
  t.mock.method(electron, 'launch', async options => {
    const launcherRoot = path.dirname(options.args[0]);
    const output = path.basename(launcherRoot) === 'scratch'
      ? path.dirname(launcherRoot)
      : launcherRoot;
    assert.equal(path.dirname(output), path.resolve(tmpdir()));
    assert.ok(path.basename(output).startsWith(prefix));
    const app = await launch(options);
    started.app = app;
    started.child = app.process();
    started.output = output;
    const close = app.close.bind(app);
    started.close = close;
    t.mock.method(app, 'close', async () => {
      started.closeCalls++;
      await close();
      if (failClose) {
        throw Error(closeError);
      }
    });
    return app;
  });
  t.after(async () => {
    const {child, output} = started;
    if (!child) {
      return;
    }
    if (started.closeCalls === 0) {
      try {
        await started.close();
      } catch (error) {
        t.diagnostic('Cleanup after a missed Electron close: ' + error.message);
      }
    }
    if (child.exitCode === null && child.signalCode === null) {
      await once(child, 'exit', {signal: AbortSignal.timeout(6000)});
    }
    await rm(output, {recursive: true, force: true});
  });
  return started;
}

async function readFailure(t, started, report, expectedChecks) {
  assert.ok(started.child, report.failure);
  assert.equal(report.output, started.output);
  const observedExit = {code: started.child.exitCode, signal: started.child.signalCode};
  const entries = await readdir(started.output);
  const saved = entries.includes('report.json')
    ? JSON.parse(await readFile(path.join(started.output, 'report.json'), 'utf8'))
    : null;
  t.diagnostic(JSON.stringify({
    checks: Object.keys(report.checks),
    failure: report.failure?.split('\n')[0],
    closeCalls: started.closeCalls,
    observedExit,
    reportExists: saved !== null,
    closeError: report.closeError ?? report.closeFailure,
    entries,
  }));

  assert.equal(report.passed, false);
  assert.deepEqual(Object.keys(report.checks), expectedChecks);
  assert.ok(Object.values(report.checks).every(check => check === true || check.passed === true));
  assert.match(report.failure, new RegExp(observationError));
  assert.equal(started.closeCalls, 1);
  assert.deepEqual(observedExit, {code: 0, signal: null});
  assert.ok(saved, 'the completed checks and failure must be readable from disk');
  assert.equal(report.childExitConfirmed, true);
  assert.deepEqual(report.childExit, observedExit);
  assert.deepEqual(saved, JSON.parse(JSON.stringify(report)));
  return entries;
}

test('Claude stream QA saves its failure after a completed observation', {
  timeout: 90000,
}, async t => {
  const started = watchElectron(t, 'exomina-claude-stream-qa-');
  const report = await qualifyClaudeStreamObservations({
    onVisual(name) {
      assert.equal(name, 'live');
      throw Error(observationError);
    },
  });
  const entries = await readFailure(t, started, report, ['liveDeduplicatedObservations']);
  assert.ok(entries.includes('renderer'));
  assert.equal(report.scratchRemoved, false);
  assert.equal(report.closeError, undefined);
});

test('MCP session QA closes Electron even when the fixture drain rejects', {
  timeout: 90000,
}, async t => {
  const started = watchElectron(t, 'exomina-mcp-session-', true);
  const report = await qualifyMcpSession({
    async onVisual({name}) {
      if (name !== 'disconnected') {
        return;
      }
      await started.app.evaluate((_electron, message) => {
        const qa = globalThis.qa;
        const close = qa.close.bind(qa);
        qa.close = async () => {
          await close();
          throw Error(message);
        };
      }, drainError);
      throw Error(observationError);
    },
  });
  const entries = await readFailure(t, started, report, [
    'initialConnected', 'terminalEventUpdatesExistingUi', 'noReplayOrNewApproval',
    'healthySiblingWorks',
  ]);
  assert.match(report.closeError, new RegExp(drainError));
  assert.match(report.closeError, new RegExp(closeError));
  assert.ok(entries.includes('scratch'));
  assert.ok(entries.includes('connected.jpg'));
  assert.ok(entries.includes('disconnected.jpg'));
  assert.equal(report.exitError, undefined);
});
