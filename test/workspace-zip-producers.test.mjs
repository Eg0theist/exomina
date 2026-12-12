import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {producerZipCases} from './support/zip-inspection-producers.mjs';
for(const source of producerZipCases)test('independently produced archive returns exact names and text: '+source.path,async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-zip-producer-')),workspace=path.join(root,'workspace'),dataDir=path.join(root,'data');await fs.mkdir(workspace);await fs.mkdir(dataDir);t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const bytes=Buffer.from(source.bytesBase64,'base64'),file=path.join(workspace,source.path),sha256=createHash('sha256').update(bytes).digest('hex');await fs.writeFile(file,bytes);let approvals=0;
 const tools=new WorkspaceTools({dataDir,getSettings:()=>({workspace}),approve:async()=>{approvals++;return true;}});t.after(()=>tools.close());
 const read=async zip=>{const raw=await tools.call('workspace_read',{path:source.path,zip,expectedSha256:sha256},'synthetic-producer');assert.ok(Buffer.byteLength(raw.content[0].text)<=65536);return JSON.parse(raw.content[0].text);};
 const catalog=await read({});assert.equal(catalog.totalEntries,source.expected.length);assert.equal(catalog.sha256,sha256);assert.deepEqual(catalog.entries.map(row=>row.name),source.expected.map(row=>row.name));
 let selected=0;for(const [index,expected] of source.expected.entries()){
  if(expected.name.endsWith('/')){assert.equal(catalog.entries[index].reason,'directory');continue;}
  const result=await read({entry:index+1});selected++;assert.equal(result.text,expected.text);assert.equal(result.memberSha256,createHash('sha256').update(expected.text).digest('hex'));assert.equal(result.contentVerified,true);
 }
 assert.equal(approvals,1+selected);assert.deepEqual(await fs.readFile(file),bytes);assert.deepEqual(await fs.readdir(workspace),[source.path]);
});
