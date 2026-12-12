import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,symlink,stat} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {copyAllowlisted} from '../scripts/public-export.mjs';

async function tree(){
 const base=await mkdtemp(path.join(os.tmpdir(),'exomina-copy-test-')),root=path.join(base,'root'),output=path.join(base,'out');
 const put=async(relative,text='x')=>{await mkdir(path.dirname(path.join(root,relative)),{recursive:true});await writeFile(path.join(root,relative),text);};
 for(let index=0;index<40;index++)await put(`desktop/module-${index}.mjs`,`export const n=${index};`);
 await put('desktop/deep/nested/kept.mjs','kept');
 await mkdir(path.join(root,'desktop/empty-folder'),{recursive:true});
 await put('desktop/data/secret.json','{"private":true}');
 await put('desktop/chats.sqlite','db');
 await put('desktop/server.env','TOKEN=1');
 await put('desktop/server.env.example','TOKEN=');
 return {base,root,output};
}
async function files(directory,prefix=''){
 const found=[];for(const entry of await readdir(directory,{withFileTypes:true})){const relative=prefix+entry.name;if(entry.isDirectory()){found.push(relative+'/');found.push(...await files(path.join(directory,entry.name),relative+'/'));}else found.push(relative);}
 return found.sort();
}

test('allowlisted copy keeps public files byte-exact and never copies private paths',async t=>{
 const {base,root,output}=await tree();t.after(()=>rm(base,{recursive:true,force:true}));
 await copyAllowlisted(root,output,'desktop',{concurrency:4});
 const copied=await files(output);
 for(let index=0;index<40;index++)assert.equal(await readFile(path.join(output,`desktop/module-${index}.mjs`),'utf8'),`export const n=${index};`);
 assert.equal(await readFile(path.join(output,'desktop/deep/nested/kept.mjs'),'utf8'),'kept');
 assert.ok((await stat(path.join(output,'desktop/empty-folder'))).isDirectory());
 assert.ok(copied.includes('desktop/server.env.example'));
 for(const leaked of ['desktop/data/','desktop/data/secret.json','desktop/chats.sqlite','desktop/server.env'])assert.ok(!copied.includes(leaked),leaked);
});

test('allowlisted copy refuses links before copying and keeps ENOENT for missing sources',async t=>{
 const {base,root,output}=await tree();t.after(()=>rm(base,{recursive:true,force:true}));
 await mkdir(path.join(base,'elsewhere'));await writeFile(path.join(base,'elsewhere/outside.txt'),'outside');
 await symlink(path.join(base,'elsewhere'),path.join(root,'desktop/linked'),'junction');
 await assert.rejects(copyAllowlisted(root,output,'desktop'),/Public source links are not allowed: desktop[\\/]linked/);
 await assert.rejects(readdir(path.join(output,'desktop')),{code:'ENOENT'},'nothing is copied before the whole tree passes the checks');
 await assert.rejects(copyAllowlisted(root,output,'scripts/missing.mjs'),{code:'ENOENT'});
});

test('allowlisted copy of a single file creates its parent folder',async t=>{
 const {base,root,output}=await tree();t.after(()=>rm(base,{recursive:true,force:true}));
 await copyAllowlisted(root,output,'desktop/deep/nested/kept.mjs');
 assert.deepEqual(await files(output),['desktop/','desktop/deep/','desktop/deep/nested/','desktop/deep/nested/kept.mjs']);
});

test('a failed public copy drains active writes and leaves its queue untouched', async t => {
 const {base, root, output} = await tree();
 t.after(() => rm(base, {recursive: true, force: true}));
 const entered = Promise.withResolvers();
 const release = Promise.withResolvers();
 const written = Promise.withResolvers();
 const error = Object.assign(new Error('Synthetic copy failure'), {code: 'EPERM'});
 const destinations = [];
 const copyFile = fs.copyFile;
 t.mock.method(fs, 'copyFile', async (from, to) => {
  destinations.push(to);
  if (destinations.length === 1) {
   throw error;
  }
  if (destinations.length === 2) {
   entered.resolve();
   try {
    await release.promise;
    await copyFile(from, to);
   } finally {
    written.resolve();
   }
  }
 });
 syncBuiltinESMExports();
 let settled = false;
 const outcome = copyAllowlisted(root, output, 'desktop', {concurrency: 2}).then(
  () => { settled = true; },
  failure => {
   settled = true;
   return failure;
  },
 );
 let settledWhileActive;
 try {
  await Promise.race([entered.promise, outcome]);
  assert.equal(destinations.length, 2, 'the two workers took their first files');
  await new Promise(resolve => setImmediate(resolve));
  settledWhileActive = settled;
 } finally {
  release.resolve();
  if (destinations.length >= 2) {
   await written.promise;
  }
  await outcome;
  await new Promise(resolve => setImmediate(resolve));
  t.mock.restoreAll();
  syncBuiltinESMExports();
 }
 assert.strictEqual(await outcome, error);
 assert.ok((await stat(destinations[1])).isFile(), 'the active copy completed');
 assert.deepEqual(
  {settledWhileActive, copiesStarted: destinations.length},
  {settledWhileActive: false, copiesStarted: 2},
 );
});
