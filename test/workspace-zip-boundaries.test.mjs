import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {workspaceZipInput,inspectWorkspaceZip} from '../desktop/workspace-zip.mjs';
import {followupReadDefinitions,readFollowupTool} from '../desktop/followup-tools.mjs';
import {makeZip} from './support/zip-inspection-cases.mjs';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
for(const entries of [[],[{name:'a',data:'text'}]])test('exported inspector bounds empty catalog results with oversized metadata: '+entries.length,async()=>{
 const {bytes}=makeZip(entries),options=workspaceZipInput({zip:{fromEntry:entries.length+1},expectedSha256:hash(bytes)});await assert.rejects(inspectWorkspaceZip(bytes,options,{path:'é'.repeat(40000)}),/bounded/);
});
test('exported inspector validates input type/size before hashing',async()=>{
 await assert.rejects(inspectWorkspaceZip('invalid',workspaceZipInput({zip:{}})),/complete ZIP/);await assert.rejects(inspectWorkspaceZip(Buffer.alloc(32*1024*1024+1),workspaceZipInput({zip:{}})),/32 MiB/);
});
test('the 4 MiB directory bound is enforced independently of entry count',async()=>{
 const payload=Buffer.alloc(60000),extra=Buffer.alloc(60004);extra.writeUInt16LE(0xffff);extra.writeUInt16LE(payload.length,2);payload.copy(extra,4);
 const {bytes}=makeZip(Array.from({length:71},(_,i)=>({name:String(i),data:'',extra})));assert.ok(bytes.length<32*1024*1024);await assert.rejects(inspectWorkspaceZip(bytes,workspaceZipInput({zip:{}})),/4 MiB/);
});
test('maximum 1024-byte names and 10000-entry catalogs remain addressable',async()=>{
 const name='A'.repeat(1024),large=makeZip(Array.from({length:10000},(_,i)=>({name:i===9999?name:'entry'+i,data:''}))),options=workspaceZipInput({zip:{fromEntry:10000,maxEntries:1},expectedSha256:hash(large.bytes)}),page=await inspectWorkspaceZip(large.bytes,options,{path:'project.zip'});
 assert.equal(page.totalEntries,10000);assert.equal(page.entries[0].entry,10000);assert.equal(page.entries[0].name,name);assert.equal(page.nextEntry,null);
});
test('legitimate local CRC/length values with descriptors and a UTF8 BOM are preserved',async()=>{
 const data=Buffer.from('\ufeffSource 🧪'),archive=makeZip([{name:'bom.txt',data,method:8,descriptor:'unsigned'}]),at=archive.locations[0],bytes=archive.bytes;
 bytes.copy(bytes,at.local+14,at.central+16,at.central+28);
 const page=await inspectWorkspaceZip(bytes,workspaceZipInput({zip:{entry:1},expectedSha256:hash(bytes)}),{path:'source.zip'});assert.equal(page.text,'\ufeffSource 🧪');assert.equal(page.memberSha256,hash(data));
});
test('stopping a catalog after IO and a changed workspace-root identity cannot publish results',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-zip-root-')),workspace=path.join(root,'workspace'),dataDir=path.join(root,'data');await fs.mkdir(workspace);await fs.mkdir(dataDir);const {bytes}=makeZip([{name:'a',data:'A'}]);await fs.writeFile(path.join(workspace,'a.zip'),bytes);t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const tools=new WorkspaceTools({dataDir,getSettings:()=>({workspace}),approve:async()=>{await fs.rename(workspace,path.join(root,'previous'));await fs.mkdir(workspace);await fs.writeFile(path.join(workspace,'a.zip'),bytes);return true;}});t.after(()=>tools.close());await assert.rejects(tools.call('workspace_read',{path:'a.zip',zip:{}},'synthetic'),/changed|replaced/);
});
test('existing brief-followup read dispatch uses the same ZIP schema and ordinary read approval',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-zip-followup-')),workspace=path.join(root,'workspace'),dataDir=path.join(root,'data');await fs.mkdir(workspace);await fs.mkdir(dataDir);const {bytes}=makeZip([{name:'a.txt',data:'FOLLOWUP SOURCE'}]);await fs.writeFile(path.join(workspace,'a.zip'),bytes);t.after(()=>fs.rm(root,{recursive:true,force:true}));let allowed=true,approvals=0;
 const tools=new WorkspaceTools({dataDir,getSettings:()=>({workspace}),approve:async()=>{approvals++;return allowed;}});t.after(()=>tools.close());assert.ok(followupReadDefinitions(tools.definitions).find(item=>item.name==='workspace_read').inputSchema.properties.zip);
 const work={item:{}},dispatch=(name,args)=>tools.call(name,args,'synthetic'),options={live:()=>true,dispatch};const raw=await readFollowupTool(work,'workspace_read',{path:'a.zip',zip:{}},options),catalog=JSON.parse(raw.content[0].text);assert.equal(catalog.entries[0].name,'a.txt');allowed=false;await assert.rejects(readFollowupTool(work,'workspace_read',{path:'a.zip',zip:{entry:1},expectedSha256:catalog.sha256},options),/declined/);assert.equal(approvals,2);assert.equal(work.item.reads[1].status,'error');
});

test('a late ZIP catalog page decodes only its requested filenames', async t => {
 const entries = Array.from({length: 128}, (_, i) => ({name: 'entrée-' + i + '.txt'}));
 const {bytes} = makeZip(entries);
 const options = workspaceZipInput({
  zip: {fromEntry: 107, maxEntries: 3}, expectedSha256: hash(bytes),
 });
 const decode = t.mock.method(TextDecoder.prototype, 'decode');
 const page = await inspectWorkspaceZip(bytes, options, {path: 'source.zip'});
 assert.deepEqual(page.entries.map(entry => entry.name),
  entries.slice(106, 109).map(entry => entry.name));
 assert.equal(page.nextEntry, 110);
 const archiveDecodes = decode.mock.calls.filter(({arguments: [input]}) =>
  input?.buffer === bytes.buffer).length;
 assert.ok(archiveDecodes <= page.entries.length,
  'Decoded ' + archiveDecodes + ' filenames for a ' + page.entries.length + '-entry page');
});

test('ZIP reads verify local header identity outside the requested page', async () => {
 const {bytes, locations} = makeZip([{name: 'one.txt'}, {name: 'two.txt'}]);
 bytes.writeUInt16LE(8, locations[1].local + 8);
 for (const zip of [{maxEntries: 1}, {entry: 1}]) {
  const options = workspaceZipInput({zip, expectedSha256: hash(bytes)});
  await assert.rejects(inspectWorkspaceZip(bytes, options, {path: 'source.zip'}),
   /identities disagree/);
 }
});
