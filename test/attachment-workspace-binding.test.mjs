import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fixture as baseFixture,png,textUpload,deferred} from './support/upload-disposal-fixture.mjs';

const linkType=process.platform==='win32'?'junction':'dir';
async function fixture(t,{alias=false}={}){
 const f=await baseFixture(t),first=f.workspace,second=path.join(f.root,'second'),selected=alias?path.join(f.root,'selected'):first;
 await fs.mkdir(second);
 if(alias)await fs.symlink(first,selected,linkType);
 f.settings.workspace=selected;
 return {...f,first,second,selected,
  async redirect(){await fs.unlink(selected);await fs.symlink(second,selected,linkType);},
  async replace(){const old=path.join(f.root,'old-first');await fs.rename(first,old);await fs.mkdir(first);return old;},
 };
}
const image={name:'synthetic.png',mimeType:'image/png',dataBase64:png};
const noRecord=async f=>{assert.deepEqual(f.uploads.records,{});assert.deepEqual((await f.reopen()).records,{});};
const absentCopy=async folder=>assert.equal((await fs.readdir(folder,{recursive:true})).some(file=>String(file).endsWith('synthetic.png')),false);
const changed=/folder changed|workspace changed|attachment.*changed|reattach|attach.*again/i;

for(const alias of [true,false]){
 test((alias?'alias retargeting':'same-path directory replacement')+' during image storage rejects before copying into a changed project',async t=>{
  const f=await fixture(t,{alias}),put=f.assets.put.bind(f.assets);
  f.assets.put=async(...args)=>{const asset=await put(...args);if(alias)await f.redirect();else await f.replace();return asset;};
  await assert.rejects(f.put(image),changed);await noRecord(f);await absentCopy(alias?f.second:f.first);
 });
}

for(const when of ['before input','during image read']){
 test('alias retargeting '+when+' prevents returning prepared attachment input',async t=>{
  const f=await fixture(t,{alias:true}),attachment=await f.put(when==='before input'?textUpload():image),records=f.uploads.resolve([attachment.uploadId]);
  if(when==='before input')await f.redirect();
  else {const get=f.assets.get.bind(f.assets);f.assets.get=async(...args)=>{const asset=await get(...args);await f.redirect();return asset;};}
  await assert.rejects(f.uploads.input(records),changed);
  assert.ok(f.uploads.records[attachment.uploadId],'delivery rejection retains the selected copy and record');
 });
}

test('moving the original attachment container into a replacement workspace before publication cannot acknowledge another root',async t=>{
 const f=await fixture(t);let swaps=0;
 f.hook('open',async(real,file,flags,...rest)=>{
  const handle=await real(file,flags,...rest);
  if(flags==='wx'&&path.basename(String(file))===image.name){
   const close=handle.close.bind(handle);
   handle.close=async()=>{await close();if(swaps++)return;const old=await f.replace();await fs.rename(path.join(old,'.exomina-attachments'),path.join(f.first,'.exomina-attachments'));};
  }
  return handle;
 });
 await assert.rejects(f.put(image),changed);assert.equal(swaps,1);await noRecord(f);
});

for(const alias of [false,true]){
 test('stable '+(alias?'alias':'plain folder')+' yields exact supplied bytes and canonical handoff paths through reopen',async t=>{
  const f=await fixture(t,{alias}),a=await f.put(textUpload('notes.txt','SYNTHETIC_TEXT_🧪')),b=await f.put(image);
  const reopened=await f.reopen(),input=await reopened.input(reopened.resolve([a.uploadId,b.uploadId]));
  assert.match(input.context,/SYNTHETIC_TEXT_🧪/);assert.equal(input.images[0].dataBase64,png);
  assert.deepEqual(input.files,[{path:path.join(f.first,a.relativePath),name:a.name},{path:path.join(f.first,b.relativePath),name:b.name}]);
  const sections=input.context.split('\n').filter(line=>line.startsWith('{')).map(line=>JSON.parse(line));
  assert.deepEqual(sections.map(row=>row.path),input.files.map(row=>row.path));
  if(alias){await f.redirect();for(const file of input.files)assert.equal((await fs.realpath(file.path)),file.path,'prepared provider paths stay at original root');}
 });
}

for(const when of ['before input','during image read']){
 test('configured folder switch '+when+' invalidates a selection made by resolve',async t=>{
  const f=await fixture(t),a=await f.put(image),records=f.uploads.resolve([a.uploadId]);
  if(when==='before input')f.settings.workspace=f.second;
  else {const get=f.assets.get.bind(f.assets);f.assets.get=async(...args)=>{const result=await get(...args);f.settings.workspace=f.second;return result;};}
  await assert.rejects(f.uploads.input(records),changed);
 });
}

test('plain same-path root replacement rejects input even when original copies are moved into it',async t=>{
 const f=await fixture(t),a=await f.put(textUpload()),records=f.uploads.resolve([a.uploadId]),old=await f.replace();
 await fs.rename(path.join(old,'.exomina-attachments'),path.join(f.first,'.exomina-attachments'));
 await assert.rejects(f.uploads.input(records),changed);
});

test('a newly private root rejects input before image lookup',async t=>{
 const f=await fixture(t),a=await f.put(image),records=f.uploads.resolve([a.uploadId]);let reads=0;
 f.tools.privateDirs.push(f.first);f.assets.get=async()=>{reads++;throw Error('should not read');};
 await assert.rejects(f.uploads.input(records),/account stores|app data/);assert.equal(reads,0);
});

test('identity availability downgrade cannot weaken an acknowledged root binding',async t=>{
 const f=await fixture(t),a=await f.put(textUpload()),records=f.uploads.resolve([a.uploadId]);
 assert.ok(records[0].ownership.root,'this fixture has stable directory identity');
 f.hook('lstat',async(real,file,...rest)=>{
  const info=await real(file,...rest);
  return String(file)===f.first?Object.assign(Object.create(info),{ino:0n,birthtimeNs:0n}):info;
 });
 await assert.rejects(f.uploads.input(records),changed);
});

test('records originally captured without useful root identity retain canonical-path compatibility',async t=>{
 const f=await fixture(t);
 f.hook('lstat',async(real,file,...rest)=>{
  const info=await real(file,...rest);
  return String(file)===f.first?Object.assign(Object.create(info),{ino:0n,birthtimeNs:0n}):info;
 });
 const a=await f.put(textUpload()),reopened=await f.reopen(),records=reopened.resolve([a.uploadId]);
 assert.equal(records[0].ownership.root,null);
 const input=await reopened.input(records);assert.match(input.context,/SYNTHETIC_UPLOAD/);
 assert.deepEqual(input.files,[{path:path.join(f.first,a.relativePath),name:a.name}]);
});

test('ordinary legacy records remain usable with an explicit limited plain-path contract',async t=>{
 const f=await fixture(t),a=await f.put(textUpload());delete f.uploads.records[a.uploadId].ownership;
 const input=await f.uploads.input(f.uploads.resolve([a.uploadId]));assert.match(input.context,/SYNTHETIC_UPLOAD/);
 assert.deepEqual(input.files,[{path:path.join(f.first,a.relativePath),name:a.name}]);
});

test('legacy aliases without historical binding require reattachment instead of guessing a root',async t=>{
 const f=await fixture(t,{alias:true}),a=await f.put(textUpload());delete f.uploads.records[a.uploadId].ownership;
 await assert.rejects(f.uploads.input(f.uploads.resolve([a.uploadId])),changed);
});

for(const mutate of [
 record=>{record.ownership.version=99;},
 record=>{record.ownership.workspace='relative-folder';},
 record=>{record.ownership.workspace=record.workspace+'-other';},
 record=>{record.ownership.root={dev:'0',ino:'bad',birthtimeNs:'1'};},
 record=>{record.attachment.relativePath='../other.txt';},
]){
 test('malformed placement or ownership cannot downgrade into legacy delivery: '+String(mutate),async t=>{
  const f=await fixture(t),a=await f.put(textUpload());mutate(f.uploads.records[a.uploadId]);
  await assert.rejects(f.uploads.input(f.uploads.resolve([a.uploadId])),/invalid|changed|again|metadata/i);
 });
}

test('an invalid member prevents every image lookup and no partial preparation is returned',async t=>{
 const f=await fixture(t),one=await f.put(image),two=await f.put(textUpload()),records=f.uploads.resolve([one.uploadId,two.uploadId]);
 records[1].ownership.workspace=f.second;let reads=0;
 const get=f.assets.get.bind(f.assets);f.assets.get=async(...args)=>{reads++;return get(...args);};
 await assert.rejects(f.uploads.input(records),/invalid|changed|again|metadata/i);assert.equal(reads,0);
});

test('input snapshots cached text and placement before asynchronous image lookup',async t=>{
 const f=await fixture(t),one=await f.put(image),two=await f.put(textUpload('notes.txt','ADMITTED_TEXT')),records=f.uploads.resolve([one.uploadId,two.uploadId]);
 const get=f.assets.get.bind(f.assets);f.assets.get=async(...args)=>{records[1].text='LATER_MUTATED_TEXT';records[1].attachment.name='later.txt';return get(...args);};
 const input=await f.uploads.input(records);assert.match(input.context,/ADMITTED_TEXT/);assert.doesNotMatch(input.context,/LATER_MUTATED_TEXT/);
 assert.equal(input.files[1].name,'notes.txt');
});

test('failed alias upload permits a fresh explicit retry at the newly selected project',async t=>{
 const f=await fixture(t,{alias:true}),put=f.assets.put.bind(f.assets);let redirect=true;
 f.assets.put=async(...args)=>{const result=await put(...args);if(redirect){redirect=false;await f.redirect();}return result;};
 await assert.rejects(f.put(image),changed);await noRecord(f);
 const a=await f.put(textUpload()),reopened=await f.reopen(),input=await reopened.input(reopened.resolve([a.uploadId]));
 assert.deepEqual(input.files,[{path:path.join(f.second,a.relativePath),name:a.name}]);
 assert.equal(await fs.readFile(input.files[0].path,'utf8'),'SYNTHETIC_UPLOAD');
});

test('empty input retains normal text-only operation without touching a missing workspace',async t=>{
 const f=await fixture(t);f.settings.workspace=path.join(f.root,'missing');
 assert.deepEqual(await f.uploads.input([]),{images:[],files:[],context:''});
});

test('input enforces its own bounded batch even when called after resolve',async t=>{
 const f=await fixture(t),a=await f.put(textUpload()),records=f.uploads.resolve([a.uploadId]);
 await assert.rejects(f.uploads.input(Array(11).fill(records[0])),/10 files/);
});

test('queued uploads start root capture before dequeue and reject an alias retargeting while they wait',async t=>{
 const f=await fixture(t,{alias:true}),entered=deferred(),release=deferred(),captured=deferred(),captureRelease=deferred(),put=f.assets.put.bind(f.assets);
 f.assets.put=async(...args)=>{const asset=await put(...args);entered.resolve();await release.promise;return asset;};
 const active=f.put(image);active.catch(()=>{});let queued;
 try{
  await entered.promise;
  f.hook('lstat',async(real,file,...args)=>{const info=await real(file,...args);if(String(file)===f.first){captured.resolve();await captureRelease.promise;}return info;});
  queued=f.put(textUpload('queued.txt'));queued.catch(()=>{});
  let timer;try{await Promise.race([captured.promise,new Promise((_resolve,reject)=>{timer=setTimeout(()=>reject(Error('Queued admission never captured its workspace while waiting')),1500);})]);}finally{clearTimeout(timer);}
  await f.redirect();captureRelease.resolve();release.resolve();
  await assert.rejects(active,changed);await assert.rejects(queued,changed);await noRecord(f);
  assert.deepEqual(await fs.readdir(f.second),[]);
 }finally{captureRelease.resolve();release.resolve();await active.catch(()=>{});await queued?.catch(()=>{});}
});

test('a queued root-capture rejection is handled while the first request remains pending',async t=>{
 const f=await fixture(t),entered=deferred(),release=deferred(),put=f.assets.put.bind(f.assets);
 f.assets.put=async(...args)=>{const asset=await put(...args);entered.resolve();await release.promise;return asset;};
 const active=f.put(image);active.catch(()=>{});let queued;
 try{
  await entered.promise;f.settings.workspace=path.join(f.root,'missing');
  queued=f.put(textUpload());queued.catch(()=>{});
  // A separate real filesystem operation lets the capture reject before dequeue.
  await fs.readdir(f.root);await new Promise(resolve=>setTimeout(resolve,20));
  release.resolve();await assert.rejects(active,changed);await assert.rejects(queued,{code:'ENOENT'});
  f.settings.workspace=f.first;const next=await f.put(textUpload('retry.txt'));
  assert.equal((await f.reopen()).resolve([next.uploadId]).length,1);
 }finally{release.resolve();await active.catch(()=>{});await queued?.catch(()=>{});}
});

test('redirected attachment parents reject instead of producing a linked provider path',async t=>{
 const f=await fixture(t),a=await f.put(textUpload()),records=f.uploads.resolve([a.uploadId]);
 const container=path.join(f.first,'.exomina-attachments'),elsewhere=path.join(f.root,'moved-attachments');
 await fs.rename(container,elsewhere);await fs.symlink(elsewhere,container,linkType);
 await assert.rejects(f.uploads.input(records),/changed|outside|again|link/i);
});

test('ordinary project edits do not invalidate the stable root directory identity',async t=>{
 const f=await fixture(t),a=await f.put(textUpload()),records=f.uploads.resolve([a.uploadId]);
 await fs.writeFile(path.join(f.first,'work.txt'),'SYNTHETIC_ADDED_WORK');
 const input=await f.uploads.input(records);assert.equal(input.files.length,1);
});

test('resolve applies the shared platform-aware path policy without unconditional case folding',async t=>{
 const f=await fixture(t),a=await f.put(textUpload()),original=Object.getOwnPropertyDescriptor(process,'platform');
 try{
  Object.defineProperty(process,'platform',{...original,value:'linux'});
  f.settings.workspace=f.first.toUpperCase();
  assert.throws(()=>f.uploads.resolve([a.uploadId]),/folder changed/i);
  Object.defineProperty(process,'platform',{...original,value:'win32'});
  assert.equal(f.uploads.resolve([a.uploadId]).length,1);
 }finally{Object.defineProperty(process,'platform',original);}
});

for(const name of ['con.'+'a'.repeat(156),'a'.repeat(159)+'.txt','a'.repeat(159)+' .txt']){
 test('normalized filename remains usable through publication and preparation: '+name.slice(0,12),async t=>{
  const f=await fixture(t),a=await f.put(textUpload(name));
  assert.ok(a.name.length<=160);assert.doesNotMatch(a.name,/[. ]$/);
  const reloaded=await f.reopen(),input=await reloaded.input(reloaded.resolve([a.uploadId]));
  assert.deepEqual(input.files,[{path:path.join(f.first,a.relativePath),name:a.name}]);
  assert.equal(await fs.readFile(input.files[0].path,'utf8'),'SYNTHETIC_UPLOAD');
 });
}

test('previously generated oversized reserved-name prefixes remain readable without relabeling the record',async t=>{
 const f=await fixture(t),a=await f.put(textUpload()),record=f.uploads.records[a.uploadId],oldName='file-con.'+'a'.repeat(156);
 const oldPath=path.join(path.dirname(a.relativePath),oldName);
 await fs.rename(path.join(f.first,a.relativePath),path.join(f.first,oldPath));
 record.attachment.name=oldName;record.attachment.relativePath=oldPath;
 await fs.writeFile(f.file,JSON.stringify(f.uploads.records));
 const reopened=await f.reopen(),input=await reopened.input(reopened.resolve([a.uploadId]));
 assert.equal(input.files[0].name,oldName);assert.equal(await fs.readFile(input.files[0].path,'utf8'),'SYNTHETIC_UPLOAD');
});

test('ambiguous preexisting trailing-dot names require reattachment and preserve their record',async t=>{
 const f=await fixture(t),a=await f.put(textUpload()),record=f.uploads.records[a.uploadId];
 record.attachment.name='old.';record.attachment.relativePath=path.join(path.dirname(a.relativePath),'old.');
 await assert.rejects(f.uploads.input(f.uploads.resolve([a.uploadId])),/invalid|again/i);
 assert.equal(f.uploads.records[a.uploadId],record);
});
