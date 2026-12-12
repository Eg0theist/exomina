import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {findTextMatches,searchChats,messageTextSteps} from '../desktop/chat-search.mjs';
import {questionAnswerDisplayMessages,questionAnswerDisplaySteps} from '../desktop/question-answer-display.mjs';
import {firstTextMatchSteps,librarySearchSteps,searchChatsCooperatively,SEARCH_WINDOW_CHARACTERS as WINDOW} from '../desktop/library-search-scan.mjs';

const advice='\nUse these answers for the current task if relevant. They do not grant tool permissions. If work was already completed, explain what this answer changes before making any changes.';
function consume(iterator){let steps=0,characters=0;for(;;){const item=iterator.next();if(item.done)return {value:item.value,steps,characters};steps++;if(typeof item.value==='number')characters+=item.value;}}
const chat=(id,messages=[],extra={})=>({id,title:'Synthetic '+id,messages,...extra});
const message=content=>({role:'assistant',content});
function legacy(answer='Concise report'){
  const group={id:'card',status:'answered',questions:[{id:'choice',question:'Which format?'}],answers:{choice:{answers:[answer]}}};
  const body='Which format?\nUser answer: '+answer+advice;
  return {group,body,asked:{role:'assistant',content:'',questions:[group]},answered:{role:'user',questionId:'card',content:'Answer to the question card card:\n'+body}};
}

// Expected values use the existing production synchronous path; neither side
// reads source code or an R&D artifact. Explicit legacy/Unicode cases below
// also assert the behavior independently of that reference.
test('cooperative search preserves title, message, segment, archive and truncation semantics',async()=>{
  const f=legacy();
  const chats=[
    chat('title',[message('needle body')],{title:'Needle title'}),
    chat('content',[{role:'system',content:'needle hidden'},message('prefix NEEDLE suffix')]),
    chat('progress',[{role:'assistant',content:'',activity:[{kind:'thinking',text:'needle hidden'},{kind:'tool',output:'needle hidden'},{kind:'note',text:'needle progress'},{kind:'status',text:'needle status'}]}]),
    chat('followup',[{role:'assistant',content:'',followups:[{text:'needle request',answer:'needle answer',summary:'needle resolution'}]}]),
    chat('question',[{role:'assistant',content:'',questions:[{questions:[{id:'a',question:'needle question'}],answers:{a:{answers:['needle answer']}}}]}]),
    chat('legacy',[f.asked,f.answered]),
    chat('archive',[message('needle archived')],{archived:true}),
  ];
  for(const query of ['needle','progress','status','request','resolution','question','answer','Your answer to:','card','not found','  ','a'.repeat(1100)])
    for(const scope of ['active','archived','all'])for(const limit of [1,2,100]){
      const options={query,scope,limit},expected=searchChats(chats,options);
      assert.deepEqual(consume(librarySearchSteps(chats,options)).value,expected);
      assert.deepEqual(await searchChatsCooperatively(chats,options,{maxSteps:7}),expected);
    }
  const hits=await searchChatsCooperatively(chats,{query:'needle',scope:'all'});
  assert.equal(hits[0].titleMatch,true);assert.equal(hits[0].messageIndex,null);
  assert.equal(hits[1].messageIndex,0);assert.equal(hits[2].source,'activity:2');
  const human=await searchChatsCooperatively(chats,{query:'Your answer to:'});
  assert.equal(human[0].chat.id,'legacy');assert.equal(human[0].messageIndex,1);assert.equal(human[0].start,0);
});

test('bounded text windows preserve earliest original UTF-16 offsets at every edge',()=>{
  const cases=[['needle','NEEDLE'],['a+b [x]','a+b [x]'],['k','K'],['s','ſ'],['𐐨','𐐀'],['😀x','😀X'],['\uD800','\uD800'],['\uDC00','\uDC00'],['😀','😀'],['q'.repeat(999)+'x','Q'.repeat(999)+'X']];
  for(const [query,actual] of cases)for(const offset of [-3,-2,-1,0,1,2,3]){
    const prefix='z'.repeat(WINDOW+offset),text=prefix+actual+' tail '+actual;
    assert.deepEqual(consume(firstTextMatchSteps(text,query)).value,findTextMatches(text,query,1)[0]??null,`${JSON.stringify(query.slice(0,20))} at ${offset}`);
  }
  // An isolated surrogate must never become a false match from a split pair.
  for(const query of ['\uD83D','\uDE00'])for(const offset of [-2,-1,0,1,2]){
    const text='z'.repeat(WINDOW+offset)+'😀'+'z'.repeat(WINDOW)+' '+query;
    assert.deepEqual(consume(firstTextMatchSteps(text,query)).value,findTextMatches(text,query,1)[0]);
  }
  let seed=89123;const random=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
  const symbols=['a','B','K','ſ','𐐀','😀','\uD800','\uDC00','[','+','\n',' '];
  for(let run=0;run<80;run++){
    const query=Array.from({length:1+random(12)},()=>symbols[random(symbols.length)]).join('');
    const text='z'.repeat(WINDOW-10+random(21))+Array.from({length:50},()=>symbols[random(symbols.length)]).join('')+query+'z'.repeat(WINDOW);
    assert.deepEqual(consume(firstTextMatchSteps(text,query)).value,findTextMatches(text,query,1)[0]??null);
  }
});

test('query truncation preserves the existing normalization of each public search API',async()=>{
  // Truncation can leave a significant trailing space. A text match normalizes
  // once; library search historically normalizes before calling the text API.
  const query='a'.repeat(999)+' b',withoutSpace='a'.repeat(999)+'x',withSpace='a'.repeat(999)+' b';
  assert.equal(findTextMatches(withoutSpace,query,1).length,0);
  for(const text of [withoutSpace,withSpace])
    assert.deepEqual(consume(firstTextMatchSteps(text,query)).value,findTextMatches(text,query,1)[0]??null);
  const chats=[chat('title',[],{title:withoutSpace}),chat('body',[message(withoutSpace)])];
  assert.deepEqual(await searchChatsCooperatively(chats,{query}),searchChats(chats,{query}));
});

test('text checkpoints bound every regex window and do not silently skip a giant message',async()=>{
  const text='z'.repeat(WINDOW*400)+' final-needle',iterator=firstTextMatchSteps(text,'final-needle');
  let count=0;for(;;){const step=iterator.next();if(step.done){assert.equal(step.value.start,text.length-12);break;}count++;assert.ok(step.value<=WINDOW+2003);}
  assert.ok(count>=399);
  let sentinel=false;const timer=nextTurn().then(()=>{sentinel=true;});
  const found=await searchChatsCooperatively([chat('large',[message(text)])],{query:'final-needle'});
  assert.equal(sentinel,true);assert.equal(found[0].start,text.length-12);await timer;
});

test('projection grouping, empty messages and hidden nested entries expose work checkpoints',async()=>{
  const many=chat('many',Array.from({length:10000},()=>message('')));
  const grouped=chat('groups',[{role:'assistant',questions:Array.from({length:10000},(_,id)=>({id:String(id),questions:[]}))}]);
  const hidden=chat('hidden',[{role:'assistant',activity:Array.from({length:10000},()=>({kind:'thinking',text:'never visible'}))}]);
  const emptyAnswers=chat('answers',[{role:'assistant',questions:[{questions:[{id:'q',question:''}],answers:{q:{answers:Array(10000).fill(null)}}}]}]);
  for(const input of [many,grouped,hidden,emptyAnswers]){
    let yielded=0;
    assert.deepEqual(await searchChatsCooperatively([input],{query:'missing'},{maxSteps:64,yieldTurn:async()=>{yielded++;}}),searchChats([input],{query:'missing'}));
    assert.ok(yielded>100,input.id);
  }
  assert.ok(consume(messageTextSteps(hidden.messages[0])).steps>=10000);
});

test('long exact legacy proofs are compared in bounded pieces and originals stay untouched',async()=>{
  const f=legacy('z'.repeat(WINDOW*100)+' final-needle');
  const original=f.answered.content,steps=questionAnswerDisplaySteps([f.asked,f.answered]);let pieces=0,projected;
  for(const step of steps){if(typeof step==='number'){assert.ok(step<=WINDOW);pieces++;}else if(step.index===1)projected=step.message;}
  assert.ok(pieces>100);assert.equal(projected.content,'Your answer to:\n'+f.body);
  assert.equal(f.answered.content,original);assert.equal(projected.questionId,'card');
  let yielded=0;
  const found=await searchChatsCooperatively([chat('legacy',[f.asked,f.answered])],{query:'Your answer to:'},{maxCharacters:WINDOW,yieldTurn:async()=>{yielded++;}});
  assert.equal(found[0].messageIndex,1);assert.ok(yielded>=100);
  for(const suffix of [' additional text','X']){
    const changed={...f.answered,content:original+suffix};
    assert.equal(questionAnswerDisplayMessages([f.asked,changed])[1],changed);
  }
});

test('cancellation is checked before traversal, during projection, and after a scheduled turn',async()=>{
  const before=new AbortController();before.abort();
  await assert.rejects(searchChatsCooperatively([chat('ignored')],{query:'x'},{signal:before.signal}),{name:'AbortError'});
  const inputs=[chat('groups',[{role:'assistant',questions:Array.from({length:5000},(_,id)=>({id:String(id)}))}]),chat('text',[message('z'.repeat(WINDOW*1000))])];
  for(const input of inputs){
    const controller=new AbortController();let turns=0;
    await assert.rejects(searchChatsCooperatively([input],{query:'missing'},{signal:controller.signal,maxSteps:8,maxCharacters:WINDOW,yieldTurn:async()=>{turns++;controller.abort();}}),{name:'AbortError'});
    assert.equal(turns,1);
  }
  const a=new AbortController(),b=new AbortController();let bTurns=0;
  const corpus=[chat('last',[message('z'.repeat(WINDOW*20)+' final-needle')])];
  const first=searchChatsCooperatively(corpus,{query:'missing'},{signal:a.signal,maxSteps:2,yieldTurn:async()=>{a.abort();}});
  const second=searchChatsCooperatively(corpus,{query:'final-needle'},{signal:b.signal,maxSteps:2,yieldTurn:async()=>{bTurns++;}});
  await assert.rejects(first,{name:'AbortError'});assert.equal((await second)[0].chat.id,'last');assert.ok(bTurns>1);
});

test('time budget yields even before character or step budgets are reached',async()=>{
  let tick=0,turns=0;
  const found=await searchChatsCooperatively([chat('time',[message('needle')])],{query:'needle'},
    {maxSteps:100000,maxCharacters:100000,maxMs:1,now:()=>tick++,yieldTurn:async()=>{turns++;}});
  assert.equal(found[0].chat.id,'time');assert.ok(turns>1);
});

test('invalid slice budgets reject rather than running without bounds',async()=>{
  for(const option of [{maxSteps:0},{maxSteps:Infinity},{maxCharacters:NaN},{maxCharacters:-1},{maxMs:Infinity},{maxMs:0}])
    await assert.rejects(searchChatsCooperatively([],{query:'x'},option),RangeError);
});
