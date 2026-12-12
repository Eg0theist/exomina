import assert from 'node:assert/strict';
import test from 'node:test';
import { runComposerAttachmentJourneys } from '../scripts/qa-composer-attachment-recovery.mjs';

test('the built composer explains blocked files and Enter while preserving deliberate recovery', {
  timeout: 120_000,
}, async () => {
  const ids = ['b3', 'b4', 'm2', 's3', 's4', 'o2', 'o4', 'l1', 'l4'];
  const report = await runComposerAttachmentJourneys({
    ids,
    layouts: [{ width: 560, height: 720 }],
    orders: ['listed'],
    checkNoticeLifetime: true,
  });
  assert.deepEqual(report.errors, []);
  assert.equal(report.passed, true);
  assert.equal(report.batches[0].journeys.length, ids.length);
  assert.deepEqual(report.window, { visible: false, offscreen: true, frameRate: 60 });
});
