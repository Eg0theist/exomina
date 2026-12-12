import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {lstat, readFile, rm, writeFile} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {MemoryStore} from '../desktop/memory.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';
import {crashCheckpoint, journalCrashFixture} from './support/journal-crash-fixture.mjs';

function hooks() {
  const callbacks = [];
  return {context: {after(callback) { callbacks.push(callback); }}, callbacks};
}
const absent = directory => assert.rejects(lstat(directory), {code: 'ENOENT'});

// The actual runner executes this subtest's after hook before resolving t.test.
test('temporary fixtures use the system temp folder and are removed after success', async t => {
  let directory;
  await t.test('fixture owner', async owner => {
    directory = await temporaryDirectory(owner, 'exomina-lifecycle-success-');
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    await writeFile(path.join(directory, 'sample.txt'), 'Synthetic lifecycle sample.');
  });
  await absent(directory);
});

test('temporary fixture disposal is registered before a setup failure', async t => {
  const owner = hooks();
  let directory;
  t.after(async () => { if (directory) await rm(directory, {recursive: true, force: true}); });
  const failure = Error('Synthetic setup interruption.');
  await assert.rejects(async () => {
    directory = await temporaryDirectory(owner.context, 'exomina-lifecycle-setup-');
    assert.equal(owner.callbacks.length, 1);
    throw failure;
  }, error => error === failure);
  await owner.callbacks[0]();
  await absent(directory);
});

test('temporary fixture disposal is registered before a failed assertion', async t => {
  const owner = hooks();
  const directory = await temporaryDirectory(owner.context, 'exomina-lifecycle-assert-');
  t.after(() => rm(directory, {recursive: true, force: true}));
  assert.throws(() => assert.equal(1, 2), assert.AssertionError);
  await owner.callbacks[0]();
  await absent(directory);
});

test('temporary fixtures await handle disposal before removing a real SQLite store', async t => {
  const owner = hooks();
  let memory, release;
  const held = new Promise(resolve => { release = resolve; });
  const directory = await temporaryDirectory(owner.context, 'exomina-lifecycle-sqlite-', {
    dispose: async () => { await held; memory.close(); },
  });
  t.after(async () => {
    release();
    memory?.close();
    await rm(directory, {recursive: true, force: true});
  });
  memory = new MemoryStore(directory);
  await memory.init();
  await memory.note('Synthetic lifecycle note.');
  const removing = owner.callbacks[0]();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await memory.list()).length, 1);
  assert.ok((await lstat(directory)).isDirectory());
  release();
  await removing;
  await absent(directory);
});

test('failed handle disposal is surfaced and preserves its exact directory', async t => {
  const owner = hooks(), failure = Error('Synthetic disposal failure.');
  const directory = await temporaryDirectory(owner.context, 'exomina-lifecycle-reject-', {
    dispose: async () => { throw failure; },
  });
  t.after(() => rm(directory, {recursive: true, force: true}));
  await assert.rejects(owner.callbacks[0](), error => error === failure);
  assert.ok((await lstat(directory)).isDirectory());
});

test('independent concurrent fixtures keep unique ownership and preserve their sibling', async t => {
  const first = hooks(), second = hooks();
  const directories = await Promise.all([
    temporaryDirectory(first.context, 'exomina-lifecycle-independent-'),
    temporaryDirectory(second.context, 'exomina-lifecycle-independent-'),
  ]);
  t.after(async () => {
    await Promise.all(directories.map(directory => rm(directory, {recursive: true, force: true})));
  });
  assert.notEqual(directories[0], directories[1]);
  await writeFile(path.join(directories[1], 'keep.txt'), 'Sibling fixture.');
  await first.callbacks[0]();
  await absent(directories[0]);
  assert.equal(await readFile(path.join(directories[1], 'keep.txt'), 'utf8'), 'Sibling fixture.');
  await second.callbacks[0]();
  await absent(directories[1]);
});

test('a failed journal child launch surfaces its error and removes its directory', async t => {
  let dir;
  await t.test('failed launcher', async owner => {
    const fixture = await journalCrashFixture(owner, 'exomina-journal-launch-');
    dir = fixture.dir;
    const worker = fixture.launch(import.meta.filename, [], {
      execPath: path.join(dir, 'missing-node.exe'),
    });
    await assert.rejects(crashCheckpoint(worker, 'phase', 'ready'), {code: 'ENOENT'});
  });
  await absent(dir);
});

test('journal fixture removal starts after an owned child has closed', async t => {
  let dir;
  let closed = false;
  const removalChecks = [];
  const remove = fs.rm;
  const mockedRemove = t.mock.method(fs, 'rm', async (target, options) => {
    if (target === dir) {
      removalChecks.push(closed);
    }
    return remove(target, options);
  });
  syncBuiltinESMExports();
  try {
    await t.test('running child', async owner => {
      const fixture = await journalCrashFixture(owner, 'exomina-journal-held-');
      dir = fixture.dir;
      const script = path.join(dir, 'hold.cjs');
      await writeFile(script, [
        "process.once('disconnect', () => process.exit(1));",
        'setTimeout(() => process.exit(1), 30000);',
        "process.send({ phase: 'ready' });",
      ].join('\n'));
      const worker = fixture.launch(script, []);
      worker.child.once('close', () => { closed = true; });
      await crashCheckpoint(worker, 'phase', 'ready');
      assert.equal(closed, false);
    });
  } finally {
    mockedRemove.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(removalChecks, [true]);
  await absent(dir);
});
