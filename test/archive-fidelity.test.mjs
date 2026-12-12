import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile,readdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {ArchiveStore} from '../desktop/archive.mjs';
import {sqlitePath} from '../desktop/sqlite-path.mjs';
import {createDataExport,writeDataExportFile} from '../desktop/data-export.mjs';
import {observeArchiveReads} from './support/archive-context-fixture.mjs';

const encodings=['UTF-8','UTF-16le','UTF-16be'];
async function fixture(t,encoding='UTF-8'){
 const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-archive-fidelity-')),archives=[];
 t.after(async()=>{for(const archive of archives)archive.close();assert.equal(path.dirname(dir),path.resolve(os.tmpdir()));await rm(dir,{recursive:true,force:true});});
 const file=path.join(dir,'archive.sqlite'),seed=new DatabaseSync(sqlitePath(file));
 try{assert.ok(encodings.includes(encoding));seed.exec(`PRAGMA encoding='${encoding}'; CREATE TABLE encoding_seed(value);`);}finally{seed.close();}
 const archive=new ArchiveStore(dir);archives.push(archive);await archive.init();
 return {dir,archive,archives,store:{state:{conversations:[]}},memory:{list:async()=>[]}};
}
const document=(extra={})=>({provider:'synthetic',kind:'memory',title:'\uFEFFTitle\0tail 雪😀',text:'\uFEFFbefore\0after SUFFIXNEEDLE 雪😀e\u0301\nlast',sourceFile:'first\0tail.json',sourceId:'source\0tail',sourceUrl:'https://example.invalid/source',rawJson:'raw\0tail',...extra});
const fields=['provider','kind','title','text','sourceFile','sourceId','sourceUrl','rawJson'];
function equalDocument(actual,expected){for(const key of fields)assert.equal(actual[key],expected[key],key);}
const prefix=text=>Array.from(text).slice(0,260).join('');

for(const encoding of encodings){
 test('archive imports keep large source payloads in SQLite in ' + encoding, async t => {
  const {archive} = await fixture(t, encoding);
  const rawJson = 'raw\0\uFEFF' + '雪😀'.repeat(48 * 1024) + ' original';
  const doc = document({kind: 'conversation', rawJson});
  const same = {...doc, sourceFile: 'same.json'};
  const different = {
   ...doc, sourceFile: 'alternate.json', rawJson: rawJson.replace(/original$/, 'alternate'),
  };
  const sizes = [];
  async function importOne(input, added) {
   const real = archive.db;
   const observed = observeArchiveReads(real);
   archive.db = observed.db;
   try {
    const result = await archive.importDocuments([input]);
    assert.equal(result.added, added);
    assert.equal(result.duplicates, 1 - added);
    assert.equal(result.summary.documents, 1);
   } finally {
    archive.db = real;
   }
   sizes.push(observed.stats.maxValueBytes);
  }
  await importOne(doc, 1);
  const original = archive.syncIndex()[0];
  await importOne(doc, 0);
  assert.deepEqual(archive.syncIndex()[0], original);
  await importOne(same, 0);
  await importOne(different, 0);

  assert.ok(archive.exportDocument(original.id).rawJson === rawJson,
   'the original source payload must match exactly');
  const {raw} = archive.db.prepare(
   'SELECT CAST(raw_json AS BLOB) AS raw FROM document_sources WHERE source_file = ?',
  ).get(different.sourceFile);
  assert.ok(new TextDecoder(encoding, {ignoreBOM: true}).decode(raw) === different.rawJson,
   'the alternate source payload must match exactly');
  const unchanged = archive.db.prepare(
   "SELECT COUNT(*) AS count FROM document_sources WHERE raw_json = ''",
  ).get().count;
  assert.equal(unchanged, 2);
  assert.deepEqual(archive.read(original.id).sources.map(source => source.sourceFile).sort(),
   [doc.sourceFile, same.sourceFile, different.sourceFile].sort());
  assert.ok(sizes.every(bytes => bytes <= 1024), 'Maximum returned value bytes: ' + sizes);
 });

 test(`archive search transfers bounded preview bytes for a multi-megabyte NUL record in ${encoding}`,async t=>{
  const f=await fixture(t,encoding),text='\0😀雪'.repeat(400000)+' SUFFIXNEEDLE';
  await f.archive.importDocuments([document({text})]);
  const real=f.archive.db,observed=observeArchiveReads(real);f.archive.db=observed.db;
  try{
   for(const query of ['','SUFFIXNEEDLE'])assert.equal(f.archive.search(query).results[0].excerpt,prefix(text));
   assert.ok(observed.stats.maxValueBytes<=1044,JSON.stringify(observed.stats));
   t.diagnostic(JSON.stringify({encoding,storedBodyBytes:Buffer.byteLength(text),maximumReturnedValueBytes:observed.stats.maxValueBytes}));
  }finally{f.archive.db=real;}
 });
 for(const mode of ['collected','snapshot','single']){
  test(`${mode} archive delivery preserves body, metadata and grouped provenance in ${encoding}`,async t=>{
   const f=await fixture(t,encoding),doc=document();await f.archive.importDocuments([doc,{...doc,title:'Other\0title',sourceFile:'second\0tail.json'}]);
   const id=f.archive.syncIndex()[0].id;
   let rows;
   if(mode==='snapshot'){const snapshot=f.archive.exportSnapshot();try{rows=[...snapshot.rows];}finally{snapshot.close();}}
   else rows=mode==='single'?[f.archive.exportDocument(id)]:f.archive.exportDocuments();
   assert.equal(rows.length,1);equalDocument(rows[0],doc);
   assert.deepEqual(rows[0].sources.map(row=>[row.title,row.sourceFile,row.sourceId]).sort(),[[doc.title,doc.sourceFile,doc.sourceId],['Other\0title','second\0tail.json',doc.sourceId]].sort());
   assert.deepEqual(f.archive.read(id).sources,rows[0].sources);
   assert.equal(f.archive.findDocumentForSync(doc),id);
  });
 }
 for(const format of ['json','markdown']){
  for(const delivery of ['collected','file']){
   test(`${delivery} ${format} export preserves accepted archive content in ${encoding}`,async t=>{
    const f=await fixture(t,encoding),doc=document();await f.archive.importDocuments([doc]);
    let text;
    if(delivery==='file'){const target=path.join(f.dir,'export.'+(format==='json'?'json':'md'));await writeDataExportFile(f,{scope:'all',format},target);text=await readFile(target,'utf8');}
    else text=(await createDataExport(f,{scope:'all',format})).content;
    if(format==='json'){
     const exported=JSON.parse(text);equalDocument(exported.documents[0],doc);
     assert.equal(exported.documents[0].sources[0].sourceFile,doc.sourceFile);
     const destination=new ArchiveStore(path.join(f.dir,'destination'));f.archives.push(destination);await destination.init();
     const input=path.join(f.dir,'roundtrip.json');await writeFile(input,text);
     const preview=await destination.previewFile(input);assert.equal((await destination.commit(preview.token)).added,1);
     const imported=destination.exportDocuments()[0];
     // The existing importer wraps the exported source record as rawJson.
     equalDocument(imported,{...doc,rawJson:imported.rawJson});
     equalDocument(JSON.parse(imported.rawJson),doc);
    }else{
     assert.ok(text.includes(doc.text));assert.ok(text.includes('## '+doc.title));
     assert.ok(text.includes('Source: '+doc.provider+' · '+doc.kind+'\n'+doc.sourceUrl));
     // Markdown's established format omits provenance/rawJson; it is not a lossless metadata transfer.
    }
   });
  }
 }
 for(const fts of [true,false]){
  test(`${fts?'FTS':'fallback'} search preserves suffix matching, metadata and faithful NUL preview in ${encoding}`,async t=>{
   const f=await fixture(t,encoding),doc=document();await f.archive.importDocuments([doc]);if(fts)assert.equal(f.archive.fts,true);else f.archive.fts=false;
   const result=f.archive.search('SUFFIXNEEDLE');
   assert.equal(result.total,1);assert.equal(result.results[0].excerpt,doc.text);
   for(const key of ['title','sourceFile','sourceUrl','provider'])assert.equal(result.results[0][key],doc[key],key);
   assert.equal(f.archive.read(result.results[0].id).text,doc.text);
   if(!fts){
    assert.equal(f.archive.search('after SUFFIXNEEDLE').total,1);
    assert.equal(f.archive.search('before\0after').total,1);
    assert.equal(f.archive.search('before\0absent').total,0);
   }
  });
 }
 test(`browse and FTS NUL prefixes stay codepoint bounded without broken astral tails in ${encoding}`,async t=>{
  const f=await fixture(t,encoding);
  for(const text of ['\0'+'😀'.repeat(400)+' SUFFIXNEEDLE','\uFEFF雪\0'+'😀a'.repeat(400)+' SUFFIXNEEDLE','a'.repeat(259)+'😀\0 SUFFIXNEEDLE']){
   await f.archive.importDocuments([document({text})]);
  }
  for(const query of ['', 'SUFFIXNEEDLE']){
   const results=f.archive.search(query).results;assert.equal(results.length,3);
   for(const row of results){const original=f.archive.read(row.id,0,32000).text;assert.equal(row.excerpt,prefix(original));assert.ok(Array.from(row.excerpt).length<=260);assert.ok(!row.excerpt.includes('\uFFFD'));}
  }
 });
 test(`NUL-bearing literal query does not truncate into an FTS false positive in ${encoding}`,async t=>{
  const f=await fixture(t,encoding);await f.archive.importDocuments([document()]);
  assert.equal(f.archive.search('before\0after').total,1);
  assert.equal(f.archive.search('before\0absent').total,0);
 });
}

test('archive status preserves accepted provider metadata and empty optional fields',async t=>{
 const f=await fixture(t),doc=document({provider:'before\0after',text:'\0',title:'plain',sourceFile:'',sourceId:'',sourceUrl:'',rawJson:''});
 await f.archive.importDocuments([doc]);equalDocument(f.archive.exportDocuments()[0],doc);
 assert.deepEqual(f.archive.summary().providers,[{provider:doc.provider,documents:1}]);
 assert.equal(f.archive.search('').results[0].excerpt,'\0');
});

test('ordinary fallback literal search retains prior LIKE results, ordering, limits and previews',async t=>{
 const f=await fixture(t);f.archive.fts=false;
 const texts=['alpha café 雪😀','ALPHA percent% under_score slash\\','other alpha','100% literal','under_score','x\\y','CAFÉ','café','\uFEFF😀'.repeat(160)];
 await f.archive.importDocuments(texts.map((text,i)=>document({text,title:'Title '+i,sourceFile:'plain.json',sourceId:String(i),rawJson:''})));
 for(const query of ['alpha','%','_','\\','é','É','雪','😀','missing','','   ']){
  for(const limit of [1,3,100,0,NaN]){
   const needle=String(query).trim().slice(0,2000),cap=Number.isFinite(Number(limit))?Math.max(1,Math.min(100,Math.floor(Number(limit)))):30;
   const pattern='%'+needle.replace(/[\\%_]/g,match=>'\\'+match)+'%',where=needle?"WHERE (d.title LIKE ? ESCAPE '\\' OR d.text LIKE ? ESCAPE '\\')":'',args=needle?[pattern,pattern]:[];
   const rows=f.archive.db.prepare(`SELECT d.id,d.title,d.provider,d.kind,d.updated_at AS updatedAt,d.source_url AS sourceUrl,d.source_file AS sourceFile,substr(d.text,1,260) AS excerpt FROM documents d ${where} ORDER BY d.imported_at DESC,d.rowid DESC LIMIT ?`).all(...args,cap);
   const total=f.archive.db.prepare(`SELECT COUNT(*) AS total FROM documents d ${where}`).get(...args).total;
   assert.deepEqual(f.archive.search(query,limit),{results:rows.map(row=>({...row})),total},JSON.stringify({query,limit}));
  }
 }
});

test('ordinary FTS results keep SQLite token matching, rank, counts and snippet output',async t=>{
 const f=await fixture(t);assert.equal(f.archive.fts,true);
 await f.archive.importDocuments(['alpha café','ALPHA repeated alpha','literal percent%','cafe Unicode','😀'].map((text,i)=>document({title:'Title '+i,text,sourceFile:'plain.json',sourceId:String(i),rawJson:''})));
 for(const query of ['alpha','café','cafe','Title','literal percent','alpha missing']){
  const terms=query.split(/\s+/).map(term=>'"'+term.replaceAll('"','""')+'"').join(' AND ');
  const rows=f.archive.db.prepare("SELECT d.id,d.title,d.provider,d.kind,d.updated_at AS updatedAt,d.source_url AS sourceUrl,d.source_file AS sourceFile,snippet(archive_fts,1,'','',' … ',28) AS excerpt FROM archive_fts JOIN documents d ON d.rowid=archive_fts.rowid WHERE archive_fts MATCH ? ORDER BY bm25(archive_fts),d.imported_at DESC LIMIT ?").all(terms,30);
  const total=f.archive.db.prepare('SELECT COUNT(*) AS total FROM archive_fts WHERE archive_fts MATCH ?').get(terms).total;
  assert.deepEqual(f.archive.search(query),{results:rows.map(row=>({...row})),total});
 }
});

test('full-fidelity snapshot keeps body and provenance pinned through WAL edits',async t=>{
 const f=await fixture(t),doc=document();await f.archive.importDocuments([doc]);
 const id=f.archive.syncIndex()[0].id,snapshot=f.archive.exportSnapshot();
 try{
  f.archive.db.prepare('UPDATE documents SET text=?,title=? WHERE id=?').run('later\0body','later\0title',id);
  f.archive.db.prepare('UPDATE document_sources SET source_file=? WHERE document_id=?').run('later\0source',id);
  const rows=[...snapshot.rows];equalDocument(rows[0],doc);assert.equal(rows[0].sources[0].sourceFile,doc.sourceFile);
  assert.equal(f.archive.exportDocument(id).text,'later\0body');
 }finally{snapshot.close();}
});

test('conversation provenance filters use the complete source ID across read/export/sync',async t=>{
 const f=await fixture(t),doc=document({kind:'conversation'});await f.archive.importDocuments([doc]);
 const id=f.archive.syncIndex()[0].id;
 f.archive.db.prepare('INSERT INTO document_sources(hash,document_id,title,source_file,source_url,source_id,updated_at,imported_at,raw_json) VALUES(?,?,?,?,?,?,?,?,?)').run('foreign',id,'foreign','foreign.json','','source\0other','','2025-01-01','');
 for(const row of [f.archive.read(id),f.archive.exportDocument(id),f.archive.exportDocuments()[0],...[...f.archive.exportSnapshot().rows]])assert.deepEqual(row.sources.map(source=>source.sourceFile),[doc.sourceFile]);
});

test('legacy conversation hash migration compares the complete source ID',async t=>{
 const f=await fixture(t),doc=document({kind:'conversation'});
 await f.archive.importDocuments([doc]);const id=f.archive.syncIndex()[0].id;
 const {createHash}=await import('node:crypto'),legacyHash=createHash('sha256').update(JSON.stringify([doc.provider,doc.kind,doc.text]),'utf8').digest('hex');
 f.archive.db.prepare('UPDATE documents SET hash=? WHERE id=?').run(legacyHash,id);
 assert.equal(f.archive.findDocumentForSync(doc),id);
 const result=await f.archive.importDocuments([doc]);assert.equal(result.added,0);assert.equal(result.duplicates,1);assert.equal(f.archive.syncIndex().length,1);
});

test('archive source deduplication preserves legacy decoder equality', async t => {
 const {archive} = await fixture(t);
 const doc = document({rawJson: 'before\0\uFFFDafter'});
 await archive.importDocuments([doc]);
 const [{id}] = archive.syncIndex();
 const raw = Buffer.concat([Buffer.from('before\0'), Buffer.from([255]), Buffer.from('after')]);
 archive.db.prepare('UPDATE documents SET raw_json=? WHERE id=?').run(raw, id);

 await archive.importDocuments([
  {...doc, sourceFile: 'decoded-match.json'},
  {...doc, sourceFile: 'lone-surrogate.json', rawJson: 'before\0\uD800after'},
 ]);

 const source = archive.db.prepare(
  'SELECT octet_length(raw_json) AS size FROM document_sources WHERE source_file=?',
 );
 assert.equal(source.get('decoded-match.json').size, 0);
 assert.equal(source.get('lone-surrogate.json').size, Buffer.byteLength(doc.rawJson));
});

test('archive source deduplication preserves leading Unicode markers in legacy UTF-16',
 async t => {
  for (const encoding of ['UTF-16le', 'UTF-16be']) {
   const {archive} = await fixture(t, encoding);
   const doc = document({rawJson: '\uFEFFraw\0tail'});
   await archive.importDocuments([doc]);
   const [{id}] = archive.syncIndex();
   const stored = archive.exportDocument(id).rawJson;
   await archive.importDocuments([{...doc, sourceFile: 'as-stored.json', rawJson: stored}]);

   const source = archive.db.prepare(
    'SELECT CAST(raw_json AS BLOB) AS raw FROM document_sources WHERE source_file=?',
   );
   const decoder = new TextDecoder(encoding, {ignoreBOM: true});
   const original = source.get(doc.sourceFile).raw;
   assert.equal(original?.length ? decoder.decode(original) : '',
    stored === doc.rawJson ? '' : stored);
   assert.equal(source.get('as-stored.json').raw?.length || 0, 0);
  }
 });

test('source failure preserves destination and releases the full-fidelity snapshot',async t=>{
 const f=await fixture(t);await f.archive.importDocuments([document()]);
 const target=path.join(f.dir,'keep.json');await writeFile(target,'KEEP');
 const original=f.archive.documentSources;f.archive.documentSources=()=>{throw Error('synthetic provenance failure');};
 await assert.rejects(writeDataExportFile(f,{scope:'all'},target),/synthetic provenance failure/);
 f.archive.documentSources=original;
 assert.equal(await readFile(target,'utf8'),'KEEP');assert.ok(!(await readdir(f.dir)).some(name=>name.startsWith('.exomina-export-')));
 await writeDataExportFile(f,{scope:'all'},target);equalDocument(JSON.parse(await readFile(target,'utf8')).documents[0],document());
});
