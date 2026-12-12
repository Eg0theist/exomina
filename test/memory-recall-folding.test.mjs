import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MemoryStore } from '../desktop/note-store.mjs';

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'memory-word-folding-'));
  const memory = new MemoryStore(dir);
  t.after(async () => {
    memory.close();
    await rm(dir, { recursive: true, force: true });
  });
  await memory.init();
  return memory;
}

test('multilingual recall folds each visited note word once per matching pass', async t => {
  const memory = await fixture(t);
  const count = 30;
  for (let i = 0; i < count; i++) {
    await memory.note('Inventarliste: Klinikum, Zertifikat und Prozess. Probe ' + i);
  }

  // Observe work in the synchronous production lookup without timing thresholds.
  const normalize = String.prototype.normalize;
  let folded = 0;
  let matches;
  try {
    String.prototype.normalize = function (form) {
      if (form === 'NFKD' && this.valueOf() === 'inventarliste') {
        folded++;
      }
      return normalize.call(this, form);
    };
    matches = memory.knowledge.read(() => memory.recallRows(
      'clinic certificate process readiness storage maintenance', { limit: count },
    ));
  } finally {
    String.prototype.normalize = normalize;
  }

  assert.equal(matches.length, count);
  assert.deepEqual(matches[0].match.terms, ['clinic', 'certificate', 'process']);
  assert.ok(folded >= count && folded <= 2 * count, 'Observed word folds: ' + folded);
});

test('the SQL recall cutoff favors coverage, then exact phrase, then newest', async t => {
  const memory = await fixture(t);
  await memory.note('Clinic export reference', { id: 'old-exact' });
  for (let i = 0; i < 2002; i++) {
    await memory.note('Klinikum report on export, fixture ' + i, { id: 'folded-' + i });
  }
  await memory.note('Clinic parking map');
  await memory.note('Blueprint diagrams');

  const recall = options => memory.recall('clinic export', { limit: 2000, ...options });
  const selected = await recall();
  assert.equal(selected.length, 2000);
  assert.equal(selected[0].id, 'old-exact');
  assert.equal(selected[1].id, 'folded-2001');
  assert.equal(selected.at(-1).id, 'folded-3');

  await memory.review(['old-exact', 'folded-2001']);
  const unreviewed = await recall({ newOnly: true });
  assert.equal(unreviewed.length, 2000);
  assert.equal(unreviewed[0].id, 'folded-2000');
  assert.equal(unreviewed.at(-1).id, 'folded-1');
});
