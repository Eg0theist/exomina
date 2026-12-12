import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,open,readFile,writeFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {durableReplace} from '../desktop/durable-state.mjs';
import {appendJournal,startJournal,readJournal,readLibrary,JOURNAL} from '../desktop/state-journal.mjs';
import {Store} from '../desktop/store.mjs';

async function fixture(t){
  const dir=await mkdtemp(path.join(tmpdir(),'exomina-complete-writes-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const probe=await open(path.join(dir,'probe'),'w');
  const prototype=Object.getPrototypeOf(probe);await probe.close();
  return {dir,prototype};
}
// Change only the I/O completion contract. Every admitted prefix is written by
// the original FileHandle to the real temporary file; no storage module is mocked.
function interceptWrites(t,prototype,effect){
  const original=prototype.write;
  return t.mock.method(prototype,'write',function(data,offset,length,position){
    const buffer=typeof data==='string'?Buffer.from(data,typeof length==='string'?length:'utf8'):data;
    const start=typeof data==='string'?0:(offset??0);
    const count=typeof data==='string'?buffer.length:(length??(buffer.length-start));
    const filePosition=typeof data==='string'?(offset??null):(position??null);
    return effect({handle:this,buffer,offset:start,length:count,position:filePosition,
      write:bytes=>original.call(this,buffer,start,bytes,filePosition)});
  });
}
const content='Byte fidelity: café, 漢字, 🧪, e\u0301, \u0000, end.';
const state=body=>({settings:{provider:'codex'},conversations:[{id:'chat',messages:[{id:'m',role:'user',content:body}]}]});
const saved=value=>JSON.parse(JSON.stringify(value));
async function seed(dir,journal){
  const store=new Store(dir,{journal,workspace:path.join(dir,'workspace')});await store.init();
  store.state.conversations=state('Earlier acknowledged message').conversations;
  await store.save();return store;
}
async function reopen(dir,journal){const store=new Store(dir,{journal});await store.init();return store;}
const turn=()=>new Promise(resolve=>setImmediate(resolve));

// These four regressions were executed before changing either runtime module.
test('chunked durable replacement completes every UTF-8 byte after repeated short writes',async t=>{
  const {dir,prototype}=await fixture(t),file=path.join(dir,'state.json');
  const chunks=['{"start":',JSON.stringify(content),',"end":true}'];let calls=0;
  interceptWrites(t,prototype,request=>{calls++;return request.write(Math.min(3,request.length));});
  await durableReplace(file,chunks);
  assert.deepEqual(await readFile(file),Buffer.from(chunks.join('')));
  assert.ok(calls>chunks.length,'each chunk required continuation');
});

test('journal append completes a checksummed line after repeated short writes',async t=>{
  const {dir,prototype}=await fixture(t),file=path.join(dir,JOURNAL);
  await startJournal(dir,{base:'synthetic-base'});const headerBytes=(await readFile(file)).length;let calls=0;
  const op=JSON.stringify(['top','value',content]);
  interceptWrites(t,prototype,request=>{calls++;return request.write(Math.min(7,request.length));});
  const bytes=await appendJournal(file,[op]),journal=await readJournal(file);
  assert.equal(journal.damaged,false);assert.deepEqual(journal.batches,[[JSON.parse(op)]]);
  assert.equal(bytes,(await readFile(file)).length-headerBytes,'reported bytes equal the full appended line');
  assert.ok(calls>1,'one line required continuation');
});

for(const journal of [false,true]){
  const mode=journal?'journal':'snapshot';
  test('Store save acknowledges only reopenable work after short '+mode+' writes',async t=>{
    const {dir,prototype}=await fixture(t),store=await seed(dir,journal);
    store.state.conversations[0].messages.push({id:'new',role:'assistant',content});
    let calls=0;interceptWrites(t,prototype,request=>{calls++;return request.write(Math.min(17,request.length));});
    await store.save();await store.queue;
    const expected=saved(store.state),opened=await reopen(dir,journal);
    assert.deepEqual(saved(opened.state),expected,'a successful save must survive reopening');
    assert.deepEqual(await readLibrary(dir),expected);
    assert.ok(calls>1);
  });

  test('Store '+mode+' acknowledgement waits for the remaining bytes and flush',{timeout:10000},async t=>{
    const {dir,prototype}=await fixture(t),store=await seed(dir,journal);
    const before=saved(store.state),remainder=Promise.withResolvers(),releaseRemainder=Promise.withResolvers();
    const flush=Promise.withResolvers(),releaseFlush=Promise.withResolvers();
    t.after(()=>{releaseRemainder.resolve();releaseFlush.resolve();});
    const sync=prototype.sync;let calls=0,target,settled=false,syncs=0;
    interceptWrites(t,prototype,async request=>{
      target=request.handle;calls++;
      if(calls===1)return request.write(3);
      if(calls===2){remainder.resolve();await releaseRemainder.promise;}
      return request.write(request.length);
    });
    t.mock.method(prototype,'sync',async function(){
      if(this===target){syncs++;flush.resolve();await releaseFlush.promise;}
      return sync.call(this);
    });
    store.state.conversations[0].messages.push({id:'new',role:'assistant',content});
    const pending=store.save();pending.then(()=>{settled=true;},()=>{settled=true;});
    try{
      await remainder.promise;await turn();
      assert.equal(settled,false);assert.equal(syncs,0,'no flush before the final bytes');
      assert.deepEqual(await readLibrary(dir),before,'earlier generation remains readable while bytes are pending');
      releaseRemainder.resolve();await flush.promise;await turn();assert.equal(settled,false,'flush is part of the acknowledgement');
      releaseFlush.resolve();await pending;await store.queue;
      assert.deepEqual(saved((await reopen(dir,journal)).state),saved(store.state));
    }finally{releaseRemainder.resolve();releaseFlush.resolve();await pending.catch(()=>{});}
  });

  for(const fault of ['zero','ENOSPC','EIO','sync']){
    test('Store '+mode+' rejects '+fault+' without losing acknowledged work; explicit save recovers',async t=>{
      const {dir,prototype}=await fixture(t),store=await seed(dir,journal);
      // Keep a previous complete journal batch, as well as its original snapshot.
      store.state.conversations[0].messages.push({id:'acknowledged',role:'assistant',content:'Second acknowledged message'});
      await store.save();await store.queue;
      const before=saved(store.state),file=path.join(dir,'state.json'),snapshot=await readFile(file);
      const failure=Object.assign(Error('Injected '+fault),{code:fault==='sync'?'EIO':fault});
      let calls=0,syncs=0,target;
      const writes=interceptWrites(t,prototype,request=>{
        target=request.handle;calls++;
        if(fault==='sync')return request.write(request.length);
        if(calls===1)return request.write(3);
        if(fault==='zero')return {bytesWritten:0,buffer:request.buffer};
        throw failure;
      });
      const sync=prototype.sync;
      const flushes=t.mock.method(prototype,'sync',function(){
        if(this===target){syncs++;if(fault==='sync')throw failure;}
        return sync.call(this);
      });
      store.state.conversations[0].messages.push({id:'unacknowledged',role:'user',content});
      await assert.rejects(store.save(),error=>fault==='zero'?error.code==='EIO':error===failure);
      await store.queue.catch(()=>{});await turn();
      assert.equal(calls,fault==='sync'?1:2,'a rejected or stalled write is not retried');
      assert.equal(syncs,fault==='sync'?1:0);
      assert.deepEqual(await readFile(file),snapshot,'no damaged snapshot replaces the acknowledged generation');
      const fromDisk=await readLibrary(dir);
      if(fault!=='sync'||!journal)assert.deepEqual(fromDisk,before,'all earlier acknowledgements remain readable');
      else assert.deepEqual(fromDisk,saved(store.state),'flush failure may still leave a readable but unacknowledged journal line');
      assert.deepEqual((await readdir(dir)).filter(name=>/^state\..*\.tmp$/.test(name)),[]);
      writes.mock.restore();flushes.mock.restore();
      await store.save();await store.queue;
      const recovered=await reopen(dir,journal);
      assert.deepEqual(saved(recovered.state),saved(store.state));
      assert.deepEqual(await readLibrary(dir),saved(store.state));
      assert.equal(recovered.state.conversations[0].messages.filter(message=>message.id==='unacknowledged').length,1);
    });
  }
}

test('empty snapshot chunks do not issue a write or disturb surrounding UTF-8 chunks',async t=>{
  const {dir,prototype}=await fixture(t),file=path.join(dir,'state.json');
  const chunks=['','{"value":','',JSON.stringify(content),'','}'];let calls=0;
  interceptWrites(t,prototype,request=>{calls++;assert.ok(request.length>0);return request.write(request.length);});
  await durableReplace(file,chunks);
  assert.deepEqual(await readFile(file),Buffer.from(chunks.join('')));assert.equal(calls,3);
});

test('unsupported snapshot chunks reject instead of silently replacing acknowledged bytes',async t=>{
  const {dir}=await fixture(t),file=path.join(dir,'state.json'),before=JSON.stringify(state('Preserved'));
  await writeFile(file,before);
  await assert.rejects(durableReplace(file,[23]),TypeError);
  assert.equal(await readFile(file,'utf8'),before);
  assert.deepEqual((await readdir(dir)).filter(name=>/^state\..*\.tmp$/.test(name)),[]);
});

for(const invalid of [-1,0.5,Number.NaN,Number.POSITIVE_INFINITY,'1',1000000]){
  test('invalid reported write progress '+String(invalid)+' rejects without publishing the replacement',async t=>{
    const {dir,prototype}=await fixture(t),file=path.join(dir,'state.json'),before=JSON.stringify(state('Preserved'));
    await writeFile(file,before);let calls=0;
    interceptWrites(t,prototype,request=>{calls++;return {bytesWritten:invalid,buffer:request.buffer};});
    await assert.rejects(durableReplace(file,['{"replacement":true}']),{code:'EIO'});
    assert.equal(calls,1);assert.equal(await readFile(file,'utf8'),before);
    assert.deepEqual((await readdir(dir)).filter(name=>/^state\..*\.tmp$/.test(name)),[]);
  });
}
