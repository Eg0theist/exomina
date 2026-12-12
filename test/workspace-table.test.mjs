import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {workspaceTableInput,selectWorkspaceTable} from '../desktop/workspace-table.mjs';
import {ToolPipeline} from '../desktop/tool-pipeline.mjs';
import {hostAction} from '../desktop/permissions.mjs';
import {followupReadDefinitions,readFollowupTool} from '../desktop/followup-tools.mjs';
import {tableSelectionCases} from './support/table-selection-cases.mjs';
const unpack=result=>JSON.parse(result.content[0].text),hash=bytes=>createHash('sha256').update(bytes).digest('hex');
async function fixture(t,content='key,value\na,one\na,two\nb,three\n'){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-table-test-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const workspace=path.join(root,'workspace'),dataDir=path.join(root,'data');await fs.mkdir(workspace);await fs.mkdir(dataDir);
 const settings={workspace},approvals=[];const file=path.join(workspace,'input.csv');await fs.writeFile(file,content);
 const tools=new WorkspaceTools({dataDir,getSettings:()=>settings,approve:async request=>{approvals.push(request);return true;}});
 return {root,workspace,dataDir,settings,approvals,tools,file,read:async args=>unpack(await tools.call('workspace_read',{path:'input.csv',...args},'synthetic-table'))};
}
function parse(data,table={delimiter:','}){return selectWorkspaceTable(data,workspaceTableInput({table}),{path:'input.csv',sha256:hash(Buffer.from(data))});}

for(const item of tableSelectionCases)test('frozen table identities, values and pinned raw recovery: '+item.name,async t=>{
 const f=await fixture(t,item.bytes),expectedHash=hash(item.bytes);
 for(const task of item.tasks){
  const response=await f.tools.call('workspace_read',{path:'input.csv',table:{delimiter:item.delimiter,columns:task.columns,equals:task.equals}},'synthetic-table');
  const result=unpack(response);assert.equal(result.sha256,expectedHash);assert.equal(result.totalRows,101);assert.equal(result.columnCount,16);assert.equal(result.nextRow,null);
  assert.deepEqual(result.rows,task.expected.map(({row,cells})=>({row,cells})));
  for(const row of result.rows)for(const cell of row.cells){
   const recovered=await f.read({offset:cell.start,limit:Math.max(1,cell.end-cell.start),expectedSha256:result.sha256});
   if(cell.end>cell.start)assert.equal(recovered.text,item.text.slice(cell.start,cell.end));
   else assert.equal(item.text.slice(cell.start,cell.end),'','empty raw spans need no content read');
  }
 }
 assert.deepEqual(await fs.readFile(f.file),item.bytes);
});

test('twelve tasks reduce bytes per task against optimistic find and full-record recovery, including selected raw recovery',async t=>{
 const f=await fixture(t),results=[];
 for(const item of tableSelectionCases){
  await fs.writeFile(f.file,item.bytes);const sha256=hash(item.bytes);
  // Same header read charged to both workflows, once per file.
  const header=await f.tools.call('workspace_read',{path:'input.csv',limit:item.spans[0].end},'synthetic-table');let first=true;
  for(const task of item.tasks){
   let baselineBytes=first?Buffer.byteLength(header.content[0].text):0,selectedBytes=baselineBytes,baselineCalls=first?1:0,selectedCalls=baselineCalls;first=false;
   let offset=0;const hits=[];
   for(;;){const raw=await f.tools.call('workspace_read',{path:'input.csv',find:task.equals.value,offset,limit:64000,expectedSha256:sha256},'synthetic-table');baselineBytes+=Buffer.byteLength(raw.content[0].text);baselineCalls++;const page=unpack(raw);hits.push(...page.matches);if(page.nextOffset===null)break;offset=page.nextOffset;}
   for(const row of task.expected){assert.ok(hits.some(hit=>hit.start===row.start));const raw=await f.tools.call('workspace_read',{path:'input.csv',offset:row.start,limit:row.end-row.start,expectedSha256:sha256},'synthetic-table');baselineBytes+=Buffer.byteLength(raw.content[0].text);baselineCalls++;assert.equal(unpack(raw).text,item.text.slice(row.start,row.end));}
   const raw=await f.tools.call('workspace_read',{path:'input.csv',table:{delimiter:item.delimiter,columns:task.columns,equals:task.equals}},'synthetic-table');selectedBytes+=Buffer.byteLength(raw.content[0].text);selectedCalls++;const result=unpack(raw);
   assert.deepEqual(result.rows,task.expected.map(({row,cells})=>({row,cells})));
   // Recover every nonempty selected source span, including raw quote spelling.
   for(const row of result.rows)for(const cell of row.cells){if(cell.start===cell.end)continue;const raw=await f.tools.call('workspace_read',{path:'input.csv',offset:cell.start,limit:cell.end-cell.start,expectedSha256:result.sha256},'synthetic-table');selectedBytes+=Buffer.byteLength(raw.content[0].text);selectedCalls++;assert.equal(unpack(raw).text,item.text.slice(cell.start,cell.end));}
   assert.ok(selectedBytes<=baselineBytes*0.75,JSON.stringify({id:task.id,selectedBytes,baselineBytes}));
   results.push({id:task.id,baselineBytes,baselineCalls,selectedBytes,selectedCalls,rawBytes:item.bytes.length});
  }
 }
 t.diagnostic(JSON.stringify({kind:'table-selection-comparison',results}));
});

for(const sizes of [[1],[2],[3],[20],[1,3,2]])test('matching records page once, preserve physical indices and projection order: '+sizes,async t=>{
 const f=await fixture(t,'key,a,b\nx,1,2\ny,3,4\nx,5,6\nx,7,8\ny,9,10\nx,11,12\n');let fromRow=1,sha256,index=0;const rows=[];
 for(;;){const result=await f.read({table:{delimiter:',',fromRow,maxRows:sizes[index++%sizes.length],columns:[3,1],equals:{column:1,value:'x'}},...(sha256?{expectedSha256:sha256}:{})});sha256??=result.sha256;rows.push(...result.rows);assert.equal(result.totalRows,7);for(const row of result.rows)assert.deepEqual(row.cells.map(cell=>cell.column),[3,1]);if(result.nextRow===null)break;assert.ok(result.nextRow>fromRow);fromRow=result.nextRow;assert.ok(index<10);}
 assert.deepEqual(rows.map(row=>row.row),[2,4,5,7]);assert.deepEqual(rows.map(row=>row.cells[0].value),['2','6','8','12']);
});
for(const [source,expected] of [
 ['',[]],['\n',[['']]],['\r\n',[['']]],['\r',[['']]],['a,',[['a','']]],['a,\n',[['a','']]],['a,b\n\n',null],
 ['"a\r\nb\nc\rd","x""y"\n',[['a\r\nb\nc\rd','x"y']]],[' ," "\n',[[' ',' ']]],['"",',[['','']]],
 ['🧪,é e\u0301\r世界,=SUM(A1:A2)',[['🧪','é e\u0301'],['世界','=SUM(A1:A2)']]]
])test('declared empty/quote/newline grammar '+JSON.stringify(source),()=>{if(expected===null){assert.throws(()=>parse(source),/column counts/);return;}const result=parse(source);assert.deepEqual(result.rows.map(row=>row.cells.map(cell=>cell.value)),expected);assert.equal(result.totalRows,expected.length);assert.equal(result.columnCount,expected[0]?.length||0);});
for(const source of ['a,"unclosed','a,b\nx,"unclosed','a,b\nx,y\nz','a,b\nx,y\n"a"x,b','a,b\nx,y\na"b,c','"a" ,b'])test('ambiguous syntax rejects the entire snapshot even after first page: '+JSON.stringify(source),()=>assert.throws(()=>parse(source,{delimiter:',',maxRows:1}),error=>error.code==='WORKSPACE_TABLE_INVALID'));
for(const table of [null,[],{}, {delimiter:'|'}, {delimiter:',',extra:1},{delimiter:',',fromRow:0},{delimiter:',',fromRow:1.5},{delimiter:',',maxRows:21},{delimiter:',',maxRows:0},{delimiter:',',columns:[]},{delimiter:',',columns:[1,1]},{delimiter:',',columns:[1.1]},{delimiter:',',columns:[1025]},{delimiter:',',columns:Array.from({length:33},(_,i)=>i+1)},{delimiter:',',equals:{}},{delimiter:',',equals:{column:1,value:'x',extra:1}},{delimiter:',',equals:{column:0,value:'x'}},{delimiter:',',equals:{column:1,value:'x'.repeat(257)}},{delimiter:',',equals:{column:1,value:'\ud800'}}])test('invalid table request rejects before approval '+JSON.stringify(table),async t=>{const f=await fixture(t);await assert.rejects(f.read({table}));assert.equal(f.approvals.length,0);});
for(const patch of [{offset:0},{limit:1},{find:'x'},{expectedSha256:'A'.repeat(64)}])test('conflicting or invalid pinned request rejects before approval '+JSON.stringify(patch),async t=>{const f=await fixture(t);await assert.rejects(f.read({table:{delimiter:','},...patch}));assert.equal(f.approvals.length,0);});
test('continuation requires fingerprint and byte changes withhold content',async t=>{const f=await fixture(t);const first=await f.read({table:{delimiter:',',maxRows:1}});await assert.rejects(f.read({table:{delimiter:',',fromRow:2}}),/expectedSha256/);await fs.writeFile(f.file,'key,value\na,new\n');await assert.rejects(f.read({table:{delimiter:',',fromRow:2},expectedSha256:first.sha256}),error=>error.code==='WORKSPACE_TEXT_CHANGED');});
test('unchanged snapshot reports no matches, row beyond EOF and missing columns explicitly',async t=>{const f=await fixture(t),first=await f.read({table:{delimiter:','}});for(const table of [{delimiter:',',equals:{column:1,value:'absent'}},{delimiter:',',fromRow:900}]){const result=await f.read({table,expectedSha256:first.sha256});assert.deepEqual(result.rows,[]);assert.equal(result.nextRow,null);assert.equal(result.totalRows,4);}for(const table of [{delimiter:',',columns:[3]},{delimiter:',',equals:{column:3,value:'absent'}}])await assert.rejects(f.read({table}),/outside/);});
test('empty files cannot invent columns',()=>{assert.throws(()=>parse('',{delimiter:',',columns:[1]}),/no columns/);assert.throws(()=>parse('',{delimiter:',',equals:{column:1,value:''}}),/no columns/);});
test('wide tables require explicit projection and scan limits are explicit',()=>{
 const wide=Array.from({length:33},(_,i)=>'c'+i).join(',');assert.throws(()=>parse(wide),/explicit projection/);assert.equal(parse(wide,{delimiter:',',columns:[33]}).rows[0].cells[0].value,'c32');
 assert.throws(()=>parse('x,'.repeat(1024)+'x',{delimiter:',',columns:[1]}),/scan limit/);
 assert.throws(()=>parse('x\n'.repeat(100001),{delimiter:',',columns:[1]}),/scan limit/);
 assert.throws(()=>parse(('x,'.repeat(1000)+'x\n').repeat(1000),{delimiter:',',columns:[1]}),/scan limit/);
});
test('oversized later cells defer the row without dropping it', async t => {
 const f = await fixture(t, 'x\n' + 'q'.repeat(8193) + '\nlast');
 const first = await f.read({table: {delimiter: ',', columns: [1]}});
 assert.equal(first.rows.length, 1);
 assert.equal(first.nextRow, 2);
 await assert.rejects(f.read({
  table: {delimiter: ',', fromRow: 2, columns: [1]}, expectedSha256: first.sha256,
 }), error => error.code === 'WORKSPACE_TABLE_ROW_TOO_LARGE');
});

test('escaped CSV rows fit the MCP result limit and retain values and source spans', async t => {
 const values = Array.from({length: 8}, (_, index) => `${index}🧪\u0001` + '\u0001'.repeat(1199));
 const data = values.map(value => Array(4).fill(value).join(',')).join('\n');
 const f = await fixture(t, data);
 const sizes = [], rows = [];
 let fromRow = 1, expectedSha256;
 for (;;) {
  const raw = await f.tools.call('workspace_read', {
   path: 'input.csv', table: {delimiter: ',', fromRow}, expectedSha256,
  }, 'synthetic-cap');
  sizes.push(Buffer.byteLength(JSON.stringify(raw)));
  const page = unpack(raw);
  expectedSha256 ??= page.sha256;
  assert.equal(page.sha256, expectedSha256);
  rows.push(...page.rows);
  if (page.nextRow === null) {
   break;
  }
  assert.equal(page.nextRow, page.rows.at(-1).row + 1);
  assert.ok(page.nextRow > fromRow);
  fromRow = page.nextRow;
 }
 assert.deepEqual(rows.map(row => row.row), values.map((_, index) => index + 1));
 for (const [index, row] of rows.entries()) {
  assert.deepEqual(row.cells.map(cell => cell.value), Array(4).fill(values[index]));
  for (const cell of row.cells) {
   assert.equal(data.slice(cell.start, cell.end), cell.value);
  }
 }
 t.diagnostic(`CSV pages in bytes: ${sizes.join(', ')}`);
 assert.ok(Math.max(...sizes) <= 65_536);
});

test('a CSV row that exceeds the MCP limit requires a narrower projection', async t => {
 const value = '\u0001'.repeat(2400);
 const f = await fixture(t, Array(4).fill(value).join(','));
 await assert.rejects(f.read({table: {delimiter: ','}}), {
  code: 'WORKSPACE_TABLE_ROW_TOO_LARGE', message: /64 KiB/,
 });
 const page = await f.read({table: {delimiter: ',', columns: [4, 2]}});
 assert.deepEqual(page.rows[0].cells.map(cell => cell.value), [value, value]);
 assert.equal(page.nextRow, null);
});
test('unselected huge cells are scanned without imposing selected-cell limits',()=>{const result=parse('key,comment\na,'+'x'.repeat(50000),{delimiter:',',columns:[1],equals:{column:1,value:'a'}});assert.equal(result.rows[0].cells[0].value,'a');});
test('table options are copied before delayed approval',async t=>{const f=await fixture(t),table={delimiter:',',columns:[2],equals:{column:1,value:'a'}},args={path:'input.csv',table};f.tools.approve=async()=>{table.delimiter=';';table.columns[0]=1;table.equals.value='b';args.expectedSha256='0'.repeat(64);return true;};const result=unpack(await f.tools.call('workspace_read',args,'synthetic-table'));assert.deepEqual(result.rows.map(row=>row.cells[0].value),['one','two']);assert.deepEqual(result.table.columns,[2]);});
test('approval denial, workspace substitution and private directory exclusions remain enforced',async t=>{
 const f=await fixture(t);f.tools.approve=async()=>false;await assert.rejects(f.read({table:{delimiter:','}}),/declined/);
 const other=path.join(f.root,'other');await fs.mkdir(other);await fs.writeFile(path.join(other,'input.csv'),'other,content');f.tools.approve=async()=>{f.settings.workspace=other;return true;};await assert.rejects(f.read({table:{delimiter:','}}),/changed/);f.settings.workspace=f.workspace;
 const privateDir=path.join(f.workspace,'private');await fs.mkdir(privateDir);await fs.writeFile(path.join(privateDir,'input.csv'),'hidden,content');f.tools.privateDirs=[privateDir];let asks=0;f.tools.approve=async()=>{asks++;return true;};await assert.rejects(f.tools.call('workspace_read',{path:'private/input.csv',table:{delimiter:','}},'synthetic-table'),/account stores/);assert.equal(asks,0);
});
test('table mode shares the stable reader and rejects edits during IO',async t=>{
 const f=await fixture(t),originalWrite=fs.writeFile;let changed=false;
 t.mock.method(fs,'open',((original)=>async(...args)=>{const handle=await original(...args),read=handle.read.bind(handle);handle.read=async(...input)=>{const result=await read(...input);if(!changed){changed=true;await originalWrite(f.file,'key,value\na,bad\n');}return result;};return handle;})(fs.open));syncBuiltinESMExports();
 try{await assert.rejects(f.read({table:{delimiter:','}}),/changed|reading/);}finally{t.mock.restoreAll();syncBuiltinESMExports();}
});
test('BOM and damaged UTF8 retain existing decoded coordinate/equality policy',async t=>{
 const f=await fixture(t,Buffer.from([0xef,0xbb,0xbf,0x61,0x2c,0xff]));const result=await f.read({table:{delimiter:',',equals:{column:2,value:'�'}}});assert.equal(result.rows[0].cells[0].value,'\uFEFFa');assert.equal(result.rows[0].cells[1].start,3);assert.equal(result.rows[0].cells[1].value,'�');assert.equal(result.sha256,hash(await fs.readFile(f.file)));
});
test('binary, malformed marked text and over-8-MiB input remain refused',async t=>{const f=await fixture(t);for(const [bytes,pattern] of [[Buffer.from('a,\0'),/binary/],[Buffer.from([0xff,0xfe,0x61]),/UTF-16/],[Buffer.alloc(8*1024*1024+1,120),/8 MiB/]]){await fs.writeFile(f.file,bytes);await assert.rejects(f.read({table:{delimiter:','}}),pattern);}});
test('legacy ordinary and find responses retain their existing shapes',async t=>{const f=await fixture(t,'abc marker tail');const ordinary=await f.read({offset:1,limit:3});assert.match(ordinary.sha256,/^[a-f0-9]{64}$/);assert.deepEqual(ordinary,{path:'input.csv',sha256:ordinary.sha256,text:'bc ',totalCharacters:15,nextOffset:4});const found=await f.read({find:'marker'});assert.equal(found.matches[0].start,4);assert.equal(found.nextOffset,null);assert.ok(!('table'in found));});

test('explicit raw quote spelling has independently declared exclusive UTF16 ranges',()=>{
 const data='"a""b",,"🧪\nX"\r\nz, y,""';
 const result=parse(data);
 assert.deepEqual(result.rows,[
  {row:1,cells:[{column:1,value:'a"b',start:0,end:6},{column:2,value:'',start:7,end:7},{column:3,value:'🧪\nX',start:8,end:14}]},
  {row:2,cells:[{column:1,value:'z',start:16,end:17},{column:2,value:' y',start:18,end:20},{column:3,value:'',start:21,end:23}]}
 ]);
});
test('existing UTF8 BOM preservation is explicit, including strict quote refusal at first field',async t=>{
 const f=await fixture(t,Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from('"first",second')]));
 await assert.rejects(f.read({table:{delimiter:','}}),/unquoted/);
 assert.equal((await f.read()).text,'\uFEFF"first",second','ordinary text remains available unchanged');
});
test('pipeline returns table evidence through the ordinary dispatcher and stops on stale recovery',async t=>{
 const f=await fixture(t),run={},pipeline=new ToolPipeline({getRun:()=>run,execute:(name,args,id)=>f.tools.call(name,args,id)});t.after(()=>pipeline.close());
 const result=await pipeline.call({action:'run',steps:[{tool:'workspace_read',arguments:{path:'input.csv',table:{delimiter:',',columns:[2],equals:{column:1,value:'a'}}},path:['content',0,'text']}]},'synthetic-table');
 assert.equal(result.status,'completed');const evidence=JSON.parse(result.steps[0].text);assert.deepEqual(evidence.rows.map(row=>row.cells[0].value),['one','two']);
 await fs.writeFile(f.file,'key,value\na,changed\n');
 const stopped=await pipeline.call({action:'run',steps:[{tool:'workspace_read',arguments:{path:'input.csv',offset:0,limit:1,expectedSha256:evidence.sha256}},{tool:'workspace_read',arguments:{path:'input.csv'}}]},'synthetic-table');
 assert.equal(stopped.status,'failed');assert.equal(stopped.steps.length,1);assert.match(stopped.steps[0].text,/bytes changed/);
});
test('follow-up read schema retains table projection and its existing approval classification',async t=>{
 const f=await fixture(t),args={path:'input.csv',table:{delimiter:',',columns:[2],equals:{column:1,value:'a'}}};
 assert.deepEqual(hostAction('workspace_read',args),{kind:'read',tool:'workspace_read',target:'input.csv'});
 const definition=followupReadDefinitions(f.tools.definitions).find(tool=>tool.name==='workspace_read');
 assert.ok(definition.inputSchema.properties.table);assert.ok(definition.inputSchema.properties.expectedSha256);
 const work={item:{}},result=await readFollowupTool(work,'workspace_read',args,{live:()=>true,dispatch:(name,input)=>f.tools.call(name,input,'synthetic-table')});
 assert.deepEqual(unpack(result).rows.map(row=>row.cells[0].value),['one','two']);assert.equal(f.approvals.length,1);
 f.tools.approve=async()=>false;await assert.rejects(readFollowupTool(work,'workspace_read',args,{live:()=>true,dispatch:(name,input)=>f.tools.call(name,input,'synthetic-table')}),/declined/);
});

test('direct JavaScript sparse projections fail with a bounded validation error',()=>assert.throws(()=>workspaceTableInput({table:{delimiter:',',columns:[,1]}}),error=>error.code==='WORKSPACE_TABLE_INVALID'));
