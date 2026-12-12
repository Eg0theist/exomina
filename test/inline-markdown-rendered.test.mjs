import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {runInlineMarkdownQa} from '../scripts/qa-inline-markdown.mjs';

test('production App retains literal replies, search/copy and responsiveness at two layouts',{timeout:90000},async t=>{
 const report=await runInlineMarkdownQa({onVisual:process.env.EXOMINA_QA_VISUALS==='1'?({name,base64})=>console.log('INLINE_VISUAL '+JSON.stringify({name,base64})):undefined});
 t.diagnostic(JSON.stringify(report));
 assert.equal(report.passed,true,report.failure);
 assert.deepEqual(report.window, {visible: false, offscreen: true, frameRate: 60});
 assert.equal(report.cases.length,4);
 for(const item of report.cases){assert.equal(item.literalExact,true);assert.equal(item.sourceExact,true);assert.equal(item.copyExact,true);assert.equal(item.nativeInputExact,true);assert.ok(item.maxTimerLagMs<=250);assert.ok(item.nativeInputResponseMs<=250);}
 assert.equal(report.errors.length, 0);
 assert.equal(report.originalsUnchanged, true);
 assert.equal(report.noLiveDispatch, true);
 assert.deepEqual(report.screens.map(shot => shot.name), ['wide', 'compact']);
 for (const shot of report.screens) {
  const bytes = await readFile(shot.file);
  assert.equal(bytes.length, shot.bytes);
  assert.equal(bytes.readUInt16BE(0), 0xffd8);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), shot.sha256);
 }
});
