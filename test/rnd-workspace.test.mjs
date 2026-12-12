import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,symlink,rename} from 'node:fs/promises';
import {prepareRndWorkspace} from '../desktop/rnd-workspace.mjs';

async function fixture(t){const folder=await mkdtemp(path.join(os.tmpdir(),'exomina-rnd-space-'));t.after(()=>rm(folder,{recursive:true,force:true}));const source=path.join(folder,'source');await mkdir(source);return {folder,source,root:path.join(folder,'candidates'),program:{id:randomUUID(),sourceFolder:source}};}
async function put(root,relative,text){const file=path.join(root,relative);await mkdir(path.dirname(file),{recursive:true});await writeFile(file,text);return file;}
const prepare=f=>prepareRndWorkspace({root:f.root,program:f.program});

test('R&D snapshot copies current source text and skips sensitive, generated, binary and linked content',async t=>{
  const f=await fixture(t);await put(f.source,'src/app.mjs','export const current = true;');await put(f.source,'package-lock.json','{}');await put(f.source,'.github/workflows/ci.yml','name: ci');await put(f.source,'desktop/secret-storage.mjs','export const encrypted = true;');
  for(const file of ['.env','credentials.json','auth.json','private/profile.json','node_modules/pkg/index.js','build/fixture.json','vendor/code.js','dist/index.html','.claude/config.json','image.png'])await put(f.source,file,'never copy');
  await put(f.source,'binary.json',Buffer.from([0,1,2]));await put(f.source,'invalid.txt',Buffer.from([255,254,2]));
  const outside=path.join(f.folder,'outside');await put(outside,'escape.mjs','do not read');await symlink(outside,path.join(f.source,'linked'),process.platform==='win32'?'junction':'dir');
  const result=await prepare(f);assert.equal(result.files,4);assert.match(result.sourceRevision,/^[0-9a-f]{64}$/);assert.equal(result.reused,false);assert.equal(await readFile(path.join(result.workspace,'src/app.mjs'),'utf8'),'export const current = true;');assert.deepEqual((await readdir(result.workspace)).sort(),['.github','desktop','package-lock.json','src']);assert.equal(await readFile(path.join(outside,'escape.mjs'),'utf8'),'do not read');
  // Per-file snapshot hashes for exact adoption review, matching the copied files only.
  const baseline=JSON.parse(await readFile(path.join(f.root,f.program.id+'.baseline.json'),'utf8'));
  assert.equal(baseline.id,f.program.id);assert.deepEqual(Object.keys(baseline.files).sort(),['.github/workflows/ci.yml','desktop/secret-storage.mjs','package-lock.json','src/app.mjs']);
  assert.match(baseline.files['src/app.mjs'],/^[0-9a-f]{64}$/);assert.ok(Number.isFinite(Date.parse(result.createdAt)));
});

test('candidate reuse preserves edits and source binding; missing or replaced candidates refuse',async t=>{
  const f=await fixture(t);await put(f.source,'app.js','original');const first=await prepare(f);await put(first.workspace,'app.js','candidate');await put(f.source,'app.js','source changed');f.program.workspace=first.workspace;const reused=await prepare(f);assert.equal(reused.reused,true);assert.equal(reused.sourceRevision,first.sourceRevision);assert.equal(await readFile(path.join(first.workspace,'app.js'),'utf8'),'candidate');
  const other=path.join(f.folder,'other');await put(other,'app.js','other');await assert.rejects(prepareRndWorkspace({root:f.root,program:{...f.program,sourceFolder:other}}),/manifest does not match/);
  await rename(first.workspace,first.workspace+'-preserved');await assert.rejects(prepare(f),/candidate is missing/);await symlink(other,first.workspace,process.platform==='win32'?'junction':'dir');await assert.rejects(prepare(f),/not links/);
});

test('size, count and traversal limits leave incomplete candidates unusable',async t=>{
  for(const limits of [{maxBytes:3},{maxFiles:1},{maxVisited:1}]){const f=await fixture(t);await put(f.source,'a.js','1234');await put(f.source,'b.js','1234');await assert.rejects(prepareRndWorkspace({root:f.root,program:f.program,limits}),/limit reached/);await assert.rejects(prepare(f),/incomplete/);await assert.rejects(readFile(path.join(f.root,f.program.id+'.json')),{code:'ENOENT'});}
});

test('private exclusions and cancellation prevent completion and never widen scope',async t=>{
  const f=await fixture(t);await put(f.source,'a.js','a');await put(f.source,'nested/b.js','b');const seen=[];await assert.rejects(prepareRndWorkspace({root:f.root,program:f.program,exclude:async file=>{seen.push(file);if(file===path.join(f.source,'nested'))throw Error('excluded project path');}}),/excluded project path/);assert.ok(seen.includes(path.join(f.source,'a.js')));await assert.rejects(prepare(f),/incomplete/);
  const g=await fixture(t);await put(g.source,'a.js','a');const controller=new AbortController();await assert.rejects(prepareRndWorkspace({root:g.root,program:g.program,signal:controller.signal,exclude:async file=>{if(file===path.join(g.source,'a.js'))controller.abort();}}),/stopped/);await assert.rejects(prepare(g),/incomplete/);
});

test('source/root identity, nesting and partial existing records refuse before source overwrite',async t=>{
  const f=await fixture(t);await put(f.source,'a.js','untouched');await assert.rejects(prepareRndWorkspace({root:path.join(f.source,'nested'),program:f.program}),/separate/);await assert.rejects(prepareRndWorkspace({root:f.root,program:{...f.program,id:'../escape'}}),/identity/);await assert.rejects(prepareRndWorkspace({root:f.root,program:{...f.program,workspace:path.join(f.folder,'unowned')}}),/identity/);assert.equal(await readFile(path.join(f.source,'a.js'),'utf8'),'untouched');
  const link=path.join(f.folder,'source-link');await symlink(f.source,link,process.platform==='win32'?'junction':'dir');await assert.rejects(prepareRndWorkspace({root:f.root,program:{...f.program,sourceFolder:link}}),/not links/);
  await mkdir(f.root,{recursive:true});await writeFile(path.join(f.root,f.program.id+'.json'),'{}');await assert.rejects(prepare(f),/manifest already exists/);
});

test('two preparations cannot claim and overwrite the same candidate',async t=>{
  const f=await fixture(t);await put(f.source,'a.js','current');await mkdir(f.root);const results=await Promise.allSettled([prepare(f),prepare(f)]);assert.equal(results.filter(item=>item.status==='fulfilled').length,1);assert.equal(await readFile(path.join(f.root,f.program.id,'a.js'),'utf8'),'current');
});

test('disk preflight refuses before claiming a candidate or copying any source',async t=>{
  const f=await fixture(t);await put(f.source,'a.js','current');let checked;
  await assert.rejects(prepareRndWorkspace({root:f.root,program:f.program,limits:{maxBytes:1234},checkSpace:async(location,bytes,options)=>{checked={location,bytes,options};throw Error('Not enough free disk space.');}}),/free disk space/);
  assert.equal(checked.location,f.root);assert.equal(checked.bytes,1234);assert.equal(checked.options.label,'Preparing this R&D candidate');
  assert.deepEqual(await readdir(f.root),[]);assert.equal(await readFile(path.join(f.source,'a.js'),'utf8'),'current');
  const result=await prepareRndWorkspace({root:f.root,program:f.program,checkSpace:async()=>{}});assert.equal(result.files,1);
});
