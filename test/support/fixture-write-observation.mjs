import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';

export async function assertFixtureRemovalWaits(t, root, dispose, pending, release) {
  let settled = false;
  let settledAtRemoval;
  const drained = pending.then(() => { settled = true; });
  const remove = fs.rm;
  t.mock.method(fs, 'rm', async (file, options) => {
    if (file === root) {
      settledAtRemoval = settled;
      // Let the write finish even on the broken path so the probe leaves no files.
      await drained;
    }
    return remove(file, options);
  });
  syncBuiltinESMExports();
  try {
    const removing = dispose();
    // Keep the write held through the teardown's first synchronous/microtask steps.
    await new Promise(resolve => setImmediate(resolve));
    release();
    await removing;
    await drained;
    assert.equal(settledAtRemoval, true, 'Fixture removal began with a write pending');
    await assert.rejects(fs.lstat(root), {code: 'ENOENT'});
  } finally {
    release();
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
}
