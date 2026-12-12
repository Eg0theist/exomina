import test from 'node:test';
import assert from 'node:assert/strict';
import {runNativeQuick} from './support/claude-quick-native.mjs';
for(const scenario of ['success','nonzero','null'])test(`real-pipe Claude quick completion remains handled: ${scenario}`,()=>{
  const r=runNativeQuick(scenario);
  assert.equal(r.error,null,JSON.stringify(r));assert.equal(r.signal,null);assert.equal(r.hostExitCode,0,r.stderr);
  assert.equal(r.outcome.launches,1);assert.equal(r.outcome.metadataRemaining,0);assert.equal(r.outcome.runtimeRemaining,0);
  if(scenario==='success')assert.deepEqual(r.outcome,{resolution:'resolved',text:'Native Grüße 雪 😀',launches:1,metadataRemaining:0,runtimeRemaining:0});
  else {assert.equal(r.outcome.resolution,'rejected');assert.match(r.outcome.message,/Claude quick request/);}
  assert.doesNotMatch(r.stderr,/TypeError|Unhandled|uncaught/i);
});
