import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

test('production terminal exit releases owned native workers/sockets and subprocess exits naturally',{
 skip:process.platform!=='win32',timeout:60000
},async t=>{
 const script=fileURLToPath(new URL('../scripts/qa-terminal-exit.mjs',import.meta.url));
 const {stdout,stderr}=await promisify(execFile)(process.execPath,[script],{windowsHide:true,encoding:'utf8',timeout:50000,maxBuffer:1024*1024});
 assert.equal(stderr,'');const lines=stdout.trim().split(/\r?\n/);assert.equal(lines.length,1);assert.ok(lines[0].startsWith('TERMINAL_EXIT_REPORT '));
 const report=JSON.parse(lines[0].slice('TERMINAL_EXIT_REPORT '.length));
 assert.equal(report.nativeVersion,'1.1.0');assert.deepEqual(report.observations.map(item=>[item.route,item.mode]),[['direct','natural'],['direct','stop'],['host','natural'],['host','stop']]);
 for(const item of report.observations){assert.equal(item.status,item.mode==='natural'?'exited':'stopped');if(item.mode==='natural')assert.equal(item.exitCode,0);assert.equal(item.finalOutput,true);assert.equal(item.unicodeTailLinesMatched,128);if(item.route==='host')assert.equal(item.savedTranscriptPreserved,true);assert.equal(item.releasedByProduction,true);assert.equal(item.workerExited,true);assert.deepEqual(item.socketsClosed,[true,true]);}
 assert.equal(report.containmentReleases,0);assert.equal(report.fixtureRemoved,true);assert.equal(report.forcedExit,false);assert.equal(report.unrefUsed,false);t.diagnostic(JSON.stringify(report));
});
