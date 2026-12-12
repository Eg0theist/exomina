import test from 'node:test';
import assert from 'node:assert/strict';
import {selectTaskContext} from '../desktop/task-aware-context.mjs';
test('source inside a summarized range protects the whole node; decision and preference records survive settlement',()=>{
 const entries=[{id:0,count:8,text:'early constraint '.repeat(40),settled:true},{id:8,count:8,text:'settled work '.repeat(40),settled:true}];
 for(const record of [
  {id:'task',sources:[{id:3,count:1}]},
  {id:'choice',kind:'decision',sources:[{id:3,count:1}]},
  {id:'style',kind:'preference',status:'done',sources:[{id:3,count:1}]},
  {id:'rules',globalInstruction:true,status:'done',sources:[{id:3,count:1}]}
 ]) {
  const r=selectTaskContext({entries,openItems:[record],budget:0});
  assert.equal(r.decisions[0].detail,'detailed');
  assert.equal(r.decisions[1].detail,'coarse');
  assert.equal(r.entries[1].id,8);
  assert.equal(r.entries[1].count,8);
 }
});
