import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {Worker} from 'node:worker_threads';
import {ChatMemorySearch} from '../desktop/chat-memory-search.mjs';

const turn=()=>new Promise(resolve=>setImmediate(resolve));

function controlledWorker(){
  const worker=new EventEmitter(),exited=Promise.withResolvers();
  const requests=[];
  let signals=0;
  worker.postMessage=request=>requests.push(request);
  worker.terminate=()=>{
    signals++;
    return exited.promise;
  };
  return {
    worker,requests,signals:()=>signals,
    reply:added=>worker.emit('message',{added}),
    exit:()=>exited.resolve(1)
  };
}

function indexer(t,{idleMs=60000,count=1}={}){
  const workers=Array.from({length:count},controlledWorker);
  let spawned=0;
  const search=new ChatMemorySearch('.',{
    idleMs,createWorker:()=>workers[spawned++].worker
  });
  t.after(async()=>{
    for(const worker of workers){
      worker.reply(0);
      worker.exit();
    }
    await search.close();
  });
  return {search,workers,spawns:()=>spawned};
}

async function finishIndexPass(search,worker){
  const result=search.sync('synthetic-chat');
  await turn();
  assert.equal(worker.requests.length,1);
  worker.reply(1);
  assert.deepEqual(await result,{added:1});
}

test('chat search waits for an active request and joins overlapping closes',async t=>{
  const {search,workers:[worker]}=indexer(t);
  const reading=search.sync('synthetic-chat');
  await turn();
  assert.equal(worker.requests.length,1);
  let completed=0;
  const first=search.close().then(()=>{completed++;});
  const second=search.close().then(()=>{completed++;});
  await turn();
  assert.equal(worker.signals(),0);
  worker.reply(1);
  assert.deepEqual(await reading,{added:1});
  await turn();
  assert.equal(worker.signals(),1);
  assert.equal(completed,0,'Worker termination is still pending');
  worker.exit();
  await Promise.all([first,second]);
  assert.equal(completed,2);
  assert.equal(worker.signals(),1);
});

test('chat search close joins a termination initiated by the idle timer',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {search,workers:[worker]}=indexer(t,{idleMs:20});
  await finishIndexPass(search,worker);
  t.mock.timers.tick(20);
  await turn();
  assert.equal(worker.signals(),1);
  let closed=false;
  const close=search.close().then(()=>{closed=true;});
  await turn();
  assert.equal(closed,false,'Idle termination is still pending');
  worker.exit();
  await close;
  assert.equal(worker.signals(),1);
});

test('chat search waits for idle worker exit before spawning a replacement',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {search,workers:[old,replacement],spawns}=indexer(t,{idleMs:20,count:2});
  await finishIndexPass(search,old);
  t.mock.timers.tick(20);
  await turn();
  assert.equal(old.signals(),1);
  const next=search.sync('synthetic-chat');
  await turn();
  const beforeExit=spawns();
  old.exit();
  await turn();
  assert.equal(replacement.requests.length,1);
  replacement.reply(2);
  assert.deepEqual(await next,{added:2});
  assert.equal(beforeExit,1,'The previous thread still owned the worker slot');
  assert.equal(spawns(),2);
});

test('chat search receives the native worker exit before close settles',async t=>{
  const thread=new Worker(
    "const {parentPort}=require('node:worker_threads');" +
    "parentPort.on('message',()=>parentPort.postMessage({added:3}));",
    {eval:true}
  );
  let exited=false;
  const exit=once(thread,'exit').then(()=>{exited=true;});
  const search=new ChatMemorySearch('.',{createWorker:()=>thread});
  t.after(async()=>{
    await search.close();
    await exit;
  });
  assert.deepEqual(await search.sync('synthetic-chat'),{added:3});
  await search.close();
  assert.equal(exited,true);
});
