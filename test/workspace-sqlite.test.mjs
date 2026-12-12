import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {inspectWorkspaceSqlite,workspaceSqliteInput,SQLITE_LIMITS} from '../desktop/workspace-sqlite.mjs';
import {ToolPipeline} from '../desktop/tool-pipeline.mjs';
import {hostAction} from '../desktop/permissions.mjs';
import {followupReadDefinitions,readFollowupTool} from '../desktop/followup-tools.mjs';
import {sqliteCases,seedSqlite} from './support/workspace-sqlite-cases.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex'),unpack=r=>JSON.parse(r.content[0].text);
async function fixture(t,item=sqliteCases[0]){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-sqlite-test-')),workspace=path.join(root,'workspace'),dataDir=path.join(root,'data');await fs.mkdir(workspace);await fs.mkdir(dataDir);t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const file=path.join(workspace,'input.sqlite');seedSqlite(DatabaseSync,file,item);const settings={workspace},approvals=[];
 const tools=new WorkspaceTools({dataDir,getSettings:()=>settings,approve:async r=>{approvals.push(r);return true;}});t.after(()=>tools.close());
 let shellCalls=0;tools.shell=()=>{shellCalls++;throw Error('Unexpected shell dispatch.');};
 const call=(args={},id='synthetic-sqlite')=>tools.call('workspace_read',{path:'input.sqlite',...args},id),read=async(args,id)=>unpack(await call(args,id));
 const sha256=hash(await fs.readFile(file));return {root,workspace,dataDir,file,settings,approvals,tools,call,read,sha256,shellCalls:()=>shellCalls};
}
const expectedRowids={'typed-first':['-3'],'typed-second':['2'],'quoted-values':['1','2'],'utf16-nul':['1'],'utf16-distinct':['2'],'invoice-status':['179'],'invoice-tail':['240'],'plain-data':['1']};
for(const item of sqliteCases)test('frozen production catalog/value questions: '+item.id,async t=>{
 const f=await fixture(t,item),before=await fs.readFile(f.file),names=await fs.readdir(f.workspace),catalog=await f.read({sqlite:{}});
 assert.equal(catalog.sha256,f.sha256);assert.equal(catalog.mode,'catalog');
 const results=[];
 for(const q of item.questions){let raw,actual;
  if(q.catalog){raw=await f.call({sqlite:{}});actual=unpack(raw).objects.map(o=>o.name);assert.deepEqual(actual,q.catalog);}
  else{
   raw=await f.call({sqlite:{table:q.table,columns:q.columns,fromRow:Math.min(...q.ordinals),maxRows:Math.max(...q.ordinals)-Math.min(...q.ordinals)+1},expectedSha256:f.sha256});
   const result=unpack(raw);assert.deepEqual(result.columns,q.columns);assert.equal(result.sha256,f.sha256);
   actual=q.ordinals.map(n=>result.rows.find(r=>r.ordinal===n).values.map(c=>c.type+':'+(c.type==='null'?'':String(c.value))));assert.deepEqual(actual,q.expected);
   if(expectedRowids[q.id])assert.deepEqual(result.rows.map(r=>r.identity),expectedRowids[q.id].map(value=>({type:'integer',value})));
   if(q.id==='pk-order')assert.deepEqual(result.rows.map(r=>r.identity),[[{type:'text',value:'east'},{type:'integer',value:'1'}],[{type:'text',value:'east'},{type:'integer',value:'9'}],[{type:'text',value:'west'},{type:'integer',value:'2'}]]);
   if(q.id==='pk-row')assert.deepEqual(result.rows[0].identity,[{type:'text',value:'east'},{type:'integer',value:'9'}]);
  }
  assert.ok(Buffer.byteLength(JSON.stringify(raw))<=SQLITE_LIMITS.resultBytes);results.push({id:q.id,correct:true,responseBytes:Buffer.byteLength(JSON.stringify(raw))});
 }
 assert.deepEqual(await fs.readFile(f.file),before);assert.deepEqual(await fs.readdir(f.workspace),names);assert.equal(f.shellCalls(),0);t.diagnostic(JSON.stringify({kind:'sqlite-frozen-results',id:item.id,results,preserved:true,shellCalls:0}));
});
for(const args of [{sqlite:null},{sqlite:[]},{sqlite:{sql:'SELECT 1'}},{sqlite:{columns:['x']}},{sqlite:{table:'samples',columns:[]}},{sqlite:{table:'samples',columns:['id','id']}},{sqlite:{table:'samples',columns:['\0']}},{sqlite:{table:'samples',fromRow:0}},{sqlite:{table:'samples',maxRows:21}},{sqlite:{table:'samples',maxRows:1.1}},{sqlite:{table:'samples',extra:true}},{sqlite:{},json:{pointers:['']}},{sqlite:{},zip:{}},{sqlite:{},find:'x'},{sqlite:{},table:{delimiter:','}},{sqlite:{},offset:0},{sqlite:{},limit:1},{sqlite:{},expectedSha256:'A'.repeat(64)}])test('invalid SQLite options refuse before approval '+JSON.stringify(args),async t=>{const f=await fixture(t);await assert.rejects(f.read({...args,...(args.sqlite?.table&&!Object.hasOwn(args,'expectedSha256')?{expectedSha256:f.sha256}:{})}));assert.equal(f.approvals.length,0);});
test('table selection always requires its catalog fingerprint',async t=>{const f=await fixture(t);await assert.rejects(f.read({sqlite:{table:'samples'}}),/requires expectedSha256/);assert.equal(f.approvals.length,0);});
test('projection order, row ordinals, empty/end pages and changing page sizes preserve identity',async t=>{
 const f=await fixture(t,sqliteCases.find(x=>x.id==='wide'));let next=1,seen=[];
 do{const p=await f.read({sqlite:{table:'invoices',columns:['status','id'],fromRow:next,maxRows:next%2?17:20},expectedSha256:f.sha256});assert.equal(p.totalRows,240);assert.deepEqual(p.columns,['status','id']);seen.push(...p.rows.map(r=>r.ordinal));next=p.nextRow;}while(next!==null);
 assert.deepEqual(seen,Array.from({length:240},(_,i)=>i+1));const empty=await f.read({sqlite:{table:'invoices',fromRow:241},expectedSha256:f.sha256});assert.deepEqual(empty.rows,[]);assert.equal(empty.nextRow,null);assert.equal(empty.totalRows,240);
});
test('approval snapshots path, table, columns, row and fingerprint options',async t=>{
 const f=await fixture(t),args={path:'input.sqlite',sqlite:{table:'samples',columns:['label'],fromRow:2,maxRows:1},expectedSha256:f.sha256};await fs.writeFile(path.join(f.workspace,'other.sqlite'),'not sqlite');
 f.tools.approve=async()=>{args.path='other.sqlite';args.sqlite.table='missing';args.sqlite.columns[0]='amount';args.sqlite.fromRow=1;args.expectedSha256='a'.repeat(64);return true;};
 const result=unpack(await f.tools.call('workspace_read',args,'synthetic-sqlite'));assert.equal(result.path,'input.sqlite');assert.equal(result.table,'samples');assert.equal(result.rows[0].ordinal,2);assert.equal(result.rows[0].values[0].value,'after\0suffix 🚀');
});
test('denial, private targets, traversal and switched workspaces cannot publish data',async t=>{
 const f=await fixture(t);f.tools.approve=async()=>false;await assert.rejects(f.read({sqlite:{}}),/declined/);
 f.settings.workspace=f.root;await fs.copyFile(f.file,path.join(f.dataDir,'private.sqlite'));await assert.rejects(f.read({path:'data/private.sqlite',sqlite:{}}),/account stores/);f.settings.workspace=f.workspace;
 await assert.rejects(f.read({path:'../data/private.sqlite',sqlite:{}}),/outside/);
 const alternate=path.join(f.root,'alternate');await fs.mkdir(alternate);await fs.copyFile(f.file,path.join(alternate,'input.sqlite'));f.tools.approve=async()=>{f.settings.workspace=alternate;return true;};await assert.rejects(f.read({sqlite:{}}),/changed/);
});
test('stale fingerprints refuse catalogs and all table pages',async t=>{
 const f=await fixture(t),db=new DatabaseSync(f.file);db.exec("UPDATE samples SET label='changed' WHERE id=2");db.close();
 for(const sqlite of [{},{table:'samples',fromRow:2}])await assert.rejects(f.read({sqlite,expectedSha256:f.sha256}),/bytes changed/);
});
for(const suffix of ['-wal','-shm','-journal'])test('sidecar refuses without opening SQLite '+suffix,async t=>{const f=await fixture(t),before=await fs.readFile(f.file);await fs.writeFile(f.file+suffix,'synthetic');await assert.rejects(f.read({sqlite:{}}),/sidecars/);assert.equal(f.approvals.length,0);assert.deepEqual(await fs.readFile(f.file),before);assert.equal(await fs.readFile(f.file+suffix,'utf8'),'synthetic');});
test('a sidecar appearing during approval refuses without source publication',async t=>{const f=await fixture(t);f.tools.approve=async()=>{await fs.writeFile(f.file+'-wal','synthetic');return true;};await assert.rejects(f.read({sqlite:{}}),/sidecars/);});
for(const table of ['base','visible','words','words_data'])test('generated/view/virtual/shadow tables are refused: '+table,async t=>{const f=await fixture(t,sqliteCases.find(x=>x.id==='objects'));await assert.rejects(f.read({sqlite:{table},expectedSha256:f.sha256}),/Generated|ordinary stored/);});
const special=(schema,inserts=[])=>({schema,inserts});
for(const item of [special('CREATE TABLE unusual(rowid, _rowid_, oid);'),special('CREATE TABLE unusual(k TEXT COLLATE NOCASE PRIMARY KEY, v) WITHOUT ROWID;'),special('CREATE TABLE unusual(k INTEGER PRIMARY KEY DESC, v) WITHOUT ROWID;')])test('unsupported deterministic identity refuses '+item.schema,async t=>{const f=await fixture(t,item);await assert.rejects(f.read({sqlite:{table:'unusual'},expectedSha256:f.sha256}),/rowid|BINARY/);});
for(const encoding of ['UTF-8','UTF-16le','UTF-16be'])test('exact embedded BOM/NUL and non-ASCII values survive '+encoding,async t=>{const f=await fixture(t,{...sqliteCases.find(x=>x.id==='utf16le'),encoding});const r=await f.read({sqlite:{table:'passages',columns:['text']},expectedSha256:f.sha256});assert.deepEqual(r.rows.map(x=>x.values[0].value),['\ufeffentry\0尾','e\u0301 ≠ é']);});
for(const sql of ["INSERT INTO unusual VALUES(CAST(x'ff' AS TEXT))",'INSERT INTO unusual VALUES(1e999)',"INSERT INTO unusual VALUES(zeroblob(8193))"])test('nonrepresentable selected values refuse rather than clip '+sql,async t=>{const f=await fixture(t,special('CREATE TABLE unusual(value);',[{sql,rows:[[]]}]));await assert.rejects(f.read({sqlite:{table:'unusual'},expectedSha256:f.sha256}),/supported|Non-finite|8192/);});
test('empty table and negative zero have explicit stored-value semantics',async t=>{const f=await fixture(t,special('CREATE TABLE empty(value); CREATE TABLE zero(value REAL); INSERT INTO zero VALUES(-0.0);'));const empty=await f.read({sqlite:{table:'empty'},expectedSha256:f.sha256});assert.equal(empty.totalRows,0);assert.deepEqual(empty.rows,[]);assert.equal(empty.nextRow,null);const zero=await f.read({sqlite:{table:'zero'},expectedSha256:f.sha256});assert.deepEqual(zero.rows[0].values,[{type:'real',value:0}]);});
test('total table overflow is detected beyond the returned page',async t=>{const f=await fixture(t,special('CREATE TABLE many(id INTEGER PRIMARY KEY); WITH RECURSIVE n(x) AS(VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<10001) INSERT INTO many SELECT x FROM n;'));await assert.rejects(f.read({sqlite:{table:'many',maxRows:1},expectedSha256:f.sha256}),/10000 rows/);});
test('10000 total rows are supported without pretending a page is the complete table',async t=>{const f=await fixture(t,special('CREATE TABLE many(id INTEGER PRIMARY KEY); WITH RECURSIVE n(x) AS(VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<10000) INSERT INTO many SELECT x FROM n;'));const page=await f.read({sqlite:{table:'many',fromRow:9999,maxRows:2},expectedSha256:f.sha256});assert.equal(page.totalRows,10000);assert.deepEqual(page.rows.map(r=>r.identity.value),['9999','10000']);assert.equal(page.nextRow,null);});
test('object, column and whole-response bounds are explicit refusals',async t=>{
 const f=await fixture(t,special(Array.from({length:101},(_,i)=>'CREATE TABLE t'+i+'(x);').join('')));await assert.rejects(f.read({sqlite:{}}),/100 objects/);
 const wide=await fixture(t,special('CREATE TABLE wide('+Array.from({length:65},(_,i)=>'c'+i).join(',')+');'));await assert.rejects(wide.read({sqlite:{table:'wide',columns:['c0']},expectedSha256:wide.sha256}),/64 columns/);
 const large=await fixture(t,special('CREATE TABLE huge(x TEXT); WITH RECURSIVE n(x) AS(VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<20) INSERT INTO huge SELECT replace(hex(zeroblob(3000)),\'0\',\'x\') FROM n;'));await assert.rejects(large.read({sqlite:{table:'huge'},expectedSha256:large.sha256}),/64 KiB/);const page=await large.read({sqlite:{table:'huge',maxRows:1},expectedSha256:large.sha256});assert.equal(page.rows.length,1);assert.equal(page.nextRow,2);
});
for(const kind of ['header','btree','wal-header','oversize'])test('unsupported or damaged snapshot refuses '+kind,async t=>{const f=await fixture(t);let b=await fs.readFile(f.file);if(kind==='header')b=Buffer.from('not a database');if(kind==='btree')b[100]=255;if(kind==='wal-header'){b[18]=2;b[19]=2;}if(kind==='oversize')b=Buffer.alloc(SQLITE_LIMITS.fileBytes+1);await fs.writeFile(f.file,b);await assert.rejects(f.read({sqlite:{}}),/snapshot|WAL-format|8 MiB/);assert.deepEqual(await fs.readFile(f.file),b);});
test('cancel and close settle pending approval and release per-chat busy admission',async t=>{
 const f=await fixture(t),pending=[];f.tools.approve=()=>new Promise(resolve=>pending.push(resolve));const first=f.read({sqlite:{}},'pending');while(!pending.length)await new Promise(r=>setImmediate(r));
 await assert.rejects(f.read({sqlite:{}},'pending'),/busy/);f.tools.cancel('pending');await assert.rejects(first,/stopped/);assert.equal(f.tools.sqliteReads.size,0);pending[0](true);
 const second=f.read({sqlite:{}},'pending');while(pending.length<2)await new Promise(r=>setImmediate(r));f.tools.close();await assert.rejects(second,/stopped/);pending[1](true);
});
test('worker deadline and cancellation refuse without publishing partial data',async t=>{const f=await fixture(t),bytes=await fs.readFile(f.file);await assert.rejects(inspectWorkspaceSqlite(bytes,{}, {timeoutMs:1}),/worker budget/);const controller=new AbortController(),p=inspectWorkspaceSqlite(bytes,{}, {signal:controller.signal});controller.abort();await assert.rejects(p,/stopped/);});
test('read pipeline and followup retain ordinary file authority and route without shell',async t=>{
 const f=await fixture(t),schema=followupReadDefinitions(f.tools.definitions).find(x=>x.name==='workspace_read');assert.ok(schema.inputSchema.properties.sqlite);assert.deepEqual(hostAction('workspace_read',{path:'input.sqlite',sqlite:{}}),{kind:'read',tool:'workspace_read',target:'input.sqlite'});
 const dispatch=(name,args)=>f.tools.call(name,args,'synthetic-sqlite'),work={item:{}},options={live:()=>true,dispatch};const result=unpack(await readFollowupTool(work,'workspace_read',{path:'input.sqlite',sqlite:{}},options));assert.equal(result.sha256,f.sha256);
 const run={},pipeline=new ToolPipeline({execute:dispatch,getRun:()=>run});t.after(()=>pipeline.close());const output=await pipeline.call({action:'run',steps:[{tool:'workspace_read',arguments:{path:'input.sqlite',sqlite:{table:'samples',columns:['amount']},expectedSha256:f.sha256},path:['content',0,'text']}],limit:4000},'synthetic-sqlite');assert.equal(output.status,'completed');assert.equal(JSON.parse(output.steps[0].text).rows[1].values[0].value,'9223372036854775807');assert.equal(f.shellCalls(),0);
});

test('catalog supplies exact names before a projected read of a wide table',async t=>{
 const f=await fixture(t,special('CREATE TABLE wide('+Array.from({length:32},(_,i)=>'c'+i).join(',')+');'));
 const catalog=await f.read({sqlite:{}});assert.deepEqual(catalog.objects[0].columnNames,Array.from({length:32},(_,i)=>'c'+i));
 const result=await f.read({sqlite:{table:'wide',columns:['c31','c0']},expectedSha256:catalog.sha256});assert.deepEqual(result.columns,['c31','c0']);
});
test('standalone snapshots with hard links refuse without altering either name',async t=>{
 const f=await fixture(t),other=path.join(f.workspace,'linked.sqlite'),bytes=await fs.readFile(f.file);await fs.link(f.file,other);
 await assert.rejects(f.read({sqlite:{}}),/hard links/);assert.deepEqual(await fs.readFile(other),bytes);assert.deepEqual(await fs.readFile(f.file),bytes);
});
test('worker temp copies are removed on observed success, error, timeout and cancellation paths',async t=>{
 const f=await fixture(t),bytes=await fs.readFile(f.file),scratchRoot=path.join(f.root,'scratch');await fs.mkdir(scratchRoot);let observed;
 await inspectWorkspaceSqlite(bytes,{}, {scratchRoot,observeStats:s=>{observed=s;}});assert.deepEqual(await fs.readdir(scratchRoot),[]);assert.ok(observed.queryMs>=0);assert.ok(observed.rssBytes>0);
 await assert.rejects(inspectWorkspaceSqlite(Buffer.from('invalid'),{}, {scratchRoot}));assert.deepEqual(await fs.readdir(scratchRoot),[]);
 await assert.rejects(inspectWorkspaceSqlite(bytes,{}, {scratchRoot,timeoutMs:1}),/worker budget/);assert.deepEqual(await fs.readdir(scratchRoot),[]);
 const controller=new AbortController(),pending=inspectWorkspaceSqlite(bytes,{}, {scratchRoot,signal:controller.signal});setTimeout(()=>controller.abort(),10);
 await assert.rejects(pending,/stopped/);assert.deepEqual(await fs.readdir(scratchRoot),[]);
});
test('valid maximum-length escaped identifiers fit the worker request contract',async t=>{
 const names=Array.from({length:16},(_,i)=>'\u0001'.repeat(255)+String.fromCharCode(65+i)),quote=s=>'"'+s.replaceAll('"','""')+'"';
 const f=await fixture(t,special('CREATE TABLE controls('+names.map(quote).join(',')+'); INSERT INTO controls VALUES('+names.map((_n,i)=>i).join(',')+');'));
 const r=await f.read({sqlite:{table:'controls',columns:names},expectedSha256:f.sha256});assert.deepEqual(r.columns,names);assert.deepEqual(r.rows[0].values,names.map((_n,i)=>({type:'integer',value:String(i)})));
});
