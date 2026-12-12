import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import path from 'node:path';
import {qualifyNoteConflict} from '../scripts/qa-note-conflict.mjs';

test('Notes drafts recover from revision conflicts without overwriting saved content',
  {timeout: 180000}, async () => {
    const visuals = process.env.EXOMINA_NOTE_CONFLICT_VISUALS === '1';
    const report = await qualifyNoteConflict({visuals});
    console.log('QA_REPORT ' + JSON.stringify(report));
    assert.equal(report.passed, true, JSON.stringify(report, null, 2));
    assert.equal(report.productionRendererBuild, true);
    assert.equal(Object.keys(report.checks).length, 14);

    const captures = visuals ? ['changed-again.png', 'deleted-note.png', 'review-conflict.png'] : [];
    assert.deepEqual(
      (await readdir(report.output)).sort(), [...captures, 'report.json'].sort()
    );
    for (const name of captures) {
      const png = await readFile(path.join(report.output, name));
      assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a', name);
    }
    const onDisk = JSON.parse(await readFile(path.join(report.output, 'report.json'), 'utf8'));
    assert.deepEqual(onDisk, report);
  });
