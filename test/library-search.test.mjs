import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {Store} from '../desktop/store.mjs';
import {LibrarySearch} from '../desktop/library-search.mjs';
import {SearchReadSet} from '../desktop/search-read-set.mjs';
import {searchChats} from '../desktop/chat-search.mjs';
import {conversationSummary} from '../desktop/library-view.mjs';

const chat=(id,content='',extra={})=>({id,title:'Synthetic '+id,messages:[{role:'assistant',content}],...extra});
const caller=()=>new EventEmitter();
function expected(chats,query='needle'){
  const hits=searchChats(chats.filter(chat=>chat.private!==true),{query,scope:'all',limit:100});
  return {results:hits.map(hit=>({...hit,chat:conversationSummary(hit.chat)})),truncated:hits.truncated};
}
function fixture(chats,scheduling={}){
  const store=new Store('unused-synthetic-store');store.state.conversations=chats;
  const service=new LibrarySearch({getConversations:()=>store.state.conversations,scheduling:{maxSteps:1,...scheduling}});
  return {store,service};
}
const search=(service,owner=caller(),requestId='request',query='needle')=>service.search(owner,{requestId,query});
function held(){
  let release,arrive;
  const waiting=new Promise(resolve=>arrive=resolve),gate=new Promise(resolve=>release=resolve);
  let first=true;
  return {waiting,release:()=>release(),yieldTurn:async()=>{if(first){first=false;arrive();await gate;}else await nextTurn();}};
}

test('production search boundary preserves saved literal results, all archives, ordering, title priority and UTF-16 targets',async()=>{
  const chats=[
    chat('temporary','needle',{private:true}),chat('title','needle body',{title:'NEEDLE title'}),
    chat('unicode','😀 ſ K 𐐨 Needle [a+b]'),chat('archived','needle',{archived:true}),
    chat('nested','',{messages:[{role:'system',content:'needle hidden'},{role:'assistant',content:'',activity:[{kind:'thinking',text:'hidden'},{kind:'note',text:'needle note'}],followups:[{text:'followup',answer:'answer'}],questions:[{questions:[{id:'q',question:'question'}],answers:{q:{answers:['user answer']}}}]}]}),
  ];
  const {service}=fixture(chats,{yieldTurn:async()=>{}});
  for(const query of ['needle','ſ','k','𐐀','[a+b]','followup','answer','question','hidden','missing',' ','a'.repeat(999)+' b']){
    const actual=await search(service,caller(),'request',query);
    assert.deepEqual(actual,expected(chats,query));
    assert.deepEqual(structuredClone(actual),actual,'IPC output contains no Proxy');
    assert.ok(actual.results.every(hit=>hit.chat.messagesLoaded===false&&hit.chat.messages.length===0));
  }
  assert.equal((await search(service)).results[0].messageIndex,null);
});

test('read sets validate raw-alias writes, absence, ordering, enumeration and repeated reads without changing originals',()=>{
  for(const change of [
    x=>x.items[0].text='new',x=>x.items.push({text:'new'}),x=>x.items.reverse(),
    x=>delete x.items[0].text,x=>x.items[0].added=true,
    x=>Object.defineProperty(x.items[0],'text',{enumerable:false}),
  ]){
    const original={items:[{text:'old'},{text:'other'}]},reads=new SearchReadSet(),view=reads.view(original);
    assert.deepEqual([...view.items].map(item=>({...item})),original.items);
    assert.equal(view.items[0].missing,undefined);assert.equal(reads.original(view.items[0]),original.items[0]);assert.equal(reads.validate(),true);
    change(original);assert.equal(reads.validate(),false);
  }
  const original={text:'first'},reads=new SearchReadSet(),view=reads.view(original);
  assert.equal(view.text,'first');original.text='second';assert.equal(view.text,'second');original.text='first';
  assert.equal(reads.validate(),false,'mixed reads are not rescued by an ABA write');
  assert.throws(()=>view.text='attempt',/read-only/);
  assert.throws(()=>delete view.text,/read-only/);
});

test('each mutation checkpoint either returns current oracle results or explicit invalidation, never stale/partial success',async()=>{
  const make=()=>[
    chat('negative','no match'),
    chat('positive','prefix needle tail'),
    chat('nested','',{messages:[{role:'assistant',content:'',activity:[{kind:'note',text:'needle note'}],followups:[{text:'needle followup'}],questions:[{questions:[{id:'q',question:'needle question'}],answers:{q:{answers:['needle answer']}}}]}]}),
    chat('late','x'.repeat(70000)+' needle'),
  ];
  const mutations=[
    chats=>chats[0].messages[0].content='needle newly positive',
    chats=>chats[1].messages[0].content='no longer matches',
    chats=>chats[1].title='needle title now takes priority',
    chats=>chats[1].private=true,
    chats=>chats.splice(1,1),
    chats=>chats[1]=chat('replacement','no match'),
    chats=>chats.reverse(),
    chats=>chats.unshift(chat('new','needle')),
    chats=>chats[2].messages[0].activity[0].text='absent',
    chats=>chats[2].messages[0].followups[0].text='absent',
    chats=>chats[2].messages[0].questions[0].questions[0].question='absent',
    chats=>chats[2].messages[0].questions[0].answers.q.answers[0]='absent',
  ];
  let invalidations=0,successes=0;
  for(const mutate of mutations){
    let checkpoints=0;
    const baseline=fixture(make(),{yieldTurn:async()=>{checkpoints++;}});
    await search(baseline.service);
    for(let at=1;at<=checkpoints;at++){
      const chats=make();let turn=0;
      const {service}=fixture(chats,{yieldTurn:async()=>{if(++turn===at)mutate(chats);}});
      const actual=await search(service);
      if(actual.invalidated){invalidations++;assert.deepEqual(actual,{results:[],truncated:false,invalidated:true});}
      else{successes++;assert.deepEqual(actual,expected(chats),`checkpoint ${at}`);}
    }
  }
  assert.ok(invalidations>100);assert.ok(successes>0);
});

test('whole-library replacement and truncation-witness mutation cannot publish obsolete results',async()=>{
  const gate=held(),f=fixture([chat('old','needle')],gate),pending=search(f.service);
  await gate.waiting;f.store.state.conversations=[chat('new','needle')];gate.release();
  assert.deepEqual(await pending,{results:[],truncated:false,invalidated:true});
  const chats=Array.from({length:101},(_,i)=>chat(String(i),'',{title:'needle '+i}));
  const oracle=expected(chats);assert.equal(oracle.truncated,true);assert.equal(oracle.results.length,100);
  let turns=0;
  const baseline=fixture(chats,{yieldTurn:async()=>{turns++;}});assert.deepEqual(await search(baseline.service),oracle);
  let invalidated=0;
  for(let at=1;at<=turns;at++){
    const input=structuredClone(chats);let turn=0;
    const {service}=fixture(input,{yieldTurn:async()=>{if(++turn===at)input[100].private=true;}});
    const result=await search(service);
    assert.equal(expected(input).truncated,false);
    if(result.invalidated)invalidated++;else assert.deepEqual(result,expected(input));
  }
  assert.ok(invalidated>0,'the extra hit proving truncation is a dependency');
});

test('same request IDs in independent callers do not cancel each other and old cleanup cannot cancel a newer request',async()=>{
  const gate=held(),f=fixture([chat('one','needle')],gate),a=caller(),b=caller();
  const old=search(f.service,a,'old');await gate.waiting;
  assert.deepEqual(await search(f.service,b,'old'),expected(f.store.state.conversations));
  const newer=search(f.service,a,'new');
  assert.deepEqual(f.service.cancel(a,{requestId:'old'}),{cancelled:false});
  gate.release();
  assert.deepEqual(await old,{results:[],truncated:false,cancelled:true});
  assert.deepEqual(await newer,expected(f.store.state.conversations));assert.equal(f.service.active.size,0);
  assert.equal(a.eventNames().length,0);assert.equal(b.eventNames().length,0);
});

test('explicit cancel, caller destruction, crash and main-frame navigation release only that caller',async()=>{
  for(const stop of [
    (f,owner)=>f.service.cancel(owner,{requestId:'request'}),
    (_f,owner)=>owner.emit('destroyed'),
    (_f,owner)=>owner.emit('render-process-gone'),
    (_f,owner)=>owner.emit('did-start-navigation',{},'synthetic:reload',false,true),
  ]){
    const gate=held(),f=fixture([chat('one','needle')],gate),owner=caller(),pending=search(f.service,owner);
    await gate.waiting;stop(f,owner);
    assert.deepEqual(await search(f.service,caller()),expected(f.store.state.conversations));gate.release();
    assert.deepEqual(await pending,{results:[],truncated:false,cancelled:true});assert.equal(f.service.active.size,0);assert.equal(owner.eventNames().length,0);
  }
  const gate=held(),f=fixture([chat('one','needle')],gate),owner=caller(),pending=search(f.service,owner);
  await gate.waiting;owner.emit('did-start-navigation',{},'synthetic:subframe',false,false);gate.release();
  assert.deepEqual(await pending,expected(f.store.state.conversations));
});

test('invalid requests and failed scans leave no active caller, while caller input is captured once',async()=>{
  const {service}=fixture([chat('one','needle')],{yieldTurn:async()=>{throw Error('synthetic failure');}});
  await assert.rejects(search(service),/synthetic failure/);assert.equal(service.active.size,0);
  for(const requestId of ['',null,42,'x'.repeat(101)])await assert.rejects(service.search(caller(),{requestId,query:'needle'}),/valid search request/);
  await assert.rejects(service.search(null,{requestId:'valid'}),/active app window/);
  const gate=held(),f=fixture([chat('one','needle')],gate),payload={requestId:'captured',query:'needle'};
  const pending=f.service.search(caller(),payload);await gate.waiting;payload.query='missing';gate.release();
  assert.deepEqual(await pending,expected(f.store.state.conversations));
});


test('read-set coverage includes sparse-array presence, descriptors and wide indexed records',()=>{
  const sparse=Array(64),reads=new SearchReadSet(),view=reads.view(sparse);
  assert.equal(view.some(item=>item==='needle'),false);assert.equal(reads.validate(),true);
  sparse[40]='needle';assert.equal(reads.validate(),false,'filling an unread hole changes some()');
  const original={nested:{text:'old'}},descriptors=new SearchReadSet();
  const nested=Object.getOwnPropertyDescriptor(descriptors.view(original),'nested').value;
  assert.equal(nested.text,'old');assert.throws(()=>nested.text='write',/read-only/);
  original.nested.text='changed';assert.equal(descriptors.validate(),false);
  const flags={text:'same'},flagReads=new SearchReadSet();
  assert.equal(Object.getOwnPropertyDescriptor(flagReads.view(flags),'text').writable,true);
  Object.defineProperty(flags,'text',{writable:false});assert.equal(flagReads.validate(),false);
  const wide=Object.fromEntries(Array.from({length:100},(_,index)=>['key'+index,index]));
  const wideReads=new SearchReadSet(),wideView=wideReads.view(wide);
  for(let index=0;index<100;index++)assert.equal(wideView['key'+index],index);
  assert.equal(wideReads.validate(),true);wide.key70=123;assert.equal(wideReads.validate(),false);
});

test('every consumed nested source and visible-index mutation is covered at production checkpoints',async()=>{
  const make=()=>[
    chat('nested','',{messages:[{role:'system',content:'hidden'},{role:'assistant',content:'',activity:[{kind:'note',text:'activity-needle'}],followups:[{text:'request-needle',answer:'reply-needle',summary:'summary-needle'}],questions:[{id:'group',questions:[{id:'q',question:'question-needle'}],answers:{q:{answers:['user-needle']}}}]}]}),
    chat('late','x'.repeat(70000)),chat('private','privacy-needle',{private:true}),chat('tail','x'.repeat(70000)),
  ];
  const cases=[
    ['activity-needle',c=>c[0].messages[1].activity[0].text='absent'],
    ['request-needle',c=>c[0].messages[1].followups[0].text='absent'],
    ['reply-needle',c=>c[0].messages[1].followups[0].answer='absent'],
    ['summary-needle',c=>c[0].messages[1].followups[0].summary='absent'],
    ['question-needle',c=>c[0].messages[1].questions[0].questions[0].question='absent'],
    ['user-needle',c=>c[0].messages[1].questions[0].answers.q.answers[0]='absent'],
    ['activity-needle',c=>c[0].messages[0].role='assistant'],
    ['activity-needle',c=>c[0].messages.unshift({role:'assistant',content:'earlier'})],
    ['privacy-needle',c=>c[2].private=false],
  ];
  for(const [query,mutate] of cases){
    let total=0,invalidated=0;
    await search(fixture(make(),{yieldTurn:async()=>{total++;}}).service,caller(),'count',query);
    for(let at=1;at<=total;at++){
      const chats=make();let turn=0;
      const {service}=fixture(chats,{yieldTurn:async()=>{if(++turn===at)mutate(chats);}});
      const actual=await search(service,caller(),'request',query);
      if(actual.invalidated)invalidated++;else assert.deepEqual(actual,expected(chats,query));
    }
    assert.ok(invalidated>0,query);
  }
});
