import test from 'node:test';
import assert from 'node:assert/strict';
import {createChatReadUpdates,readChatDetail} from '../src/chat-read-updates.js';
import {refreshAppState} from '../src/app-settings-actions.js';
import {createAppearanceUpdates} from '../src/appearance-updates.js';
import {createUsageUpdates} from '../src/usage-updates.js';
import {conversationSummary} from '../desktop/library-view.mjs';

const chat=(id,text)=>({id,title:id,provider:'codex',messages:[{id:id+'-reply',role:'assistant',content:text}]});
const body=(list,id='a')=>list.find(item=>item.id===id)?.messages?.at(-1)?.content;
const state=(conversations,activeRuns=[])=>({settings:{},usage:{},conversations,activeRuns});
function gate(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return {promise,resolve,reject};}
function fixture({defer=false}={}) {
 const chatUpdates=createChatReadUpdates(),runsRef={current:{}},selectedRef={current:'a'},requests=[],setters=[],errors=[];
 let data={settings:{},usage:{},conversations:[chat('a','old'),chat('b','other')]};
 const dataRef={current:data},api={invoke:(method,payload)=>{const pending=gate();requests.push({method,payload,...pending});return pending.promise;}};
 const noop=()=>{};
 const setData=change=>{if(defer)setters.push(change);else{data=change(data);dataRef.current=data;}};
 const refresh=()=>refreshAppState({api,setLoading:noop,appearanceUpdates:{current:createAppearanceUpdates({})},usageUpdates:createUsageUpdates(),chatUpdates,isDesktop:true,selectedRef,windowFlag:()=>({}),dataRef,pendingModelPreferences:{current:null},runsRef,setRuns:noop,setQueues:noop,setConnectorForms:noop,setApprovals:noop,setTitlesPending:noop,setNotice:noop,setError:error=>errors.push(error),setData,displayError:error=>error.message});
 const detail=(id='a',options={})=>readChatDetail({api,payload:{id},chatUpdates,runsRef,selectedRef,setData,...options});
 const observe=(text,running=true,id='a')=>{
  chatUpdates.changed(id);
  if(running)runsRef.current={...runsRef.current,[id]:{startedAt:'live'}};
  else{const next={...runsRef.current};delete next[id];runsRef.current=next;}
  data={...data,conversations:data.conversations.map(item=>item.id===id?chat(id,text):item)};dataRef.current=data;
 };
 return {chatUpdates,runsRef,selectedRef,requests,setters,errors,refresh,detail,observe,get:()=>data,setData,
  flush(){for(const update of setters.splice(0)){const first=update(data),second=update(data);assert.deepEqual(first,second,'React replay is deterministic');data=second;dataRef.current=data;}}
 };
}

test('production bootstrap cannot erase a later start/delta or its Stop state',async()=>{
 const f=fixture(),pending=f.refresh();f.observe('live');f.requests[0].resolve(state([chat('a','old'),chat('b','updated')]));await pending;
 assert.equal(body(f.get().conversations),'live');assert.ok(f.runsRef.current.a);assert.equal(body(f.get().conversations,'b'),'updated');
});
for(const terminal of ['complete','error'])test('bootstrap cannot resurrect a run after '+terminal,async()=>{
 const f=fixture();f.observe('working');const pending=f.refresh();f.observe('final '+terminal,false);
 f.requests[0].resolve(state([chat('a','working')],[{conversationId:'a',startedAt:'earlier'}]));await pending;
 assert.equal(body(f.get().conversations),'final '+terminal);assert.equal(f.runsRef.current.a,undefined);
});
test('fresh full read recovers a missed completion and its saved reply',async()=>{
 const f=fixture();f.observe('partial');const pending=f.refresh();f.requests[0].resolve(state([chat('a','finished')]));await pending;
 assert.equal(body(f.get().conversations),'finished');assert.equal(f.runsRef.current.a,undefined);
});
test('fresh compact completion inventory clears Stop without erasing loaded text',async()=>{
 const f=fixture();f.observe('known text');const pending=f.refresh();f.requests[0].resolve(state([conversationSummary(chat('a','omitted'))]));await pending;
 assert.equal(body(f.get().conversations),'known text');assert.equal(f.runsRef.current.a,undefined);
});
test('old navigation detail cannot erase a newer delta',async()=>{
 const f=fixture(),pending=f.detail();f.observe('later delta');f.requests[0].resolve(chat('a','old'));await pending;
 assert.equal(body(f.get().conversations),'later delta');assert.ok(f.runsRef.current.a);
});
test('detail taken during a loaded active run cannot shorten text without an intervening event',async()=>{
 const f=fixture();f.observe('long live answer');const pending=f.detail();f.requests[0].resolve(chat('a','short'));await pending;
 assert.equal(body(f.get().conversations),'long live answer');
});
test('a current detail after completion replaces partial text with the saved answer',async()=>{
 const f=fixture();f.observe('partial',false);const pending=f.detail();f.requests[0].resolve(chat('a','final stored'));await pending;
 assert.equal(body(f.get().conversations),'final stored');
});
test('completed detail is not rolled back by an earlier bootstrap',async()=>{
 const f=fixture(),refresh=f.refresh(),detail=f.detail();f.requests[1].resolve(chat('a','new detail'));await detail;
 f.requests[0].resolve(state([chat('a','old snapshot'),chat('b','fresh other')]));await refresh;
 assert.equal(body(f.get().conversations),'new detail');assert.equal(body(f.get().conversations,'b'),'fresh other');
});
test('older detail cannot roll back a newer full-body bootstrap',async()=>{
 const f=fixture(),detail=f.detail(),refresh=f.refresh();f.requests[1].resolve(state([chat('a','new snapshot')]));await refresh;
 f.requests[0].resolve(chat('a','old detail'));await detail;assert.equal(body(f.get().conversations),'new snapshot');
});
test('compact metadata does not fence an older requested message body',async()=>{
 const f=fixture(),detail=f.detail(),refresh=f.refresh();f.requests[1].resolve(state([conversationSummary(chat('a','omitted'))]));await refresh;
 f.requests[0].resolve(chat('a','loaded body'));await detail;assert.equal(body(f.get().conversations),'loaded body');
});
test('reversed bootstrap replies keep the newer accepted collection and run inventory',async()=>{
 const f=fixture(),older=f.refresh(),newer=f.refresh();f.requests[1].resolve(state([chat('a','new')]));await newer;
 f.requests[0].resolve(state([chat('a','old')],[{conversationId:'a'}]));await older;
 assert.equal(body(f.get().conversations),'new');assert.equal(f.runsRef.current.a,undefined);
});
test('starting a read that fails does not fence an older usable response',async()=>{
 const f=fixture(),older=f.refresh(),newer=f.refresh();f.requests[1].reject(Error('synthetic read failed'));await newer;
 f.requests[0].resolve(state([chat('a','usable')]));await older;assert.equal(body(f.get().conversations),'usable');assert.deepEqual(f.errors,['synthetic read failed']);
});
test('a failed detail read does not consume an older usable detail',async()=>{
 const f=fixture(),older=f.detail(),newer=f.detail();f.requests[1].reject(Error('unavailable'));await assert.rejects(newer,/unavailable/);
 f.requests[0].resolve(chat('a','usable'));await older;assert.equal(body(f.get().conversations),'usable');
});
test('fresh full omission deletes an ordinary chat but preserves pending starters',async()=>{
 const f=fixture();f.setData(previous=>({...previous,conversations:[...previous.conversations,chat('pending-test','unsent')]}));
 const pending=f.refresh();f.requests[0].resolve(state([]));await pending;
 assert.deepEqual(f.get().conversations.map(item=>item.id),['pending-test']);
});
test('a snapshot omission cannot remove a chat changed after invocation',async()=>{
 const f=fixture(),pending=f.refresh();f.observe('new live');f.requests[0].resolve(state([]));await pending;
 assert.deepEqual(f.get().conversations.map(item=>item.id),['a']);assert.equal(body(f.get().conversations),'new live');assert.ok(f.runsRef.current.a);
});
test('old details cannot reinsert a chat omitted by a newer full snapshot',async()=>{
 const f=fixture(),detail=f.detail('a',{insertMissing:true}),refresh=f.refresh();f.requests[1].resolve(state([]));await refresh;
 f.requests[0].resolve(chat('a','retired'));await detail;assert.deepEqual(f.get().conversations,[]);
});
test('full collection fence also rejects old details for an initially unknown chat',async()=>{
 const f=fixture(),detail=f.detail('unknown',{insertMissing:true}),refresh=f.refresh();f.requests[1].resolve(state([]));await refresh;
 f.requests[0].resolve(chat('unknown','retired'));await detail;assert.deepEqual(f.get().conversations,[]);
});
test('current unknown details can insert a chat without overwriting a concurrently loaded copy',async()=>{
 const f=fixture(),pending=f.detail('new',{insertMissing:true,onlyMissing:true});
 f.setData(previous=>({...previous,conversations:[...previous.conversations,chat('new','already loaded')]}));
 f.requests[0].resolve(chat('new','late'));await pending;assert.equal(body(f.get().conversations,'new'),'already loaded');
 const second=f.detail('other-new',{insertMissing:true});f.requests[1].resolve(chat('other-new','added'));await second;assert.equal(body(f.get().conversations,'other-new'),'added');
});
test('navigation while details wait keeps compact storage for the departed chat',async()=>{
 const f=fixture();f.setData(previous=>({...previous,libraryCompact:true}));const pending=f.detail();f.selectedRef.current='b';
 f.requests[0].resolve(chat('a','loaded'));await pending;assert.equal(f.get().conversations.find(item=>item.id==='a').messagesLoaded,false);
});
test('an unloaded active chat may receive its first full body',async()=>{
 const f=fixture();f.setData(previous=>({...previous,conversations:[conversationSummary(chat('a','hidden'))]}));f.runsRef.current={a:{}};
 const pending=f.detail();f.requests[0].resolve(chat('a','first body'));await pending;assert.equal(body(f.get().conversations),'first body');
});
test('deferred bootstrap updater is replay-safe and preserves intervening event data',async()=>{
 const f=fixture({defer:true}),pending=f.refresh();f.observe('live');f.requests[0].resolve(state([chat('a','old')]));await pending;f.flush();
 assert.equal(body(f.get().conversations),'live');assert.ok(f.runsRef.current.a);
});
test('deferred detail updater does not mutate read ownership on replay',async()=>{
 const f=fixture({defer:true}),pending=f.detail();f.requests[0].resolve(chat('a','new detail'));await pending;f.flush();
 assert.equal(body(f.get().conversations),'new detail');
});
test('read tokens are scoped, single-use and cannot accept a different chat',()=>{
 const updates=createChatReadUpdates(),previous=[chat('a','old')],token=updates.read('a');
 assert.equal(updates.detail(chat('b','wrong'),token)(previous),previous);
 assert.equal(updates.detail(chat('a','late'),token)(previous),previous);
 assert.equal(updates.bootstrap(state([]),updates.read('a')).conversations(previous),previous);
});

test('ignored active detail does not block an earlier bootstrap recovering missed completion',async()=>{
 const f=fixture();f.observe('partial');
 const refresh=f.refresh(),detail=f.detail();
 f.requests[1].resolve(chat('a','completed'));await detail;
 assert.equal(body(f.get().conversations),'partial','loaded active detail stays conservative');
 f.requests[0].resolve(state([chat('a','completed')]));await refresh;
 assert.equal(body(f.get().conversations),'completed');assert.equal(f.runsRef.current.a,undefined);
});
test('older detail supplies body without rolling back newer compact metadata',async()=>{
 const f=fixture(),detail=f.detail(),refresh=f.refresh();
 f.requests[1].resolve(state([{...conversationSummary(chat('a','omitted')),title:'New title',pinned:true}]));await refresh;
 f.requests[0].resolve({...chat('a','loaded body'),title:'Old title',pinned:false});await detail;
 assert.equal(body(f.get().conversations),'loaded body');
 assert.equal(f.get().conversations[0].title,'New title');assert.equal(f.get().conversations[0].pinned,true);
});

test('ignored only-missing detail cannot protect an obsolete row against a current full snapshot',async()=>{
 const f=fixture(),refresh=f.refresh(),detail=f.detail('a',{onlyMissing:true,insertMissing:true});
 f.requests[1].resolve(chat('a','ignored'));await detail;
 f.requests[0].resolve(state([chat('a','current')]));await refresh;
 assert.equal(body(f.get().conversations),'current');
});
test('newer detail metadata and text survive an earlier full snapshot',async()=>{
 const f=fixture(),refresh=f.refresh(),detail=f.detail();
 f.requests[1].resolve({...chat('a','latest'),title:'Newer title'});await detail;
 f.requests[0].resolve(state([{...chat('a','older'),title:'Old title'}]));await refresh;
 assert.equal(body(f.get().conversations),'latest');assert.equal(f.get().conversations[0].title,'Newer title');
});
test('read ownership survives compaction but is absent from JSON and structured clones',async()=>{
 const f=fixture(),pending=f.refresh();
 f.requests[0].resolve(state([chat('a','content')]));await pending;
 const item=f.get().conversations[0],summary=conversationSummary(item);
 assert.equal(Object.getOwnPropertySymbols(item).length,1);assert.equal(Object.getOwnPropertySymbols(summary).length,1);
 assert.equal(Object.getOwnPropertySymbols(JSON.parse(JSON.stringify(item))).length,0);
 assert.equal(Object.getOwnPropertySymbols(structuredClone(item)).length,0);
 assert.equal(JSON.parse(JSON.stringify(item)).messages[0].content,'content');
});
test('deferred ignored detail cannot acquire ownership just because its updater was queued',async()=>{
 const f=fixture({defer:true});f.observe('partial');
 const refresh=f.refresh(),detail=f.detail();f.requests[1].resolve(chat('a','completed'));await detail;
 f.requests[0].resolve(state([chat('a','completed')]));await refresh;f.flush();
 assert.equal(body(f.get().conversations),'completed');assert.equal(f.runsRef.current.a,undefined);
});
