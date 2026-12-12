import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fixture,textUpload,deferred} from './support/upload-disposal-fixture.mjs';

const kept=async(f,one)=>assert.equal(await fs.readFile(f.location(one),'utf8'),'SYNTHETIC_UPLOAD');
const absent=async file=>assert.rejects(fs.lstat(file),{code:'ENOENT'});

test('a stable configured workspace junction disposes only the captured canonical copy',async t=>{
 const f=await fixture(t),alias=path.join(f.root,'alias');await fs.symlink(f.workspace,alias,'junction');f.settings.workspace=alias;
 const one=await f.put();await f.uploads.discard([one.uploadId]);await absent(f.location(one));assert.deepEqual((await f.reopen()).records,{});
});

test('retargeting a configured workspace junction preserves both original and later copies',async t=>{
 const f=await fixture(t),alias=path.join(f.root,'alias'),other=path.join(f.root,'other');await fs.mkdir(other);
 await fs.symlink(f.workspace,alias,'junction');f.settings.workspace=alias;const one=await f.put();
 const target=path.join(other,one.relativePath);await fs.mkdir(path.dirname(target),{recursive:true});await fs.copyFile(f.location(one),target);
 await fs.unlink(alias);await fs.symlink(other,alias,'junction');
 await assert.rejects(f.uploads.discard([one.uploadId]),/changed|safely/i);await kept(f,one);assert.equal(await fs.readFile(target,'utf8'),'SYNTHETIC_UPLOAD');
});

for(const component of ['workspace','container','folder']){
 test('same-path '+component+' replacement does not inherit upload ownership',async t=>{
  const f=await fixture(t),one=await f.put(),target=component==='workspace'?f.workspace:component==='container'?path.join(f.workspace,'.exomina-attachments'):path.dirname(f.location(one));
  const relative=path.relative(target,f.location(one));await fs.rename(target,target+'.original');await fs.mkdir(path.dirname(path.join(target,relative)),{recursive:true});
  await fs.writeFile(path.join(target,relative),'SYNTHETIC_UPLOAD');
  await assert.rejects(f.uploads.discard([one.uploadId]),/changed|safely/i);await kept(f,one);
  assert.equal(await fs.readFile(path.join(target+'.original',relative),'utf8'),'SYNTHETIC_UPLOAD');
 });
}

for(const component of ['container','folder']){
 test('missing '+component+' below a verified workspace is a retryable exact absence',async t=>{
  const f=await fixture(t),one=await f.put(),target=component==='container'?path.join(f.workspace,'.exomina-attachments'):path.dirname(f.location(one));
  await fs.rm(target,{recursive:true});await f.uploads.discard([one.uploadId]);assert.deepEqual((await f.reopen()).records,{});
 });
}

test('a missing workspace is unavailable, not successful attachment disposal',async t=>{
 const f=await fixture(t),one=await f.put(),before=await f.bytes();await fs.rename(f.workspace,f.workspace+'.disconnected');
 await assert.rejects(f.uploads.discard([one.uploadId]),{code:'ENOENT'});assert.equal(await f.bytes(),before);assert.ok(f.uploads.records[one.uploadId]);
});

test('a directory in place of the accepted file is preserved with its contents',async t=>{
 const f=await fixture(t),one=await f.put(),file=f.location(one);await fs.unlink(file);await fs.mkdir(file);await fs.writeFile(path.join(file,'work.txt'),'KEEP');
 await assert.rejects(f.uploads.discard([one.uploadId]),/changed|safely/i);assert.equal(await fs.readFile(path.join(file,'work.txt'),'utf8'),'KEEP');
});

test('hard-linked copies are retained instead of inferring exclusive ownership',async t=>{
 const f=await fixture(t),one=await f.put(),link=path.join(f.workspace,'saved.txt');await fs.link(f.location(one),link);
 await assert.rejects(f.uploads.discard([one.uploadId]),/changed|safely/i);await kept(f,one);assert.equal(await fs.readFile(link,'utf8'),'SYNTHETIC_UPLOAD');
});

test('a dangling upload-directory junction is invalid rather than an absent file',async t=>{
 const f=await fixture(t),one=await f.put(),folder=path.dirname(f.location(one));await fs.rename(folder,folder+'.original');
 await fs.symlink(path.join(f.root,'missing'),folder,'junction');
 await assert.rejects(f.uploads.discard([one.uploadId]),/changed|safely/i);assert.equal(await fs.readFile(path.join(folder+'.original',one.name),'utf8'),'SYNTHETIC_UPLOAD');
});

test('legacy records with a configured alias remain available for manual review',async t=>{
 const f=await fixture(t),alias=path.join(f.root,'alias');await fs.symlink(f.workspace,alias,'junction');f.settings.workspace=alias;const one=await f.put();
 delete f.uploads.records[one.uploadId].ownership;
 await assert.rejects(f.uploads.discard([one.uploadId]),/changed|safely/i);await kept(f,one);
});

test('legacy records still hash bytes rather than trusting file size',async t=>{
 const f=await fixture(t),one=await f.put();delete f.uploads.records[one.uploadId].ownership;await fs.writeFile(f.location(one),'X'.repeat(one.bytes));
 await assert.rejects(f.uploads.discard([one.uploadId]),/changed|safely/i);assert.equal(await fs.readFile(f.location(one),'utf8'),'X'.repeat(one.bytes));
});

test('unavailable persisted identities are never interpreted as a missing directory',async t=>{
 const f=await fixture(t),one=await f.put();f.uploads.records[one.uploadId].ownership.container=null;
 await assert.rejects(f.uploads.discard([one.uploadId]),/changed|safely/i);await kept(f,one);assert.ok(f.uploads.records[one.uploadId]);
});

test('read failure propagates once, keeps bytes and index, and permits an explicit later request',async t=>{
 const f=await fixture(t),one=await f.put(),before=await f.bytes(),error=Object.assign(Error('Synthetic read fault'),{code:'EIO'});let failed=false,count=0;
 f.hook('open',async(real,target,...args)=>{
  const handle=await real(target,...args);if(target===f.location(one)&&!failed){failed=true;handle.read=async()=>{count++;throw error;};}return handle;
 });
 await assert.rejects(f.uploads.discard([one.uploadId]),value=>value===error);assert.equal(count,1);assert.equal(await f.bytes(),before);await kept(f,one);
 await f.uploads.discard([one.uploadId]);assert.deepEqual((await f.reopen()).records,{});
});

test('replacement after preflight is rejected immediately before deletion',async t=>{
 const f=await fixture(t),one=await f.put(),two=await f.put(textUpload('two.txt'));let replaced=false;
 f.hook('open',async(real,target,...args)=>{
  if(target===f.location(two)&&!replaced){replaced=true;await fs.rename(f.location(one),f.location(one)+'.original');await fs.writeFile(f.location(one),'REPLACEMENT');}
  return real(target,...args);
 });
 await assert.rejects(f.uploads.discard([one.uploadId,two.uploadId]),/changed|safely/i);
 assert.equal(await fs.readFile(f.location(one),'utf8'),'REPLACEMENT');assert.equal(await fs.readFile(f.location(two),'utf8'),'SYNTHETIC_UPLOAD');
});

test('recreated copy after a partial deletion does not inherit permission on explicit retry',async t=>{
 const f=await fixture(t),one=await f.put(),two=await f.put(textUpload('two.txt'));let failed=false;
 f.hook('unlink',async(real,target)=>{if(target===f.location(two)&&!failed){failed=true;throw Object.assign(Error('Synthetic unlink failure'),{code:'EIO'});}return real(target);});
 await assert.rejects(f.uploads.discard([one.uploadId,two.uploadId]),{code:'EIO'});await fs.writeFile(f.location(one),'SYNTHETIC_UPLOAD');
 await assert.rejects(f.uploads.discard([one.uploadId,two.uploadId]),/changed|safely/i);await kept(f,one);assert.equal(await fs.readFile(f.location(two),'utf8'),'SYNTHETIC_UPLOAD');
});

test('two queued requests for the same upload are idempotent',async t=>{
 const f=await fixture(t),one=await f.put(),gate=deferred();f.uploads.queue=gate.promise;
 const first=f.uploads.discard([one.uploadId]),second=f.uploads.discard([one.uploadId]);gate.resolve();await Promise.all([first,second]);assert.deepEqual((await f.reopen()).records,{});
});

test('verification reads bounded chunks and handles short reads before removing a larger copy',async t=>{
 const f=await fixture(t),body='x'.repeat(1024*1024),one=await f.put(textUpload('larger.txt',body));let maxRead=0,totalRead=0,reads=0;
 f.hook('open',async(real,target,...args)=>{
  const handle=await real(target,...args);if(target===f.location(one)){
   const read=handle.read.bind(handle);handle.read=async(buffer,offset,length,position)=>{maxRead=Math.max(maxRead,length);reads++;const result=await read(buffer,offset,Math.min(length,8192),position);totalRead+=result.bytesRead;return result;};
  }return handle;
 });
 const start=performance.now();await f.uploads.discard([one.uploadId]);const durationMs=performance.now()-start;
 assert.ok(maxRead<=65536);assert.equal(totalRead,Buffer.byteLength(body));assert.ok(reads>=128);await absent(f.location(one));assert.deepEqual((await f.reopen()).records,{});
 t.diagnostic(JSON.stringify({deletedCopyBytes:one.bytes,maxRequestedReadBytes:maxRead,actualReadBytes:totalRead,reads,durationMs}));
});
