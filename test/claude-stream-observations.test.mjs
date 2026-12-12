import test from 'node:test';
import assert from 'node:assert/strict';
import {ClaudeUsageActivity} from '../desktop/claude-usage-activity.mjs';
import {CLAUDE_STREAM_LIMITS, claudeStreamObservationsView} from '../desktop/claude-stream-observations.mjs';
import {RunActivity} from '../desktop/activity.mjs';
import {Store} from '../desktop/store.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import path from 'node:path';
import {ProviderManager} from '../desktop/providers.mjs';

const session_id='synthetic-session';
const initial={input_tokens:100,cache_read_input_tokens:200,cache_creation_input_tokens:50,output_tokens:0};
const start=(id='first',usage=initial)=>({type:'stream_event',session_id,event:{type:'message_start',message:{id,model:'claude-synthetic',usage}}});
const delta=usage=>({type:'stream_event',session_id,event:{type:'message_delta',usage}});
const stop=()=>({type:'stream_event',session_id,event:{type:'message_stop'}});
const result=()=>({type:'result',session_id,modelUsage:{'claude-synthetic':{inputTokens:9000,cacheReadInputTokens:8000,cacheCreationInputTokens:7000,outputTokens:6000,contextWindow:200000}}});
const mapper=()=>new ClaudeUsageActivity({turnId:'synthetic-invocation',sessionId:()=>session_id});

test('three distinct messages remain distinguishable from latest input and provider totals',()=>{
  const f=mapper();
  for(let i=1;i<=3;i++){f.observe(start('message-'+i,{...initial,input_tokens:i*100}));f.observe(delta({output_tokens:i*10}));f.observe(stop());}
  const usage=f.observe(result()),view=usage.requestObservations;
  assert.equal(usage.last.inputTokens,550);assert.equal(usage.total.inputTokens,24000);
  assert.equal(view.observed,3);assert.equal(view.omitted,0);
  assert.deepEqual(view.rows.map(row=>row.inputTokens),[350,450,550]);
  assert.deepEqual(view.rows.map(row=>row.outputTokens),[10,20,30]);
  assert.ok(view.rows.every(row=>row.stopObserved&&row.deltaObserved));
  assert.equal(Object.hasOwn(view,'totalTokens'),false,'no inferred aggregate');
});

test('delta counts replace cumulative fields, preserve absent values, and permit reported zero or decreases',()=>{
  const f=mapper();f.observe(start());f.observe(delta({output_tokens:50}));
  assert.equal(f.observe(delta({output_tokens:70})).requestObservations.rows[0].outputTokens,70);
  const row=f.observe(delta({input_tokens:0,output_tokens:12})).requestObservations.rows[0];
  assert.equal(row.inputTokens,250);assert.equal(row.outputTokens,12);
  assert.equal(row.cachedInputTokens,200);assert.equal(row.cacheWriteInputTokens,50);
});

test('duplicate current starts never increment, reset counters or reorder the observed row',()=>{
  const f=mapper();f.observe(start());f.observe(delta({output_tokens:70}));
  const duplicate=f.observe(start());
  assert.equal(duplicate.requestObservations.observed,1);
  assert.equal(duplicate.requestObservations.rows[0].outputTokens,70);
  assert.equal(duplicate.last.outputTokens,0,'existing latest-start snapshot remains separate from deduplicated retained fields');
  assert.equal(f.observe(delta({output_tokens:80})).requestObservations.rows[0].outputTokens,80);
  const stopped=f.observe(stop());assert.equal(stopped.requestObservations.rows[0].stopObserved,true);assert.equal(stopped.last.outputTokens,80);
});

test('older-ID replay detaches id-less deltas without corrupting either retained message',()=>{
  const f=mapper();f.observe(start('first'));f.observe(delta({output_tokens:10}));f.observe(stop());
  f.observe(start('second'));f.observe(delta({output_tokens:20}));
  f.observe(start('first'));const view=f.observe(delta({output_tokens:99999})).requestObservations;
  assert.equal(view.observed,2);assert.deepEqual(view.rows.map(row=>row.outputTokens),[10,20]);
  f.observe(start('third'));assert.equal(f.observe(delta({output_tokens:30})).requestObservations.rows[2].outputTokens,30);
});

test('a duplicate stopped ID cannot attach later counters or invent another stop',()=>{
  const f=mapper();f.observe(start());f.observe(stop());f.observe(start());f.observe(delta({output_tokens:999}));
  const view=f.observe(stop()).requestObservations;
  assert.equal(view.observed,1);assert.equal(view.rows[0].outputTokens,0);assert.equal(view.rows[0].deltaObserved,false);
  assert.equal(view.rows[0].stopObserved,true);
});

for(const id of [undefined,null,'','space id','newline\nid','x'.repeat(CLAUDE_STREAM_LIMITS.idLength+1),42,{}]){
  test('an unusable start ID detaches usage attribution: '+String(id).slice(0,24),()=>{
    const f=mapper();f.observe(start('first'));f.observe(delta({output_tokens:10}));
    const event=start(id);if(id===undefined)delete event.event.message.id;
    f.observe(event);const view=f.observe(delta({output_tokens:99999})).requestObservations;
    assert.equal(view.observed,1);assert.equal(view.unidentifiedStartObserved,true);
    assert.equal(view.rows[0].outputTokens,10);
  });
}

test('an absent ID is visible without retaining identifiers, content, model or arbitrary usage fields',()=>{
  const f=mapper(),event=start();delete event.event.message.id;
  event.event.message.content=[{type:'text',text:'PRIVATE_SYNTHETIC_CONTENT'}];
  event.event.message.model='PRIVATE_SYNTHETIC_MODEL';
  event.event.message.usage.secret='PRIVATE_SYNTHETIC_USAGE';
  const view=f.observe(event).requestObservations;
  assert.deepEqual(view,{format:1,observed:0,omitted:0,limitReached:false,unidentifiedStartObserved:true,rows:[]});
  assert.doesNotMatch(JSON.stringify(view),/PRIVATE|secret|model|session|messageId/);
});

test('missing and invalid usage components remain unknown instead of zero or NaN',()=>{
  const f=mapper();let row=f.observe(start('missing',{input_tokens:10})).requestObservations.rows[0];
  assert.equal(row.inputTokens,null);assert.equal(row.outputTokens,null);
  for(const invalid of [-1,1.5,Infinity,NaN,'100',Number.MAX_SAFE_INTEGER+1,null]){
    row=f.observe(delta({cache_read_input_tokens:invalid,cache_creation_input_tokens:0,output_tokens:invalid})).requestObservations.rows[0];
    assert.equal(row.inputTokens,null);assert.equal(row.outputTokens,null);
  }
  row=f.observe(delta({input_tokens:Number.MAX_SAFE_INTEGER,cache_read_input_tokens:1,cache_creation_input_tokens:0})).requestObservations.rows[0];
  assert.equal(row.inputTokens,null,'overflow is unknown');
});

test('delta-observed records an attributed delta even when it has no usable counters',()=>{
  const f=mapper();f.observe(start());
  f.observe(delta(null));
  const row=f.observe(result()).requestObservations.rows[0];
  assert.equal(row.deltaObserved,true);assert.equal(row.outputTokens,0);
});

test('only actual message_stop marks an observed stream end; results detach late deltas',()=>{
  const f=mapper();f.observe(start());f.observe(delta({output_tokens:10}));
  const resultView=f.observe(result()).requestObservations;
  assert.equal(resultView.rows[0].stopObserved,false);
  f.observe(delta({output_tokens:99999}));f.observe(stop());
  assert.deepEqual(f.observe(result()).requestObservations,resultView);
});

test('a missing prior start never creates a row from a delta, stop, assistant or result',()=>{
  const f=mapper();assert.equal(f.observe(delta({output_tokens:10})),null);assert.equal(f.observe(stop()),null);
  assert.equal(f.observe({type:'assistant',session_id,message:{id:'unstreamed',usage:initial}}),null);
  assert.equal(f.observe(result()).requestObservations,null);
});

test('foreign-session and helper streams cannot count, stop, or change the current top-level observation',()=>{
  const f=mapper();f.observe(start());f.observe(delta({output_tokens:10}));
  for(const event of [start('helper'),delta({output_tokens:9999}),stop(),result()]){
    assert.equal(f.observe({...event,parent_tool_use_id:'helper-tool'}),null);
    assert.equal(f.observe({...event,session_id:'foreign-session'}),null);
  }
  const view=f.observe(result()).requestObservations;
  assert.equal(view.observed,1);assert.equal(view.rows[0].outputTokens,10);assert.equal(view.rows[0].stopObserved,false);
});

test('32 recent snapshots retain original sequences and deduplication survives row eviction',()=>{
  const f=mapper();
  for(let i=1;i<=40;i++){f.observe(start('message-'+i));f.observe(delta({output_tokens:i}));f.observe(stop());}
  f.observe(start('message-1'));const view=f.observe(delta({output_tokens:9999})).requestObservations;
  assert.equal(view.observed,40);assert.equal(view.rows.length,32);assert.equal(view.omitted,8);
  assert.equal(view.rows[0].sequence,9);assert.equal(view.rows.at(-1).sequence,40);assert.equal(view.rows.at(-1).outputTokens,40);
  assert.equal(view.limitReached,false);
});

test('identity overflow has an explicit lower bound and cannot attribute overflow deltas to prior rows',()=>{
  const f=mapper();
  for(let i=1;i<=CLAUDE_STREAM_LIMITS.identities;i++)f.observe(start('message-'+i));
  let view=f.observe(result()).requestObservations;
  assert.equal(view.limitReached,false,'reaching capacity alone is not a rejected start');
  f.observe(start('overflow'));f.observe(delta({output_tokens:99999}));view=f.observe(stop()).requestObservations;
  assert.equal(view.limitReached,true);assert.equal(view.observed,CLAUDE_STREAM_LIMITS.identities);
  assert.equal(view.rows.at(-1).outputTokens,0);assert.equal(view.rows.at(-1).stopObserved,false);
  assert.equal(f.observations.seen.size,CLAUDE_STREAM_LIMITS.identities);
  assert.equal(f.observations.rows.length,32);
  assert.ok(Buffer.byteLength(JSON.stringify(view))<12000);
});

test('each returned snapshot is detached from later stream mutations',()=>{
  const f=mapper(),first=f.observe(start()).requestObservations;
  f.observe(delta({output_tokens:99}));f.observe(stop());f.observe(start('second'));
  assert.equal(first.observed,1);assert.equal(first.rows.length,1);
  assert.equal(first.rows[0].outputTokens,0);assert.equal(first.rows[0].stopObserved,false);
  first.rows[0].outputTokens=777;assert.equal(f.observe(result()).requestObservations.rows[0].outputTokens,99);
});

test('projection drops extra fields and rejects unknown formats, malformed order, counts and flags',()=>{
  const view=mapper().observe(start()).requestObservations;
  const payload=structuredClone(view);payload.secret='PRIVATE';payload.rows[0].id='PRIVATE';payload.rows[0].prompt='PRIVATE';
  assert.doesNotMatch(JSON.stringify(claudeStreamObservationsView(payload)),/PRIVATE|secret|prompt/);
  assert.equal(claudeStreamObservationsView(null),null);
  for(const change of [{format:2},{observed:-1},{observed:4097},{limitReached:'yes'},{unidentifiedStartObserved:0},{limitReached:true},{rows:[{...view.rows[0],stopObserved:'yes'}]},{rows:[view.rows[0],view.rows[0]]},{rows:[{...view.rows[0],sequence:2}]}])
    assert.equal(claudeStreamObservationsView({...view,...change}),null,JSON.stringify(change));
  assert.equal(claudeStreamObservationsView({...view,omitted:9999}).omitted,0,'derive omission rather than trusting saved metadata');
});

test('RunActivity replacement and real Store reopen retain bounded observations and old-history compatibility',async t=>{
  const directory=await temporaryDirectory(t,'exomina-stream-observations-');
  const store=new Store(directory,{workspace:directory,journal:true});await store.init();
  const message={id:'synthetic-reply',role:'assistant',provider:'claude',content:''};
  const chat={id:'synthetic-chat',title:'Synthetic usage',provider:'claude',messages:[message]};store.state.conversations=[chat];
  const events=[],activity=new RunActivity(message,{conversationId:chat.id,emit:event=>events.push(structuredClone(event))}),f=mapper();
  for(let i=1;i<=40;i++){activity.native(f.observe(start('private-id-'+i)));activity.native(f.observe(delta({output_tokens:i})));activity.native(f.observe(stop()));}
  activity.finish('Synthetic answer');await store.save();
  assert.equal(message.activity.filter(step=>step.native?.kind==='usage').length,1);
  assert.ok(events.some(event=>event.step.native?.requestObservations?.observed===40));
  const reopened=new Store(directory,{workspace:directory,journal:true});await reopened.init();
  const saved=reopened.conversation(chat.id).messages[0].activity[0].native;
  assert.equal(saved.requestObservations.observed,40);assert.equal(saved.requestObservations.rows.length,32);
  assert.equal(saved.requestObservations.rows.at(-1).outputTokens,40);assert.equal(saved.last.outputTokens,40);
  assert.doesNotMatch(JSON.stringify(saved),/private-id/);
  const legacy={...saved};delete legacy.requestObservations;
  assert.equal(claudeStreamObservationsView(legacy.requestObservations),null);
  assert.equal(mapper().observe(start('new-invocation')).requestObservations.observed,1,'historical reload cannot seed deduplication of a new invocation');
});

test('production Claude adapter forwards start, cumulative deltas and stop observations over synthetic pipes',{timeout:5000},async t=>{
  let manager,child;
  const directory=await temporaryDirectory(t,'exomina-stream-adapter-',{dispose:()=>manager?.close()});
  class Child extends EventEmitter {
    constructor(){super();this.stdin=new PassThrough();this.stdout=new PassThrough();this.stderr=new PassThrough();this.exitCode=null;this.signalCode=null;}
    json(value){this.stdout.write(JSON.stringify(value)+'\n');}
    finish(){this.exitCode=0;this.emit('close',0);}
    kill(){this.signalCode='SIGTERM';this.emit('close',null,'SIGTERM');}
  }
  const events=[];
  manager=new ProviderManager({dataDir:directory,workspace:directory,claudePath:process.execPath,isProviderEnabled:()=>true,
    gateway:{url:'http://127.0.0.1:1',token:'synthetic-token',script:path.join(directory,'gateway.mjs')},toolDefinitions:[],
    emit:event=>events.push(structuredClone(event)),spawnImpl:()=>child=new Child()});
  manager.adapters.clear();manager.claudeFreshAt=Date.now();
  const task=manager.run({provider:'claude',conversationId:'synthetic-chat',prompt:'Synthetic protocol fixture.'});
  while(!manager.active.get('synthetic-chat')?.claudeInput)await new Promise(resolve=>setImmediate(resolve));
  child.json({type:'system',subtype:'init',session_id});
  for(const event of [start('first'),delta({output_tokens:10}),stop(),start('second'),delta({output_tokens:15}),start('second'),delta({output_tokens:20}),stop(),{...start('helper'),parent_tool_use_id:'helper-tool'},
    {...result(),subtype:'success',result:'Synthetic result.'}])child.json(event);
  await new Promise(resolve=>setImmediate(resolve));
  child.finish();assert.equal((await task).text,'Synthetic result.');
  const snapshots=events.filter(event=>event.type==='chat.nativeActivity').map(event=>event.activity);
  const last=snapshots.at(-1);
  assert.equal(last.requestObservations.observed,2);
  assert.deepEqual(last.requestObservations.rows.map(row=>row.outputTokens),[10,20]);
  assert.ok(last.requestObservations.rows.every(row=>row.stopObserved));
  assert.ok(snapshots.every(row=>row.turnId===last.turnId&&row.threadId===session_id));
  assert.equal(last.total.inputTokens,24000);assert.equal(last.last.outputTokens,20);
  assert.equal(manager.active.size,0);
});
