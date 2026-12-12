import test from 'node:test';
import assert from 'node:assert/strict';
import {browserSessionCases,runBrowserSessionCase} from './support/browser-session-cases.mjs';
for(const card of browserSessionCases)test(card.id+' '+card.name,async()=>{
  const result=await runBrowserSessionCase(card);
  assert.equal(result.exact,true,JSON.stringify(result,null,2));
});
