import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {EventEmitter} from 'node:events';
import {startLibrarySearchVisit,requestLibrarySearch} from '../src/library-search-request.js';
import {LibrarySearch} from '../desktop/library-search.mjs';

function clock(){
  let callback,cleared=0;
  return {schedule:(fn,ms)=>{assert.equal(ms,160);callback=fn;return 42;},unschedule:id=>{assert.equal(id,42);cleared++;},fire:()=>callback(),get cleared(){return cleared;}};
}
function deferred(){let resolve,reject;return {promise:new Promise((yes,no)=>{resolve=yes;reject=no;}),resolve:value=>resolve(value),reject:error=>reject(error)};}
const result=id=>({results:[{chat:{id},messageIndex:0}],truncated:false});

test('real sidebar visit debounces, captures options and emits a completed result once',async()=>{
  const timer=clock(),states=[],calls=[],options={query:'needle',scope:'all',limit:100};
  const stop=startLibrarySearchVisit(async(...args)=>{calls.push(args);return result('current');},options,state=>states.push(state),timer);
  assert.deepEqual(states,[{status:'searching',results:[],truncated:false}]);assert.equal(calls.length,0);
  options.query='changed elsewhere';timer.fire();await nextTurn();
  assert.equal(calls[0][0].query,'needle');assert.equal(calls[0][1].signal.aborted,false);
  assert.deepEqual(states[1],{status:'complete',...result('current')});stop();stop();assert.equal(timer.cleared,1);
  assert.equal(calls[0][1].signal.aborted,true);
});

test('clearing or unmounting before debounce sends nothing and cannot emit a late result',async()=>{
  const timer=clock(),states=[];let sends=0;
  const stop=startLibrarySearchVisit(()=>{sends++;return result('late');},{query:'needle'},state=>states.push(state),timer);
  stop();timer.fire();await nextTurn();assert.equal(sends,0);assert.equal(states.length,1);
});

test('newer visits own result, failure and busy state even after equal-query reentry',async()=>{
  for(const reject of [false,true]){
    const shared=[],oldClock=clock(),newClock=clock(),old=deferred(),newer=deferred();let oldSignal;
    const stopOld=startLibrarySearchVisit((_options,{signal})=>{oldSignal=signal;return old.promise;},{query:'same'},state=>shared.push({visit:'old',...state}),oldClock);
    oldClock.fire();await nextTurn();stopOld();
    const stopNew=startLibrarySearchVisit(()=>newer.promise,{query:'same'},state=>shared.push({visit:'new',...state}),newClock);
    newClock.fire();await nextTurn();assert.equal(oldSignal.aborted,true);
    if(reject)old.reject(Error('old failure'));else old.resolve(result('obsolete'));
    await nextTurn();assert.equal(shared.length,2,'old completion cannot release new busy state');
    newer.resolve(result('newest'));await nextTurn();assert.deepEqual(shared.at(-1),{visit:'new',status:'complete',...result('newest')});stopNew();
  }
});

test('invalidation, cancellation, malformed responses and synchronous failures are distinct from an empty successful search',async()=>{
  for(const [response,message] of [
    [{invalidated:true},/Chats changed during search/],[{cancelled:true},/interrupted/],
    [undefined,/could not be read/],[{results:null},/could not be read/],
    [Error('synthetic synchronous refusal'),/synthetic synchronous refusal/],
  ]){
    const timer=clock(),states=[];
    const stop=startLibrarySearchVisit(()=>{if(response instanceof Error)throw response;return response;},{query:'needle'},state=>states.push(state),timer);
    timer.fire();await nextTurn();
    assert.equal(states.length,2);assert.equal(states[1].status,'failed');assert.match(states[1].error,message);assert.deepEqual(states[1].results,[]);stop();
  }
  const timer=clock(),states=[],stop=startLibrarySearchVisit(()=>({results:[],truncated:false}),{query:'absent'},state=>states.push(state),timer);
  timer.fire();await nextTurn();assert.deepEqual(states.at(-1),{status:'complete',results:[],truncated:false});stop();
});

test('the actual visit and IPC transport cancel a held production scan and never publish its completion',async()=>{
  let arrive,release;const waiting=new Promise(resolve=>arrive=resolve),gate=new Promise(resolve=>release=resolve);
  const chats=[{id:'saved',title:'Synthetic',messages:[{role:'assistant',content:'needle'}]}];
  const owner=new EventEmitter(),service=new LibrarySearch({getConversations:()=>chats,scheduling:{maxSteps:1,yieldTurn:async()=>{arrive();await gate;}}}),calls=[];
  const invoke=(method,payload)=>{calls.push(method);return service.invoke(owner,method,payload);};
  const timer=clock(),states=[],stop=startLibrarySearchVisit((options,lifetime)=>requestLibrarySearch(invoke,options,lifetime),{query:'needle'},state=>states.push(state),timer);
  timer.fire();await waiting;stop();await nextTurn();release();await nextTurn();
  assert.deepEqual(calls,['conversations.search','conversations.search.cancel']);assert.equal(states.length,1);assert.equal(service.active.size,0);
});
