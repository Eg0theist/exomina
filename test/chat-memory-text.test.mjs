import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {chatTextReader} from '../desktop/chat-memory-text.mjs';

for(const encoding of ['UTF-8','UTF-16le','UTF-16be']){
 test('SQLite chat text adapter preserves values and iterator lifetime: '+encoding,()=>{
  const db=new DatabaseSync(':memory:');
  try{
   db.exec(`PRAGMA encoding='${encoding}'; CREATE TABLE entries(id INTEGER PRIMARY KEY,text TEXT)`);
   const reader=chatTextReader(db),insert=reader.prepare('INSERT INTO entries VALUES(?,?)');
   const values=[null,'','\0','before\0after','\uFEFFBOM\0終😀','a\u0001b\0c','Grüße 東京 😀\r\n'];
   for(const [id,value]of values.entries())insert.run(id,value);
   const read=reader.prepare('SELECT id,CAST(text AS BLOB) AS text FROM entries ORDER BY id');
   assert.deepEqual(read.all().map(row=>row.text),values);
   assert.deepEqual([...read.iterate()].map(row=>row.text),values);
   assert.equal(reader.prepare('SELECT CAST(text AS BLOB) AS body FROM entries WHERE id=?').get(4).body,values[4]);
   assert.equal(reader.prepare('SELECT CAST(text AS BLOB) AS text FROM entries WHERE id=?').get(999),undefined);
   for(const row of read.iterate()){assert.equal(row.id,0);break;}
   db.exec('ALTER TABLE entries ADD COLUMN marker INTEGER');
   for(const value of values.slice(1)){
    const bytes=db.prepare('SELECT CAST(? AS BLOB) AS bytes').get(value).bytes;
    for(const step of [1,2,3,7,65536]){
     function* parts(){for(let offset=0;offset<bytes.length;offset+=step)yield bytes.subarray(offset,offset+step);}
     assert.equal(reader.count(parts()),Array.from(value).length,'count NUL across byte boundaries without changing source text');
    }
   }
   // Malformed stored bytes fail explicitly, and a throwing iterator is released.
   const invalid=encoding==='UTF-8'?"x'ff'":"x'00'";
   const broken=reader.prepare(`SELECT ${invalid} AS text`);
   assert.throws(()=>broken.get(),/encoded data|encoding/i);
   assert.throws(()=>[...broken.iterate()],/encoded data|encoding/i);
   db.exec('DROP TABLE entries');
  }finally{db.close();}
 });
 test('bounded SQLite chat text excerpts cross NUL and encoding boundaries: '+encoding,()=>{
  const db=new DatabaseSync(':memory:');
  try{
   db.exec(`PRAGMA encoding='${encoding}'; CREATE TABLE entries(text TEXT)`);
   const reader=chatTextReader(db);
   const values=['','\0','prefix\0suffix','😀終ä\0before-tail😀終','\uFEFFa\u0001b\0c\uFEFF','a'.repeat(11)+'😀終\0b'.repeat(10)];
   for(const text of values)for(const points of [1,2,3,4,7,20,100]){
    const row=db.prepare('SELECT substr(CAST(? AS BLOB),1,?) AS head,substr(CAST(? AS BLOB),-?) AS tail').get(text,4*points,text,4*points);
    assert.equal(reader.part(row.head,points),Array.from(text).slice(0,points).join(''));
    assert.equal(reader.part(row.tail,points,{tail:true}),Array.from(text).slice(-points).join(''));
   }
   assert.throws(()=>reader.part(new Uint8Array(5),1),/bound/);
   assert.equal(reader.part(null,1),'');
   assert.throws(()=>reader.part('invalid',1),/bytes/);
  }finally{db.close();}
 });
}
