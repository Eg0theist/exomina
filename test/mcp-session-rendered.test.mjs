import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile, readdir} from 'node:fs/promises';
import path from 'node:path';
import {qualifyMcpSession} from '../scripts/qa-mcp-session.mjs';

test('production-built connected-tools UI follows terminal session availability',
 {timeout: 60000}, async () => {
  const report = await qualifyMcpSession();
  assert.equal(report.passed, true, JSON.stringify(report));
  assert.equal(report.childExitConfirmed, true);
  assert.deepEqual(report.childExit, {code: 0, signal: null});
  for (const value of Object.values(report.checks)) {
   assert.equal(value, true);
  }
  assert.deepEqual(report.screens.map(screen => screen.name), ['connected', 'disconnected']);
  for (const screen of report.screens) {
   const bytes = await readFile(screen.file);
   assert.equal(bytes.length, screen.bytes);
   assert.equal(createHash('sha256').update(bytes).digest('hex'), screen.sha256);
  }
  assert.deepEqual(JSON.parse(await readFile(path.join(report.output, 'report.json'), 'utf8')),
   report);
  assert.deepEqual((await readdir(report.output)).sort(), [
   'connected.jpg', 'disconnected.jpg', 'report.json'
  ]);
 });
