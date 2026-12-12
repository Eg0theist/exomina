import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {ToolPipeline} from '../desktop/tool-pipeline.mjs';
import {hostAction} from '../desktop/permissions.mjs';
import {followupReadDefinitions,readFollowupTool} from '../desktop/followup-tools.mjs';
import {sourcePassageCases} from './support/source-passage-cases.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const unpack=result=>JSON.parse(result.content[0].text);
async function fixture(t,bytes='ordinary text'){
 const root=await fs.mkdtemp(path.join(tmpdir(),'exomina-source-passages-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const dataDir=path.join(root,'data'),workspace=path.join(root,'workspace');await fs.mkdir(dataDir);await fs.mkdir(workspace);
 const file=path.join(workspace,'source.txt');await fs.writeFile(file,bytes);
 const settings={workspace},approvals=[];
 const tools=new WorkspaceTools({dataDir,getSettings:()=>settings,approve:async request=>{approvals.push(request);return true;}});
 return {root,dataDir,workspace,file,settings,approvals,tools,read:async args=>unpack(await tools.call('workspace_read',{path:'source.txt',...args},'synthetic-find'))};
}
async function patchFs(t,method,replace,work){
 t.mock.method(fs,method,replace(fs[method]));syncBuiltinESMExports();
 try{return await work();}finally{t.mock.restoreAll();syncBuiltinESMExports();}
}
function checkExcerpts(data,needle,result){
 assert.ok(result.matches.length<=20);
 let previous=-1;
 for(const match of result.matches){
  assert.ok(match.start>previous);previous=match.start;
  assert.ok(match.start>=result.searchedFrom&&match.start<result.searchedTo);
  assert.equal(match.end,match.start+needle.length);assert.equal(data.slice(match.start,match.end),needle);
  assert.ok(match.excerptStart<=match.start&&match.excerptEnd>=match.end);
  assert.ok(match.start-match.excerptStart<=80&&match.excerptEnd-match.end<=80);
  assert.equal(match.text,data.slice(match.excerptStart,match.excerptEnd));assert.equal(match.text.isWellFormed(),true);
 }
}
function oracle(data,needle){const starts=[];for(let at=0;at<data.length;at++)if(data.slice(at,at+needle.length)===needle)starts.push(at);return starts;}
async function allMatches(f,data,needle,spans){
 const starts=[];let offset=0,sha256,pages=0;
 for(;;){
  const result=await f.read({find:needle,offset,limit:spans[pages%spans.length],...(sha256?{expectedSha256:sha256}:{})});
  pages++;sha256??=result.sha256;assert.equal(result.sha256,sha256);
  assert.equal(result.searchedFrom,offset);checkExcerpts(data,needle,result);starts.push(...result.matches.map(hit=>hit.start));
  if(result.nextOffset===null){assert.equal(result.searchedTo,data.length);break;}
  assert.equal(result.nextOffset,result.searchedTo);assert.ok(result.nextOffset>offset,'every nonterminal page advances');offset=result.nextOffset;
  assert.ok(pages<=data.length+1,'pagination terminates');
 }
 assert.deepEqual(starts,oracle(data,needle));return {starts,pages};
}

test('six frozen source questions recover exact answers/ranges with at least 75 percent fewer result bytes',async t=>{
 const f=await fixture(t),results=[];
 for(const item of sourcePassageCases){
  await fs.writeFile(path.join(f.workspace,item.path),item.bytes);
  let baselineBytes=0,baselineCalls=0,joined='',offset=0;
  for(;;){
   const raw = await f.tools.call(
    'workspace_read', {path: item.path, offset, limit: 64000}, 'synthetic-corpus',
   );
   assert.ok(Buffer.byteLength(JSON.stringify(raw)) <= 65536, item.path);
   baselineBytes += Buffer.byteLength(raw.content[0].text);
   baselineCalls++;
   const page = unpack(raw);
   assert.ok(page.text.isWellFormed(), item.path);
   joined += page.text;
   if (joined.includes(item.answer)) {
    break;
   }
   assert.notEqual(page.nextOffset,null);offset=page.nextOffset;
  }
  assert.equal(joined.slice(item.start,item.start+item.answer.length),item.answer);
  let findBytes=0,findCalls=0,sha256,found;offset=0;
  for(;;){
   const raw=await f.tools.call('workspace_read',{path:item.path,find:item.needle,offset,limit:64000,...(sha256?{expectedSha256:sha256}:{})},'synthetic-corpus');findBytes+=Buffer.byteLength(raw.content[0].text);findCalls++;
   const page=unpack(raw);sha256??=page.sha256;assert.equal(page.sha256,hash(item.bytes));checkExcerpts(item.text,item.needle,page);
   found=page.matches.find(hit=>hit.text.includes(item.answer));if(found)break;
   assert.notEqual(page.nextOffset,null);offset=page.nextOffset;
  }
  assert.equal(found.start,item.start);assert.equal(found.end,item.end);
  const recovered=await f.tools.call('workspace_read',{path:item.path,offset:found.start,limit:item.answer.length,expectedSha256:sha256},'synthetic-corpus');
  assert.equal(unpack(recovered).text,item.answer);
  // Include the pinned ordinary read used to recover the exact answer.
  const recoveryBytes=Buffer.byteLength(recovered.content[0].text);assert.ok(findBytes+recoveryBytes<=baselineBytes*0.25,item.path);
  assert.deepEqual(await fs.readFile(path.join(f.workspace,item.path)),item.bytes,'the original source bytes stay unchanged');
  results.push({path:item.path,start:found.start,end:found.end,baselineCalls,baselineBytes,findCalls,findBytes,recoveryBytes,correct:true});
 }
 const totals=results.reduce((sum,row)=>({baselineCalls:sum.baselineCalls+row.baselineCalls,baselineBytes:sum.baselineBytes+row.baselineBytes,findCalls:sum.findCalls+row.findCalls,findBytes:sum.findBytes+row.findBytes,recoveryBytes:sum.recoveryBytes+row.recoveryBytes}),{baselineCalls:0,baselineBytes:0,findCalls:0,findBytes:0,recoveryBytes:0});
 t.diagnostic(JSON.stringify({kind:'source-passage-corpus',results,totals,scope:'Synthetic literal questions; result-byte comparison, not model performance, disk IO or subscription savings.'}));
});

for(const spans of [[1],[2],[7],[19],[20],[21],[37],[64000],[3,17,1,64,5]])test('all 120 overlapping source matches occur once with spans '+spans.join('/'),async t=>{
 const data='a'.repeat(121),f=await fixture(t,data),result=await allMatches(f,data,'aa',spans);assert.equal(result.starts.length,120);
});
for(const [data,needle] of [
 ['prefix x.*[42] end x.*[42]','x.*[42]'],
 ['CASE Case case','Case'],
 ['é e\u0301 é','é'],
 ['first\r\nsecond\r\nthird','\r\n'],
 ['space  target  space',' target '],
 ['🧪🧪🧪 Grüße 世界 🧪🧪','🧪🧪'],
 ['one\ntwo\nthree\none\ntwo','one\ntwo'],
 ['a'.repeat(260),'a'.repeat(256)],
])test('literal matching preserves '+JSON.stringify(needle),async t=>{const f=await fixture(t,data);await allMatches(f,data,needle,[1,4,2,17]);});

test('cross-span matches are complete while coverage is only candidate starts',async t=>{
 const f=await fixture(t,'abcNEEDLEtail'),result=await f.read({find:'NEEDLE',limit:4});
 assert.equal(result.searchedFrom,0);assert.equal(result.searchedTo,4);assert.equal(result.nextOffset,4);
 assert.equal(result.matches[0].start,3);assert.equal(result.matches[0].end,9);assert.equal(result.matches[0].text,'abcNEEDLEtail');
});
test('a match starting exactly at a scan end belongs only to the next interval',async t=>{
 const f=await fixture(t,'abcdmarker'),first=await f.read({find:'marker',limit:4});
 assert.deepEqual(first.matches,[]);assert.equal(first.nextOffset,4);
 const next=await f.read({find:'marker',offset:4,limit:4,expectedSha256:first.sha256});
 assert.deepEqual(next.matches.map(hit=>hit.start),[4]);assert.equal(next.searchedFrom,4);
});
test('a capped page resumes at the first unreturned start and last-page null is only EOF from its starting point',async t=>{
 const f=await fixture(t,'a'.repeat(60)),first=await f.read({find:'aa',limit:64000});
 assert.equal(first.matches.length,20);assert.equal(first.searchedTo,20);assert.equal(first.nextOffset,20);
 const last=await f.read({find:'aa',offset:40,limit:64000,expectedSha256:first.sha256});
 assert.equal(last.searchedFrom,40);assert.equal(last.matches.length,19);assert.equal(last.nextOffset,null);assert.equal(last.searchedTo,60);
});
test('no-hit pages disclose their interval instead of asserting whole-file absence',async t=>{
 const f=await fixture(t,'ordinary found later'),first=await f.read({find:'found',limit:4});
 assert.deepEqual(first.matches,[]);assert.equal(first.searchedTo,4);assert.equal(first.nextOffset,4);
 const next=await f.read({find:'found',offset:4,limit:64000,expectedSha256:first.sha256});assert.equal(next.matches[0].start,9);
 await allMatches(f,'ordinary found later','absent',[2,3,7]);
});
test('empty files and offsets at/beyond EOF terminate with empty honest coverage',async t=>{
 const f=await fixture(t,'');
 for(const offset of [0,2,Number.MAX_SAFE_INTEGER]){const result=await f.read({find:'x',offset});assert.deepEqual(result.matches,[]);assert.equal(result.searchedFrom,0);assert.equal(result.searchedTo,0);assert.equal(result.nextOffset,null);}
 await fs.writeFile(f.file,'abc');const result=await f.read({find:'c',offset:9});assert.equal(result.searchedFrom,3);assert.equal(result.nextOffset,null);
});
test('excerpt boundaries move inward around astral text without changing exact ranges',async t=>{
 const data='🧪'+'x'.repeat(79)+'hit'+'x'.repeat(79)+'🧪',f=await fixture(t,data),result=await f.read({find:'hit'});
 checkExcerpts(data,'hit',result);assert.equal(result.matches[0].excerptStart,2);assert.equal(result.matches[0].excerptEnd,data.length-2);
});
test('an offset inside a surrogate pair remains a numeric coverage bound',async t=>{
 const f=await fixture(t,'🧪🧪tail'),result=await f.read({find:'🧪',offset:1,limit:2});
 assert.equal(result.searchedFrom,1);assert.equal(result.searchedTo,3);assert.deepEqual(result.matches.map(hit=>hit.start),[2]);
});
test('dense escaped text output is capped below 96 KiB without implying all hits',async t=>{
 const f=await fixture(t,'\u0001'.repeat(1000)),raw=await f.tools.call('workspace_read',{path:'source.txt',find:'\u0001'.repeat(256),limit:64000},'synthetic-size'),result=unpack(raw);
 assert.equal(result.matches.length,20);assert.equal(result.nextOffset,20);assert.ok(Buffer.byteLength(raw.content[0].text)<96*1024);
 t.diagnostic(JSON.stringify({kind:'dense-output',returnedBytes:Buffer.byteLength(raw.content[0].text),hits:result.matches.length,nextOffset:result.nextOffset}));
});

for(const patch of [{find:''},{find:null},{find:3},{find:'a'.repeat(257)},{find:'\ud800'},{find:'\udc00'},{offset:-1},{offset:0.5},{offset:Infinity},{offset:'2'},{limit:0},{limit:64001},{limit:1.2},{expectedSha256:'x'},{expectedSha256:'A'.repeat(64)}])test('invalid find input rejects before approval: '+JSON.stringify(patch),async t=>{
 const f=await fixture(t);await assert.rejects(f.read({find:'x',...patch}));assert.equal(f.approvals.length,0);
});
test('default reads retain their exact response and legacy normalization',async t=>{
 const f=await fixture(t,'Grüße 世界 🧪'),result=await f.read({offset:1.8,limit:3.9});
 assert.match(result.sha256,/^[a-f0-9]{64}$/);
 assert.deepEqual(result,{path:'source.txt',sha256:result.sha256,text:'rüß',totalCharacters:11,nextOffset:4});
});
test('optional reads and needle parameters are snapshotted before a delayed approval',async t=>{
 const f=await fixture(t,'FIRST marker end'),args={path:'source.txt',find:'marker',offset:0,limit:64000};
 await fs.writeFile(path.join(f.workspace,'other.txt'),'OTHER marker');
 f.tools.approve=async()=>{Object.assign(args,{path:'other.txt',find:'OTHER',offset:99,limit:1,expectedSha256:'0'.repeat(64)});return true;};
 const result=unpack(await f.tools.call('workspace_read',args,'synthetic-snapshot'));assert.equal(result.path,'source.txt');assert.equal(result.find,'marker');assert.equal(result.matches[0].start,6);
});
test('find denial prevents content IO even when a matching fingerprint was supplied',async t=>{
 const f=await fixture(t,'marker');f.tools.approve=async()=>false;let opened=0;
 await patchFs(t,'open',original=>async(...args)=>{opened++;return original(...args);},()=>assert.rejects(f.read({find:'marker',expectedSha256:hash(Buffer.from('marker'))}),/declined/));assert.equal(opened,0);
});
test('workspace changes during approval cannot reuse the original read grant',async t=>{
 const f=await fixture(t,'marker'),other=path.join(f.root,'other');await fs.mkdir(other);await fs.writeFile(path.join(other,'source.txt'),'other marker');
 f.tools.approve=async()=>{f.settings.workspace=other;return true;};await assert.rejects(f.read({find:'marker'}),/changed/);
});
test('private paths and their directory aliases cannot become find targets',async t=>{
 const f=await fixture(t),accounts=path.join(f.workspace,'synthetic-private');await fs.mkdir(accounts);await fs.writeFile(path.join(accounts,'source.txt'),'PRIVATE_MARKER');
 const tools=new WorkspaceTools({dataDir:f.dataDir,privateDirs:[accounts],getSettings:()=>f.settings,approve:async()=>{throw Error('Must not ask for a private read');}});
 await assert.rejects(tools.call('workspace_read',{path:'synthetic-private/source.txt',find:'PRIVATE_MARKER'},'synthetic-private'),/account stores/);
 await fs.symlink(accounts,path.join(f.workspace,'alias'),process.platform==='win32'?'junction':'dir');
 await assert.rejects(tools.call('workspace_read',{path:'alias/source.txt',find:'PRIVATE_MARKER'},'synthetic-private'),/account stores/);
});
test('bytes changed between pages reject both find continuation and pinned exact recovery',async t=>{
 const f=await fixture(t,'a'.repeat(60)),first=await f.read({find:'aa',limit:64000});await fs.writeFile(f.file,'b'.repeat(60));
 for(const mode of [{find:'aa',offset:first.nextOffset},{offset:0,limit:4}])await assert.rejects(f.read({...mode,expectedSha256:first.sha256}),error=>error.code==='WORKSPACE_TEXT_CHANGED');
 const fresh=await f.read({find:'bb'});assert.notEqual(fresh.sha256,first.sha256);assert.equal(fresh.matches[0].start,0);
});
test('the raw fingerprint distinguishes encodings with identical decoded text',async t=>{
 const f=await fixture(t,'marker'),first=await f.read({find:'marker'});
 await fs.writeFile(f.file,Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from('marker','utf16le')]));
 await assert.rejects(f.read({find:'marker',expectedSha256:first.sha256}),error=>error.code==='WORKSPACE_TEXT_CHANGED');
 const second=await f.read({find:'marker'});assert.equal(second.matches[0].start,0);assert.notEqual(second.sha256,first.sha256);
});
test('malformed UTF-8 keeps the existing replacement policy and raw-byte identity',async t=>{
 const bytes=Buffer.from([0x61,0xff,0x62]),f=await fixture(t,bytes),result=await f.read({find:'�'});
 assert.equal(result.matches[0].start,1);assert.equal(result.matches[0].text,'a�b');assert.equal(result.sha256,hash(bytes));
});
for(const [label,bytes,pattern] of [['binary',Buffer.from('marker\0binary'),/binary/],['invalid UTF-16',Buffer.from([0xff,0xfe,0x00]),/invalid UTF-16/],['UTF-32',Buffer.from([0xff,0xfe,0,0]),/UTF-32/]])test('find preserves refusal of '+label,async t=>{
 const f=await fixture(t,bytes);await assert.rejects(f.read({find:'marker'}),pattern);
});
test('find preserves the 8 MiB limit and does not open an oversized file',async t=>{
 const f=await fixture(t,Buffer.alloc(8*1024*1024+1,120));let opened=0;
 await patchFs(t,'open',original=>async(...args)=>{opened++;return original(...args);},()=>assert.rejects(f.read({find:'x'}),/8 MiB/));assert.equal(opened,0);
});
test('a file edited during IO is withheld before matches or fingerprints can be returned',async t=>{
 const f=await fixture(t,'SOURCE marker'),originalWrite=fs.writeFile;let reads=0,closed=0;
 await patchFs(t,'open',original=>async(...args)=>{
  const handle=await original(...args),read=handle.read.bind(handle),close=handle.close.bind(handle);
  handle.read=async(...input)=>{const result=await read(...input);if(!reads++)await originalWrite(f.file,'EDITED marker');return result;};
  handle.close=async()=>{closed++;return close();};return handle;
 },()=>assert.rejects(f.read({find:'marker'}),/changed/));assert.equal(reads,1);assert.equal(closed,1);
});

test('ordinary pipeline dispatch carries find receipts and stops on a stale pinned source',async t=>{
 const f=await fixture(t,'prefix marker suffix'),run={};let calls=0;
 const pipeline=new ToolPipeline({getRun:()=>run,execute:async(name,args,id)=>{calls++;return f.tools.call(name,args,id);}});
 t.after(()=>pipeline.close());
 const result=await pipeline.call({action:'run',steps:[{tool:'workspace_read',arguments:{path:'source.txt',find:'marker',limit:64000},path:['content',0,'text']}]},'synthetic-pipeline');
 assert.equal(result.status,'completed');const source=JSON.parse(result.steps[0].text);
 assert.equal(source.matches[0].start,7);assert.equal(source.matches[0].text,'prefix marker suffix');assert.equal(f.approvals.length,1);
 await fs.writeFile(f.file,'changed marker source');
 const stopped=await pipeline.call({action:'run',steps:[{tool:'workspace_read',arguments:{path:'source.txt',find:'marker',expectedSha256:source.sha256}},{tool:'workspace_read',arguments:{path:'source.txt'}}]},'synthetic-pipeline');
 assert.equal(stopped.status,'failed');assert.equal(stopped.steps.length,1);assert.match(stopped.steps[0].text,/file bytes changed/);assert.equal(calls,2);
});

test('follow-up reads expose the optional schema under the existing read classification and approval',async t=>{
 const f=await fixture(t,'prefix marker suffix'),args={path:'source.txt',find:'marker'};
 assert.deepEqual(hostAction('workspace_read',args),{kind:'read',tool:'workspace_read',target:'source.txt'});
 const definitions=followupReadDefinitions(f.tools.definitions),read=definitions.find(tool=>tool.name==='workspace_read');
 assert.ok(read.inputSchema.properties.find);assert.ok(read.inputSchema.properties.expectedSha256);
 const work={item:{}},result=await readFollowupTool(work,'workspace_read',args,{live:()=>true,dispatch:(name,input)=>f.tools.call(name,input,'synthetic-followup')});
 assert.equal(unpack(result).matches[0].start,7);assert.equal(f.approvals.length,1);assert.equal(work.item.reads[0].status,'done');
 f.tools.approve=async()=>false;
 await assert.rejects(readFollowupTool(work,'workspace_read',args,{live:()=>true,dispatch:(name,input)=>f.tools.call(name,input,'synthetic-followup')}),/declined/);
 assert.equal(work.item.reads[1].status,'error');assert.equal(work.readCalls,2);
});
