import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fixture} from './support/upload-disposal-fixture.mjs';

for(const component of ['root','container','folder','file'])for(const unavailable of [0n,undefined]){
 test('unavailable '+component+' birthtime '+String(unavailable)+' preserves a reviewable upload',async t=>{
  const f=await fixture(t);let unlinks=0;
  const affected=target=>{
   const resolved=path.resolve(String(target));
   if(component==='root')return resolved===f.workspace;
   if(component==='container')return resolved===path.join(f.workspace,'.exomina-attachments');
   if(component==='folder')return path.basename(path.dirname(resolved))==='.exomina-attachments';
   return path.basename(resolved)==='upload.txt';
  };
  f.hook('lstat',async(real,target,...args)=>{const info=await real(target,...args);if(affected(target))info.birthtimeNs=unavailable;return info;});
  f.hook('open',async(real,target,...args)=>{
   const handle=await real(target,...args);
   if(component==='file'&&affected(target)){
    const stat=handle.stat.bind(handle);handle.stat=async(...values)=>{const info=await stat(...values);info.birthtimeNs=unavailable;return info;};
   }return handle;
  });
  f.hook('unlink',async(real,...args)=>{unlinks++;return real(...args);});
  const one=await f.put(),reloaded=await f.reopen();assert.equal(reloaded.records[one.uploadId].ownership[component],null);
  await assert.rejects(reloaded.discard([one.uploadId]),/changed|safely/i);
  assert.equal(unlinks,0);assert.equal(await fs.readFile(f.location(one),'utf8'),'SYNTHETIC_UPLOAD');
  assert.ok((await f.reopen()).records[one.uploadId]);
 });
}

test('an unavailable inode also retains existing bytes rather than assuming a missing directory',async t=>{
 const f=await fixture(t);let unlinks=0;
 f.hook('lstat',async(real,target,...args)=>{const info=await real(target,...args);if(path.resolve(String(target))===f.workspace)info.ino=0n;return info;});
 f.hook('unlink',async(real,...args)=>{unlinks++;return real(...args);});
 const one=await f.put(),reloaded=await f.reopen();assert.equal(reloaded.records[one.uploadId].ownership.root,null);
 await assert.rejects(reloaded.discard([one.uploadId]),/changed|safely/i);assert.equal(unlinks,0);assert.equal(await fs.readFile(f.location(one),'utf8'),'SYNTHETIC_UPLOAD');
});
