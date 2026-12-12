import test from 'node:test';import assert from 'node:assert/strict';
import {evaluateRecall,syntheticRecall} from '../scripts/evaluate-retrieval-recall.mjs';
test('recall harness measures each kind and forwards ranked search bounds',()=>{
 const calls=[],search={find(q,o){calls.push(o);return {results:[{chatId:'c',id:0}]};}};
 const result=evaluateRecall(search,[{query:'x',expected:['c:0'],kind:'exact'},{query:'y',expected:['c:1'],kind:'paraphrase'}],{k:2,chatIds:['c']});
 assert.equal(result.exact.recallAtK,1);assert.equal(result.paraphrase.recallAtK,0);assert.ok(result.exact.meanLatencyMs>=0);assert.deepEqual(calls[0],{chatIds:['c'],limit:2,offset:0});
});
test('real ranked index in temp directory produces measured synthetic recall',async()=>{
 const result=await syntheticRecall([{query:'bicycle',expected:['synthetic:0'],kind:'exact'},{query:'park my bike',expected:['synthetic:0'],kind:'paraphrase'}]);
 assert.equal(result.label,'synthetic');assert.equal(result.exact.recallAtK,1);assert.equal(result.paraphrase.recallAtK,0);
});
