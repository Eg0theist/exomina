import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {qualifyDiagnosticHistory} from '../scripts/qa-diagnostic-history.mjs';

test('production Diagnostics finds saved results with dependency writes denied',
 {timeout: 120000}, async t => {
  const writes = [];
  const mocks = ['mkdir', 'writeFile'].map(method => {
   const original = fs[method];
   return t.mock.method(fs, method, async (target, ...args) => {
    if (typeof target === 'string' && /(?:^|[/\\])node_modules(?:[/\\]|$)/i.test(target)) {
     writes.push(method);
     throw Object.assign(Error('Synthetic dependency write denied'), {code: 'EPERM'});
    }
    return original(target, ...args);
   });
  });
  syncBuiltinESMExports();
  let report;
  try {
   report = await qualifyDiagnosticHistory();
  } finally {
   for (const mock of mocks) {
    mock.mock.restore();
   }
   syncBuiltinESMExports();
  }
  console.log('QA_REPORT ' + JSON.stringify(report));
  assert.equal(report.passed, true, JSON.stringify(report, null, 2));
  assert.deepEqual(writes, []);
  assert.equal(report.build?.productionRenderer, true);
  assert.equal(report.checks.liveMatch.count, 1);
  assert.equal(report.saved.callsBeforeRead, 0);
  assert.equal(report.checks.savedActivityRead.passed, true);
  assert.equal(report.checks.savedDiagnosticMatch.count, 1);
  assert.equal(report.checks.savedDiagnosticPayload.passed, true);
  assert.equal(report.closed, true);
  assert.deepEqual(report.errors, []);
 });
