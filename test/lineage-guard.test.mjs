import test from 'node:test';
import assert from 'node:assert/strict';
import {lineageState,transitionLineage,STOP_REASONS} from '../desktop/lineage-guard.mjs';
test('caller limits bound each counter without mutating input',()=>{
 for(const counter of ['routingRounds','retries','respawns']){
  const initial=lineageState('task');let result=transitionLineage(initial,{kind:'count',counter,expectedRevision:0},{[counter]:2});
  assert.equal(initial.counters[counter],0);
  result=transitionLineage(result.state,{kind:'count',counter,expectedRevision:1},{[counter]:2});
  assert.equal(result.state.counters[counter],2);
  result=transitionLineage(result.state,{kind:'count',counter,expectedRevision:2},{[counter]:2});
  assert.equal(result.reason,'limit_reached');assert.equal(result.state.counters[counter],2);
 }
});
test('duplicate completion survives restart and does not repeat an action',()=>{
 let state=lineageState('task');state=transitionLineage(state,{kind:'complete',completionId:'delivery-1',expectedRevision:0}).state;
 state=JSON.parse(JSON.stringify(state));const replay=transitionLineage(state,{kind:'complete',completionId:'delivery-1',expectedRevision:1});
 assert.equal(replay.reason,'duplicate');assert.equal(replay.state,state);
});
test('racing rollback and stale event cannot advance or erase committed completion',()=>{
 let state=transitionLineage(lineageState('task'),{kind:'count',counter:'retries',expectedRevision:0},{retries:2}).state;
 state=transitionLineage(state,{kind:'complete',completionId:'one',expectedRevision:1}).state;
 assert.equal(transitionLineage(state,{kind:'rollback',counter:'retries',expectedRevision:1}).reason,'stale');
 assert.equal(state.counters.retries,1);
 state=transitionLineage(state,{kind:'rollback',counter:'retries',expectedRevision:2}).state;
 assert.equal(state.revision,3);assert.deepEqual(state.completions,['one']);
 assert.equal(transitionLineage(state,{kind:'count',counter:'retries',expectedRevision:2},{retries:2}).reason,'stale');
});
test('stop reasons distinct and repeated signature stops only at supplied threshold',()=>{
 for(const reason of STOP_REASONS)assert.equal(transitionLineage(lineageState('x'),{kind:'failure',reason,expectedRevision:0}).state.stopReason,reason);
 let state=lineageState('x');
 for(let i=0;i<2;i++)state=transitionLineage(state,{kind:'failure',reason:'provider_failure',signature:'same',expectedRevision:state.revision},{noProgress:2}).state;
 assert.equal(state.stopReason,'no_progress');
 state=transitionLineage(state,{kind:'failure',reason:'permission_refused',signature:'new',expectedRevision:state.revision},{noProgress:2}).state;
 assert.equal(state.repeated,1);assert.equal(state.stopReason,'permission_refused');
});

test('completion clears no-progress history and stale signatures do not advance',()=>{
 let state=lineageState('task');
 state=transitionLineage(state,{kind:'failure',reason:'provider_failure',signature:'same',expectedRevision:0},{noProgress:2}).state;
 const stale=transitionLineage(state,{kind:'failure',reason:'provider_failure',signature:'same',expectedRevision:0},{noProgress:2});
 assert.equal(stale.state,state);assert.equal(stale.reason,'stale');
 state=transitionLineage(state,{kind:'complete',completionId:'done',expectedRevision:1}).state;
 assert.equal(state.signature,null);assert.equal(state.repeated,0);
 state=transitionLineage(state,{kind:'failure',reason:'provider_failure',signature:'same',expectedRevision:2},{noProgress:2}).state;
 assert.equal(state.repeated,1);assert.equal(state.stopReason,'provider_failure');
});
