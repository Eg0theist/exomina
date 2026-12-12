import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {Store} from '../desktop/store.mjs';
import {RunActivity} from '../desktop/activity.mjs';
import {LibrarySearch} from '../desktop/library-search.mjs';
import {searchChats} from '../desktop/chat-search.mjs';
import {conversationSummary} from '../desktop/library-view.mjs';
import {requestLibrarySearch,startLibrarySearchVisit} from '../src/library-search-request.js';

function fixture(scheduling={}) {
  // This Store is deliberately memory-only: no personal history or disk writes.
  const store=new Store('unused-synthetic-stream-store');
  const live=store.create('fixture'),tail=store.create('fixture');
  live.title='Synthetic live reply';tail.title='Synthetic tail';
  const message={id:'reply',role:'assistant',content:'old-needle '+'.'.repeat(70000)};
  live.messages.push({role:'system',content:'hidden-needle'},message);
  tail.messages.push({role:'assistant',content:'.'.repeat(70000)});
  store.state.conversations=[live,tail];
  const events=[],activity=new RunActivity(message,{conversationId:live.id,emit:event=>events.push(event)});
  const service=new LibrarySearch({getConversations:()=>store.state.conversations,scheduling:{maxSteps:1,...scheduling}});
  return {store,live,tail,message,activity,events,service};
}
function oracle(store,query) {
  const hits=searchChats(store.state.conversations.filter(chat=>chat.private!==true),{query,scope:'all',limit:100});
  return {results:hits.map(hit=>({...hit,chat:conversationSummary(hit.chat)})),truncated:hits.truncated};
}
const search=(f,query)=>f.service.search(new EventEmitter(),{requestId:'synthetic',query});

test('real streamed answer, narration, thinking and final replacements stay consistent at every search checkpoint',async t=>{
  const transitions=[
    ['new-needle',f=>f.activity.delta(' new-needle','answer')],
    ['old-needle',f=>f.activity.tool({id:'tool',name:'Read',status:'running'})],
    ['old-needle',f=>f.activity.thinking({id:'reasoning',start:true,text:'hidden-needle'})],
    ['final-needle',f=>f.activity.finish('😀 final-needle')],
  ];
  for(const [query,transition] of transitions) {
    let total=0,invalidated=0,completed=0;
    const baseline=fixture({yieldTurn:async()=>{total++;}});
    await search(baseline,query);
    for(let checkpoint=1;checkpoint<=total;checkpoint++) {
      let turn=0,f;
      f=fixture({yieldTurn:async()=>{if(++turn===checkpoint)transition(f);}});
      const result=await search(f,query);
      if(result.invalidated) {
        invalidated++;
        assert.deepEqual(result,{results:[],truncated:false,invalidated:true});
      } else {
        completed++;
        assert.deepEqual(result,oracle(f.store,query),'publication at checkpoint '+checkpoint);
        assert.deepEqual(structuredClone(result),result,'no read-set proxy crosses IPC');
      }
      // The next explicit request must use the updated production projection.
      assert.deepEqual(await search(f,query),oracle(f.store,query));
      assert.equal(f.service.active.size,0);
    }
    assert.ok(total>10,'the synthetic history spans several cooperative slices');
    assert.ok(invalidated>0,'observed pre-transition text must invalidate');
    assert.ok(completed>0,'writes before observation can complete coherently');
    t.diagnostic(query+': '+total+' mutation checkpoints, '+invalidated+' invalidated, '+completed+' coherent successes');
  }
});

function timer() {
  let fire;
  return {schedule:callback=>{fire=callback;return 1;},unschedule(){},fire:()=>fire()};
}
function visit(f,query) {
  const owner=new EventEmitter(),calls=[],states=[],clock=timer();
  let settle;
  const settled=new Promise(resolve=>settle=resolve);
  const stop=startLibrarySearchVisit(
    (options,lifetime)=>requestLibrarySearch((method,payload)=>{
      calls.push(method);
      return f.service.invoke(owner,method,payload);
    },options,lifetime),
    {query,scope:'all',limit:100},
    state=>{states.push(state);if(state.status!=='searching')settle();},
    clock,
  );
  clock.fire();
  return {owner,calls,states,stop,settled};
}

test('a streaming search and explicit retry remain owned across reply completion',async t=>{
  let stream=true,deltas=0,finishAt=Infinity,f;
  f=fixture({yieldTurn:async()=>{
    if(stream){
      f.activity.delta(' streamed-'+(++deltas),'answer');
      if(deltas===finishAt){stream=false;f.activity.finish('😀 old-needle completed reply');}
      await nextTurn();
    }
  }});
  const first=visit(f,'old-needle');
  await first.settled;
  assert.ok(deltas>0,'provider-style deltas actually ran between scan slices');
  assert.equal(first.states.length,2);
  assert.equal(first.states[1].status,'failed');
  assert.match(first.states[1].error,/Chats changed during search/);
  assert.deepEqual(first.states[1].results,[]);
  assert.deepEqual(first.calls,['conversations.search'],'invalidation does not start a retry');
  assert.equal(f.service.active.size,0);
  assert.equal(first.owner.eventNames().length,0);
  first.stop();

  // Retry is explicit while the provider is still emitting, then its final
  // replacement arrives during this new scan. It may succeed or invalidate.
  finishAt=deltas+8;
  const during=visit(f,'old-needle');
  await during.settled;
  assert.equal(stream,false,'reply completion actually ran during this retry');
  if(during.states.at(-1).status==='complete')assert.deepEqual(during.states.at(-1),{status:'complete',...oracle(f.store,'old-needle')});
  else {
    assert.equal(during.states.at(-1).status,'failed');
    assert.match(during.states.at(-1).error,/Chats changed during search/);
    assert.deepEqual(during.states.at(-1).results,[]);
  }
  assert.deepEqual(during.calls,['conversations.search']);
  assert.equal(f.service.active.size,0);
  assert.equal(during.owner.eventNames().length,0);
  during.stop();
  t.diagnostic('streamed deltas: '+deltas+'; retry during completion: '+during.states.at(-1).status);
  const retry=visit(f,'old-needle');
  await retry.settled;
  assert.deepEqual(retry.states.at(-1),{status:'complete',...oracle(f.store,'old-needle')});
  assert.equal(retry.states.at(-1).results[0].start,3,'UTF-16 navigation survives final replacement');
  assert.deepEqual(retry.calls,['conversations.search']);
  retry.stop();
});

test('temporary-chat streams cannot enter saved results or invalidate an otherwise stable saved search',async()=>{
  let f,deltas=0;
  f=fixture({yieldTurn:async()=>{f.activity.delta(' private-needle '+(++deltas),'answer');}});
  f.live.private=true;
  f.tail.messages[0].content+=' saved-needle';
  const result=await search(f,'saved-needle');
  assert.ok(deltas>0);
  assert.deepEqual(result,oracle(f.store,'saved-needle'));
  assert.deepEqual(result.results.map(hit=>hit.chat.id),[f.tail.id]);
  assert.deepEqual(await search(f,'private-needle'),{results:[],truncated:false});
});

test('body streaming under a title hit preserves title priority and current compact metadata',async()=>{
  let f,deltas=0;
  f=fixture({yieldTurn:async()=>{f.activity.delta(' body-needle '+(++deltas),'answer');}});
  f.live.title='title-needle';
  const result=await search(f,'title-needle');
  assert.ok(deltas>0);
  assert.deepEqual(result,oracle(f.store,'title-needle'));
  assert.equal(result.results[0].messageIndex,null);
  assert.equal(result.results[0].titleMatch,true);
  assert.equal(result.results[0].chat.messagesLoaded,false);
  assert.deepEqual(result.results[0].chat.messages,[]);
});
