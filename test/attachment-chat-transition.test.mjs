import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {attachmentFixture,file,turn} from './support/attachment-transition-fixture.mjs';

function start(f){
 f.edit('new','Initial message');
 const pending=f.render().send(),key=f.selected();
 assert.match(key,/^pending-/);assert.equal(f.sends.length,1);
 assert.deepEqual(f.sends[0].payload.attachments,[]);
 assert.equal(f.sends[0].payload.text,'Initial message');
 return {pending,key};
}
function names(f,key){return (f.attachments()[key]||[]).map(item=>item.name);}
function noOrphan(f,key){assert.equal(f.attachments()[key],undefined,'retired temporary ID has no attachments');}
function settle(f,outcome){if(outcome==='success')f.resolveSend();else f.rejectSend();}
function destination(outcome){return outcome==='success'?'created':'new';}
function released(f){assert.equal(f.uploading(),false);assert.equal(f.lock.current,false);}
function once(f,key,expected){
 assert.deepEqual(names(f,key),expected);
 const all=Object.values(f.attachments()).flat().map(item=>item.uploadId);
 assert.equal(new Set(all).size,all.length,'no duplicate destination copy');
}

for(const outcome of ['success','failure']){
 for(const delay of ['file read','host reply']){
  test(outcome+' keeps a pending-chat upload through a delayed '+delay,async t=>{
   const f=await attachmentFixture(t),{pending,key}=start(f);
   assert.equal(f.render().attachDisabled(),false,'the actual attach-button expression allows pending-chat uploads');
   const upload=f.render().add([file('follow-up.txt','Later attachment',{deferRead:delay==='file read'})]);
   if(delay==='host reply')await f.waitUpload();
   assert.equal(f.uploading(),true);
   settle(f,outcome);await pending;
   if(delay==='file read')f.reads[0].finish();
   const stored=await f.waitUpload();await f.releaseUpload(0);await upload;
   const target=destination(outcome);
   once(f,target,['follow-up.txt']);noOrphan(f,key);released(f);
   assert.equal(f.selected(),outcome==='success'?'created':null);
   assert.equal(f.sends.length,1,'finishing an upload never sends a follow-up');
   assert.equal(await readFile(path.join(f.workspace,stored.relativePath),'utf8'),'Later attachment');
   assert.equal(f.backend.resolve([stored.uploadId])[0].attachment.uploadId,stored.uploadId);
   if(outcome==='failure'){assert.equal(f.store.get('new'),'Initial message');assert.ok(f.errors.includes('Synthetic send rejection'));}
  });
 }
 for(const away of ['other',null]){
  test(outcome+' preserves upload destination after navigating '+(away||'to a new composer'),async t=>{
   const f=await attachmentFixture(t),{pending,key}=start(f);
   const upload=f.render().add([file()]);
   await f.waitUpload();
   f.navigate(away);f.edit(away||'new','Unrelated newer text');
   const elsewhere={uploadId:'unrelated',name:'elsewhere.txt',bytes:1,kind:'file'};
   f.attach(away||'new',[elsewhere]);
   settle(f,outcome);await pending;await f.releaseUpload(0);await upload;
   const target=destination(outcome);
   if(target===(away||'new'))once(f,target,['elsewhere.txt','follow-up.txt']);
   else {once(f,target,['follow-up.txt']);assert.deepEqual(names(f,away||'new'),['elsewhere.txt']);}
   noOrphan(f,key);released(f);assert.equal(f.selected(),away);
   assert.ok(f.store.get(away||'new').includes('Unrelated newer text'));
   assert.equal(f.sends.length,1);
  });
 }
 test(outcome+' keeps every file in a batch straddling the acknowledgment',async t=>{
  const f=await attachmentFixture(t),{pending,key}=start(f);
  const upload=f.render().add([file('first.txt'),file('second.txt'),file('third.txt')]);
  await f.waitUpload(0);await f.releaseUpload(0);await f.waitUpload(1);
  assert.deepEqual(names(f,key),['first.txt']);
  settle(f,outcome);await pending;
  await f.releaseUpload(1);await f.waitUpload(2);await f.releaseUpload(2);await upload;
  once(f,destination(outcome),['first.txt','second.txt','third.txt']);
  noOrphan(f,key);released(f);assert.equal(f.sends.length,1);
 });
 test(outcome+' preserves state when functional attachment updates commit later',async t=>{
  const f=await attachmentFixture(t),{pending,key}=start(f);
  const upload=f.render().add([file('first.txt'),file('second.txt')]);
  await f.waitUpload(0);f.pauseAttachmentUpdates();
  await f.releaseUpload(0);await f.waitUpload(1);
  settle(f,outcome);await pending;
  await f.releaseUpload(1);await upload;
  f.flushAttachmentUpdates();
  once(f,destination(outcome),['first.txt','second.txt']);noOrphan(f,key);released(f);
 });
}

for(const entry of ['picker','drop','paste']){
 test('actual '+entry+' callback keeps its file through chat confirmation',async t=>{
  const f=await attachmentFixture(t),{pending,key}=start(f),input=file(entry+'.txt'),view=f.render();
  let prevented=0;
  if(entry==='picker'){
   const target={files:[input],value:'chosen'};view.pick({target});assert.equal(target.value,'');
  }else if(entry==='drop')view.drop({preventDefault:()=>prevented++,dataTransfer:{files:[input]}});
  else view.paste({preventDefault:()=>prevented++,currentTarget:{value:'',selectionStart:0,selectionEnd:0},clipboardData:{files:[input],getData:()=>''}});
  await f.waitUpload();f.resolveSend();await pending;await f.releaseUpload(0);
  await turn();
  once(f,'created',[entry+'.txt']);noOrphan(f,key);released(f);
  assert.equal(prevented,entry==='picker'?0:1);assert.equal(f.sends.length,1);
 });
}

test('a reply failure after transition keeps completed files and releases upload controls',async t=>{
 const f=await attachmentFixture(t),{pending,key}=start(f);
 const upload=f.render().add([file('first.txt'),file('second.txt')]);
 await f.waitUpload(0);await f.releaseUpload(0);await f.waitUpload(1);
 f.resolveSend();await pending;f.rejectUpload(1);await upload;
 once(f,'created',['first.txt']);noOrphan(f,key);released(f);
 assert.deepEqual(f.errors,['Synthetic upload reply failure']);assert.equal(f.sends.length,1);
});

test('a later file-read failure keeps the acknowledged batch files after recovery',async t=>{
 const f=await attachmentFixture(t),{pending,key}=start(f);
 const upload=f.render().add([file('first.txt'),file('second.txt'),file('third.txt','bad',{readFailure:true,deferRead:true})]);
 await f.waitUpload(0);await f.releaseUpload(0);await f.waitUpload(1);
 f.rejectSend();await pending;await f.releaseUpload(1);await turn();
 f.reads[2].finish();await upload;
 once(f,'new',['first.txt','second.txt']);noOrphan(f,key);released(f);
 assert.ok(f.errors.includes('Could not read third.txt.'));assert.equal(f.uploads.length,2);
 assert.equal(f.sends.length,1);
});

test('upload started in another chat is not rebound by an unrelated send acknowledgment',async t=>{
 const f=await attachmentFixture(t),{pending,key}=start(f);
 f.navigate('other');const upload=f.render().add([file('other.txt')]);await f.waitUpload();
 f.resolveSend();await pending;await f.releaseUpload(0);await upload;
 once(f,'other',['other.txt']);assert.deepEqual(names(f,'created'),[]);noOrphan(f,key);
 assert.equal(f.selected(),'other');released(f);
});

test('temporary-chat navigation does not take ownership of a public-chat upload',async t=>{
 const f=await attachmentFixture(t),{pending,key}=start(f);
 const upload=f.render().add([file()]);await f.waitUpload();
 f.navigate(null);f.edit('new-private','Private draft');
 await f.render({isPrivate:true}).add([file('private.txt')]);
 f.resolveSend();await pending;await f.releaseUpload(0);await upload;
 once(f,'created',['follow-up.txt']);noOrphan(f,key);
 assert.equal(f.store.get('new-private'),'Private draft');assert.equal(f.attachments()['new-private'],undefined);
 assert.equal(f.uploads.length,1);assert.equal(f.selected(),null);released(f);
});

test('upload and send overlap are excluded, then an explicit follow-up uses the recovered file',async t=>{
 const f=await attachmentFixture(t),{pending,key}=start(f);
 const upload=f.render().add([file()]);await f.waitUpload();
 await f.render().add([file('duplicate.txt')]);await f.render().send();
 assert.equal(f.uploads.length,1);assert.equal(f.sends.length,1);
 f.resolveSend();await pending;
 f.edit('created','Follow-up question');
 await f.render({running:true}).send();assert.equal(f.sends.length,1,'send remains blocked while uploading');
 const stored=await f.releaseUpload(0);await upload;
 const followup=f.render({running:true}).send();
 assert.equal(f.sends.length,2);
 assert.deepEqual(f.sends[1].payload.attachments,[stored.uploadId]);
 assert.equal(f.sends[1].payload.conversationId,'created');
 assert.equal(f.sends[1].payload.text,'Follow-up question');
 f.resolveSend(1);await followup;assert.deepEqual(names(f,'created'),[]);noOrphan(f,key);released(f);
});

test('a fully completed upload is migrated even after its operation lock has cleared',async t=>{
 const f=await attachmentFixture(t),{pending,key}=start(f),upload=f.render().add([file()]);
 await f.waitUpload();f.pauseAttachmentUpdates();await f.releaseUpload(0);await upload;released(f);
 f.resolveSend();await pending;f.flushAttachmentUpdates();
 once(f,'created',['follow-up.txt']);noOrphan(f,key);
});

for(const outcome of ['success','failure']){
 test(outcome+' preserves selection order across completed and active upload batches',async t=>{
  const f=await attachmentFixture(t),{pending,key}=start(f);
  f.pauseAttachmentUpdates();
  const first=f.render().add([file('earlier-batch.txt')]);
  await f.waitUpload(0);await f.releaseUpload(0);await first;released(f);
  const second=f.render().add([file('later-batch-first.txt'),file('later-batch-last.txt')]);
  await f.waitUpload(1);await f.releaseUpload(1);await f.waitUpload(2);
  settle(f,outcome);await pending;
  await f.releaseUpload(2);await second;f.flushAttachmentUpdates();
  once(f,destination(outcome),['earlier-batch.txt','later-batch-first.txt','later-batch-last.txt']);
  noOrphan(f,key);released(f);assert.equal(f.sends.length,1);
 });
}

test('ordinary existing-chat upload stays with its origin across navigation',async t=>{
 const f=await attachmentFixture(t,{id:'origin'}),upload=f.render().add([file()]);
 await f.waitUpload();f.navigate('other');await f.releaseUpload(0);await upload;
 once(f,'origin',['follow-up.txt']);assert.equal(f.attachments().other,undefined);released(f);
 assert.equal(f.sends.length,0);assert.equal(f.selected(),'other');
});

test('normal uploads retain count/size validation and desktop/private boundaries',async t=>{
 const f=await attachmentFixture(t);
 for(const input of [[file('empty.txt','')],Array.from({length:11},()=>file()),[file('large.txt','x',{size:21*1024*1024})]]){
  await f.render().add(input);
 }
 assert.equal(f.errors.length,3);assert.equal(f.reads.length,0);assert.equal(f.uploads.length,0);
 await f.render({isPrivate:true}).add([file()]);await f.render({isDesktop:false}).add([file()]);
 assert.equal(f.reads.length,0);released(f);
});

test('the real image backend keeps original pixels through a pending-chat transition',async t=>{
 const f=await attachmentFixture(t),{pending,key}=start(f);
 const pixels=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8QsAAAAASUVORK5CYII=','base64');
 const upload=f.render().add([file('Screenshot.png',pixels)]);const stored=await f.waitUpload();
 f.resolveSend();await pending;await f.releaseUpload(0);await upload;
 once(f,'created',['Screenshot.png']);noOrphan(f,key);
 const input=await f.backend.input(f.backend.resolve([stored.uploadId]));
 assert.equal(input.images[0].dataBase64,pixels.toString('base64'));released(f);
});
