import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {workspaceArchivePreview} from '../desktop/workspace-archive-preview.mjs';

const root = path.resolve(tmpdir(), 'archive-preview-virtual');
const dir=(names=[])=>({kind:'directory',names});
const file=(bytes=7)=>({kind:'file',bytes});
function fixture(nodes,hook=()=>{}){
 const calls=[],state={time:0,open:0,maxOpen:0};
 const relative=entry=>path.relative(root,entry).split(path.sep).join('/');
 const record=(operation,name,extra={})=>{const call={operation,name,...extra};calls.push(call);hook(call,state);};
 const node=entry=>{const name=relative(entry),found=nodes[name];if(!found)throw Error('Missing fixture entry: '+name);return {name,found};};
 const io={
  async realpath(entry){record('realpath',relative(entry));return entry;},
  async lstat(entry){
   const {name,found}=node(entry);record('lstat',name);
   return {isDirectory:()=>found.kind==='directory',isFile:()=>found.kind==='file',isSymbolicLink:()=>found.kind==='link',size:found.bytes||0,mtimeMs:1000};
  },
  async readdir(entry){const {name,found}=node(entry);record('readdir',name,{count:found.names.length});return [...found.names];},
  async opendir(entry,options){
   const {name,found}=node(entry);record('opendir',name,{bufferSize:options?.bufferSize});state.open++;state.maxOpen=Math.max(state.maxOpen,state.open);
   let index=0,closed=false;
   return {
    async read(){assert.equal(closed,false);record('read',name);const namePart=found.names[index++];return namePart===undefined?null:{name:namePart};},
    async close(){assert.equal(closed,false);record('closing',name);closed=true;state.open--;record('close',name);}
   };
  }
 };
 return {
  calls,
  state,
  async run(options = {}) {
   const stubs = Object.entries(io).map(([method, run]) => mock.method(fs, method, run));
   syncBuiltinESMExports();
   try {
    return await workspaceArchivePreview(root, {
     minBytes: 1, maxMs: 100, now: () => state.time, ...options,
    });
   } finally {
    for (const stub of stubs) {
     stub.mock.restore();
    }
    syncBuiltinESMExports();
   }
  },
 };
}
const callsOf=(f,operation)=>f.calls.filter(call=>call.operation===operation);
function boundedIO(f,remainingOpen=0){
 assert.equal(callsOf(f,'readdir').length,0,'must not materialize whole directory listings');
 assert.equal(f.state.open,remainingOpen,'opened directories receive a close attempt');
 assert.ok(f.state.maxOpen<=1,'close a directory before descending');
 for(const call of callsOf(f,'opendir'))assert.ok(call.bufferSize>0&&call.bufferSize<=32,'bounded native read buffer');
}

test('hidden root names consume discovery budget without metadata inspection',async()=>{
 const f=fixture({'':dir(Array.from({length:200},(_,i)=>'.hidden-'+i))}),result=await f.run({maxEntries:4});
 assert.equal(result.visited,4);assert.equal(result.complete,false);assert.deepEqual(result.entries,[]);
 assert.deepEqual(callsOf(f,'lstat').map(c=>c.name),['']);boundedIO(f);
});

test('excluded top-level names consume the same global budget',async()=>{
 const f=fixture({'':dir(['Private','accounts','Source','node_modules','app'])}),result=await f.run({maxEntries:2});
 assert.equal(result.visited,2);assert.equal(result.complete,false);
 assert.deepEqual(callsOf(f,'lstat').map(c=>c.name),['']);boundedIO(f);
});

test('nested hidden names consume budget and preserve a measured lower bound',async()=>{
 const f=fixture({'':dir(['project']),project:dir(['keep',...Array.from({length:200},(_,i)=>'.hidden-'+i)]),'project/keep':file(7)});
 const result=await f.run({maxEntries:4});
 assert.equal(result.visited,4);assert.equal(result.complete,false);
 assert.deepEqual(result.entries.map(r=>[r.name,r.bytes,r.complete]),[['project',7,false]]);boundedIO(f);
});

test('visible nested discovery is bounded before full enumeration',async()=>{
 const names=Array.from({length:40},(_,i)=>'item-'+i),nodes={'':dir(['project']),project:dir(names)};
 for(const name of names)nodes['project/'+name]=file(10);
 const f=fixture(nodes),result=await f.run({maxEntries:5});
 assert.equal(result.visited,5);assert.equal(result.complete,false);
 assert.deepEqual(result.entries.map(r=>[r.bytes,r.complete]),[[40,false]]);
 assert.equal(callsOf(f,'read').length,6);boundedIO(f); // root entry + EOF, then four project entries
});

test('exact entry cap is conservative without an extra EOF read',async()=>{
 const f=fixture({'':dir(['a','b']),a:file(3),b:file(4)}),result=await f.run({maxEntries:2});
 assert.equal(result.visited,2);assert.equal(result.complete,false);
 assert.deepEqual(result.entries.map(r=>[r.name,r.bytes,r.complete]),[['b',4,true],['a',3,true]]);
 assert.equal(callsOf(f,'read').length,2);boundedIO(f);
});

for(const options of [{maxEntries:0},{maxMs:0}]){
 test('zero discovery budget avoids opening or listing directories: '+JSON.stringify(options),async()=>{
  const f=fixture({'':dir(['a']),a:file()}),result=await f.run(options);
  assert.equal(result.complete,false);assert.equal(result.visited,0);assert.equal(callsOf(f,'opendir').length,0);boundedIO(f);
 });
}

test('deadline crossed during open closes the handle without reading',async()=>{
 const f=fixture({'':dir(['a']),a:file()},(call,state)=>{if(call.operation==='opendir')state.time=100;});
 const result=await f.run();
 assert.equal(result.complete,false);assert.equal(result.visited,0);assert.equal(callsOf(f,'read').length,0);
 assert.equal(callsOf(f,'close').length,1);assert.deepEqual(callsOf(f,'lstat').map(c=>c.name),['']);boundedIO(f);
});

test('deadline crossed during read counts that name and starts no metadata work',async()=>{
 const f=fixture({'':dir(['a','b']),a:file(),b:file()},(call,state)=>{if(call.operation==='read')state.time=100;});
 const result=await f.run();
 assert.equal(result.complete,false);assert.equal(result.visited,1);assert.deepEqual(result.entries,[]);
 assert.deepEqual(callsOf(f,'lstat').map(c=>c.name),['']);assert.equal(callsOf(f,'read').length,1);boundedIO(f);
});

test('deadline crossed during metadata keeps known bytes and starts no later stat',async()=>{
 const f=fixture({'':dir(['a','b']),a:file(7),b:file(8)},(call,state)=>{if(call.operation==='lstat'&&call.name==='a')state.time=100;});
 const result=await f.run();
 assert.equal(result.complete,false);assert.deepEqual(result.entries.map(r=>[r.name,r.bytes]),[['a',7]]);
 assert.deepEqual(callsOf(f,'lstat').map(c=>c.name),['','a']);boundedIO(f);
});

test('root open failure retains the existing error contract',async()=>{
 const f=fixture({'':dir(['a']),a:file()},call=>{if(call.operation==='opendir')throw Error('synthetic open failure');});
 await assert.rejects(f.run(),/synthetic open failure/);boundedIO(f);
});

test('root read failure retains the existing error contract and closes the handle',async()=>{
 let reads=0;
 const f=fixture({'':dir(['a','b']),a:file(7),b:file(8)},call=>{if(call.operation==='read'&&++reads===2)throw Error('synthetic read failure');});
 await assert.rejects(f.run(),/synthetic read failure/);assert.equal(callsOf(f,'close').length,1);boundedIO(f);
});

test('nested read failure keeps partial bytes and allows another project',async()=>{
 let reads=0;
 const f=fixture({'':dir(['project','other']),project:dir(['keep','unread']),'project/keep':file(7),other:file(8)},call=>{
  if(call.operation==='read'&&call.name==='project'&&++reads===2)throw Error('synthetic nested read failure');
 });
 const result=await f.run();
 assert.equal(result.complete,false);
 assert.deepEqual(result.entries.map(r=>[r.name,r.bytes,r.complete]),[['other',8,true],['project',7,false]]);boundedIO(f);
});

test('close failure marks the containing row and overall preview incomplete',async()=>{
 const f=fixture({'':dir(['project']),project:dir(['keep']),'project/keep':file(7)},call=>{
  if(call.operation==='close'&&call.name==='project')throw Error('synthetic close failure');
 });
 const result=await f.run();
 assert.equal(result.complete,false);assert.deepEqual(result.entries.map(r=>[r.bytes,r.complete]),[[7,false]]);boundedIO(f);
});

test('metadata failure preserves other file sizes and a partial project row',async()=>{
 const f=fixture({'':dir(['project']),project:dir(['gone','keep']),'project/gone':file(50),'project/keep':file(7)},call=>{
  if(call.operation==='lstat'&&call.name==='project/gone')throw Error('synthetic missing file');
 });
 const result=await f.run();
 assert.equal(result.complete,false);assert.deepEqual(result.entries.map(r=>[r.bytes,r.complete]),[[7,false]]);boundedIO(f);
});

test('links are counted and skipped without opening their targets',async()=>{
 const f=fixture({'':dir(['project','linked']),project:dir(['keep','link']),'project/keep':file(7),'project/link':{kind:'link'},linked:{kind:'link'}});
 const result=await f.run();
 assert.equal(result.linksSkipped,2);assert.equal(result.complete,false);
 assert.deepEqual(result.entries.map(r=>[r.name,r.bytes,r.complete]),[['project',7,false]]);
 assert.deepEqual(callsOf(f,'opendir').map(c=>c.name),['','project']);boundedIO(f);
});

test('small complete trees retain dependency sizes, exclusions, sorting and row shape',async()=>{
 const f=fixture({'':dir(['project','single','.hidden']),project:dir(['node_modules','keep']),single:file(4),'project/keep':file(3),'project/node_modules':dir(['package.bin']),'project/node_modules/package.bin':file(5)});
 const result=await f.run();
 assert.equal(result.complete,true);assert.equal(result.visited,6);
 assert.deepEqual(result.entries.map(r=>[r.name,r.kind,r.bytes,r.complete]),[['project','folder',8,true],['single','file',4,true]]);
 assert.equal(result.entries[0].modifiedAt,new Date(1000).toISOString());
 assert.equal(result.readOnly,true);assert.equal(result.automaticMoves,false);boundedIO(f);
});

test('empty workspace is complete below the entry cap',async()=>{
 const f=fixture({'':dir()}),result=await f.run({maxEntries:1});
 assert.equal(result.complete,true);assert.equal(result.visited,0);assert.deepEqual(result.entries,[]);boundedIO(f);
});

test('root close rejection prevents further directory opens without discarding known file sizes',async()=>{
 const f=fixture({'':dir(['first','single']),first:dir(['keep']),'first/keep':file(99),single:file(7)},call=>{
  if(call.operation==='closing'&&call.name==='')throw Error('synthetic unreleased handle');
 });
 const result=await f.run();
 assert.equal(result.complete,false);assert.deepEqual(result.entries.map(r=>[r.name,r.bytes]),[['single',7]]);
 assert.deepEqual(callsOf(f,'opendir').map(c=>c.name),['']);
 assert.equal(callsOf(f,'closing').length,1);boundedIO(f,1);
});

test('nested close rejection stops opening sibling directories and retains a partial row',async()=>{
 const f=fixture({'':dir(['first','second']),first:dir(['keep']),'first/keep':file(7),second:dir(['keep']),'second/keep':file(9)},call=>{
  if(call.operation==='closing'&&call.name==='first')throw Error('synthetic unreleased handle');
 });
 const result=await f.run();
 assert.equal(result.complete,false);
 assert.deepEqual(result.entries.map(r=>[r.name,r.bytes,r.complete]),[['first',7,false]]);
 assert.deepEqual(callsOf(f,'opendir').map(c=>c.name),['','first']);
 assert.equal(callsOf(f,'closing').length,2);boundedIO(f,1);
});

test('nested private and account names consume discovery slots without metadata reads',async()=>{
 const f=fixture({'':dir(['project']),project:dir(['Private','accounts','keep']),'project/keep':file(7)});
 const result=await f.run({maxEntries:4});
 assert.equal(result.visited,4);assert.equal(result.complete,false);
 assert.deepEqual(result.entries.map(r=>[r.name,r.bytes,r.complete]),[['project',7,false]]);
 assert.deepEqual(callsOf(f,'lstat').map(c=>c.name),['','project','project/keep']);boundedIO(f);
});

test('deadline crossed during the final skipped link metadata is still reported',async()=>{
 const f=fixture({'':dir(['linked']),linked:{kind:'link'}},(call,state)=>{
  if(call.operation==='lstat'&&call.name==='linked')state.time=100;
 });
 const result=await f.run();
 assert.equal(result.complete,false);assert.equal(result.linksSkipped,1);
 assert.deepEqual(result.entries,[]);boundedIO(f);
});
