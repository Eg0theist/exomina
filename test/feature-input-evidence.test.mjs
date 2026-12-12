import test from 'node:test';
import assert from 'node:assert/strict';
import {checkInputDelivery} from '../scripts/qa-feature-input.mjs';

const complete=()=>({
 route:'top-level-pointer',documentId:'current-document',startedDocumentId:'current-document',
 token:'a'.repeat(32),startedToken:'a'.repeat(32),expected:'unique trial value',value:'unique trial value',saved:'unique trial value',saves:1,
 events:[['pointerdown','text'],['click','text'],['keydown','text'],['input','text'],['pointerdown','save'],['click','save']].map(([type,id])=>({type,id,trusted:true}))
});
test('input evidence accepts the current ordered action with exact persisted text',()=>assert.equal(checkInputDelivery(complete()),true));
for(const route of ['dom-only','programmatic-focus','child-cdp']){
 test('input evidence rejects '+route+' even with trusted receipts and successful persistence',()=>{
  const receipt=complete();receipt.route=route;assert.throws(()=>checkInputDelivery(receipt),/cannot qualify input/);
 });
}
test('input evidence rejects untrusted handler-only clicks despite successful persistence',()=>{
 const receipt=complete();receipt.events=receipt.events.map(event=>({...event,trusted:false}));assert.throws(()=>checkInputDelivery(receipt),/Trusted pointerdown/);
});
for(const eventType of ['pointerdown','click','keydown','input']){
 test('input evidence requires '+eventType+' delivery',()=>{
  const receipt=complete();receipt.events=receipt.events.filter(event=>event.type!==eventType);assert.throws(()=>checkInputDelivery(receipt),/Trusted/);
 });
}
test('input evidence rejects old-document and old-mount receipts',()=>{
 const doc=complete();doc.documentId='replacement';assert.throws(()=>checkInputDelivery(doc),/document changed/);
 const token=complete();token.token='b'.repeat(32);assert.throws(()=>checkInputDelivery(token),/mount changed/);
 const absent=complete();delete absent.token;assert.throws(()=>checkInputDelivery(absent));
});
test('input evidence requires events from the intended controls in action order',()=>{
 const wrong=complete();wrong.events=wrong.events.map(event=>({...event,id:'unrelated'}));assert.throws(()=>checkInputDelivery(wrong),/Trusted/);
 const reversed=complete();reversed.events.reverse();assert.throws(()=>checkInputDelivery(reversed),/in order/);
});
test('input evidence rejects wrong text, stale persisted text and duplicate saves',()=>{
 for(const [key,value]of [['value','old value'],['saved','old value'],['saves',2],['saves',0]]){
  const receipt=complete();receipt[key]=value;assert.throws(()=>checkInputDelivery(receipt));
 }
});
