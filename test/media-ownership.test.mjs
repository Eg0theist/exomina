import test from 'node:test';
import assert from 'node:assert/strict';
import {mediaOwnershipCases} from './support/media-ownership-cases.mjs';

for(const entry of mediaOwnershipCases)test('generated media ownership: '+entry.name,{timeout:5000},async()=>{
 const result=await entry.run();
 assert.deepEqual(result.actual,entry.expected);
 assert.equal(result.detail.pixelLeak,false);
});
