import test from 'node:test';
import assert from 'node:assert/strict';
import {composeFeatureQaRequest,assertFeatureQaTransport} from '../scripts/qa-feature-transport.mjs';

function decision(guard,url='exomina-feature://mount/page.html'){
 const observations=[],callbacks=[];
 composeFeatureQaRequest(guard,row=>observations.push(row))({url},value=>callbacks.push(value));
 assert.equal(callbacks.length,1,'Exactly one host callback');
 assert.equal(observations.length,1);
 return {decision:callbacks[0],receipt:observations[0]};
}
test('fixture HTTP isolation survives a production allow decision',()=>{
 const result=decision((_details,callback)=>callback({}),'https://example.invalid/qa');
 assert.deepEqual(result.decision,{cancel:true});
 assert.equal(result.receipt.guardCancelled,false);assert.equal(result.receipt.finalCancelled,true);
 assert.equal(result.receipt.http,true);assert.equal(result.receipt.guardFailed,false);
});
test('production denial is preserved for non-HTTP external schemes',()=>{
 const result=decision((_details,callback)=>callback({cancel:true}),'file:///synthetic.txt');
 assert.deepEqual(result.decision,{cancel:true});assert.equal(result.receipt.guardCancelled,true);
});
test('a valid production allow leaves an owned custom-scheme request loadable',()=>{
 const result=decision((_details,callback)=>callback({}));
 assert.deepEqual(result.decision,{});assert.equal(result.receipt.guardCancelled,false);
 assert.equal(result.receipt.guardFailed,false);
});
for(const [name,guard] of [
 ['no callback',()=>{}],
 ['two callbacks',(_details,callback)=>{callback({});callback({cancel:true});}],
 ['undefined decision',(_details,callback)=>callback()],
 ['null decision',(_details,callback)=>callback(null)],
 ['array decision',(_details,callback)=>callback([])],
 ['invalid cancel',(_details,callback)=>callback({cancel:'false'})],
 ['unexpected redirect',(_details,callback)=>callback({redirectURL:'https://example.invalid/'})],
 ['guard exception',()=>{throw Error('synthetic guard error');}],
 ['exception after allow',(_details,callback)=>{callback({});throw Error('synthetic guard error');}]
])test('request composition fails closed for '+name,()=>{
 const result=decision(guard);assert.deepEqual(result.decision,{cancel:true});
 assert.equal(result.receipt.guardFailed,true);assert.equal(result.receipt.guardCancelled,null);
});
test('late production callback cannot turn an already denied request into allow',async()=>{
 let late;
 const result=decision((_details,callback)=>{late=callback;});
 late({});await Promise.resolve();
 assert.deepEqual(result.decision,{cancel:true});assert.equal(result.receipt.guardFailed,true);
});
test('missing or partial transport evidence cannot qualify a rendered result',()=>{
 assert.throws(()=>assertFeatureQaTransport(),/Production preload/);
 assert.throws(()=>assertFeatureQaTransport({productionPreload:true,preloadSourceSha256:'a'.repeat(64),productionGuards:true,channel:'studio:invoke',syntheticDispatcher:true,qaInvokeHandler:false}),/Transport probes/);
});
