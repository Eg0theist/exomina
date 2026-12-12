import assert from 'node:assert/strict';
import { lstat } from 'node:fs/promises';
import test from 'node:test';
import { qualifyNativeHelperDetails } from '../scripts/qa-native-helper-details.mjs';

test('saved native helper rows load the exact step and keep pending reads row-local', { timeout: 60000 }, async () => {
  const report = await qualifyNativeHelperDetails({ smoke: true });
  assert.equal(report.passed, true);
  assert.equal(report.closed, true);
  await assert.rejects(lstat(report.output), { code: 'ENOENT' });
  assert.deepEqual(report.pageErrors, []);
  assert.deepEqual(report.runs.map(({ id, recovered, calls }) => [id, recovered, calls]), [
    ['codex-collaboration', 1, 1],
    ['claude-continuation', 1, 1],
    ['ordinary-tool', 1, 1],
    ['removed-record', 0, 1],
    ['close-and-reopen-pending', 1, 1],
  ]);
});
