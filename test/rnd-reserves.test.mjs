import test from 'node:test';
import assert from 'node:assert/strict';
import {rndSpec,rndUsageGate} from '../desktop/rnd.mjs';
import {patchRndForm} from '../src/rnd-form.js';
const input={name:'Project',objective:'Improve the project.',sourceFolder:'C:/synthetic',provider:'codex',reservePercent:30,nearResetReserve:30,nearResetMinutes:10,finalReservePercent:50,finalResetMinutes:15,useFinalReserve:false};

test('30/30 saves with a disabled stale final reserve and window; active invalid fields are named',()=>{
  const spec=rndSpec(input);
  assert.equal(spec.reservePercent,30);assert.equal(spec.nearResetReserve,30);
  assert.equal(spec.finalReservePercent,30);assert.equal(spec.finalResetMinutes,10);assert.equal(spec.useFinalReserve,false);
  assert.throws(()=>rndSpec({...input,useFinalReserve:true}),/Final reserve 50% is above near-reset reserve 30%/);
  assert.throws(()=>rndSpec({...input,finalReservePercent:20,useFinalReserve:true}),/Final reset window 15 minutes is longer/);
  assert.throws(()=>rndSpec({...input,nearResetReserve:40}),/Near-reset reserve 40% is above normal reserve 30%/);
});

test('form lowering clamps downstream reserves and windows while allowing empty numeric inputs',()=>{
  const original={...input,reservePercent:50,nearResetReserve:50,finalReservePercent:50,nearResetMinutes:60};
  const lowered=patchRndForm(original,{reservePercent:30});
  assert.deepEqual([lowered.reservePercent,lowered.nearResetReserve,lowered.finalReservePercent],[30,30,30]);
  assert.equal(original.nearResetReserve,50);
  assert.equal(patchRndForm(lowered,{nearResetReserve:20}).finalReservePercent,20);
  assert.equal(patchRndForm(original,{nearResetMinutes:5}).finalResetMinutes,5);
  assert.equal(patchRndForm(original,{reservePercent:''}).reservePercent,'');
  assert.equal(patchRndForm(original,{name:'Renamed'}).nearResetReserve,50);
});

test('disabled final reserve cannot loosen actual allowance admission',()=>{
  const now=Date.parse('2026-11-13T16:00:00Z'),spec=rndSpec(input);
  const usage={fetchStatus:'ready',updatedAt:new Date(now).toISOString(),windows:[{id:'session',usedPercent:75,resetsAt:new Date(now+60000).toISOString()}]};
  assert.equal(rndUsageGate(usage,spec,now).allowed,false);
});
