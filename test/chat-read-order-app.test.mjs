import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readdir, readFile} from 'node:fs/promises';
import path from 'node:path';
import {qualifyChatReadOrder} from '../scripts/qa-chat-read-order.mjs';

test('production App retains live replies and Stop across delayed chat reads',{timeout:180000},async()=>{
 const report=await qualifyChatReadOrder();
 console.log('QA_REPORT '+JSON.stringify(report));
 assert.equal(report.passed,true,JSON.stringify(report,null,2));
 assert.ok(report.build.indexSha256);
 assert.deepEqual(Object.keys(report.checks), [
  'startSurvivesBootstrap', 'deltaSurvivesDetail', 'reconnectKeepsLiveText',
  'completionSurvivesBootstrap', 'completionSurvivesDetail',
  'freshReadRecoversMissedCompletion', 'compactTitleSurvivesOldDetail',
  'hostOpenWaitsForDetails', 'backgroundReplyIsolation',
 ]);
 assert.ok(Object.values(report.checks).every(check=>check.passed));
 assert.deepEqual(report.errors,[]);assert.equal(report.closed,true);
 const evidence = ['report.json', ...report.screens.map(screen => path.basename(screen.file))];
 assert.deepEqual((await readdir(report.output)).sort(), evidence.sort());
 const disk = JSON.parse(await readFile(path.join(report.output, 'report.json'), 'utf8'));
 assert.equal(JSON.stringify(disk), JSON.stringify(report));
 for (const screen of report.screens) {
  const bytes = await readFile(screen.file);
  assert.equal(bytes.length, screen.bytes);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), screen.sha256);
 }
});
