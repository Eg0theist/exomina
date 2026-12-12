import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

test('native startup completes naturally after explicit smoke-owned adapter cleanup',{
 skip:process.platform!=='win32',timeout:65000
},async t=>{
 const script=fileURLToPath(new URL('../scripts/qa-terminal-startup.mjs',import.meta.url));
 const {stdout,stderr}=await promisify(execFile)(process.execPath,[script],{
  windowsHide:true,encoding:'utf8',timeout:55000,maxBuffer:1024*1024
 });
 assert.equal(stderr,'');
 const lines=stdout.trim().split(/\r?\n/);
 assert.equal(lines.length,1,'Exactly one post-cleanup receipt is required.');
 assert.ok(lines[0].startsWith('NATIVE_STARTUP_SMOKE '));
 const report=JSON.parse(lines[0].slice('NATIVE_STARTUP_SMOKE '.length));
 assert.equal(report.nativeVersion,'1.1.0');
 assert.equal(report.nativeSpawnCount,4);
 assert.deepEqual(report.observations.map(({route,start})=>[route,start]),[
  ['direct','workspace'],['direct','home'],['host','workspace'],['host','home']
 ]);
 for(const observation of report.observations){
  assert.equal(observation.status,'exited');assert.equal(observation.exitCode,0);
  assert.equal(observation.reviewedMarkerObserved,true);
  assert.equal(observation.canonicalMetadataCorrect,true);
  assert.equal(observation.actualShellCwdCorrect,true);
 }
 assert.equal(report.adapterCleanup.length,4);
 for(const cleanup of report.adapterCleanup){
  assert.equal(cleanup.shellExitCode,0);
  assert.equal(cleanup.workerExitObserved,true);assert.equal(cleanup.socketsClosed,true);
 }
 t.diagnostic(JSON.stringify(report));
 assert.equal(report.fixtureRemoved,true);
 assert.equal(report.forcedExit,false);assert.equal(report.unrefUsed,false);assert.equal(report.deadlineHit,false);
});
