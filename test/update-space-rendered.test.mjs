import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import path from 'node:path';
import {qualifyUpdateSpace} from '../scripts/qa-update-space.mjs';

test('rendered update preflight preserves failures and permits an explicit corrected retry',
  {timeout: 120000}, async () => {
    const visuals = process.env.EXOMINA_UPDATE_SPACE_VISUALS === '1';
    const report = await qualifyUpdateSpace({visuals});
    console.log('QA_REPORT '+JSON.stringify(report));
    assert.equal(report.passed,true,JSON.stringify(report,null,2));
    assert.equal(report.build?.productionRenderer, true);
    assert.equal(Object.keys(report.checks).length, 9);
    assert.equal(report.checks.installationModeExplained,true);
    assert.equal(report.checks.roundedTotalsExplainShortfall, true);
    assert.equal(report.checks.oneByteShortfallStaysVisible, true);

    const saved = JSON.parse(await readFile(path.join(report.output, 'report.json'), 'utf8'));
    assert.equal(saved.passed, true);
    assert.deepEqual(saved.checks, report.checks);
    assert.deepEqual(saved.screens, report.screens);
    assert.equal(saved.screens.length, 6);
    const evidence = ['report.json'];
    for (const screen of saved.screens) {
      if (!visuals) {
        assert.equal(screen.file, undefined);
        continue;
      }
      const filename = screen.name + '.png';
      assert.equal(screen.file, path.join(report.output, filename));
      const bytes = await readFile(screen.file);
      assert.ok(bytes.length > 1024);
      assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      evidence.push(filename);
    }
    assert.deepEqual((await readdir(report.output)).sort(), evidence.sort());
  });
