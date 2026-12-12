import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fixture,textUpload,deferred,turn} from './support/upload-index-fixture.mjs';

const hasNext = backend => Object.values(backend.records)
  .some(record => record.attachment.name === 'next.txt');

for(const operation of ['put','discard']){
 test(operation+' partial index write preserves unrelated acknowledged attachments across restart',async t=>{
  const f=await fixture(t),seed=await f.seed();
  const disposable=operation==='discard'?await f.put(textUpload('discard.txt')):null;
  const before=await f.bytes(),error=f.fault('index-write',{partial:true,error:Object.assign(Error('Synthetic partial write'),{code:'ENOSPC'})});
  const request=operation==='put'?f.put(textUpload()):f.uploads.discard([disposable.uploadId]);
  await assert.rejects(request,value=>value===error);
  const after=await f.bytes();let reloaded,reopenError;
  try{reloaded=await f.reopen();}catch(error){reopenError=error.name;}
  t.diagnostic(JSON.stringify({operation,beforeBytes:Buffer.byteLength(before),afterBytes:Buffer.byteLength(after),identical:before===after,reopened:!!reloaded,reopenError:reopenError||null}));
  await f.checkSaved(seed);
  assert.equal(after,before,'last complete index must survive a partial write');
  assert.ok(reloaded);await f.checkSaved(seed,reloaded);
  assert.deepEqual(await f.temporaryFiles(),[]);
 });
 for(const point of ['index-open','index-write','index-sync','index-close','index-rename']){
  test(operation+' '+point+' failure preserves the published index and propagates its error once',async t=>{
   const f=await fixture(t),seed=await f.seed();
   const disposable=await f.put(textUpload('discard.txt'));
   const before=await f.bytes();f.events.length=0;
   const error=f.fault(point);
   await assert.rejects(operation==='put'?f.put(textUpload()):f.uploads.discard([disposable.uploadId]),value=>value===error);
   await turn();
   assert.equal(await f.bytes(),before);
   await f.checkSaved(seed,await f.reopen());
   assert.equal(f.events.filter(event=>event===point).length,1,'no automatic operation retry');
   assert.equal(f.events.includes('index-replaced'),false);
   assert.deepEqual(await f.temporaryFiles(),[]);
   if(operation==='put'){
    assert.equal(hasNext(f.uploads),point==='index-rename');
    await f.uploads.discard([disposable.uploadId]);
   } else {
    assert.ok(f.uploads.records[disposable.uploadId],'failed disposal remains retryable in memory');
    await f.put(textUpload('after-discard.txt'));
    await f.uploads.discard([disposable.uploadId]);
   }
   const later=await f.reopen();await f.checkSaved(seed,later);
   assert.throws(()=>later.resolve([disposable.uploadId]),/unavailable/);
   if(operation==='put'){
    assert.equal(hasNext(later),point==='index-rename',
     'only an uncertain replacement can carry an unsuccessful upload into a later save');
   }
  });
 }
 for(const point of ['directory-open','directory-sync','directory-close']){
  test(operation+' '+point+' failure after replacement still rejects and leaves a complete readable index',async t=>{
   const f=await fixture(t),seed=await f.seed();
   const disposable=await f.put(textUpload('discard.txt'));
   f.events.length=0;const error=f.fault(point);
   await assert.rejects(operation==='put'?f.put(textUpload()):f.uploads.discard([disposable.uploadId]),value=>value===error);
   const index=JSON.parse(await f.bytes()),reloaded=await f.reopen();
   await f.checkSaved(seed,reloaded);
   if(operation==='discard'){
    assert.equal(Object.hasOwn(index,disposable.uploadId),false);
    assert.throws(()=>reloaded.resolve([disposable.uploadId]),/unavailable/,'reopen may observe the completed post-rename cleanup');
    assert.ok(f.uploads.records[disposable.uploadId],'only this live instance retains the uncertain request');
   }
   else assert.equal(Object.values(index).filter(record=>record.attachment.name==='next.txt').length,1);
   assert.equal(f.events.filter(event=>event==='index-replaced').length,1);
   assert.equal(f.events.filter(event=>event===point).length,1);
   assert.deepEqual(await f.temporaryFiles(),[]);
   if(operation==='put')await f.uploads.discard([disposable.uploadId]);
   else {
    assert.ok(f.uploads.records[disposable.uploadId],'uncertain acknowledgement remains retryable in memory');
    await f.put(textUpload('after-discard.txt'));
    assert.ok((await f.reopen()).records[disposable.uploadId],'a later publication may restore the retryable missing-copy record');
    await assert.rejects(fs.stat(path.join(f.workspace,disposable.relativePath)),{code:'ENOENT'});
    await f.uploads.discard([disposable.uploadId]);
   }
   const later=await f.reopen();await f.checkSaved(seed,later);
   assert.throws(()=>later.resolve([disposable.uploadId]),/unavailable/);
  });
 }
}

test('a failed first partial write leaves no malformed index and allows a later explicit upload',async t=>{
 const f=await fixture(t),error=f.fault('index-write',{partial:true});
 await assert.rejects(f.put(textUpload('first.txt')),value=>value===error);
 await assert.rejects(fs.stat(f.file),{code:'ENOENT'});
 assert.deepEqual((await f.reopen()).records,{});
 const next=await f.put(textUpload('explicit.txt'));
 assert.equal((await f.reopen()).resolve([next.uploadId])[0].attachment.name,'explicit.txt');
 assert.deepEqual(await f.temporaryFiles(),[]);
});

test('the index is flushed and closed before replacement and directory acknowledgement',async t=>{
 const f=await fixture(t);await f.seed();f.events.length=0;
 const item=await f.put(textUpload());
 assert.deepEqual(f.events,['index-open','index-write','index-sync','index-close','index-rename','index-replaced','directory-open','directory-sync','directory-close']);
 assert.equal((await f.reopen()).resolve([item.uploadId])[0].attachment.name,'next.txt');
 assert.deepEqual(await f.temporaryFiles(),[]);
});

test('attachment lookup sees the prior index until replacement settles',async t=>{
 const f=await fixture(t);
 const seed=await f.seed();
 const entered=deferred(),release=deferred();
 f.fault('index-rename',{error:null,action:async()=>{
  entered.resolve();
  await release.promise;
 }});
 const pending=f.put(textUpload('awaiting-index.txt'));
 try{
  await Promise.race([entered.promise,pending]);
  const previous=[seed.text.uploadId,seed.image.uploadId];
  assert.deepEqual(Object.keys((await f.reopen()).records),previous);
  assert.deepEqual(Object.keys(f.uploads.records),previous);
  assert.equal(f.uploads.resolve(previous).length,2);
  release.resolve();
  const item=await pending;
  assert.deepEqual(Object.keys((await f.reopen()).records),[...previous,item.uploadId]);
 }finally{
  release.resolve();
  await pending.catch(()=>{});
 }
});

test('pending uploads and discards retain queue order and every unrelated acknowledged record',async t=>{
 const f=await fixture(t),seed=await f.seed(),disposable=await f.put(textUpload('discard.txt'));
 const started=deferred(),release=deferred();f.events.length=0;
 f.fault('index-write',{error:null,action:async()=>{started.resolve();await release.promise;}});
 const first=f.put(textUpload('queued-first.txt'));
 try{
  await started.promise;let settled=false;
  const remove=f.uploads.discard([disposable.uploadId]),last=f.put(textUpload('queued-last.txt'));
  last.then(()=>{settled=true;});
  await turn();assert.equal(settled,false);assert.equal(f.events.filter(event=>event==='index-write').length,1);
  release.resolve();
  const [one,,two]=await Promise.all([first,remove,last]);
  const reloaded=await f.reopen();await f.checkSaved(seed,reloaded);
  assert.equal(reloaded.resolve([one.uploadId,two.uploadId]).length,2);
  assert.throws(()=>reloaded.resolve([disposable.uploadId]),/unavailable/);
  assert.equal(f.events.filter(event=>event==='index-write').length,3);
  assert.deepEqual(await f.temporaryFiles(),[]);
 }finally{release.resolve();await first.catch(()=>{});}
});

test('a rejected queued write does not poison the next explicit request or retry itself',async t=>{
 const f=await fixture(t),seed=await f.seed(),started=deferred(),release=deferred();
 const error=f.fault('index-write',{partial:true,action:async()=>{started.resolve();await release.promise;}});
 const failedName='failed.txt',failedText='Content from the interrupted upload';
 const first=f.put(textUpload(failedName,failedText));first.catch(()=>{});
 try{
  await started.promise;const next=f.put(textUpload('explicit-next.txt'));
  release.resolve();await assert.rejects(first,value=>value===error);const item=await next;
  const reloaded=await f.reopen();
  await f.checkSaved(seed,reloaded);
  assert.equal(reloaded.resolve([item.uploadId]).length,1);
  assert.deepEqual(Object.keys(reloaded.records),[
   seed.text.uploadId,seed.image.uploadId,item.uploadId,
  ]);
  const copies=await fs.readdir(f.workspace,{recursive:true});
  const failedCopy=copies.find(file=>path.basename(file)===failedName);
  assert.ok(failedCopy);
  assert.equal(await fs.readFile(path.join(f.workspace,failedCopy),'utf8'),failedText);
  assert.equal(f.events.filter(event=>event==='index-write').length,2);
  assert.deepEqual(await f.temporaryFiles(),[]);
 }finally{release.resolve();await first.catch(()=>{});}
});

test('a post-replacement failure remains explicitly recoverable by a subsequent request',async t=>{
 const f=await fixture(t),seed=await f.seed(),error=f.fault('directory-sync');
 await assert.rejects(f.put(textUpload('uncertain.txt')),value=>value===error);
 const index=JSON.parse(await f.bytes()),uncertain=Object.values(index).find(record=>record.attachment.name==='uncertain.txt');
 assert.ok(uncertain);await f.checkSaved(seed,await f.reopen());
 const next=await f.put(textUpload('later.txt'));
 const reloaded=await f.reopen();await f.checkSaved(seed,reloaded);
 assert.equal(reloaded.resolve([uncertain.attachment.uploadId,next.uploadId]).length,2);
});

test('successful discard removes only requested copies and preserves compatible record fields',async t=>{
 const f=await fixture(t),seed=await f.seed(),disposable=await f.put(textUpload('discard.txt'));
 await f.uploads.discard([disposable.uploadId]);
 const index=JSON.parse(await f.bytes()),reloaded=await f.reopen();await f.checkSaved(seed,reloaded);
 assert.equal(Object.keys(index).length,2);
 assert.deepEqual(Object.keys(index[seed.text.uploadId]).sort(),['attachment','ownership','text','workspace']);
 assert.equal(index[seed.text.uploadId].workspace,f.workspace);
 await assert.rejects(fs.stat(path.join(f.workspace,disposable.relativePath)),{code:'ENOENT'});
 const before=await f.bytes();f.events.length=0;
 await f.uploads.discard(['missing','toString']);
 assert.equal(await f.bytes(),before);assert.deepEqual(f.events,[]);
 assert.deepEqual((await fs.readdir(f.dataDir)).filter(name=>/backup|\.tmp$/.test(name)),[]);
});

test('already malformed metadata still rejects without overwriting or silently resetting it',async t=>{
 const f=await fixture(t);await fs.writeFile(f.file,'{"synthetic":');
 await assert.rejects(f.reopen(),SyntaxError);
 assert.equal(await f.bytes(),'{"synthetic":');
});

test('normal publication also works with the native directory-sync policy',async t=>{
 const f=await fixture(t);f.nativeDirectory();
 const item=await f.put(textUpload());
 const reloaded=await f.reopen();assert.equal(reloaded.resolve([item.uploadId]).length,1);
 assert.deepEqual(await f.temporaryFiles(),[]);
});

test('an upload leaves a malformed index and the workspace untouched',async t=>{
 const f=await fixture(t);
 for(const malformed of ['null','[]']){
  await fs.writeFile(f.file,malformed);
  const reopened=await f.reopen();
  await assert.rejects(reopened.put(textUpload()),/attachment index/i);
  assert.equal(await f.bytes(),malformed);
  assert.deepEqual(await fs.readdir(f.workspace),[]);
 }
});
