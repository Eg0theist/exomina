import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fixture,png,textUpload,deferred} from './support/upload-disposal-fixture.mjs';

const missing=async file=>assert.rejects(fs.lstat(file),{code:'ENOENT'});

test('discard removes requested bytes and index entries, preserving other uploads and shared image assets',async t=>{
 const f=await fixture(t),one=await f.put(),other=await f.put(textUpload('keep.txt'));
 const image=await f.put({name:'pixel.png',mimeType:'image/png',dataBase64:png});
 await f.uploads.discard([one.uploadId,image.uploadId]);
 await missing(f.location(one));await missing(f.location(image));
 const reloaded=await f.reopen();assert.throws(()=>reloaded.resolve([one.uploadId]),/unavailable/);
 assert.equal(reloaded.resolve([other.uploadId]).length,1);
 assert.equal(await fs.readFile(f.location(other),'utf8'),'SYNTHETIC_UPLOAD');
 assert.equal((await f.assets.get(image.id)).dataBase64,png);
 const before=await f.bytes();await f.uploads.discard([one.uploadId,'missing','toString']);assert.equal(await f.bytes(),before);
});

test('discard preserves added siblings and nested work in the upload directory',async t=>{
 const f=await fixture(t),one=await f.put(),folder=path.dirname(f.location(one));
 await fs.writeFile(path.join(folder,'user-work.txt'),'USER_WORK');
 await fs.mkdir(path.join(folder,'project'));await fs.writeFile(path.join(folder,'project','keep.bin'),'KEEP');
 await f.uploads.discard([one.uploadId]);
 assert.equal(await fs.readFile(path.join(folder,'user-work.txt'),'utf8'),'USER_WORK');
 assert.equal(await fs.readFile(path.join(folder,'project','keep.bin'),'utf8'),'KEEP');await missing(f.location(one));
 assert.equal(Object.hasOwn((await f.reopen()).records,one.uploadId),false);
});

test('discard rejects an edited copy and preserves its record and bytes',async t=>{
 const f=await fixture(t),one=await f.put();await fs.writeFile(f.location(one),'CHANGED');const before=await f.bytes();
 await assert.rejects(f.uploads.discard([one.uploadId]),/changed|modified|verify|safely/i);
 assert.equal(await fs.readFile(f.location(one),'utf8'),'CHANGED');assert.equal(await f.bytes(),before);
 assert.equal(f.uploads.resolve([one.uploadId]).length,1);
});

test('new upload ownership rejects a replacement with identical bytes',async t=>{
 const f=await fixture(t),one=await f.put(),file=f.location(one),original=file+'.original';
 await fs.rename(file,original);await fs.copyFile(original,file);
 await assert.rejects(f.uploads.discard([one.uploadId]),/changed|modified|verify|safely/i);
 assert.equal(await fs.readFile(file,'utf8'),'SYNTHETIC_UPLOAD');
 assert.equal(await fs.readFile(original,'utf8'),'SYNTHETIC_UPLOAD');
});

test('validation of the full batch protects earlier copies when a later copy changed',async t=>{
 const f=await fixture(t),one=await f.put(),two=await f.put(textUpload('two.txt'));
 await fs.writeFile(f.location(two),'CHANGED');
 await assert.rejects(f.uploads.discard([one.uploadId,two.uploadId]),/changed|modified|verify|safely/i);
 assert.equal(await fs.readFile(f.location(one),'utf8'),'SYNTHETIC_UPLOAD');
 assert.equal(await fs.readFile(f.location(two),'utf8'),'CHANGED');
});

test('container junction redirection cannot delete a matching outside directory',async t=>{
 const f=await fixture(t),one=await f.put(),container=path.join(f.workspace,'.exomina-attachments'),outside=path.join(f.root,'outside');
 const target=path.join(outside,path.basename(path.dirname(f.location(one)))),victim=path.join(target,one.name);
 await fs.mkdir(target,{recursive:true});await fs.writeFile(victim,'SYNTHETIC_UPLOAD');
 await fs.rename(container,container+'.original');await fs.symlink(outside,container,'junction');
 await assert.rejects(f.uploads.discard([one.uploadId]),/link|changed|verify|safely/i);
 assert.equal(await fs.readFile(victim,'utf8'),'SYNTHETIC_UPLOAD');
 assert.equal(await fs.readFile(path.join(container+'.original',path.basename(target),one.name),'utf8'),'SYNTHETIC_UPLOAD');
});

for(const relative of ['../outside/.exomina-attachments/not-owned/file.txt','.exomina-attachments/not-a-uuid/file.txt','.exomina-attachments/00000000-0000-4000-8000-000000000000/file.txt:stream']){
 test('malformed record path never authorizes deletion: '+relative,async t=>{
  const f=await fixture(t),one=await f.put(),original=f.location(one);
  f.uploads.records[one.uploadId].attachment.relativePath=relative;
  const before=await f.bytes();await assert.rejects(f.uploads.discard([one.uploadId]),/path|metadata|safely|verify/i);
  assert.equal(await fs.readFile(original,'utf8'),'SYNTHETIC_UPLOAD');assert.equal(await f.bytes(),before);
 });
}

test('a failed index replacement retains live records and explicit retry durably converges',async t=>{
 const f=await fixture(t),one=await f.put(),before=await f.bytes(),error=Object.assign(Error('Synthetic index failure'),{code:'EIO'});let calls=0;
 f.hook('rename',async(real,from,to)=>{if(to===f.file&&calls++===0)throw error;return real(from,to);});
 await assert.rejects(f.uploads.discard([one.uploadId]),value=>value===error);
 assert.equal(await f.bytes(),before);assert.equal(Object.hasOwn(f.uploads.records,one.uploadId),true);
 await f.uploads.discard([one.uploadId]);assert.equal(Object.hasOwn((await f.reopen()).records,one.uploadId),false);
 await missing(f.location(one));assert.equal(calls,2);
});

test('an unlink failure preserves the full recorded batch, including earlier completed deletions',async t=>{
 const f=await fixture(t),one=await f.put(),two=await f.put(textUpload('two.txt')),error=Object.assign(Error('Synthetic deletion failure'),{code:'EIO'});let failed=false;
 const stop=async(real,target,...args)=>{if((target===f.location(two)||target===path.dirname(f.location(two)))&&!failed){failed=true;throw error;}return real(target,...args);};
 f.hook('unlink',stop);f.hook('rm',stop);const before=await f.bytes();
 await assert.rejects(f.uploads.discard([one.uploadId,two.uploadId]),value=>value===error);
 assert.equal(await f.bytes(),before);assert.equal(Object.hasOwn(f.uploads.records,one.uploadId),true);assert.equal(Object.hasOwn(f.uploads.records,two.uploadId),true);
 await f.uploads.discard([one.uploadId,two.uploadId]);assert.deepEqual((await f.reopen()).records,{});
});

test('a fresh reopen can finish a discard whose earlier attempt already removed the copy',async t=>{
 const f=await fixture(t),one=await f.put(),error=Object.assign(Error('Synthetic index failure'),{code:'EIO'});let failed=false;
 f.hook('rename',async(real,from,to)=>{if(to===f.file&&!failed){failed=true;throw error;}return real(from,to);});
 await assert.rejects(f.uploads.discard([one.uploadId]),value=>value===error);
 const reloaded=await f.reopen();await reloaded.discard([one.uploadId]);assert.deepEqual((await f.reopen()).records,{});
});

test('discard snapshots queued IDs when requested',async t=>{
 const f=await fixture(t),one=await f.put(),two=await f.put(textUpload('two.txt')),gate=deferred(),ids=[one.uploadId];
 f.uploads.queue=gate.promise;const request=f.uploads.discard(ids);ids[0]=two.uploadId;gate.resolve();await request;
 await missing(f.location(one));assert.equal(await fs.readFile(f.location(two),'utf8'),'SYNTHETIC_UPLOAD');
});

test('discard refuses queued record retargeting before deleting either copy',async t=>{
 const f=await fixture(t),one=await f.put(),two=await f.put(textUpload('two.txt')),gate=deferred();
 f.uploads.queue=gate.promise;const request=f.uploads.discard([one.uploadId]);
 f.uploads.records[one.uploadId].attachment.relativePath=two.relativePath;gate.resolve();
 await assert.rejects(request,/changed|metadata|safely|verify/i);
 assert.equal(await fs.readFile(f.location(one),'utf8'),'SYNTHETIC_UPLOAD');assert.equal(await fs.readFile(f.location(two),'utf8'),'SYNTHETIC_UPLOAD');
});

test('ordinary legacy records remain disposable after verifying an unlinked matching copy',async t=>{
 const f=await fixture(t),one=await f.put();delete f.uploads.records[one.uploadId].ownership;
 await fs.writeFile(f.file,JSON.stringify(f.uploads.records));const legacy=await f.reopen();
 await legacy.discard([one.uploadId]);await missing(f.location(one));assert.deepEqual((await f.reopen()).records,{});
});
