import test from 'node:test';
import assert from 'node:assert/strict';
import {stat,rm} from 'node:fs/promises';
import {qualifyWaitingRestart} from '../scripts/qa-waiting-restart.mjs';

test('restart qualification rejects forbidden work IPC after the pre-close audit and service closure',{timeout:30000},async()=>{
 const report=await qualifyWaitingRestart({failAfterOwnedLaunch:true,probeForbiddenOnClose:true});
 assert.equal(report.passed,false);
 assert.match(report.error,/Synthetic qualification failure after process ownership/);
 assert.match(report.closeError,/Forbidden work IPC must remain absent through process shutdown/);
 assert.equal(report.processes.length,1);
 const entry=report.processes[0];
 assert.equal(entry.exited,true);assert.equal(entry.exitCode,0);assert.equal(entry.signal,null);
 assert.equal(entry.backendClosed,true);assert.equal(entry.writerExited,true);assert.equal(entry.forcedExitRequested,false);assert.equal(entry.closeCalls,1);
 assert.equal(entry.launcherPid,entry.pid);assert.ok(Number.isInteger(entry.mainPid));
 assert.equal(entry.audit.filter(row=>row.kind==='ready'&&row.pid===entry.mainPid).length,1);
 assert.deepEqual(entry.preCloseForbiddenMethods,[]);assert.deepEqual(entry.forbiddenMethods,['notes.enqueue']);assert.deepEqual(entry.dispatches,[]);
 assert.equal(report.scratchRemoved,false);
 // This is an expected-failure fixture with its own confirmed graceful teardown.
 await rm(report.output,{recursive:true,force:true,maxRetries:0});
 await assert.rejects(stat(report.output),{code:'ENOENT'});
 console.log(JSON.stringify({journey:'LateForbiddenIpcRejected',passed:true,backendClosed:true,launcherExited:true,expectedFailureScratchRemoved:true}));
});
