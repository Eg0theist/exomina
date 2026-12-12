import test from 'node:test';
import assert from 'node:assert/strict';
import {stat,rm} from 'node:fs/promises';
import {qualifyWaitingRestart} from '../scripts/qa-waiting-restart.mjs';

test('built App and local services preserve acknowledged lifecycle state through two graceful restarts',{timeout:110000},async()=>{
 const report=await qualifyWaitingRestart();
 assert.equal(report.passed,true,JSON.stringify({error:report.error,closeError:report.closeError,checks:report.checks,output:report.output}));
 assert.deepEqual(Object.keys(report.checks),['acknowledgedState','firstRestart','explicitRepairs','secondRestartAndFreshEvent']);
 assert.equal(report.processes.length,3);assert.deepEqual(report.processes.map(item=>item.launch),[1,2,3]);
 assert.ok(report.processes.every(item=>item.exited&&item.writerExited&&item.backendClosed&&item.exitCode===0&&!item.forcedExitRequested));
 assert.equal(report.scratchRemoved,true);await assert.rejects(stat(report.output),{code:'ENOENT'});
});

test('qualification closes its ready owned fixture after an injected failure',{timeout:30000},async()=>{
 const report=await qualifyWaitingRestart({failAfterOwnedLaunch:true});
 assert.equal(report.passed,false);assert.match(report.error,/Synthetic qualification failure after process ownership/);
 assert.equal(report.processes.length,1);assert.equal(report.processes[0].exited,true);
 assert.equal(report.processes[0].writerExited,true);assert.equal(report.processes[0].forcedExitRequested,false);
 assert.equal(report.processes[0].exitCode,0);assert.equal(report.processes[0].signal,null);
 assert.equal(report.scratchRemoved,false); // Failure evidence is retained until this negative test verifies it.
 await rm(report.output,{recursive:true,force:true,maxRetries:0});
 await assert.rejects(stat(report.output),{code:'ENOENT'});
 console.log(JSON.stringify({journey:'launchFailureCleanup',passed:true,ownedChildExited:true,expectedFailureScratchRemoved:true}));
});
