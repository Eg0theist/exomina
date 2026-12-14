import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import fs, {lstat, mkdir, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import path from 'node:path';
import {
  closeRenderedQa, createDisposableRenderedQaOutput, createRenderedQaOutput,
  finishRenderedQaMatrix, finishRenderedQaRecovery,
} from '../scripts/qa-rendered-output.mjs';

async function qaOutput(t) {
  const run = await createRenderedQaOutput('exomina-qa-output-');
  t.after(() => rm(run.output, {recursive: true, force: true}));
  return run;
}

test('successful rendered QA preserves evidence and a neighboring run', async t => {
  const [done, active] = await Promise.all([qaOutput(t), qaOutput(t)]);
  const marker = path.join(active.scratch, 'still-active.txt');
  await writeFile(marker, 'neighbor fixture');
  await writeFile(path.join(done.scratch, 'generated.txt'), 'scratch fixture');
  await writeFile(path.join(done.output, 'evidence.txt'), 'saved fixture');
  await symlink(
    active.scratch, path.join(done.scratch, 'linked-neighbor'),
    process.platform === 'win32' ? 'junction' : 'dir'
  );

  const report = {output: done.output, passed: true};
  await done.finish(report);

  assert.notEqual(done.output, active.output);
  assert.deepEqual((await readdir(done.output)).sort(), ['evidence.txt', 'report.json']);
  assert.deepEqual(JSON.parse(await readFile(path.join(done.output, 'report.json'), 'utf8')), report);
  assert.equal(await readFile(path.join(done.output, 'evidence.txt'), 'utf8'), 'saved fixture');
  assert.equal(await readFile(marker, 'utf8'), 'neighbor fixture');
});

test('a caller-selected destination keeps its existing files and result name', async t => {
  const prior = await qaOutput(t);
  const marker = path.join(prior.output, 'profile', 'existing.txt');
  await mkdir(path.dirname(marker));
  await writeFile(marker, 'older evidence');

  const run = await createRenderedQaOutput('exomina-qa-output-explicit-', {
    destination: prior.output,
    reportName: 'result.json',
  });
  t.after(async () => {
    await rm(run.scratch, {recursive: true, force: true});
    if (run.output !== prior.output) {
      await rm(run.output, {recursive: true, force: true});
    }
  });
  const generated = path.join(run.scratch, 'new-profile.txt');
  await writeFile(generated, 'generated data');

  const report = {passed: true};
  await run.finish(report);

  assert.equal(run.output, prior.output);
  await assert.rejects(lstat(run.scratch), {code: 'ENOENT'});
  assert.equal(await readFile(marker, 'utf8'), 'older evidence');
  const saved = await readFile(path.join(prior.output, 'result.json'), 'utf8');
  assert.deepEqual(JSON.parse(saved), report);
});

test('a failed rendered result keeps its generated diagnostics', async t => {
  const run = await qaOutput(t);
  const diagnostic = path.join(run.scratch, 'failure.txt');
  await writeFile(diagnostic, 'failed fixture');
  const report = {passed: false, error: 'Synthetic rendered failure'};
  await run.finish(report);
  assert.deepEqual(JSON.parse(await readFile(path.join(run.output, 'report.json'), 'utf8')), report);
  assert.equal(await readFile(diagnostic, 'utf8'), 'failed fixture');
});

test('rendered QA preserves scratch when its report cannot be published', async t => {
  const run = await qaOutput(t);
  await mkdir(path.join(run.output, 'report.json'));
  await assert.rejects(run.finish({passed: true}));
  assert.ok((await lstat(run.scratch)).isDirectory());
});

test('rendered QA records a cleanup failure in the result and on disk', async t => {
  const run = await qaOutput(t);
  const failure = Object.assign(Error('Synthetic scratch lock'), {code: 'EPERM'});
  const nativeRemove = fs.rm;
  const mock = t.mock.method(fs, 'rm', (...args) => {
    if (args[0] === run.scratch) {
      return Promise.reject(failure);
    }
    return nativeRemove(...args);
  });
  syncBuiltinESMExports();
  const report = {passed: true};
  try {
    await run.finish(report);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }

  assert.deepEqual(report, {passed: false, cleanupError: failure.message});
  assert.deepEqual(JSON.parse(await readFile(path.join(run.output, 'report.json'), 'utf8')), report);
  assert.ok((await lstat(run.scratch)).isDirectory());
});

test('preview capture failure preserves the case error and named report', async t => {
  const run = await createRenderedQaOutput('exomina-qa-preview-', {
    reportName: 'ui-result.json',
  });
  t.after(() => rm(run.output, {recursive: true, force: true}));
  const calls = [];
  const page = {
    async screenshot({path: file, timeout}) {
      calls.push(['capture', file, timeout]);
      throw Error('Synthetic preview capture failed');
    },
  };
  const child = {exitCode: null, signalCode: null};
  const app = {
    process: () => child,
    async close() {
      calls.push('close');
      child.exitCode = 0;
    },
  };
  const server = {
    async close() {
      calls.push('server');
    },
  };
  const report = {checks: ['home']};
  const failure = Error('Synthetic preview case failed');
  const file = path.join(run.output, 'ui-result.json');
  await assert.rejects(
    finishRenderedQaMatrix(run, report, {app, page, server, failure}),
    error => error.cause === failure && error.message.includes(file),
  );
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(saved.passed, false);
  assert.match(saved.failure, /Synthetic preview case failed/);
  assert.equal(saved.captureError, 'Synthetic preview capture failed');
  assert.deepEqual(saved.checks, ['home']);
  assert.deepEqual(calls, [
    ['capture', path.join(run.output, 'failure.png'), 3000], 'close', 'server',
  ]);
  assert.deepEqual(saved.exit, {code: 0, signal: null});
  assert.equal(saved.serverClosed, true);
  assert.ok((await lstat(run.scratch)).isDirectory());
});

async function disposableOutput(t) {
  const run = await createDisposableRenderedQaOutput('exomina-qa-disposable-');
  t.after(() => rm(run.output, {recursive: true, force: true}));
  return run;
}

test('disposable rendered QA removes a passing fixture and leaves its neighbor', async t => {
  const [run, neighbor] = await Promise.all([disposableOutput(t), disposableOutput(t)]);
  const marker = path.join(neighbor.output, 'active.txt');
  await writeFile(marker, 'active fixture');
  await symlink(
    neighbor.output, path.join(run.output, 'linked-neighbor'),
    process.platform === 'win32' ? 'junction' : 'dir'
  );

  const report = {passed: true};
  await run.finish(report);

  assert.deepEqual(report, {passed: true, scratchRemoved: true});
  await assert.rejects(lstat(run.output), {code: 'ENOENT'});
  assert.equal(await readFile(marker, 'utf8'), 'active fixture');
});

test('a failed rendered check keeps its diagnostic files and result', async t => {
  const run = await disposableOutput(t);
  const marker = path.join(run.output, 'diagnostic.txt');
  await writeFile(marker, 'failed fixture');
  const report = {passed: false, error: 'Synthetic observation failure'};
  await run.finish(report);

  assert.equal(report.scratchRemoved, false);
  assert.equal(await readFile(marker, 'utf8'), 'failed fixture');
  const saved = await readFile(path.join(run.output, 'report.json'), 'utf8');
  assert.deepEqual(JSON.parse(saved), report);
});

test('closed scratch stays available until its failure report can be written', async t => {
  const run = await createDisposableRenderedQaOutput('exomina-qa-disposable-', {
    splitScratch: true,
  });
  t.after(() => rm(run.output, {recursive: true, force: true}));
  const marker = path.join(run.scratch, 'diagnostic.txt');
  await writeFile(marker, 'synthetic diagnostic');
  await mkdir(path.join(run.output, 'report.json'));

  const report = {passed: false, failure: 'Synthetic case failure'};
  await run.finish(report, {discardClosedScratch: true});

  assert.equal(report.scratchRemoved, false);
  assert.ok(report.reportError);
  assert.equal(await readFile(marker, 'utf8'), 'synthetic diagnostic');
});

test('a drain failure still closes Electron and both close errors invalidate the run', async t => {
  const run = await disposableOutput(t);
  const calls = [];
  const app = {
    async evaluate() {
      calls.push('drain');
      throw Error('Synthetic service refused to drain');
    },
    async close() {
      calls.push('close');
      throw Error('Synthetic Electron close failure');
    },
  };
  const child = {exitCode: 0, signalCode: null};
  const report = {passed: true};
  await closeRenderedQa(app, child, report);
  await run.finish(report);

  assert.deepEqual(calls, ['drain', 'close']);
  assert.equal(report.passed, false);
  assert.equal(report.scratchRemoved, false);
  assert.match(report.closeError, /Synthetic service refused to drain/);
  assert.match(report.closeError, /Synthetic Electron close failure/);
  const saved = await readFile(path.join(run.output, 'report.json'), 'utf8');
  assert.deepEqual(JSON.parse(saved), report);
});

test('a rejected drain invalidates passing recovery journeys', async t => {
  const run = await createDisposableRenderedQaOutput('exomina-qa-disposable-', {
    splitScratch: true,
  });
  t.after(() => rm(run.output, {recursive: true, force: true}));
  const calls = [];
  const child = {exitCode: null, signalCode: null};
  const app = {
    process: () => child,
    async evaluate() {
      calls.push('drain');
      throw Error('Synthetic journal rejection');
    },
    async close() {
      calls.push('close');
      child.exitCode = 0;
    },
  };
  const report = {passed: true, checks: {first: {passed: true}}};
  await finishRenderedQaRecovery(run, report, {app, closeTimeoutMs: 1000});

  assert.deepEqual(calls, ['drain', 'close']);
  assert.equal(report.passed, false);
  assert.equal(report.childExitConfirmed, true);
  assert.equal(report.scratchRemoved, false);
  assert.match(report.closeError, /Synthetic journal rejection/);
  const saved = await readFile(path.join(run.output, 'report.json'), 'utf8');
  assert.deepEqual(JSON.parse(saved), report);
});

test('recovery drain and close timeouts preserve the original error and observe exit', async t => {
  const run = await createDisposableRenderedQaOutput('exomina-qa-disposable-', {
    splitScratch: true,
  });
  t.after(() => rm(run.output, {recursive: true, force: true}));
  const calls = [];
  const child = Object.assign(new EventEmitter(), {
    exitCode: null,
    signalCode: null,
    kill() {
      calls.push('kill');
      setImmediate(() => {
        child.signalCode = 'SIGTERM';
        child.emit('exit', null, child.signalCode);
      });
    },
  });
  const held = new Promise(() => {});
  const app = {
    process: () => child,
    evaluate() {
      calls.push('drain');
      return held;
    },
    close() {
      calls.push('close');
      return held;
    },
  };
  const report = {passed: false, error: 'Original journey error'};
  await finishRenderedQaRecovery(run, report, {app, closeTimeoutMs: 5, exitTimeoutMs: 1000});

  assert.deepEqual(calls, ['drain', 'close', 'kill']);
  assert.equal(report.passed, false);
  assert.equal(report.error, 'Original journey error');
  assert.match(report.closeError, /Synthetic services drain timed out/);
  assert.match(report.closeError, /Electron close timed out/);
  assert.match(report.exitError, /Electron exited with signal SIGTERM/);
  assert.deepEqual(report.childExit, {code: null, signal: 'SIGTERM'});
  assert.equal(report.childExitConfirmed, true);
  assert.equal(report.scratchRemoved, false);
  const saved = await readFile(path.join(run.output, 'report.json'), 'utf8');
  assert.deepEqual(JSON.parse(saved), report);
});

test('failed cleanup publishes the failure in the remaining disposable fixture', async t => {
  const run = await disposableOutput(t);
  const nativeRemove = fs.rm;
  const mock = t.mock.method(fs, 'rm', (...args) => {
    if (args[0] === run.output) {
      return Promise.reject(Object.assign(Error('Synthetic nonempty output'), {
        code: 'ENOTEMPTY',
      }));
    }
    return nativeRemove(...args);
  });
  syncBuiltinESMExports();
  const report = {passed: true};
  try {
    await run.finish(report);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }

  assert.deepEqual(report, {
    passed: false,
    scratchRemoved: false,
    cleanupError: 'Synthetic nonempty output',
  });
  const saved = await readFile(path.join(run.output, 'report.json'), 'utf8');
  assert.deepEqual(JSON.parse(saved), report);
});

test('disposable QA leaves a linked replacement and its target alone', async t => {
  const [run, neighbor] = await Promise.all([disposableOutput(t), disposableOutput(t)]);
  await rm(run.output, {recursive: true});
  await symlink(
    neighbor.output, run.output, process.platform === 'win32' ? 'junction' : 'dir'
  );

  const report = {passed: true};
  await run.finish(report);

  assert.equal(report.passed, false);
  assert.equal(report.scratchRemoved, false);
  assert.match(report.cleanupError, /output was replaced/);
  assert.match(report.reportError, /output was replaced/);
  assert.ok((await lstat(run.output)).isSymbolicLink());
  assert.deepEqual(await readdir(neighbor.output), []);
});
