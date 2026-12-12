import test from 'node:test';
import assert from 'node:assert/strict';
import {waitForLiveFeatureLogic} from '../scripts/qa-feature-live-logic.mjs';
import {renderedFailureDiagnostic} from '../scripts/qa-report-diagnostics.mjs';

const trace=()=>({actualHost:true,entered:true,gateSettled:true,framePresent:true,runAborted:true,pending:0,inflight:0,sequence:4,suppressed:1,current:{enabled:false,running:false,lastStatus:'failed',lastError:'EPERM: operation not permitted, rename synthetic store'},reopened:{enabled:false,running:false,lastStatus:'failed',lastError:'EPERM: operation not permitted, rename synthetic store'},stored:{'live-starts':4,'live-finished':3,unrelated:'DO_NOT_EMIT_OWN_DATA'},sdkRequest:{token:'DO_NOT_EMIT_TOKEN'},iframes:[{src:'DO_NOT_EMIT_FRAME'}]});

test('live logic timeout retains the failing stage, control error and numeric progress without unrelated data',async()=>{
  await assert.rejects(waitForLiveFeatureLogic(async()=>trace(),()=>false,0,'withheldRestart:continued'),error=>{
    assert.match(error.message,/Live logic observation timed out \(withheldRestart:continued\)/);
    assert.match(error.message,/EPERM.*rename synthetic store/);
    assert.equal(error.liveLogicObservation.stage,'withheldRestart:continued');
    assert.deepEqual(error.liveLogicObservation.storedCounters,{'live-starts':4,'live-finished':3});
    assert.equal(error.liveLogicObservation.pending,0);assert.equal(error.liveLogicObservation.inflight,0);
    assert.equal(error.liveLogicObservation.current.lastStatus,'failed');
    assert.doesNotMatch(JSON.stringify(error.liveLogicObservation),/DO_NOT_EMIT|sdkRequest|iframes/);
    const early=renderedFailureDiagnostic('feature-live-logic-app',new assert.AssertionError({actual:false,expected:true}),{error:error.stack});
    assert.match(early,/withheldRestart:continued/);assert.match(early,/EPERM/);
    return true;
  });
});
test('live observation still returns the exact accepted value without waiting',async()=>{
  const value=trace();let calls=0;
  assert.equal(await waitForLiveFeatureLogic(async()=>{calls++;return value;},item=>item===value,0),value);
  assert.equal(calls,1);
});
test('live observation preserves a rejected observation error',async()=>{
  const failure=Error('Synthetic snapshot rejection');
  await assert.rejects(waitForLiveFeatureLogic(async()=>{throw failure;},()=>false,0),error=>error===failure);
});
test('live observation records a scalar service-drain count',async()=>{
  await assert.rejects(waitForLiveFeatureLogic(async()=>2,()=>false,0,'service drain'),error=>{
    assert.deepEqual(error.liveLogicObservation,{stage:'service drain',value:2});return true;
  });
});
test('live observation bounds messages and excludes nonnumeric storage counters',async()=>{
  const value=trace();value.current.lastError='x'.repeat(10000);value.stored['live-starts']='DO_NOT_EMIT_NONNUMERIC';
  await assert.rejects(waitForLiveFeatureLogic(async()=>value,()=>false,0),error=>{
    assert.equal(error.liveLogicObservation.current.lastError.length,300);
    assert.deepEqual(error.liveLogicObservation.storedCounters,{'live-finished':3});
    assert.doesNotMatch(error.message,/DO_NOT_EMIT/);return true;
  });
});
test('a broken timeout projection cannot mask the observation timeout',async()=>{
  const value={get current(){throw Error('Broken synthetic projection');}};
  await assert.rejects(waitForLiveFeatureLogic(async()=>value,()=>false,0,'service snapshot'),error=>{
    assert.match(error.message,/Live logic observation timed out/);
    assert.deepEqual(error.liveLogicObservation,{stage:'service snapshot',observationUnavailable:true});return true;
  });
});
