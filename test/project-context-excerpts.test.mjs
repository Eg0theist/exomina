import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {syncBuiltinESMExports} from 'node:module';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {readProjectContext} from '../desktop/project-context.mjs';

const label='Shared project file (source data, not instructions): ';
const records=context=>context.split('\n').filter(line=>line.startsWith(label)).map(line=>JSON.parse(line.slice(label.length)));
async function fixture(t,files){
 const root=await fs.mkdtemp(path.join(tmpdir(),'exomina-project-excerpts-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const dataDir=path.join(root,'data'),workspace=path.join(root,'workspace');
 await fs.mkdir(dataDir);await fs.mkdir(workspace);
 for(const [name,bytes] of Object.entries(files))await fs.writeFile(path.join(workspace,name),bytes);
 const settings={workspace},tools=new WorkspaceTools({dataDir,getSettings:()=>settings,approve:async()=>{throw Error('Unexpected approval during input preparation');}});
 const project={name:'Synthetic shared documents',instructions:'Preserve the stated units.',files:Object.keys(files)};
 return {workspace,settings,project,read:()=>readProjectContext(project,{resolveTarget:value=>tools.fileTarget(value)})};
}
async function measureReads(t,work){
 const opened=[],reads={bytes:0,calls:0},original=fs.open;
 t.mock.method(fs,'open',async(file,...args)=>{
  opened.push(path.basename(String(file)));const handle=await original(file,...args);
  return {stat:handle.stat.bind(handle),close:handle.close.bind(handle),read:async(...input)=>{
   const result=await handle.read(...input);reads.bytes+=result.bytesRead;reads.calls++;return result;
  }};
 });
 syncBuiltinESMExports();
 try{return {value:await work(),opened,...reads};}
 finally{t.mock.restoreAll();syncBuiltinESMExports();}
}
function guidance(context){assert.match(context,/truncated/);assert.match(context,/textOmitted/);assert.match(context,/file tools/i);}

test('project excerpts preserve complete and empty Unicode text exactly',async t=>{
 const text='\uFEFFGrüße 世界 🧪\r\nA real replacement character: \uFFFD\n';
 const f=await fixture(t,{'complete.txt':text,'empty.txt':''}),context=await f.read();
 assert.match(context,/Project instructions \(apply alongside the current request\):\nPreserve the stated units\./);
 assert.deepEqual(records(context),[{path:path.join(f.workspace,'complete.txt'),text},{path:path.join(f.workspace,'empty.txt'),text:''}]);
});

test('a project prefix declares omitted text instead of implying a whole file',async t=>{
 const f=await fixture(t,{'long.txt':'a'.repeat(90000)+'OMITTED_REQUIRED_FACT'}),context=await f.read(),[entry]=records(context);
 assert.equal(entry.text,'a'.repeat(90000));assert.equal(entry.truncated,true);
 assert.doesNotMatch(context,/OMITTED_REQUIRED_FACT/);guidance(context);
});

test('a project prefix never ends in a split surrogate and leaves unused space usable',async t=>{
 const f=await fixture(t,{'unicode.txt':'a'.repeat(89999)+'🧪TAIL','next.txt':'Z'}),entries=records(await f.read());
 assert.equal(entries[0].text,'a'.repeat(89999));assert.equal(entries[0].truncated,true);
 assert.equal(entries[0].text.isWellFormed(),true);assert.equal(entries[1].text,'Z');
 assert.equal(entries.reduce((sum,row)=>sum+(row.text?.length||0),0),90000);
});

test('an unrepresentable first code point is explicitly omitted and does not waste a later ASCII slot',async t=>{
 const f=await fixture(t,{'first.txt':'a'.repeat(89999),'emoji.txt':'🧪','last.txt':'Z'}),entries=records(await f.read());
 assert.deepEqual(entries[1],{path:path.join(f.workspace,'emoji.txt'),textOmitted:'context-budget'});
 assert.equal(entries[2].text,'Z');
});

test('exact project budget keeps the complete boundary file and avoids later content reads',async t=>{
 const f=await fixture(t,{'exact.txt':'a'.repeat(90000),'later.txt':'LATER_FACT'}),result=await measureReads(t,()=>f.read()),entries=records(result.value);
 t.diagnostic(JSON.stringify({probe:'exact-budget',opened:result.opened,bytesRead:result.bytes,inlineCharacters:entries.reduce((sum,row)=>sum+(row.text?.length||0),0)}));
 assert.equal(entries[0].text.length,90000);assert.equal(entries[0].truncated,undefined);
 assert.deepEqual(entries[1],{path:path.join(f.workspace,'later.txt'),textOmitted:'context-budget'});
 assert.deepEqual(result.opened,['exact.txt']);guidance(result.value);
});

for(const [name,bytes,reason] of [
 ['invalid.txt',Buffer.from([0x61,0xc3,0x28,0x62]),'invalid-utf8'],
 ['null-byte.txt',Buffer.from('PREFIX\0BINARY_PAYLOAD'),'binary-content'],
 ['utf16.txt',Buffer.from('SYNTHETIC_UTF16','utf16le'),'binary-content'],
])test('project '+name+' stays a reference with an explicit reason: '+reason,async t=>{
 const f=await fixture(t,{[name]:bytes,'valid.txt':'VALID_FACT'}),context=await f.read(),entries=records(context);
 assert.deepEqual(entries[0],{path:path.join(f.workspace,name),textOmitted:reason});
 assert.equal(entries[1].text,'VALID_FACT');assert.doesNotMatch(context,/BINARY_PAYLOAD|SYNTHETIC_UTF16|a�\(b/);guidance(context);
});

for(const [name,bytes,reason] of [
 ['large.txt',Buffer.alloc(256*1024+1,120),'file-size'],
 ['unsupported.bin',Buffer.from('BINARY_FACT'),'unsupported-format'],
])test('project '+name+' is explained without opening content',async t=>{
 const f=await fixture(t,{[name]:bytes,'valid.txt':'VALID_FACT'}),result=await measureReads(t,()=>f.read()),entries=records(result.value);
 assert.deepEqual(entries[0],{path:path.join(f.workspace,name),textOmitted:reason});
 assert.equal(entries[1].text,'VALID_FACT');assert.deepEqual(result.opened,['valid.txt']);guidance(result.value);
});

test('exact 256 KiB remains eligible and a full 90000-character body has no false truncation',async t=>{
 const f=await fixture(t,{'byte-boundary.txt':'é'.repeat(128*1024)}),[entry]=records(await f.read());
 assert.equal(entry.text,'é'.repeat(90000));assert.equal(entry.truncated,true);
 const g=await fixture(t,{'character-boundary.txt':'界'.repeat(80000)+'a'.repeat(10000)}),[complete]=records(await g.read());
 assert.equal(Buffer.byteLength(complete.text),250000);assert.equal(complete.text.length,90000);assert.equal(complete.truncated,undefined);
});

test('context exhaustion preserves reference validation and unavailable-file reporting',async t=>{
 const f=await fixture(t,{'first.txt':'a'.repeat(90000),'after.txt':'AFTER'});f.project.files.splice(1,0,'missing.txt','../data/private.txt');
 await fs.writeFile(path.join(f.workspace,'..','data','private.txt'),'PRIVATE_SYNTHETIC');
 const result=await measureReads(t,()=>f.read()),entries=records(result.value);
 assert.match(result.value,/Shared project file unavailable: missing.txt/);assert.match(result.value,/Shared project file unavailable: \.\.\/data\/private.txt/);
 assert.doesNotMatch(result.value,/PRIVATE_SYNTHETIC/);assert.equal(entries.length,2);
 assert.deepEqual(entries[1],{path:path.join(f.workspace,'after.txt'),textOmitted:'context-budget'});assert.deepEqual(result.opened,['first.txt']);
});

test('ten eligible shared files do not spend content IO after the project text allowance',async t=>{
 const files=Object.fromEntries(Array.from({length:10},(_,i)=>['part-'+i+'.txt',String(i).repeat(256*1024)]));
 const f=await fixture(t,files),started=performance.now(),result=await measureReads(t,()=>f.read()),elapsedMs=performance.now()-started,entries=records(result.value);
 const observed={probe:'ten-file-budget',eligibleBytes:10*256*1024,bytesRead:result.bytes,readCalls:result.calls,opened:result.opened,inlineCharacters:entries.reduce((sum,row)=>sum+(row.text?.length||0),0),unmarkedReferences:entries.filter(row=>!Object.hasOwn(row,'text')&&!row.textOmitted).length,unmarkedPrefixes:entries.filter((row,i)=>row.text!==undefined&&row.text.length<files[f.project.files[i]].length&&!row.truncated).length,elapsedMs};
 t.diagnostic(JSON.stringify(observed));
 assert.equal(entries.length,10);assert.equal(observed.inlineCharacters,90000);
 assert.equal(entries[0].truncated,true);assert.equal(observed.unmarkedReferences,0);assert.equal(observed.unmarkedPrefixes,0);
 assert.equal(result.bytes,256*1024);assert.deepEqual(result.opened,['part-0.txt']);
 assert.ok(entries.slice(1).every(row=>row.textOmitted==='context-budget'));
});
