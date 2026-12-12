import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs, {readFile, readdir} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import path from 'node:path';
import {qualifyCodeFences} from '../scripts/qa-code-fences.mjs';

async function assertEvidence(report) {
 const saved = JSON.parse(await readFile(path.join(report.output, 'report.json'), 'utf8'));
 assert.deepEqual(saved, report);
 for (const screen of saved.screens) {
  const bytes = await readFile(screen.file);
  assert.equal(bytes.length, screen.bytes);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), screen.sha256);
 }
}

test('annotated code remains exact in the production App at wide and compact sizes',
 {timeout: 240000}, async () => {
  const report = await qualifyCodeFences({
   onVisual: process.env.EXOMINA_CODE_FENCE_VISUALS === '1'
    ? visual => console.log('QA_VISUAL ' + JSON.stringify(visual))
    : undefined
  });
  console.log('QA_REPORT ' + JSON.stringify(report));
  assert.equal(report.passed, true, JSON.stringify(report, null, 2));
  assert.deepEqual(report.window, {visible: false, offscreen: true});
  assert.equal(report.closed, true);
  assert.equal(report.cases.length, 24);
  assert.equal(report.saves.length, 6);
  assert.equal(report.build.productionRenderer, true);
  assert.ok(report.cases.every(c => c.codeExact && c.copyExact && c.afterExact &&
   c.sourceExact && c.passive && c.inViewport));
  assert.equal(report.originalsUnchanged, true);
  assert.equal(report.noLiveDispatch, true);
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.screens.map(screen => screen.name), [
   'wide-attributes', 'wide-marker-label', 'compact-attributes', 'compact-marker-label'
  ]);
  await assertEvidence(report);
  for (const saved of report.saves) {
   assert.equal((await readFile(saved.path)).length, saved.bytes);
  }
  const evidence = ['report.json', ...report.screens.map(screen => path.basename(screen.file)),
   ...report.saves.map(saved => path.basename(saved.path))];
  assert.deepEqual((await readdir(report.output)).sort(), evidence.sort());
 });

test('a failed Code Fences capture reports its stage and closes hidden Electron',
 {timeout: 60000}, async t => {
  const configWrites = [];
  const mocks = ['mkdir', 'writeFile'].map(method => {
   const original = fs[method];
   return t.mock.method(fs, method, async (file, ...args) => {
    if (typeof file === 'string' && /(?:^|[/\\])\.vite-temp(?:[/\\]|$)/.test(file)) {
     configWrites.push(method);
     throw Object.assign(Error('Synthetic Vite config write denied'), {code: 'EPERM'});
    }
    return original(file, ...args);
   });
  });
  syncBuiltinESMExports();
  let report;
  try {
   report = await qualifyCodeFences({
    sizes: ['wide'],
    onVisual({name}) {
     throw new Error('Synthetic visual failure at ' + name);
    }
   });
  } finally {
   for (const mock of mocks) {
    mock.mock.restore();
   }
   syncBuiltinESMExports();
  }
  assert.equal(report.passed, false);
  assert.equal(report.failureStage, 'capture wide-attributes', report.failure);
  assert.deepEqual(configWrites, []);
  assert.match(report.failure, /Synthetic visual failure at wide-attributes/);
  assert.equal(report.cases.length, 1);
  assert.deepEqual(report.screens.map(screen => screen.name), ['wide-attributes']);
  assert.equal(report.closed, true);
  assert.deepEqual(report.window, {visible: false, offscreen: true});
  await assertEvidence(report);
  assert.deepEqual((await readdir(path.join(report.output, 'scratch'))).sort(), [
   'data', 'launcher.cjs', 'profile', 'renderer', 'workspace'
  ]);
 });
