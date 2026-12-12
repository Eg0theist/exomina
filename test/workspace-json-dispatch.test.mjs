import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {ToolPipeline} from '../desktop/tool-pipeline.mjs';
import {hostAction} from '../desktop/permissions.mjs';
import {followupReadDefinitions,readFollowupTool} from '../desktop/followup-tools.mjs';
import {jsonSelectionCases} from './support/json-selection-cases.mjs';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex'),unpack=raw=>JSON.parse(raw.content[0].text),size=raw=>Buffer.byteLength(JSON.stringify(raw));
async function fixture(t,bytes='{"selected":9007199254740993,"other":0}'){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-json-test-')),workspace=path.join(root,'workspace'),dataDir=path.join(root,'data');await fs.mkdir(workspace);await fs.mkdir(dataDir);t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const settings={workspace},approvals=[];let allowed=true;
 const tools=new WorkspaceTools({dataDir,getSettings:()=>settings,approve:async request=>{approvals.push(request);return allowed;}});t.after(()=>tools.close());
 const file=path.join(workspace,'input.json');await fs.writeFile(file,bytes);
 return {root,workspace,dataDir,settings,approvals,tools,file,deny:()=>{allowed=false;},read:async args=>unpack(await tools.call('workspace_read',{path:'input.json',...args},'synthetic-json'))};
}
for(const item of jsonSelectionCases)test('production selection and pinned recovery preserve golden identities: '+item.name,async t=>{
 const f=await fixture(t,item.bytes);
 for(const task of item.tasks){const result=await f.read({json:{pointers:task.pointers}});assert.equal(result.sha256,hash(item.bytes));assert.equal(result.totalCharacters,item.text.length);assert.deepEqual(result.results,task.expected);for(const entry of result.results)if(entry.found){const page=await f.read({expectedSha256:result.sha256,offset:entry.start,limit:entry.end-entry.start});assert.equal(page.text,item.text.slice(entry.start,entry.end));assert.equal(page.text,entry.raw);}}
 assert.deepEqual(await fs.readFile(f.file),item.bytes);
});
test('twelve frozen questions meet per-question 50 percent response reduction including repeated exact-span recovery',async t=>{
 const f=await fixture(t),results=[];
 for(const item of jsonSelectionCases){await fs.writeFile(f.file,item.bytes);const sha256=hash(item.bytes);let baselineBytes=0,baselineCalls=0,offset=0,reconstructed='';
  do{const response=await f.tools.call('workspace_read',{path:'input.json',expectedSha256:sha256,offset,limit:64000},'synthetic-json');const page=unpack(response);baselineBytes+=size(response);baselineCalls++;reconstructed+=page.text;offset=page.nextOffset;}while(offset!==null);assert.equal(reconstructed,item.text);
  for(const task of item.tasks){const response=await f.tools.call('workspace_read',{path:'input.json',json:{pointers:task.pointers}},'synthetic-json'),result=unpack(response);let selectedBytes=size(response),selectedCalls=1;assert.deepEqual(result.results,task.expected);
   for(const entry of result.results)if(entry.found){const raw=await f.tools.call('workspace_read',{path:'input.json',offset:entry.start,limit:entry.end-entry.start,expectedSha256:result.sha256},'synthetic-json');selectedBytes+=size(raw);selectedCalls++;assert.equal(unpack(raw).text,entry.raw);}
   assert.ok(selectedBytes<=baselineBytes*0.5,JSON.stringify({id:task.id,baselineBytes,selectedBytes}));results.push({id:task.id,baselineBytes,baselineCalls,baselineIoBytes:baselineCalls*item.bytes.length,selectedBytes,selectedCalls,selectedIoBytes:selectedCalls*item.bytes.length,reductionPercent:100*(1-selectedBytes/baselineBytes)});
  }
  assert.deepEqual(await fs.readFile(f.file),item.bytes);
 }
 t.diagnostic(JSON.stringify({kind:'json-selection-comparison',results}));
});
for(const json of [null,{}, {pointers:['#']},{pointers:['/~2']},{pointers:['\ud800']},{pointers:['','']}])test('invalid JSON mode rejects before approval '+JSON.stringify(json),async t=>{const f=await fixture(t);await assert.rejects(f.read({json}));assert.equal(f.approvals.length,0);});
for(const extra of [{find:'selected'},{table:{delimiter:','}},{zip:{}},{offset:0},{limit:1},{expectedSha256:'A'.repeat(64)}])test('JSON conflicting mode or invalid pin rejects before approval '+JSON.stringify(extra),async t=>{const f=await fixture(t);await assert.rejects(f.read({json:{pointers:['/selected']},...extra}));assert.equal(f.approvals.length,0);});
test('approval captures source, pointers and raw-byte pin before mutable caller changes',async t=>{const f=await fixture(t),original=await fs.readFile(f.file),args={path:'input.json',json:{pointers:['/selected']},expectedSha256:hash(original)};await fs.writeFile(path.join(f.workspace,'other.json'),'{"other":1}');f.tools.approve=async()=>{args.path='other.json';args.json.pointers[0]='/other';args.json={pointers:['']};args.expectedSha256='a'.repeat(64);return true;};const result=unpack(await f.tools.call('workspace_read',args,'synthetic-json'));assert.equal(result.path,'input.json');assert.equal(result.sha256,hash(original));assert.equal(result.results[0].raw,'9007199254740993');assert.equal(result.results[0].pointer,'/selected');});
test('denied reads and switched workspace cannot publish selection',async t=>{const f=await fixture(t);f.deny();await assert.rejects(f.read({json:{pointers:['/selected']}}),/declined/);const alternate=path.join(f.root,'alternate');await fs.mkdir(alternate);await fs.writeFile(path.join(alternate,'input.json'),'{"selected":999}');f.tools.approve=async()=>{f.settings.workspace=alternate;return true;};await assert.rejects(f.read({json:{pointers:['/selected']}}),/changed/);});
test('private paths and traversal remain excluded; pointers never act as filesystem paths',async t=>{const f=await fixture(t);await fs.writeFile(path.join(f.dataDir,'private.json'),'{"selected":"private"}');f.settings.workspace=f.root;await assert.rejects(f.tools.call('workspace_read',{path:'data/private.json',json:{pointers:['/selected']}},'synthetic'),/account stores/);f.settings.workspace=f.workspace;await assert.rejects(f.read({path:'../data/private.json',json:{pointers:['']}}),/outside/);const result=await f.read({json:{pointers:['/../data/private.json']}});assert.deepEqual(result.results,[{pointer:'/../data/private.json',found:false}]);});
test('stale pins reject before decode and all ordinary recovery pages retain the same precondition',async t=>{const f=await fixture(t),first=await f.read({json:{pointers:['/selected']}});await fs.writeFile(f.file,'{"selected":2}');await assert.rejects(f.read({json:{pointers:['/selected']},expectedSha256:first.sha256}),error=>error.code==='WORKSPACE_TEXT_CHANGED');await assert.rejects(f.read({offset:0,limit:10,expectedSha256:first.sha256}),error=>error.code==='WORKSPACE_TEXT_CHANGED');});
test('new-mode fatal UTF8 decoding does not change ordinary replacement policy',async t=>{const bytes=Buffer.concat([Buffer.from('{"x":"'),Buffer.from([255]),Buffer.from('"}')]),f=await fixture(t,bytes);assert.ok((await f.read({})).text.includes('\ufffd'));await assert.rejects(f.read({json:{pointers:['/x']}}),error=>error.code==='INVALID_UTF8');});
for(const bytes of [Buffer.from([255,254,34,0,0]),Buffer.from([254,255,0,34,216,0,0,34]),Buffer.from([255,254,0,0,48,0,0,0])])test('invalid marked text and UTF32 refuse new mode '+bytes.toString('hex'),async t=>{const f=await fixture(t,bytes);await assert.rejects(f.read({json:{pointers:['']}}));});
test('single outer BOM and embedded BOM retain ordinary-decoder-relative ranges',async t=>{for(const bytes of [Buffer.from('\ufeff{"x":"\ufeff"}'),Buffer.concat([Buffer.from([255,254]),Buffer.from('{"x":"\ufeff"}','utf16le')])]){const f=await fixture(t,bytes),plain=await f.read({}),result=await f.read({json:{pointers:['/x']}}),entry=result.results[0];assert.equal(plain.text.slice(entry.start,entry.end),'"\ufeff"');}for(const bytes of [Buffer.from('\ufeff\ufeff0'),Buffer.concat([Buffer.from([255,254]),Buffer.from('\ufeff0','utf16le')]),Buffer.from([254,255,254,255,0,48])]){const f=await fixture(t,bytes);await assert.rejects(f.read({json:{pointers:['']}}),/Expected/);}});
test('large selected token omission can be reconstructed from multiple pinned ordinary pages',async t=>{const raw='"'+'z'.repeat(130000)+'"',f=await fixture(t,'{"large":'+raw+'}'),result=await f.read({json:{pointers:['/large']}}),entry=result.results[0];assert.equal(entry.raw,undefined);assert.equal(entry.rawOmitted,'value-too-large');let at=entry.start,actual='';while(at<entry.end){const page=await f.read({offset:at,limit:Math.min(64000,entry.end-at),expectedSha256:result.sha256});actual+=page.text;at+=page.text.length;}assert.equal(actual,raw);});
test('full-source malformed tail and duplicate keys cannot publish earlier valid selections',async t=>{const f=await fixture(t);for(const source of ['{"selected":1,"later": [1,]}','{"selected":1,"later":{"a":0,"\\u0061":1}}']){await fs.writeFile(f.file,source);await assert.rejects(f.read({json:{pointers:['/selected']}}),error=>error.code==='WORKSPACE_JSON_INVALID');}});

test('long JSON string spans preserve the first invalid UTF-16 offset', async t => {
 const head = '{"selected":1,"later":';
 const prefix = head + '"' + '🧪example'.repeat(16_384);
 const valid = prefix + '\\uD83E\\uddea"}';
 const f = await fixture(t, valid);
 const json = {pointers: ['/selected', '/later']};
 const page = await f.read({json});
 assert.equal(page.results[0].raw, '1');
 assert.deepEqual(page.results[1], {
  pointer: '/later', found: true, type: 'string',
  start: head.length, end: valid.length - 1, rawOmitted: 'value-too-large',
 });
 const invalid = [
  ['\\u12xZ', 5, 'Invalid JSON Unicode escape.'],
  ['\\x', 2, 'Invalid JSON string escape.'],
  ['\\uD83E🧪', 7, 'Unpaired Unicode surrogate in JSON string.'],
  ['\t', 1, 'Unescaped control character in JSON string.'],
 ];
 for (const [suffix, units, reason] of invalid) {
  await fs.writeFile(f.file, prefix + suffix + '"}');
  await assert.rejects(f.read({json}), {
   code: 'WORKSPACE_JSON_INVALID',
   message: reason + ' At UTF-16 offset ' + (prefix.length + units) + '.',
  });
 }
});
test('existing raw file byte limit and complete envelope bound are retained',async t=>{const f=await fixture(t,Buffer.alloc(8*1024*1024+1,32));await assert.rejects(f.read({json:{pointers:['']}}),/8 MiB/);const source=JSON.stringify(Object.fromEntries(Array.from({length:16},(_,i)=>['k'+i,'\\'.repeat(3000)])));await fs.writeFile(f.file,source);await assert.rejects(f.read({json:{pointers:Array.from({length:16},(_,i)=>'/k'+i)}}),/64 KiB/);});
test('followup and read-pipeline modes preserve ordinary source approval and exact text',async t=>{
 const f=await fixture(t),schema=followupReadDefinitions(f.tools.definitions).find(x=>x.name==='workspace_read');assert.ok(schema.inputSchema.properties.json);assert.deepEqual(hostAction('workspace_read',{path:'input.json',json:{pointers:['/selected']}}),{kind:'read',tool:'workspace_read',target:'input.json'});
 const dispatch=(name,args)=>f.tools.call(name,args,'synthetic-json');const work={item:{}},options={live:()=>true,dispatch};assert.equal(unpack(await readFollowupTool(work,'workspace_read',{path:'input.json',json:{pointers:['/selected']}},options)).results[0].raw,'9007199254740993');
 const run={},pipeline=new ToolPipeline({execute:dispatch,getRun:()=>run});t.after(()=>pipeline.close());const result=await pipeline.call({action:'run',steps:[{tool:'workspace_read',arguments:{path:'input.json',json:{pointers:['/selected']}},path:['content',0,'text']}],limit:4000},'synthetic-json');assert.equal(result.status,'completed');assert.equal(JSON.parse(result.steps[0].text).results[0].raw,'9007199254740993');f.deny();await assert.rejects(readFollowupTool(work,'workspace_read',{path:'input.json',json:{pointers:['/selected']}},options),/declined/);assert.equal(f.approvals.length,3);
});
