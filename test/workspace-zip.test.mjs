import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import {deflateRawSync} from 'node:zlib';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {workspaceZipInput,inspectWorkspaceZip,ZIP_LIMITS} from '../desktop/workspace-zip.mjs';
import {ToolPipeline} from '../desktop/tool-pipeline.mjs';
import {hostAction} from '../desktop/permissions.mjs';
import {makeZip,zipInspectionCases,utf16} from './support/zip-inspection-cases.mjs';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const unpack=raw=>{assert.ok(Buffer.byteLength(raw.content[0].text)<=65536);return JSON.parse(raw.content[0].text);};
async function fixture(t,entries=[{name:'note.txt',method:8,data:'Known project text 🧪\n'}],options={}){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-zip-read-')),workspace=path.join(root,'workspace'),dataDir=path.join(root,'data');
 await fs.mkdir(workspace);await fs.mkdir(dataDir);t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const encoded=makeZip(entries,options),file=path.join(workspace,'project.zip');await fs.writeFile(file,encoded.bytes);
 const settings={workspace},approvals=[];let approval=async()=>true;
 const tools=new WorkspaceTools({dataDir,getSettings:()=>settings,approve:async request=>{approvals.push(request);return approval(request);}});
 t.after(()=>tools.close());
 const read=async(args={},id='synthetic')=>unpack(await tools.call('workspace_read',{path:'project.zip',zip:{},...args},id));
 const select=async(entry=1,args={})=>read({expectedSha256:hash(encoded.bytes),zip:{entry,...args}});
 return {root,workspace,dataDir,file,encoded,settings,tools,approvals,read,select,approve(fn){approval=fn;}};
}
async function patchFs(t,method,replace,work){t.mock.method(fs,method,replace(fs[method]));syncBuiltinESMExports();try{return await work();}finally{t.mock.restoreAll();syncBuiltinESMExports();}}
async function listAll(f,pathValue='project.zip',pages=[20]){
 const rows=[];let fromEntry=1,sha256,calls=0;
 for(;;){const page=await f.read({path:pathValue,zip:{fromEntry,maxEntries:pages[calls%pages.length]},...(sha256?{expectedSha256:sha256}:{})});calls++;sha256??=page.sha256;assert.equal(page.sha256,sha256);assert.equal(page.metadataVerified,false);rows.push(...page.entries);if(page.nextEntry===null)break;assert.ok(page.nextEntry>fromEntry);fromEntry=page.nextEntry;assert.ok(calls<=10001);}
 return {rows,sha256,calls};
}

test('24 frozen questions recover exact source identities/text or declared refusal through production WorkspaceTools',async t=>{
 const f=await fixture(t);await fs.rm(f.file);let questions=0,calls=0;
 for(const item of zipInspectionCases){
  const encoded=makeZip(item.entries,{comment:item.comment}),file=path.join(f.workspace,item.path),sha256=hash(encoded.bytes);await fs.writeFile(file,encoded.bytes);
  for(const question of item.questions){
   if(question.kind==='catalog'){
    const result=await listAll(f,item.path,[1,3,2]);calls+=result.calls;
    assert.equal(result.sha256,sha256);assert.equal(result.rows.length,item.entries.length);
    result.rows.forEach((row,index)=>{
     const source=item.entries[index],rawName=source.rawName??Buffer.from(source.name),data=Buffer.isBuffer(source.data)?source.data:Buffer.from(source.data??'');
     assert.equal(row.entry,index+1);assert.equal(row.name,source.rawName?null:source.name);assert.equal(row.rawNameBase64,rawName.toString('base64'));assert.equal(row.declaredBytes,data.length);const reason=source.reason??(source.name?.endsWith('/')?'directory':null);assert.equal(row.reason,reason);assert.equal(row.eligibleForTextRead,reason===null);
    });
   }else if(question.kind==='error'){
    await assert.rejects(f.read({path:item.path,expectedSha256:sha256,zip:{entry:question.entry}}),new RegExp(question.pattern));calls++;
   }else{
    let offset=0,joined='',pages=0;
    for(;;){
     const result=await f.read({path:item.path,expectedSha256:sha256,zip:{entry:question.entry,offset,limit:question.kind==='paged'?733:16000}});calls++;pages++;
     assert.equal(result.contentVerified,true);assert.equal(result.entry.entry,question.entry);assert.equal(result.sha256,sha256);assert.equal(result.offset,offset);assert.equal(result.totalCharacters,question.text.length);assert.equal(result.text,question.text.slice(offset,offset+result.text.length));assert.equal(result.text.isWellFormed(),true);
     const source=item.entries[question.entry-1],bytes=Buffer.isBuffer(source.data)?source.data:Buffer.from(source.data);assert.equal(result.memberSha256,hash(bytes));
     joined+=result.text;if(result.nextOffset===null)break;assert.ok(result.nextOffset>offset);offset=result.nextOffset;assert.ok(pages<1000);
    }
    assert.equal(joined,question.text);
   }
   questions++;
  }
  assert.deepEqual(await fs.readFile(file),encoded.bytes,'ZIP original bytes are unchanged');
 }
 assert.equal(questions,24);assert.deepEqual((await fs.readdir(f.workspace)).sort(),zipInspectionCases.map(item=>item.path).sort(),'only original archives exist; no members were extracted');assert.deepEqual(await fs.readdir(f.dataDir),[]);
 assert.equal(f.approvals.length,calls,'every page/selection passes read approval');t.diagnostic(JSON.stringify({corpora:6,questions,approvedCalls:calls,originalsUnchanged:true,noExtraction:true}));
});

test('central-directory order defines identities independently of local physical order',async t=>{
 const f=await fixture(t,[{name:'same.txt',data:'PHYSICAL FIRST'},{name:'same.txt',data:'PHYSICAL SECOND'}],{centralOrder:[1,0]});
 const catalog=await listAll(f);assert.deepEqual(catalog.rows.map(row=>row.entry),[1,2]);assert.equal((await f.select(1)).text,'PHYSICAL SECOND');assert.equal((await f.select(2)).text,'PHYSICAL FIRST');
});
test('catalog pages recover all identities with fixed/variable page sizes and empty/end handling',async t=>{
 const entries=Array.from({length:87},(_,i)=>({name:`item-${i}.txt`,data:`VALUE ${i}`})),f=await fixture(t,entries);
 for(const pages of [[1],[7],[20],[3,19,2,11]])assert.deepEqual((await listAll(f,'project.zip',pages)).rows.map(row=>row.entry),entries.map((_,i)=>i+1));
 const end=await f.read({expectedSha256:hash(f.encoded.bytes),zip:{fromEntry:88}});assert.deepEqual(end.entries,[]);assert.equal(end.nextEntry,null);
 await assert.rejects(f.read({expectedSha256:hash(f.encoded.bytes),zip:{fromEntry:89}}),/beyond/);
 const empty=await fixture(t,[]);assert.equal((await empty.read()).totalEntries,0);assert.equal((await empty.read()).nextEntry,null);
});
test('escaped ZIP catalog names fit the MCP result limit and retain entry order', async t => {
 const entries = Array.from({length: 20}, (_, index) => ({
  name: '"'.repeat(1020) + index, data: 'small',
 }));
 const f = await fixture(t, entries);
 const sizes = [], rows = [];
 let fromEntry = 1, expectedSha256;
 for (;;) {
  const raw = await f.tools.call('workspace_read', {
   path: 'project.zip', zip: {fromEntry, maxEntries: 20}, expectedSha256,
  }, 'synthetic-cap');
  sizes.push(Buffer.byteLength(JSON.stringify(raw)));
  const page = unpack(raw);
  expectedSha256 ??= page.sha256;
  assert.equal(page.sha256, expectedSha256);
  rows.push(...page.entries);
  if (page.nextEntry === null) {
   break;
  }
  assert.equal(page.nextEntry, page.entries.at(-1).entry + 1);
  assert.ok(page.nextEntry > fromEntry);
  fromEntry = page.nextEntry;
 }
 assert.deepEqual(rows.map(row => row.entry), entries.map((_, index) => index + 1));
 assert.deepEqual(rows.map(row => row.name), entries.map(entry => entry.name));
 t.diagnostic(`ZIP catalog pages in bytes: ${sizes.join(', ')}`);
 assert.ok(sizes.length > 1);
 assert.ok(Math.max(...sizes) <= 65_536);
});

test('escaped ZIP member text fits the MCP result limit with exact Unicode pages', async t => {
 const source = ('\x01'.repeat(97) + '🧪"\\\n').repeat(250);
 const f = await fixture(t, [{name: 'control.txt', data: source}]);
 const expectedSha256 = hash(f.encoded.bytes), memberSha256 = hash(source);
 const sizes = [], fragments = [];
 let offset = 0;
 for (;;) {
  const raw = await f.tools.call('workspace_read', {
   path: 'project.zip', expectedSha256, zip: {entry: 1, offset, limit: 16000},
  }, 'synthetic-cap');
  sizes.push(Buffer.byteLength(JSON.stringify(raw)));
  const page = unpack(raw);
  assert.equal(page.sha256, expectedSha256);
  assert.equal(page.memberSha256, memberSha256);
  assert.equal(page.contentVerified, true);
  assert.equal(page.offset, offset);
  assert.equal(page.text.isWellFormed(), true);
  fragments.push(page.text);
  if (page.nextOffset === null) {
   break;
  }
  assert.equal(page.nextOffset, offset + page.text.length);
  assert.ok(page.nextOffset > offset);
  offset = page.nextOffset;
 }
 assert.equal(fragments.join(''), source);
 t.diagnostic(`ZIP text pages in bytes: ${sizes.join(', ')}`);
 assert.ok(Math.max(...sizes) <= 65_536);
});
test('UTF-16 offsets never split surrogate pairs and full decoding precedes paging',async t=>{
 const f=await fixture(t,[{name:'emoji.txt',data:'a🧪b🧪c'}]);const one=await f.select(1,{limit:2});assert.equal(one.text,'a');assert.equal(one.nextOffset,1);const two=await f.select(1,{offset:one.nextOffset,limit:2});assert.equal(two.text,'🧪');assert.equal(two.nextOffset,3);await assert.rejects(f.select(1,{offset:2}),/splits/);await assert.rejects(f.select(1,{offset:99}),/beyond/);
});

for(const args of [{zip:null},{zip:[]},{zip:{unknown:1}},{zip:{entry:1}},{zip:{fromEntry:2}},{zip:{maxEntries:21}},{zip:{fromEntry:0}},{zip:{entry:0},expectedSha256:'a'.repeat(64)},{zip:{entry:1,limit:1},expectedSha256:'a'.repeat(64)},{zip:{entry:1,fromEntry:1},expectedSha256:'a'.repeat(64)},{zip:{offset:1}},{zip:{},find:'a'},{zip:{},table:{delimiter:','}},{zip:{},offset:0},{zip:{},limit:10},{zip:{},expectedSha256:'ABC'}]){
 test('invalid ZIP options are refused before approval: '+JSON.stringify(args),async t=>{const f=await fixture(t);await assert.rejects(f.read(args));assert.equal(f.approvals.length,0);});
}
test('selected ZIP options/path/fingerprint are captured before approval',async t=>{
 const f=await fixture(t),args={path:'project.zip',expectedSha256:hash(f.encoded.bytes),zip:{entry:1,offset:0,limit:10}};
 f.approve(async()=>{args.path='missing.zip';args.expectedSha256='0'.repeat(64);args.zip.entry=2;args.zip.offset=4;args.zip.limit=100;return true;});const result=unpack(await f.tools.call('workspace_read',args,'synthetic'));assert.equal(result.path,'project.zip');assert.equal(result.entry.entry,1);assert.equal(result.text,'Known proj');
});
for(const request of [{zip:{}},{zip:{fromEntry:2}},{zip:{entry:1}}]){
 test('read denial preserves archives and prevents evidence for '+JSON.stringify(request),async t=>{const f=await fixture(t);f.approve(async()=>false);await assert.rejects(f.read({...request,expectedSha256:hash(f.encoded.bytes)}),/declined/);assert.deepEqual(await fs.readFile(f.file),f.encoded.bytes);assert.deepEqual(await fs.readdir(f.workspace),['project.zip']);assert.equal(f.tools.zipReads.size,0);});
}
test('source fingerprint mismatch blocks catalog continuation and all selected text',async t=>{
 const f=await fixture(t);const catalog=await f.read();const next=makeZip([{name:'other.txt',data:'NEW'}]);await fs.writeFile(f.file,next.bytes);
 for(const zip of [{fromEntry:2},{entry:1}])await assert.rejects(f.read({expectedSha256:catalog.sha256,zip}),/bytes changed/);
});
test('workspace retargeting and private paths retain production refusal boundaries',async t=>{
 const f=await fixture(t),other=path.join(f.root,'other');await fs.mkdir(other);await fs.writeFile(path.join(other,'project.zip'),f.encoded.bytes);
 f.approve(async()=>{f.settings.workspace=other;return true;});await assert.rejects(f.read(),/changed/i);f.settings.workspace=f.workspace;
 await assert.rejects(f.read({path:'../data/private.zip'}),/outside/);
 const privateRoot=path.join(f.workspace,'private-data');await fs.mkdir(privateRoot);await fs.writeFile(path.join(privateRoot,'project.zip'),f.encoded.bytes);
 const tools=new WorkspaceTools({dataDir:f.dataDir,privateDirs:[privateRoot],getSettings:()=>f.settings,approve:async()=>{throw Error('approval must not be reached');}});
 await assert.rejects(tools.call('workspace_read',{path:'private-data/project.zip',zip:{}},'private'),/account stores/);
});
test('changed links during approval cannot redirect archive reads',async t=>{
 const f=await fixture(t),left=path.join(f.workspace,'left'),right=path.join(f.workspace,'right'),alias=path.join(f.workspace,'chosen');await fs.mkdir(left);await fs.mkdir(right);await fs.writeFile(path.join(left,'project.zip'),f.encoded.bytes);await fs.writeFile(path.join(right,'project.zip'),makeZip([{name:'other.txt',data:'WRONG'}]).bytes);await fs.symlink(left,alias,process.platform==='win32'?'junction':'dir');
 f.approve(async()=>{await fs.rm(alias);await fs.symlink(right,alias,process.platform==='win32'?'junction':'dir');return true;});await assert.rejects(f.read({path:'chosen/project.zip'}),/changed/i);
});
test('same-path changes during final async publication are refused',async t=>{
 const f=await fixture(t);let stats=0,changed=false;
 await patchFs(t,'stat',original=>async function(file,...args){
  // The ordinary reader checks the path twice; the outer reader then verifies
  // its pre-read receipt after inflate. Mutate at that final observed stat.
  if(String(file)===f.file&&++stats===4){changed=true;await fs.writeFile(f.file,makeZip([{name:'other.txt',data:'CHANGED'}]).bytes);}
  return original(file,...args);
 },()=>assert.rejects(f.select(),/changed/i));assert.equal(changed,true);
});
test('pending approvals respect per-chat/global concurrency and stop prevents late reads',async t=>{
 const f=await fixture(t),answers=new Map();f.approve(request=>new Promise(resolve=>answers.set(request.conversationId,resolve)));
 const first=f.read({},'one'),second=f.read({},'two');first.catch(()=>{});second.catch(()=>{});
 const until=performance.now()+3000;while(answers.size<2){assert.ok(performance.now()<until);await new Promise(resolve=>setImmediate(resolve));}
 await assert.rejects(f.read({},'one'),/busy/);await assert.rejects(f.read({},'three'),/busy/);f.tools.cancel('one');await assert.rejects(first,/stopped/);answers.get('one')(true);answers.get('two')(false);await assert.rejects(second,/declined/);assert.equal(f.tools.zipReads.size,0);assert.deepEqual(await fs.readFile(f.file),f.encoded.bytes);
});
test('Stop during async Deflate returns no member evidence',async t=>{
 const f=await fixture(t,[{name:'large.txt',method:8,data:Buffer.alloc(900000,65)}]);
 // The bounded read completes in one chunk; schedule cancellation once its
 // handle closes, before the inflate callback can publish any result.
 let scheduled=false;await patchFs(t,'open',original=>async function(...args){const handle=await original(...args),close=handle.close.bind(handle);handle.close=async()=>{await close();if(!scheduled){scheduled=true;setImmediate(()=>f.tools.cancel('synthetic'));}};return handle;},()=>assert.rejects(f.select(),/stopped/));assert.equal(scheduled,true);
});
test('existing host read classification and pipeline retain the same approved route',async t=>{
 const f=await fixture(t);assert.deepEqual(hostAction('workspace_read',{path:'project.zip',zip:{}}),{kind:'read',tool:'workspace_read',target:'project.zip'});
 const run={},pipeline=new ToolPipeline({execute:(name,args,id)=>f.tools.call(name,args,id),getRun:()=>run,authorizeEvidence:async()=>true});t.after(()=>pipeline.close());
 const result=await pipeline.call({action:'run',steps:[{tool:'workspace_read',arguments:{path:'project.zip',zip:{}}}]},'synthetic');assert.equal(result.status,'completed');assert.equal(result.completedSteps,1);assert.equal(f.approvals.length,1);assert.ok(f.tools.definitions.find(item=>item.name==='workspace_read').inputSchema.properties.zip);
});

const mutateCases=[
 ['not ZIP',()=>Buffer.from('not a zip archive at all')],
 ['truncated end',z=>z.bytes.subarray(0,z.bytes.length-1)],
 ['trailing bytes',z=>Buffer.concat([z.bytes,Buffer.from('tail')])],
 ['split disk',z=>{z.bytes.writeUInt16LE(1,z.endOffset+4);return z.bytes;}],
 ['count mismatch',z=>{z.bytes.writeUInt16LE(3,z.endOffset+10);return z.bytes;}],
 ['ZIP64 sentinel',z=>{z.bytes.writeUInt16LE(65535,z.endOffset+8);z.bytes.writeUInt16LE(65535,z.endOffset+10);return z.bytes;}],
 ['directory bound',z=>{z.bytes.writeUInt32LE(z.directoryOffset+1,z.endOffset+16);return z.bytes;}],
 ['central signature',z=>{z.bytes.writeUInt32LE(0,z.directoryOffset);return z.bytes;}],
 ['central name bound',z=>{z.bytes.writeUInt16LE(2000,z.directoryOffset+28);return z.bytes;}],
 ['local signature',z=>{z.bytes.writeUInt32LE(0);return z.bytes;}],
 ['local identity',z=>{z.bytes[z.locations[0].local+30]^=1;return z.bytes;}],
 ['local flags',z=>{z.bytes.writeUInt16LE(0,z.locations[0].local+6);return z.bytes;}],
 ['data overlap',z=>{z.bytes.writeUInt32LE(999999,z.locations[0].central+20);return z.bytes;}],
 ['local CRC',z=>{z.bytes.writeUInt32LE(123,z.locations[0].local+14);return z.bytes;}],
 ['directory disk',z=>{z.bytes.writeUInt16LE(1,z.locations[0].central+34);return z.bytes;}],
 ['overlap local range',z=>{z.bytes.writeUInt32LE(0,z.locations[1].central+42);return z.bytes;}]
];
for(const [name,mutate] of mutateCases)test('malformed structure refuses catalog before evidence: '+name,async t=>{const f=await fixture(t,[{name:'same.txt',data:'A'},{name:'same.txt',data:'B'}]);const bytes=mutate(f.encoded);await fs.writeFile(f.file,bytes);await assert.rejects(f.read());});

for(const [name,source,pattern] of [
 ['wrong CRC',{name:'bad.txt',data:'DATA'},/CRC/],
 ['binary',{name:'binary',data:Buffer.from([0,1])},/binary/],
 ['invalid UTF8 tail',{name:'invalid',data:Buffer.from([65,66,0xff])},/UTF-8/],
 ['invalid UTF16 tail',{name:'invalid',data:Buffer.from([0xff,0xfe,0x41])},/UTF-16/],
 ['UTF32',{name:'invalid',data:Buffer.from([0xff,0xfe,0,0,65,0,0,0])},/UTF-32/],
 ['truncated Deflate',{name:'bad',method:8,data:'DATA',compressed:deflateRawSync(Buffer.from('DATA')).subarray(0,-1)},/Deflate/],
 ['trailing Deflate',{name:'bad',method:8,data:'DATA',compressed:Buffer.concat([deflateRawSync(Buffer.from('DATA')),Buffer.from([1,2])])},/trailing/],
 ['Deflate wrong declared output',{name:'bad',method:8,data:'A',compressed:deflateRawSync(Buffer.from('ABCDE'))},/output limit/]
])test('full member validation withholds first text page: '+name,async t=>{
 const f=await fixture(t,[source]);if(name==='wrong CRC'){f.encoded.bytes[f.encoded.locations[0].data]^=1;await fs.writeFile(f.file,f.encoded.bytes);}
 await f.read();await assert.rejects(f.select(1,{limit:2}),pattern);
});
for(const descriptor of ['signed','unsigned'])test('corrupt '+descriptor+' descriptor rejects the catalog',async t=>{const f=await fixture(t,[{name:'a.txt',method:8,data:'DATA',descriptor}]);f.encoded.bytes[f.encoded.locations[0].descriptor+(descriptor==='signed'?4:0)]^=1;await fs.writeFile(f.file,f.encoded.bytes);await assert.rejects(f.read(),/descriptor/);});

const extra=(id,data=Buffer.alloc(0))=>{const header=Buffer.alloc(4);header.writeUInt16LE(id);header.writeUInt16LE(data.length,2);return Buffer.concat([header,data]);};
for(const [name,entry,reason] of [
 ['unknown flags',{name:'note',data:'text',flags:0x900},'flags'],
 ['new version',{name:'note',data:'text'},'version'],
 ['unicode override',{name:'note',data:'text',extra:extra(0x7075,Buffer.from([1,0,0,0,0,65]))},'filename-override'],
 ['malformed UTF8 name',{name:'note',rawName:Buffer.from([0xff]),data:'text'},'filename-encoding'],
 ['high ratio',{name:'large',method:8,data:Buffer.alloc(1024*1024,65)},'compression-ratio'],
 ['oversize member',{name:'large',method:8,data:Buffer.alloc(8*1024*1024+1,65)},'member-size']
])test('unsupported member remains cataloged with exact reason: '+name,async t=>{const f=await fixture(t,[entry]);if(name==='new version'){f.encoded.bytes.writeUInt16LE(21,4);f.encoded.bytes.writeUInt16LE(21,f.encoded.locations[0].central+6);await fs.writeFile(f.file,f.encoded.bytes);}const page=await f.read();assert.equal(page.entries[0].reason,reason);assert.equal(page.entries[0].eligibleForTextRead,false);await assert.rejects(f.select(),new RegExp(reason));});
for(const [name,entries] of [
 ['long filename',[{name:'A'.repeat(1025),data:'a'}]],
 ['ZIP64 extra',[{name:'a',data:'a',extra:extra(1)}]],
 ['truncated extra',[{name:'a',data:'a',extra:Buffer.from([1,2])}]],
 ['too many entries',Array.from({length:10001},()=>({name:'a',data:''}))]
])test('archive input limit refuses '+name,async t=>{const f=await fixture(t,entries);await assert.rejects(f.read());});
test('32 MiB input limit is checked before allocating archive data',async t=>{const f=await fixture(t);await fs.truncate(f.file,32*1024*1024+1);await assert.rejects(f.read(),/32 MiB/);});
test('ambiguous end records inside comments are refused rather than selecting another identity',async t=>{
 const fake=Buffer.alloc(22);fake.writeUInt32LE(0x06054b50);const f=await fixture(t,[{name:'a',data:'text'}],{comment:fake});await assert.rejects(f.read(),/ambiguous/);
});
test('cataloging compressed members does not imply a successful integrity/content check',async t=>{const f=await fixture(t,[{name:'broken.txt',method:8,data:'DATA',compressed:Buffer.from([1,2,3])}]);const page=await f.read();assert.equal(page.metadataVerified,false);assert.equal(page.entries[0].eligibleForTextRead,true);await assert.rejects(f.select(),/Deflate/);});
