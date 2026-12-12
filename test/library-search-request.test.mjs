import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {LibrarySearch} from '../desktop/library-search.mjs';
import {requestLibrarySearch} from '../src/library-search-request.js';

function held(at=1){
  let arrive,release;
  const waiting=new Promise(resolve=>arrive=resolve),gate=new Promise(resolve=>release=resolve);
  let turns=0;
  return {waiting,release:()=>release(),yieldTurn:async()=>{if(++turns===at){arrive();await gate;}}};
}
function fixture(scheduling={}){
  const chats=[{id:'saved',title:'Synthetic',messages:[{role:'assistant',content:'😀 needle'}]}],caller=new EventEmitter(),calls=[];
  const service=new LibrarySearch({getConversations:()=>chats,scheduling:{maxSteps:1,...scheduling}});
  const invoke=(method,payload)=>{calls.push({method,payload});return service.invoke(caller,method,payload);};
  return {chats,caller,calls,service,invoke};
}

test('renderer request reaches the real production search dispatch and preserves its payload and result',async()=>{
  const f=fixture(),result=await requestLibrarySearch(f.invoke,{query:'needle'});
  assert.equal(result.results[0].chat.id,'saved');assert.equal(result.results[0].start,3);assert.equal(result.results[0].end,9);
  assert.equal(result.results[0].chat.messagesLoaded,false);
  assert.equal(f.calls.length,1);assert.equal(f.calls[0].method,'conversations.search');
  assert.match(f.calls[0].payload.requestId,/^[0-9a-f-]{36}$/);assert.equal(f.calls[0].payload.query,'needle');
  await assert.rejects(Promise.resolve().then(()=>f.service.invoke(f.caller,'unknown',{})),/Unknown library search/);
});

test('clearing or unmounting aborts only the submitted token without sending query text in cancellation',async()=>{
  const gate=held(),f=fixture(gate),controller=new AbortController();
  const pending=requestLibrarySearch(f.invoke,{query:'needle'},{signal:controller.signal});
  await gate.waiting;controller.abort();await Promise.resolve();gate.release();
  assert.deepEqual(await pending,{results:[],truncated:false,cancelled:true});
  assert.equal(f.calls.length,2);assert.deepEqual(f.calls[1],{method:'conversations.search.cancel',payload:{requestId:f.calls[0].payload.requestId}});
  assert.equal(f.service.active.size,0);
});

test('superseded requests and delayed old cancellation cannot stop or overwrite a replacement request',async()=>{
  const gate=held(),f=fixture(gate),oldController=new AbortController();
  let releaseCancel;
  const invoke=(method,payload)=>{
    if(method==='conversations.search.cancel')return new Promise(resolve=>{releaseCancel=()=>resolve(f.invoke(method,payload));});
    return f.invoke(method,payload);
  };
  const old=requestLibrarySearch(invoke,{query:'needle'},{signal:oldController.signal});
  await gate.waiting;oldController.abort();await Promise.resolve();
  const replacement=requestLibrarySearch(invoke,{query:'needle'});releaseCancel();gate.release();
  assert.deepEqual(await old,{results:[],truncated:false,cancelled:true});
  const current=await replacement;assert.equal(current.results[0].chat.id,'saved');assert.equal(current.cancelled,undefined);
  assert.notEqual(f.calls[0].payload.requestId,f.calls[1].payload.requestId);assert.equal(f.service.active.size,0);
});

test('pre-canceled lifetime sends nothing, and completed visits remove their abort listener',async()=>{
  const f=fixture(),before=new AbortController();before.abort();
  assert.deepEqual(await requestLibrarySearch(f.invoke,{query:'needle'},{signal:before.signal}),{results:[],truncated:false,cancelled:true});assert.equal(f.calls.length,0);
  const after=new AbortController();await requestLibrarySearch(f.invoke,{query:'needle'},{signal:after.signal});after.abort();await Promise.resolve();
  assert.equal(f.calls.length,1,'settled work needs no cancel message');
});

test('synchronous abort while sending still dispatches search before cancel, once only',async()=>{
  const gate=held(),f=fixture(gate),controller=new AbortController();
  const invoke=(method,payload)=>{if(method==='conversations.search')controller.abort();return f.invoke(method,payload);};
  const pending=requestLibrarySearch(invoke,{query:'needle'},{signal:controller.signal});
  await gate.waiting;await Promise.resolve();controller.abort();gate.release();
  assert.deepEqual(await pending,{results:[],truncated:false,cancelled:true});
  assert.deepEqual(f.calls.map(call=>call.method),['conversations.search','conversations.search.cancel']);
});

test('read invalidation crosses the production transport as a distinct outcome, without automatic retries',async()=>{
  const gate=held(2),f=fixture(gate),pending=requestLibrarySearch(f.invoke,{query:'needle'});
  await gate.waiting;f.chats[0].private=true;gate.release();
  assert.deepEqual(await pending,{results:[],truncated:false,invalidated:true});
  assert.equal(f.calls.length,1);
});

test('scan and transport failures retain their errors and release listeners; a refused cancel is not retried',async()=>{
  const controller=new AbortController(),calls=[],failure=Error('synthetic send refusal');
  await assert.rejects(requestLibrarySearch((method)=>{calls.push(method);throw failure;},{query:'needle'},{signal:controller.signal}),failure);
  controller.abort();await Promise.resolve();assert.deepEqual(calls,['conversations.search']);
  const gate=held(),f=fixture(gate),during=new AbortController();
  const pending=requestLibrarySearch((method,payload)=>{
    if(method==='conversations.search.cancel'){calls.push(method);return Promise.reject(Error('synthetic cancel refusal'));}
    return f.invoke(method,payload);
  },{query:'needle'},{signal:during.signal});
  await gate.waiting;during.abort();await Promise.resolve();gate.release();
  assert.equal((await pending).results[0].chat.id,'saved','the UI lifetime guard must discard this late result');
  assert.equal(calls.filter(method=>method==='conversations.search.cancel').length,1);
});
