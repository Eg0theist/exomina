import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import path from 'node:path';
import os from 'node:os';
import {runManagedMaintenance} from '../desktop/managed-maintenance.mjs';

async function fixture(t, files = {}, folders = []) {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'exomina-maintenance-partial-'));
  t.after(async () => {
    t.mock.restoreAll(); syncBuiltinESMExports();
    assert.equal(path.dirname(workspace), path.resolve(os.tmpdir()));
    assert.ok(path.basename(workspace).startsWith('exomina-maintenance-partial-'));
    await fs.rm(workspace, {recursive: true, force: true});
  });
  const root = path.join(workspace, 'qa-partial-aBc123'), data = path.join(root, 'data');
  await fs.mkdir(data, {recursive: true});
  await fs.writeFile(path.join(root, 'profile-preparation.json'), JSON.stringify({syntheticOnly: true, personalProfileAccessed: false}));
  await fs.writeFile(path.join(root, 'result.json'), 'Keep synthetic evidence.');
  for (const folder of folders) await fs.mkdir(path.join(data, folder), {recursive: true});
  for (const [name, text] of Object.entries(files)) await fs.writeFile(path.join(data, name), text);
  return {workspace, root, data, run: options => runManagedMaintenance({
    workspace, now: Date.now() + 10 * 86400000, idleCheck: async () => true, ...options,
  })};
}

// Fail one exact filesystem operation, after admission, without racing or changing permissions.
// Successful operations still use real files. Restore ESM bindings before fixture cleanup.
function failOperation(t, operation, target) {
  const original = fs[operation], calls = [];
  const mock = t.mock.method(fs, operation, async (file, ...args) => {
    calls.push(file);
    if (file === target) throw Object.assign(Error('Synthetic removal failure.'), {code: 'EBUSY'});
    return original(file, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  return calls;
}

const label = 'qa-partial-aBc123/data';
async function evidenceKept(f) {
  assert.equal(await fs.readFile(path.join(f.root, 'result.json'), 'utf8'), 'Keep synthetic evidence.');
  assert.equal(JSON.parse(await fs.readFile(path.join(f.root, 'profile-preparation.json'), 'utf8')).syntheticOnly, true);
}

test('a removed empty file is reported as partial when the next unlink fails once', async t => {
  const f = await fixture(t, {'a-empty.txt': '', 'b-retained.txt': 'Keep this payload.'});
  const retained = path.join(f.data, 'b-retained.txt'), calls = failOperation(t, 'unlink', retained);
  const result = await f.run();
  assert.deepEqual(calls, [path.join(f.data, 'a-empty.txt'), retained], 'No retry or later unlink after failure.');
  await assert.rejects(fs.lstat(path.join(f.data, 'a-empty.txt')), {code: 'ENOENT'});
  assert.equal(await fs.readFile(retained, 'utf8'), 'Keep this payload.');
  assert.equal(result.bytes, 0); assert.equal(result.deletedFiles, 1); assert.equal(result.removed, 0);
  assert.deepEqual(result.partial, [{name: label, bytes: 0}]);
  assert.deepEqual(result.skipped, [{name: label, reason: 'Synthetic removal failure.'}]);
  await evidenceKept(f);
});

test('removing an empty directory before a failed parent rmdir is also a partial change', async t => {
  const f = await fixture(t, {}, ['empty-child']), calls = failOperation(t, 'rmdir', f.data);
  const result = await f.run();
  assert.deepEqual(calls, [path.join(f.data, 'empty-child'), f.data], 'No retry after the parent failure.');
  await assert.rejects(fs.lstat(path.join(f.data, 'empty-child')), {code: 'ENOENT'});
  assert.ok((await fs.lstat(f.data)).isDirectory());
  assert.equal(result.bytes, 0); assert.equal(result.deletedFiles, 0); assert.equal(result.removed, 0);
  assert.deepEqual(result.partial, [{name: label, bytes: 0}]);
  assert.deepEqual(result.skipped, [{name: label, reason: 'Synthetic removal failure.'}]);
  await evidenceKept(f);
});

test('failure before the first removal produces no partial payload', async t => {
  const f = await fixture(t, {'keep.txt': ''}), file = path.join(f.data, 'keep.txt');
  const calls = failOperation(t, 'unlink', file), result = await f.run();
  assert.deepEqual(calls, [file]); assert.equal(await fs.readFile(file, 'utf8'), '');
  assert.deepEqual(result.partial, []); assert.equal(result.bytes, 0); assert.equal(result.deletedFiles, 0);
  assert.equal(result.removed, 0); assert.equal(result.skipped.length, 1);
  await evidenceKept(f);
});

test('a nonzero partial payload keeps its exact reclaimed byte count', async t => {
  const text = 'Synthetic ä bytes.', f = await fixture(t, {'removed.txt': text});
  const calls = failOperation(t, 'rmdir', f.data), result = await f.run();
  assert.deepEqual(calls, [f.data]);
  await assert.rejects(fs.lstat(path.join(f.data, 'removed.txt')), {code: 'ENOENT'});
  assert.deepEqual(result.partial, [{name: label, bytes: Buffer.byteLength(text)}]);
  assert.equal(result.bytes, Buffer.byteLength(text)); assert.equal(result.deletedFiles, 1);
  assert.equal(result.removed, 0); await evidenceKept(f);
});

test('a successful all-empty payload is fully removed without a partial entry', async t => {
  const f = await fixture(t, {'empty.txt': ''}, ['empty-child']), result = await f.run();
  assert.equal(result.removed, 1); assert.equal(result.bytes, 0); assert.equal(result.deletedFiles, 1);
  assert.deepEqual(result.deleted, [{name: label, bytes: 0}]); assert.deepEqual(result.partial, []);
  assert.deepEqual(result.skipped, []); assert.equal(result.complete, true);
  await assert.rejects(fs.lstat(f.data), {code: 'ENOENT'}); await evidenceKept(f);
});

test('a busy admission never starts removal or reports partial cleanup', async t => {
  const f = await fixture(t, {'empty.txt': ''}), calls = failOperation(t, 'unlink', path.join(f.data, 'empty.txt'));
  const result = await f.run({idleCheck: async () => false});
  assert.deepEqual(calls, []); assert.deepEqual(result.partial, []); assert.equal(result.deletedFiles, 0);
  assert.equal(result.bytes, 0); assert.equal(result.removed, 0);
  assert.match(result.skipped[0].reason, /active or process state/);
  assert.equal(await fs.readFile(path.join(f.data, 'empty.txt'), 'utf8'), ''); await evidenceKept(f);
});

test('partial progress belongs only to the payload whose removals succeeded', async t => {
  const f = await fixture(t, {}, ['empty-child']);
  const second = path.join(f.root, 'data.setup'); await fs.mkdir(second);
  const original = fs.rmdir, calls = [], mock = t.mock.method(fs, 'rmdir', async file => {
    calls.push(file);
    if (file === f.data || file === second) throw Error('Synthetic removal failure.');
    return original(file);
  });
  syncBuiltinESMExports(); t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  const result = await f.run();
  assert.deepEqual(calls, [path.join(f.data, 'empty-child'), f.data, second]);
  assert.equal(result.attempted, 2); assert.equal(result.removed, 0);
  assert.deepEqual(result.partial, [{name: label, bytes: 0}]);
  assert.equal(result.skipped.length, 2); assert.equal(result.deletedFiles, 0); assert.equal(result.bytes, 0);
  await evidenceKept(f);
});
