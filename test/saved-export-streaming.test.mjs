import {test} from 'node:test';
import {strict as a} from 'node:assert';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm,readFile,writeFile,readdir} from 'node:fs/promises';
import {readdirSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {MemoryStore} from '../desktop/memory.mjs';
import {ArchiveStore} from '../desktop/archive.mjs';
import {createDataExport,writeDataExportFile} from '../desktop/data-export.mjs';
// The R&D loader supplies the unchanged exporter as an independent format oracle.
import {createDataExport as beforeExport} from '../desktop/data-export.mjs?baseline';

async function fixture(t,{notes=1500,docs=65,body=8192}={}){
 const parent=path.resolve(tmpdir()),dir=await mkdtemp(path.join(parent,'saved-export-'));
 a.equal(path.dirname(dir),parent);
 const memory=new MemoryStore(dir),archive=new ArchiveStore(dir);
 t.after(async()=>{memory.close();archive.close();await rm(dir,{recursive:true,force:true});});
 await memory.init();await archive.init();
 memory.db.exec('BEGIN');
 const insert=memory.db.prepare('INSERT INTO notes(id,created_at,text,reviewed,chat_owned,source_recorded) VALUES(?,?,?,?,?,?)');
 for(let n=0;n<notes;n++)insert.run('note-'+n,'2026-01-02T00:00:00Z','Note '+n+' café 茶 🌙 '+'n'.repeat(200),n%2,n%3===0?1:0,n%5===0?1:0);
 memory.db.prepare("INSERT INTO notes(id,created_at,text,deleted) VALUES('deleted-note','2026-01-01','DELETED_NOTE_MARKER',1)").run();
 if(notes){
  memory.db.exec("INSERT INTO note_chats VALUES('note-0','z-chat'),('note-0','a-chat')");
 }
 memory.db.exec('COMMIT');
 const kinds=['memory','instructions','conversation','project','artifact'];
 await archive.importDocuments(Array.from({length:docs},(_,n)=>({provider:'fixture',kind:kinds[n%5],title:'Document '+n,text:'Document '+n+' café 茶 🌙\n'+'d'.repeat(body),sourceUrl:'https://example.invalid/'+n,sourceFile:'source-'+n+'.json',sourceId:'source-'+n,rawJson:JSON.stringify({fixture:n})})));
 if(docs){
  const doc=archive.exportDocuments()[0];
  archive.db.prepare('INSERT INTO document_sources(hash,document_id,title,source_file,source_url,source_id,updated_at,imported_at,raw_json) VALUES(?,?,?,?,?,?,?,?,?)')
   .run('extra-source',doc.id,'Earlier provenance','earlier.json','https://example.invalid/earlier',doc.sourceId,'2025-01-01','2025-01-01','');
 }
 const chat={id:'chat',title:'Synthetic export',provider:'fixture',messages:[{id:'m',role:'user',content:'Visible chat 🌙'}]};
 const store={state:{conversations:[chat]},conversation:id=>{a.equal(id,'chat');return chat;}};
 return {dir,memory,archive,store};
}
const normalizeJSON=text=>({...JSON.parse(text),exportedAt:'fixed'});
const normalizeMarkdown=text=>text.replace(/Exported: [^\n]+/,'Exported: fixed');
function watchReads(){
 const trace=[],prepare=DatabaseSync.prototype.prepare;
 DatabaseSync.prototype.prepare=function(sql){
  const statement=prepare.call(this,sql);
  const kind=/FROM notes WHERE deleted=0/.test(sql)?'notes':/FROM documents(?: WHERE| ORDER)/.test(sql)?'documents':null;
  if(kind){
   const all=statement.all.bind(statement),iterate=statement.iterate.bind(statement);
   statement.all=(...args)=>{const rows=all(...args);trace.push({op:'all',kind,rows:rows.length});return rows;};
   statement.iterate=(...args)=>{
    const cursor=iterate(...args);
    return { [Symbol.iterator](){return this;},
     next(){const value=cursor.next();if(!value.done)trace.push({op:'row',kind,rows:1});return value;},
     return(){trace.push({op:'return',kind});return cursor.return();}
    };
   };
  }
  return statement;
 };
 return {trace,restore(){DatabaseSync.prototype.prepare=prepare;},count(kind){return trace.filter(r=>r.kind===kind).reduce((sum,r)=>sum+(r.rows||0),0);}};
}
function watchClose(){
 const close=DatabaseSync.prototype.close,closed=[];
 DatabaseSync.prototype.close=function(){closed.push(this);return close.call(this);};
 return {closed,restore(){DatabaseSync.prototype.close=close;}};
}
async function stream(data,input,onWrite){
 const chunks=[];
 await createDataExport(data,input,{write:async chunk=>{chunks.push(chunk);await onWrite?.(chunk);}});
 return chunks.join('');
}
for(const format of ['json','markdown']){
 for(const collection of ['notes','documents']){
  test(format+' starts writing before materializing '+collection,async t=>{
   const f=await fixture(t,collection==='notes'?{docs:0}:{notes:0}),reads=watchReads();let first;
   try{
    const text=await stream(f,{scope:'all',format},()=>{first??={notes:reads.count('notes'),documents:reads.count('documents')};});
    t.diagnostic(JSON.stringify({first,total:{notes:reads.count('notes'),documents:reads.count('documents')}}));
    a.ok(text.length>65536);
    a.ok(!reads.trace.some(r=>r.op==='all'&&r.rows>0),JSON.stringify(reads.trace.slice(0,4)));
    a.ok(first[collection]<=(collection==='notes'?512:12),JSON.stringify(first));
    a.equal(reads.count(collection),collection==='notes'?1500:65);
   }finally{reads.restore();}
  });
 }
 test(format+' held writer prevents further source consumption and rejection closes readers',async t=>{
  const f=await fixture(t),reads=watchReads(),closes=watchClose();
  let notify;const entered=new Promise(resolve=>notify=resolve);
  let release;const hold=new Promise((resolve,reject)=>release=reject);const failure=Error('synthetic sink stopped');
  const exporting=createDataExport(f,{scope:'all',format},{write:()=>{notify();return hold;}});
  try{
   await entered;const consumed=reads.trace.length;
   await new Promise(resolve=>setImmediate(resolve));
   a.equal(reads.trace.length,consumed,'pending sink must stop reads');
   release(failure);await a.rejects(exporting,error=>error===failure);
   a.ok(reads.count('notes')<=512,JSON.stringify({count:reads.count('notes')}));
   a.equal(reads.count('documents'),0);
   a.equal(closes.closed.length,2,'both independent readers close');
  }finally{reads.restore();closes.restore();}
 });
 for(const scope of ['memory','all']){
  test(format+' '+scope+' output matches unchanged exporter',async t=>{
   const f=await fixture(t,{notes:17,docs:13,body:70}),input={scope,format};
   const expected=(await beforeExport(f,input)).content,actual=await stream(f,input);
   if(format==='json'){
    a.deepEqual(normalizeJSON(actual),normalizeJSON(expected));
    const result=JSON.parse(actual);
    a.deepEqual(result.notes.at(-1).sourceChatIds,['a-chat','z-chat']);
    a.equal(result.notes.at(-1).reviewed,false);
    a.equal(result.documents.length,scope==='memory'?6:13);
   }else a.equal(normalizeMarkdown(actual),normalizeMarkdown(expected));
   a.ok(!actual.includes('DELETED_NOTE_MARKER'));
  });
 }
 test(format+' empty collections match unchanged exporter',async t=>{
  const f=await fixture(t,{notes:0,docs:0}),input={scope:'memory',format};
  const expected=(await beforeExport(f,input)).content,actual=await stream(f,input);
  a.deepEqual(format==='json'?normalizeJSON(actual):normalizeMarkdown(actual),format==='json'?normalizeJSON(expected):normalizeMarkdown(expected));
 });
 test(format+' export keeps acquired values while the writer permits later edits',async t=>{
  const f=await fixture(t),input={scope:'all',format};
  const expected=(await beforeExport(f,input)).content,docs=f.archive.exportDocuments();let changed=false;
  const actual=await stream(f,input,async()=>{
   if(changed)return;changed=true;
   f.memory.db.exec("UPDATE notes SET text='LATE EDIT' WHERE id='note-0';UPDATE notes SET deleted=1 WHERE id='note-1';DELETE FROM note_chats");
   await f.memory.note('LATE APPEND');
   f.archive.db.prepare("UPDATE documents SET title='LATE TITLE' WHERE id=?").run(docs[0].id);
   f.archive.removeDocument(docs[1].id);
   f.archive.db.exec("UPDATE document_sources SET title='LATE PROVENANCE'");
   await f.archive.importDocuments([{kind:'memory',text:'LATE DOCUMENT'}]);
  });
  a.equal(changed,true);
  a.deepEqual(format==='json'?normalizeJSON(actual):normalizeMarkdown(actual),format==='json'?normalizeJSON(expected):normalizeMarkdown(expected));
 });
 test(format+' real-file source failure after output preserves destination',async t=>{
  const f=await fixture(t,{notes:0}),target=path.join(f.dir,'existing.'+(format==='json'?'json':'md'));
  await writeFile(target,'KEEP EXISTING EXPORT');
  const sources=f.archive.documentSources.bind(f.archive),closes=watchClose();let partial=0,count=0;
  f.archive.documentSources=(...args)=>{
   if(count++===20){
    const temporary=readdirSync(f.dir).find(name=>name.startsWith('.exomina-export-'));
    partial=temporary?statSync(path.join(f.dir,temporary)).size:0;
    throw Error('synthetic source stopped');
   }
   return sources(...args);
  };
  try{
   await a.rejects(writeDataExportFile(f,{scope:'all',format},target),/synthetic source stopped/);
   t.diagnostic(JSON.stringify({partialBytesAtFault:partial}));
   a.ok(partial>0,'the source must fail after actual staging output');
   a.equal(await readFile(target,'utf8'),'KEEP EXISTING EXPORT');
   a.ok(!(await readdir(f.dir)).some(name=>name.startsWith('.exomina-export-')));
   a.equal(closes.closed.length,2);
  }finally{closes.restore();}
 });
}
test('snapshots exclude later edits, deletions, appends and provenance changes',async t=>{
 const f=await fixture(t,{notes:5,docs:5,body:30});
 a.equal(typeof f.memory.exportSnapshot,'function');a.equal(typeof f.archive.exportSnapshot,'function');
 const expectedNotes=await f.memory.list('',10000000),expectedDocs=f.archive.exportDocuments();
 const notes=await f.memory.exportSnapshot(),docs=f.archive.exportSnapshot();
 try{
  f.memory.db.prepare("UPDATE notes SET text='CHANGED' WHERE id='note-0'").run();
  f.memory.db.prepare("UPDATE notes SET deleted=1 WHERE id='note-1'").run();
  f.memory.db.exec("DELETE FROM note_chats;INSERT INTO notes(id,created_at,text) VALUES('later','2026-01-03','LATER')");
  f.archive.db.prepare("UPDATE documents SET title='CHANGED' WHERE id=?").run(expectedDocs[0].id);
  f.archive.removeDocument(expectedDocs[1].id);
  f.archive.db.exec("UPDATE document_sources SET title='CHANGED PROVENANCE'");
  await f.archive.importDocuments([{kind:'memory',text:'LATER DOCUMENT',title:'Later'}]);
  a.deepEqual([...notes.rows],expectedNotes);
  a.deepEqual([...docs.rows],expectedDocs);
 }finally{notes.close();docs.close();}
});
test('empty snapshots are pinned before rows are consumed',async t=>{
 const f=await fixture(t,{notes:0,docs:0});
 f.memory.db.exec('DELETE FROM notes');
 a.equal(typeof f.memory.exportSnapshot,'function');a.equal(typeof f.archive.exportSnapshot,'function');
 const notes=await f.memory.exportSnapshot(),docs=f.archive.exportSnapshot();
 try{
  await f.memory.note('LATER NOTE');await f.archive.importDocuments([{kind:'memory',text:'LATER DOCUMENT'}]);
  a.deepEqual([...notes.rows],[]);a.deepEqual([...docs.rows],[]);
 }finally{notes.close();docs.close();}
});
test('snapshot readers close before iteration, on early return and on repeated close',async t=>{
 const f=await fixture(t,{notes:3,docs:3,body:30});
 a.equal(typeof f.memory.exportSnapshot,'function');a.equal(typeof f.archive.exportSnapshot,'function');
 const closes=watchClose();
 try{
  const notes=await f.memory.exportSnapshot(),docs=f.archive.exportSnapshot();notes.close();notes.close();
  for(const doc of docs.rows){a.ok(doc.id);break;}docs.close();docs.close();
  a.equal(closes.closed.length,2);
  a.throws(()=>[...notes.rows],/closed/i);
 }finally{closes.restore();}
});
test('archive kinds preserve omitted, empty, duplicate, case and unknown filters',async t=>{
 const f=await fixture(t,{notes:0,docs:13,body:30});
 a.equal(typeof f.archive.exportSnapshot,'function');
 for(const kinds of [undefined,[],['memory'],['instructions','memory','memory'],['UNKNOWN'],['MEMORY'],Array(2000).fill('memory')]){
  const snapshot=f.archive.exportSnapshot(kinds);
  try{a.deepEqual([...snapshot.rows],f.archive.exportDocuments(kinds));}finally{snapshot.close();}
 }
});
test('partial acquisition closes first snapshot and preserves original error',async t=>{
 const f=await fixture(t,{notes:3,docs:0}),failure=Error('synthetic snapshot open failed');
 a.equal(typeof f.memory.exportSnapshot,'function');a.equal(typeof f.archive.exportSnapshot,'function');
 f.archive.exportSnapshot=()=>{throw failure;};const closes=watchClose();
 try{await a.rejects(createDataExport(f,{scope:'memory'},{write:async()=>{}}),error=>error===failure);a.equal(closes.closed.length,1);}
 finally{closes.restore();}
});
test('success closes both snapshot readers',async t=>{
 const f=await fixture(t,{notes:3,docs:3,body:30}),closes=watchClose();
 try{await stream(f,{scope:'memory'});a.equal(closes.closed.length,2);}finally{closes.restore();}
});
test('chat-only scopes do not acquire saved collection snapshots',async t=>{
 const f=await fixture(t,{notes:0,docs:0});
 f.memory.exportSnapshot=()=>{throw Error('unexpected notes');};f.archive.exportSnapshot=()=>{throw Error('unexpected documents');};
 await stream(f,{scope:'chat',conversationId:'chat'});await stream(f,{scope:'chats'});
});

test('memory-only scope never materializes excluded archive document rows',async t=>{
 const f=await fixture(t,{notes:0}),reads=watchReads();
 try{
  const output=JSON.parse(await stream(f,{scope:'memory'}));
  a.equal(output.documents.length,26);
  a.equal(reads.count('documents'),26);
 }finally{reads.restore();}
});

for(const kind of ['memory','archive']){
 test(kind+' acquisition read failure closes its reader without collected fallback',async t=>{
  const f=await fixture(t,{notes:3,docs:3,body:30}),prepare=DatabaseSync.prototype.prepare,failure=Error('synthetic pin failed');
  a.equal(typeof f[kind].exportSnapshot,'function');
  const closes=watchClose();
  DatabaseSync.prototype.prepare=function(sql){
   if(sql===(kind==='memory'?'SELECT seq FROM notes LIMIT 1':'SELECT id FROM documents LIMIT 1'))throw failure;
   return prepare.call(this,sql);
  };
  f.memory.list=()=>{throw Error('unexpected fallback');};f.archive.exportDocuments=()=>{throw Error('unexpected fallback');};
  try{
   await a.rejects(createDataExport(f,{scope:'memory'},{write:async()=>{}}),error=>error===failure);
   a.equal(closes.closed.length,kind==='memory'?1:2);
  }finally{DatabaseSync.prototype.prepare=prepare;closes.restore();}
 });
}

for(const sinkFails of [false,true]){
 test('cleanup attempts both readers and '+(sinkFails?'preserves writer rejection':'reports cleanup failure before publication'),async t=>{
  const f=await fixture(t,{notes:3,docs:3,body:30}),failure=Error('synthetic cleanup stopped'),sinkError=Error('synthetic sink rejected');
  a.equal(typeof f.memory.exportSnapshot,'function');a.equal(typeof f.archive.exportSnapshot,'function');
  const closes=watchClose();
  const open=f.archive.exportSnapshot.bind(f.archive);
  f.archive.exportSnapshot=(...args)=>{const snapshot=open(...args),close=snapshot.close;snapshot.close=()=>{close();throw failure;};return snapshot;};
  try{
   await a.rejects(createDataExport(f,{scope:'memory'},{write:async()=>{if(sinkFails)throw sinkError;}}),error=>error===(sinkFails?sinkError:failure));
   a.equal(closes.closed.length,2);
  }finally{closes.restore();}
 });
}

test('serialization failure closes both real readers and preserves the error',async t=>{
 const f=await fixture(t,{notes:3,docs:3,body:30});
 a.equal(typeof f.memory.exportSnapshot,'function');
 const closes=watchClose();
 const open=f.memory.exportSnapshot.bind(f.memory);
 f.memory.exportSnapshot=async()=>{const snapshot=await open(),rows=snapshot.rows;snapshot.rows=(function*(){for(const row of rows)yield {...row,invalid:1n};})();return snapshot;};
 try{await a.rejects(createDataExport(f,{scope:'memory'},{write:async()=>{}}),/BigInt/);a.equal(closes.closed.length,2);}
 finally{closes.restore();}
});

test('real-file success publishes complete snapshot content and releases readers',async t=>{
 const f=await fixture(t,{notes:7,docs:13,body:70}),target=path.join(f.dir,'replace.json');
 await writeFile(target,'OLD EXPORT');const expected=(await beforeExport(f,{scope:'all'})).content,closes=watchClose();
 try{
  const result=await writeDataExportFile(f,{scope:'all'},target);a.equal(result.path,target);
  a.deepEqual(normalizeJSON(await readFile(target,'utf8')),normalizeJSON(expected));
  a.ok(!(await readdir(f.dir)).some(name=>name.startsWith('.exomina-export-')));a.equal(closes.closed.length,2);
 }finally{closes.restore();}
});

test('collection queries avoid inventory-wide temporary sorting',async t=>{
 const f=await fixture(t,{notes:3,docs:5,body:30});
 a.equal(typeof f.memory.exportSnapshot,'function');a.equal(typeof f.archive.exportSnapshot,'function');
 const prepare=DatabaseSync.prototype.prepare,plans=[];
 DatabaseSync.prototype.prepare=function(sql){
  const statement=prepare.call(this,sql);
  if(/FROM notes WHERE deleted=0 ORDER BY seq DESC LIMIT 10000000/.test(sql)||/FROM documents WHERE \(\? IS NULL/.test(sql)){
   const iterate=statement.iterate.bind(statement);
   statement.iterate=(...args)=>{plans.push(prepare.call(this,'EXPLAIN QUERY PLAN '+sql).all(...args).map(row=>({...row})));return iterate(...args);};
  }
  return statement;
 };
 try{
  await stream(f,{scope:'memory'});
  a.equal(plans.length,2);a.ok(!plans.flat().some(row=>/TEMP B-TREE/.test(row.detail)),JSON.stringify(plans));
  t.diagnostic(JSON.stringify({collectionPlans:plans}));
 }finally{DatabaseSync.prototype.prepare=prepare;}
});
