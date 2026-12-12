import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {QUICK_CASES,QUICK_LAUNCH} from './support/claude-quick-cases.mjs';
import {quickFixture,expectedQuickOutcome} from './support/claude-quick-fixture.mjs';
for(const card of QUICK_CASES)test(`Claude quick completion ${card.family}: ${card.id}`,async()=>{
  const f=await quickFixture(card);
  try{
    const observed=await f.run();
    for(const call of f.calls){assert.deepEqual(call.args,QUICK_LAUNCH);assert.equal(call.shell,false);assert.equal(call.cwd,path.join(f.dataDir,'runtime-tmp'));}
    assert.ok(expectedQuickOutcome(card,observed),JSON.stringify({...observed,text:observed.text===undefined?undefined:observed.text.slice(0,100)}));
  }finally{await f.cleanup();}
});
