import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {withRenderedFailureDiagnostics,renderedFailureDiagnostic,renderedDiagnosticMaxBytes} from '../scripts/qa-report-diagnostics.mjs';

const failure=new Error('Synthetic assertion failed');
test('rendered diagnostics preserve the original escaping assertion and selective context',async()=>{
  const lines=[],report={passed:false,error:'Synthetic engine gate timed out',controlCommitAttempt:{attempt:3,stage:'verify'},checks:{first:{passed:true},second:{passed:false}},errors:['Synthetic renderer error'],process:{servicesDrained:true,writerAbsent:true},scratchRemoved:true,observed:'DO_NOT_EMIT_DOM',backend:{text:'DO_NOT_EMIT_BACKEND'},image:'DO_NOT_EMIT_IMAGE'};
  await assert.rejects(withRenderedFailureDiagnostics(report,async()=>{throw failure;},{label:'live logic',write:line=>lines.push(line)}),error=>error===failure);
  assert.equal(lines.length,1);assert.ok(lines[0].startsWith('QA_FAILURE '));
  const value=JSON.parse(lines[0].slice('QA_FAILURE '.length));
  assert.equal(value.label,'live logic');assert.match(value.assertion,/Synthetic assertion failed/);assert.equal(value.error,report.error);
  assert.deepEqual(value.attempt,{attempt:3,stage:'verify'});assert.deepEqual(value.completed,{checks:['first']});
  assert.deepEqual(value.process,{servicesDrained:true,writerAbsent:true});assert.equal(value.scratchRemoved,true);
  assert.doesNotMatch(lines[0],/DO_NOT_EMIT|backend|observed|image/);
});
test('rendered diagnostics are silent for passes and correctly asserted negative reports',async()=>{
  const write=()=>assert.fail('A successful assertion must stay silent');
  assert.equal(await withRenderedFailureDiagnostics({passed:true},()=>42,{write}),42);
  await withRenderedFailureDiagnostics({passed:false},()=>assert.equal(false,false),{write});
});
test('serialized report assertion messages cannot bypass the diagnostic allowlist',()=>{
  const report={passed:false,error:'Synthetic timeout',observed:'DO_NOT_EMIT_DOM',backend:{text:'DO_NOT_EMIT_BACKEND'}};
  const error=new assert.AssertionError({actual:false,expected:true,operator:'strictEqual',message:JSON.stringify(report)});
  const line=renderedFailureDiagnostic('synthetic-rendered',error,report);
  assert.doesNotMatch(line,/DO_NOT_EMIT|backend|observed/);
  const value=JSON.parse(line.slice('QA_FAILURE '.length));
  assert.match(value.assertion,/ERR_ASSERTION.*strictEqual/);assert.match(value.assertion,/actual.*false.*expected.*true/);
  assert.equal(value.error,'Synthetic timeout');
});
test('a rejected asynchronous post-report assertion is diagnosed without changing its identity',async()=>{
  const lines=[];await assert.rejects(withRenderedFailureDiagnostics({passed:true},async()=>{await Promise.resolve();throw failure;},{write:line=>lines.push(line)}),error=>error===failure);
  assert.equal(lines.length,1);assert.match(lines[0],/Synthetic assertion failed/);
});
for(const [name,write]of [['throwing writer',()=>{throw Error('Writer unavailable');}],['rejected writer',async()=>{throw Error('Writer rejected');}]])test('rendered diagnostics retain the assertion with a '+name,async()=>{
  await assert.rejects(withRenderedFailureDiagnostics({passed:false},()=>{throw failure;},{write}),error=>error===failure);
});
test('a never-settling diagnostic writer cannot delay rethrowing the original assertion',{timeout:1000},async()=>{
  await assert.rejects(withRenderedFailureDiagnostics({passed:false},()=>{throw failure;},{write:()=>new Promise(()=>{})}),error=>error===failure);
});
test('a broken report getter cannot mask an assertion failure',async()=>{
  const lines=[];await assert.rejects(withRenderedFailureDiagnostics({get error(){throw Error('Broken report');}},()=>{throw failure;},{write:line=>lines.push(line)}),error=>error===failure);
  assert.deepEqual(lines,['QA_FAILURE {"diagnosticUnavailable":true}\n']);
});

test('large QA diagnostics retain the failed stage and observed cleanup state', () => {
  const lifecycle = {
    currentStage: 'Waiting for the fixture window to close',
    controlCommitAttempt: {attempt: 2, stage: 'drain'},
    closeError: 'The fixture window stayed open.',
    cleanupError: 'Fixture directory removal was deferred.',
    process: {servicesDrained: true, launcherExitObserved: false, writerAbsent: false},
    scratchRemoved: false,
  };
  for (const noise of ['\u6771\u{1f9ef}"\\', '\u0001\u0002\t"\n']) {
    const error = 'Fixture assertion: ' + noise.repeat(1600);
    const line = renderedFailureDiagnostic('Fixture shutdown', {stack: error}, {
      ...lifecycle, error, errors: [error, error, error, error],
    });
    assert.ok(Buffer.byteLength(line) <= renderedDiagnosticMaxBytes);
    const value = JSON.parse(line.slice('QA_FAILURE '.length));
    assert.equal(value.truncated, true);
    assert.match(value.assertion, /^Fixture assertion: /);
    assert.equal(value.currentStage, lifecycle.currentStage);
    assert.deepEqual(value.attempt, lifecycle.controlCommitAttempt);
    assert.deepEqual(value.process, lifecycle.process);
    assert.equal(value.scratchRemoved, false);
    assert.equal(value.closeError, lifecycle.closeError);
    assert.equal(value.cleanupError, lifecycle.cleanupError);
  }
});
for(const [name,payload]of [['unicode','\u{1F680}'.repeat(50000)],['JSON control escapes','\0\n\t'.repeat(50000)]])test('rendered diagnostic byte bound includes '+name,()=>{
  const line=renderedFailureDiagnostic(payload,{stack:payload},{error:payload,errors:Array(20).fill(payload),closeError:payload,cleanupError:payload});
  assert.ok(Buffer.byteLength(line)<=renderedDiagnosticMaxBytes);
  assert.equal(line.split('\n').length,2);assert.doesNotThrow(()=>JSON.parse(line.slice('QA_FAILURE '.length)));
});

test('default reporter forwards bounded failure context before later suite work completes, with normal concurrency',{timeout:20000},async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'exomina-rendered-diagnostic-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const helper=new URL('../scripts/qa-report-diagnostics.mjs',import.meta.url).href;
  const observe=async instrumented=>{
    const files=[];
    const release=path.join(root,instrumented?'release-retained':'release-baseline');
    for(let index=0;index<8;index++){
      const file=path.join(root,String(index)+'.test.mjs');files.push(file);
      const imports="import test from 'node:test';import assert from 'node:assert/strict';import {setTimeout as delay} from 'node:timers/promises';\n";
      const assertion="assert.equal(false,true,'EARLY_ASSERTION_SENTINEL')";
      const content=index===0?"test('earlier slow file',async()=>{await delay(50);console.log('EARLIER_FILE_DONE');});":index===1?`import {withRenderedFailureDiagnostics} from ${JSON.stringify(helper)};test('failed synthetic rendered check',async()=>{try{${instrumented?"await withRenderedFailureDiagnostics({passed:false,error:'SYNTHETIC_REPORT_SENTINEL'},()=>{"+assertion+"},{label:'synthetic-rendered'})":assertion};}finally{console.log('FAILURE_TEST_SETTLED');}});`:index===7?`import {readFile} from 'node:fs/promises';test('later suite work',{timeout:10000},async()=>{while(true){try{await readFile(${JSON.stringify(release)});break;}catch(error){if(error.code!=='ENOENT')throw error;}await delay(10);}console.log('LATER_SUITE_DONE');});`:`test('independent slot ${index}',()=>{});`;
      await writeFile(file,imports+content);
    }
    const env={...process.env};delete env.NODE_TEST_CONTEXT;
    const child=spawn(process.execPath,['--test','--test-concurrency=8',...files],{env,stdio:['ignore','pipe','pipe'],windowsHide:true});
    const chunks=[];let text='',beforeRelease,releaseWrite;
    for(const stream of ['stdout','stderr'])child[stream].on('data',bytes=>{
      const value=bytes.toString();chunks.push({at:performance.now(),text:value});text+=value;
      if(beforeRelease===undefined&&text.includes('FAILURE_TEST_SETTLED')){
        beforeRelease=text;releaseWrite=writeFile(release,'released');
      }
    });
    const exit=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',(code,signal)=>resolve({code,signal}));});
    assert.deepEqual(exit,{code:1,signal:null},'The deliberately failed inner run must finish with failure');
    await releaseWrite;assert.notEqual(beforeRelease,undefined);
    return {text,chunks,beforeRelease};
  };
  const baseline=await observe(false),retained=await observe(true);
  // Only our sentinels are parsed, never the reporter's version-dependent format.
  assert.ok(baseline.text.includes('EARLY_ASSERTION_SENTINEL'));
  // Baseline visibility is evidence, not a requirement that a future Node
  // reporter keep delaying details. Only the retained path must report early.
  t.diagnostic('Baseline assertion visible before release: '+baseline.beforeRelease.includes('EARLY_ASSERTION_SENTINEL'));
  assert.match(retained.beforeRelease,/QA_FAILURE .*SYNTHETIC_REPORT_SENTINEL/);
  const early=retained.text.indexOf('QA_FAILURE '),later=retained.text.indexOf('LATER_SUITE_DONE');
  assert.ok(early>=0&&early<later);
  assert.ok(retained.text.slice(0,later).includes('ERR_ASSERTION'));
  assert.ok(retained.text.slice(0,later).includes('SYNTHETIC_REPORT_SENTINEL'));
  const arrival=retained.chunks.find(chunk=>chunk.text.includes('QA_FAILURE ')),completion=retained.chunks.find(chunk=>chunk.text.includes('LATER_SUITE_DONE'));
  assert.ok(arrival.at<completion.at,'Failure detail must arrive in an earlier parent read, not just precede a final summary in one buffered chunk');
  t.diagnostic('Earlier file output preceded diagnostic: '+(retained.text.indexOf('EARLIER_FILE_DONE')<early));
});
