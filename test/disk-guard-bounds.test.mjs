import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,utimes,readdir,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {pruneTemporaryFiles} from '../desktop/disk-guard.mjs';

const DAY=86400000,NOW=Date.parse('2026-11-05T12:00:00Z');
const activity=info=>info.mtimeMs;
async function fixture(t){const root=await mkdtemp(path.join(os.tmpdir(),'exomina-disk-bounds-'));t.after(()=>rm(root,{recursive:true,force:true}));return root;}
async function oldFile(file){await writeFile(file,'Synthetic temporary data.');const at=new Date(NOW-30*DAY);await utimes(file,at,at);}

test('temporary discovery shares one entry budget across top-level files',async t=>{
 const root=await fixture(t);
 for(const name of ['one.tmp','two.tmp','three.tmp'])await oldFile(path.join(root,name));
 const result=await pruneTemporaryFiles(root,{now:NOW,activity,maxEntries:1});
 assert.equal(result.removed,1);assert.equal(result.complete,false);
 assert.equal((await readdir(root)).length,2);
});

test('a nested bundle exceeding the shared budget is kept in full',async t=>{
 const root=await fixture(t),bundle=path.join(root,'bundle');await mkdir(bundle);
 for(const name of ['one.tmp','two.tmp'])await oldFile(path.join(bundle,name));
 const at=new Date(NOW-30*DAY);await utimes(bundle,at,at);
 const result=await pruneTemporaryFiles(root,{now:NOW,activity,maxEntries:2});
 assert.equal(result.removed,0);assert.equal(result.kept,1);assert.equal(result.complete,false);
 for(const name of ['one.tmp','two.tmp'])assert.equal(await readFile(path.join(bundle,name),'utf8'),'Synthetic temporary data.');
});

test('retained diagnostic files also consume the discovery budget',async t=>{
 const root=await fixture(t);
 for(const name of ['startup-timing.json','chat-scroll-incidents.json'])await oldFile(path.join(root,name));
 const result=await pruneTemporaryFiles(root,{now:NOW,activity,maxEntries:1});
 assert.equal(result.removed,0);assert.equal(result.kept,1);assert.equal(result.complete,false);
 assert.equal((await readdir(root)).length,2);
});

test('an expired temporary discovery deadline starts no deletion',async t=>{
 const root=await fixture(t);await oldFile(path.join(root,'old.tmp'));
 const result=await pruneTemporaryFiles(root,{now:NOW,activity,maxMs:-1});
 assert.equal(result.removed,0);assert.equal(result.complete,false);
 assert.deepEqual(await readdir(root),['old.tmp']);
});

test('expiration during measurement prevents starting deletion',async t=>{
 const root=await fixture(t);await oldFile(path.join(root,'old.tmp'));
 let clock=1000;t.mock.method(Date,'now',()=>clock);
 const result=await pruneTemporaryFiles(root,{now:NOW,maxMs:1,activity:info=>{clock=1002;return info.mtimeMs;}});
 assert.equal(result.removed,0);assert.equal(result.complete,false);
 assert.deepEqual(await readdir(root),['old.tmp']);
});

test('an exactly sufficient shared budget permits a fully measured bundle',async t=>{
 const root=await fixture(t),bundle=path.join(root,'bundle');await mkdir(bundle);
 for(const name of ['one.tmp','two.tmp'])await oldFile(path.join(bundle,name));
 const at=new Date(NOW-30*DAY);await utimes(bundle,at,at);
 const result=await pruneTemporaryFiles(root,{now:NOW,activity,maxEntries:3});
 assert.equal(result.removed,1);assert.equal(result.complete,true);
 assert.deepEqual(await readdir(root),[]);
});

test('an invalid temporary root is incomplete rather than a successful empty scan',async t=>{
 const root=await fixture(t),file=path.join(root,'file.tmp');await oldFile(file);
 const result=await pruneTemporaryFiles(file,{now:NOW,activity});
 assert.equal(result.removed,0);assert.equal(result.complete,false);
 assert.equal(await readFile(file,'utf8'),'Synthetic temporary data.');
});
