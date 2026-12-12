import test from 'node:test';
import assert from 'node:assert/strict';
import fs,{mkdtemp,mkdir,readFile,readdir,rm,symlink} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {ChatUploads} from '../desktop/chat-uploads.mjs';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {AssetStore} from '../desktop/assets.mjs';

const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8QsAAAAASUVORK5CYII=';
const text=(name='synthetic.txt',body='SYNTHETIC_ATTACHMENT')=>({name,dataBase64:Buffer.from(body).toString('base64')});
const deferred=()=>{let resolve;const promise=new Promise(yes=>resolve=yes);return {promise,resolve};};
async function fixture(t){
 const root=await mkdtemp(path.join(tmpdir(),'exomina-upload-workspace-'));
 let assets,uploads;
 t.after(async()=>{await uploads?.queue;assets?.close();await rm(root,{recursive:true,force:true});});
 const dataDir=path.join(root,'data'),first=path.join(root,'first'),second=path.join(root,'second');
 for(const dir of [dataDir,first,second])await mkdir(dir);
 const settings={workspace:first};assets=new AssetStore(dataDir);await assets.init();

 const tools=new WorkspaceTools({dataDir,getSettings:()=>settings,approve:async()=>{throw Error('Uploads require no new permission request.');}});
 uploads=new ChatUploads({dataDir,assets,workspaceTools:tools});await uploads.init();

 const reopen=async()=>{const next=new ChatUploads({dataDir,assets,workspaceTools:tools});await next.init();return next;};
 const files=async workspace=>readdir(path.join(workspace,'.exomina-attachments'),{recursive:true}).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
 return {root,dataDir,first,second,settings,assets,tools,uploads,reopen,files};
}

for(const validation of [1,2]){
 test('folder switch after real target validation '+validation+' never acknowledges a misplaced attachment',async t=>{
  const f=await fixture(t),target=f.tools.target.bind(f.tools);let calls=0;
  f.tools.target=async(...args)=>{const file=await target(...args);if(++calls===validation)f.settings.workspace=f.second;return file;};
  await assert.rejects(f.uploads.put(text()),/folder changed/i);
  assert.deepEqual(Object.keys(f.uploads.records),[]);
  assert.deepEqual((await f.reopen()).records,{});
  assert.deepEqual(await f.files(f.second),[],'new folder receives no upload bytes');
  const old=await f.files(f.first);
  assert.equal(old.some(file=>file.endsWith('synthetic.txt')),false,'reject before opening the original file');
 });
}

test('an image paused in asset storage cannot silently move to the later selected folder',async t=>{
 const f=await fixture(t),put=f.assets.put.bind(f.assets),entered=deferred(),release=deferred();
 f.assets.put=async(...args)=>{const asset=await put(...args);entered.resolve();await release.promise;return asset;};
 const pending=f.uploads.put({name:'Screenshot.png',mimeType:'image/png',dataBase64:png});
 try{
  await entered.promise;f.settings.workspace=f.second;release.resolve();
  await assert.rejects(pending,/folder changed/i);
  assert.deepEqual(f.uploads.records,{});assert.deepEqual(await f.files(f.first),[]);assert.deepEqual(await f.files(f.second),[]);
 }finally{release.resolve();await pending.catch(()=>{});}
});

test('queue admission retains the submitted folder instead of using the folder at dequeue',async t=>{
 const f=await fixture(t),target=f.tools.target.bind(f.tools),entered=deferred(),release=deferred();let first=true;
 f.tools.target=async(...args)=>{const file=await target(...args);if(first){first=false;entered.resolve();await release.promise;}return file;};
 const active=f.uploads.put(text('active.txt'));active.catch(()=>{});
 try{
  await entered.promise;const queued=f.uploads.put(text('queued.txt'));queued.catch(()=>{});
  f.settings.workspace=f.second;release.resolve();
  await assert.rejects(active,/folder changed/i);await assert.rejects(queued,/folder changed/i);
  assert.deepEqual(f.uploads.records,{});assert.deepEqual(await f.files(f.second),[]);
  const explicit=await f.uploads.put(text('explicit.txt'));
  assert.equal(f.uploads.resolve([explicit.uploadId])[0].workspace,f.second);
  assert.equal(await readFile(path.join(f.second,explicit.relativePath),'utf8'),'SYNTHETIC_ATTACHMENT');
  assert.equal((await f.reopen()).resolve([explicit.uploadId])[0].workspace,f.second);
 }finally{release.resolve();await active.catch(()=>{});}
});

test('ordinary text and image uploads preserve exact bytes and truthful roots across reopening',async t=>{
 const f=await fixture(t),one=await f.uploads.put(text('Unicode.txt','Synthetic 🧪 é \u0000 suffix'));
 const two=await f.uploads.put({name:'Screenshot.png',mimeType:'image/png',dataBase64:png});
 const backend=await f.reopen(),records=backend.resolve([one.uploadId,two.uploadId]);
 assert.ok(records.every(record=>record.workspace===f.first));
 assert.equal(await readFile(path.join(f.first,one.relativePath),'utf8'),'Synthetic 🧪 é \u0000 suffix');
 assert.equal((await readFile(path.join(f.first,two.relativePath))).toString('base64'),png);
 assert.equal((await backend.input(records)).images[0].dataBase64,png);
 f.settings.workspace=f.second;assert.throws(()=>backend.resolve([one.uploadId]),/folder changed/i);
 f.settings.workspace=f.first;assert.equal(backend.resolve([one.uploadId]).length,1);
});

for(const validation of [1,2]){
 test('a destination disagreement at validation '+validation+' stops without retargeting',async t=>{
  const f=await fixture(t),target=f.tools.target.bind(f.tools);let calls=0;
  f.tools.target=async(...args)=>{const file=await target(...args);return ++calls===validation?path.join(f.second,'unexpected.txt'):file;};
  await assert.rejects(f.uploads.put(text()),/folder changed/i);
  assert.deepEqual(f.uploads.records,{});assert.deepEqual((await f.reopen()).records,{});
  assert.equal((await f.files(f.first)).some(file=>file.endsWith('synthetic.txt')),false);
  assert.deepEqual(await f.files(f.second),[]);
 });
}

test('the second real target rejection propagates once and does not poison a later explicit upload',async t=>{
 const f=await fixture(t),target=f.tools.target.bind(f.tools),failure=Error('Synthetic target rejection');let calls=0;
 f.tools.target=async(...args)=>{const file=await target(...args);if(++calls===2)throw failure;return file;};
 await assert.rejects(f.uploads.put(text()),error=>error===failure);
 assert.equal(calls,2,'no automatic retry');assert.deepEqual(f.uploads.records,{});
 const next=await f.uploads.put(text('explicit.txt'));
 assert.equal((await f.reopen()).resolve([next.uploadId])[0].workspace,f.first);
});

for(const boundary of ['open','write','close']){
 test('a folder switch at file '+boundary+' keeps successful bytes and restart metadata in the original folder',async t=>{
  const f=await fixture(t),open=fs.open;let switches=0;
  fs.open=async function(file,flags,...rest){
   const handle=await open(file,flags,...rest);
   if(flags==='wx'&&path.basename(String(file))==='late.txt'){
    const change=()=>{f.settings.workspace=f.second;switches++;};
    if(boundary==='open')change();
    else{
     const method=boundary==='write'?'writeFile':'close',original=handle[method].bind(handle);
     handle[method]=async(...args)=>{const result=await original(...args);change();return result;};
    }
   }
   return handle;
  };
  syncBuiltinESMExports();
  let attachment;
  try{attachment=await f.uploads.put(text('late.txt'));}finally{fs.open=open;syncBuiltinESMExports();}
  assert.equal(switches,1);
  assert.equal(await readFile(path.join(f.first,attachment.relativePath),'utf8'),'SYNTHETIC_ATTACHMENT');
  assert.deepEqual(await f.files(f.second),[]);
  assert.equal(f.uploads.records[attachment.uploadId].workspace,f.first);
  assert.throws(()=>f.uploads.resolve([attachment.uploadId]),/folder changed/i);
  const reopened=await f.reopen();assert.throws(()=>reopened.resolve([attachment.uploadId]),/folder changed/i);
  f.settings.workspace=f.first;assert.equal(reopened.resolve([attachment.uploadId])[0].workspace,f.first);
 });
}

for(const point of ['before replacement','after replacement']){
 test('switching folders '+point+' of the index keeps truthful publication ownership',async t=>{
  const f=await fixture(t),rename=fs.rename,index=path.join(f.dataDir,'chat-uploads.json');let replacements=0;
  fs.rename=async function(from,to){
   if(String(to)===index){
    if(point==='before replacement')f.settings.workspace=f.second;
    const result=await rename(from,to);replacements++;
    if(point==='after replacement')f.settings.workspace=f.second;
    return result;
   }
   return rename(from,to);
  };
  syncBuiltinESMExports();
  let attachment;
  try{attachment=await f.uploads.put(text());}finally{fs.rename=rename;syncBuiltinESMExports();}
  assert.equal(replacements,1);
  const saved=JSON.parse(await readFile(index,'utf8'));
  assert.equal(saved[attachment.uploadId].workspace,f.first);
  assert.equal(await readFile(path.join(f.first,attachment.relativePath),'utf8'),'SYNTHETIC_ATTACHMENT');
  const reopened=await f.reopen();assert.throws(()=>reopened.resolve([attachment.uploadId]),/folder changed/i);
  f.settings.workspace=f.first;assert.equal(reopened.resolve([attachment.uploadId]).length,1);
 });
}

test('requests admitted under different folders retain their individual queue ownership',async t=>{
 const f=await fixture(t),target=f.tools.target.bind(f.tools),entered=deferred(),release=deferred();let first=true;
 f.tools.target=async(...args)=>{const file=await target(...args);if(first){first=false;entered.resolve();await release.promise;}return file;};
 const one=f.uploads.put(text('first-folder.txt'));one.catch(()=>{});
 try{
  await entered.promise;f.settings.workspace=f.second;
  const two=f.uploads.put(text('second-folder.txt'));release.resolve();
  await assert.rejects(one,/folder changed/i);const attachment=await two;
  assert.equal((await f.reopen()).resolve([attachment.uploadId])[0].workspace,f.second);
  assert.equal(await readFile(path.join(f.second,attachment.relativePath),'utf8'),'SYNTHETIC_ATTACHMENT');
  assert.equal((await f.files(f.first)).some(file=>file.endsWith('.txt')),false);
 }finally{release.resolve();await one.catch(()=>{});}
});

test('a temporary folder visit that returns to the submitted folder need not discard the upload',async t=>{
 const f=await fixture(t),target=f.tools.target.bind(f.tools),entered=deferred(),release=deferred();let first=true;
 f.tools.target=async(...args)=>{const file=await target(...args);if(first){first=false;entered.resolve();await release.promise;}return file;};
 const pending=f.uploads.put(text());
 try{
  await entered.promise;f.settings.workspace=f.second;f.settings.workspace=f.first;release.resolve();
  const attachment=await pending;
  assert.equal((await f.reopen()).resolve([attachment.uploadId])[0].workspace,f.first);
  assert.equal(await readFile(path.join(f.first,attachment.relativePath),'utf8'),'SYNTHETIC_ATTACHMENT');
  assert.deepEqual(await f.files(f.second),[]);
 }finally{release.resolve();await pending.catch(()=>{});}
});

test('equivalent configured path spelling remains resolvable after canonical placement',async t=>{
 const f=await fixture(t);f.settings.workspace=path.join(f.first,'..','first')+path.sep;
 const attachment=await f.uploads.put(text()),reopened=await f.reopen();
 assert.equal(reopened.resolve([attachment.uploadId])[0].workspace,path.resolve(f.settings.workspace));
 assert.equal(await readFile(path.join(f.first,attachment.relativePath),'utf8'),'SYNTHETIC_ATTACHMENT');
});

test('a supported workspace alias keeps configured ownership and canonical byte placement',async t=>{
 const f=await fixture(t),alias=path.join(f.root,'alias');
 await symlink(f.first,alias,process.platform==='win32'?'junction':'dir');f.settings.workspace=alias;
 const attachment=await f.uploads.put(text()),reopened=await f.reopen();
 assert.equal(reopened.resolve([attachment.uploadId])[0].workspace,alias);
 assert.equal(await readFile(path.join(f.first,attachment.relativePath),'utf8'),'SYNTHETIC_ATTACHMENT');
 assert.equal(await readFile(path.join(alias,attachment.relativePath),'utf8'),'SYNTHETIC_ATTACHMENT');
});

for(const point of ['before replacement','after replacement']){
 test('index failure '+point+' preserves existing publication uncertainty without relabeling or retry',async t=>{
  const f=await fixture(t),seed=await f.uploads.put(text('saved.txt')),index=path.join(f.dataDir,'chat-uploads.json');
  const before=await readFile(index,'utf8'),rename=fs.rename,failure=Error('Synthetic index publication failure');let attempts=0;
  fs.rename=async function(from,to){
   if(String(to)===index){
    attempts++;f.settings.workspace=f.second;
    if(point==='after replacement')await rename(from,to);
    throw failure;
   }
   return rename(from,to);
  };
  syncBuiltinESMExports();
  try{await assert.rejects(f.uploads.put(text('uncertain.txt')),error=>error===failure);}
  finally{fs.rename=rename;syncBuiltinESMExports();}
  assert.equal(attempts,1,'publication is never automatically retried');
  const uncertain=Object.values(f.uploads.records).find(record=>record.attachment.name==='uncertain.txt');
  assert.ok(uncertain);assert.equal(uncertain.workspace,f.first);
  assert.equal(await readFile(path.join(f.first,uncertain.attachment.relativePath),'utf8'),'SYNTHETIC_ATTACHMENT');
  const saved=JSON.parse(await readFile(index,'utf8'));
  assert.equal(saved[seed.uploadId].workspace,f.first);
  if(point==='before replacement'){assert.equal(await readFile(index,'utf8'),before);assert.equal(saved[uncertain.attachment.uploadId],undefined);}
  else assert.equal(saved[uncertain.attachment.uploadId].workspace,f.first);
  const next=await f.uploads.put(text('explicit-second.txt')),reopened=await f.reopen();
  assert.equal(reopened.resolve([next.uploadId])[0].workspace,f.second);
  assert.equal(reopened.records[uncertain.attachment.uploadId].workspace,f.first,'later publication retains original ownership');
  assert.throws(()=>reopened.resolve([seed.uploadId]),/folder changed/i);
  f.settings.workspace=f.first;assert.equal(reopened.resolve([seed.uploadId,uncertain.attachment.uploadId]).length,2);
 });
}

test('discard after a late switch removes only the recorded original-folder copy',async t=>{
 const f=await fixture(t),open=fs.open;let attachment;
 fs.open=async function(file,flags,...rest){const handle=await open(file,flags,...rest);if(flags==='wx'&&path.basename(String(file))==='late.txt')f.settings.workspace=f.second;return handle;};
 syncBuiltinESMExports();
 try{attachment=await f.uploads.put(text('late.txt'));}finally{fs.open=open;syncBuiltinESMExports();}
 const newer=await f.uploads.put(text('keep.txt','SYNTHETIC_KEEP'));
 await f.uploads.discard([attachment.uploadId]);
 await assert.rejects(readFile(path.join(f.first,attachment.relativePath)),{code:'ENOENT'});
 assert.equal(await readFile(path.join(f.second,newer.relativePath),'utf8'),'SYNTHETIC_KEEP');
 const reopened=await f.reopen();assert.equal(reopened.records[attachment.uploadId],undefined);assert.equal(reopened.resolve([newer.uploadId]).length,1);
});
