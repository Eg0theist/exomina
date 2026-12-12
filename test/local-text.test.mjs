import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeLocalText,LocalTextDecodeError} from '../desktop/local-text.mjs';
import {validTextCases,invalidMarkedCases,encodedText} from './support/local-text-cases.mjs';

for(const item of validTextCases)test('local source decoding preserves '+item.id,()=>{
 const before=Buffer.from(item.bytes);
 for(const utf8 of ['strict','replace'])assert.equal(decodeLocalText(item.bytes,{utf8}),item.expected);
 assert.deepEqual(item.bytes,before,'the decoder never mutates source bytes');
});
for(const item of invalidMarkedCases)test('marked malformed/unsupported input fails without a decoded prefix: '+item.id,()=>{
 for(const utf8 of ['strict','replace'])assert.throws(()=>decodeLocalText(item.bytes,{utf8}),error=>error instanceof LocalTextDecodeError&&error.reason===item.reason&&['INVALID_UTF16','UNSUPPORTED_TEXT_ENCODING'].includes(error.code));
});

test('UTF-8 caller policies preserve prior BOM and malformed-byte handling',()=>{
 for(const hex of ['','efbbbf','efbbbfefbbbf41','ff','fe','c328','f09f','eda080','ffefbbbf41','e228a1']){
  const bytes=Buffer.from(hex,'hex');
  assert.equal(decodeLocalText(bytes,{utf8:'replace'}),bytes.toString('utf8'));
  let expected;try{expected=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{}
  if(expected===undefined)assert.throws(()=>decodeLocalText(bytes,{utf8:'strict'}),error=>error.code==='INVALID_UTF8'&&error.reason==='invalid-utf8');
  else assert.equal(decodeLocalText(bytes,{utf8:'strict'}),expected);
 }
});

test('only the first outer UTF-16 marker is consumed; content markers and noncharacters stay exact',()=>{
 for(const encoding of ['utf16le-bom','utf16be-bom']){
  const text='\uFEFF\uFEFFstart\uFFFE\uFEFFend 🧪';
  assert.equal(decodeLocalText(encodedText(text,encoding),{utf8:'strict'}),text);
 }
 const utf8=Buffer.from('before\uFEFFafter','utf8');
 assert.equal(decodeLocalText(utf8,{utf8:'strict'}),'before\uFEFFafter');
});

test('a marker is never inferred from NUL patterns, legacy text or later byte sequences',()=>{
 for(const bytes of [Buffer.from('Report','utf16le'),Buffer.from('4241','hex'),Buffer.from('636166e9','hex'),Buffer.from('41fffe4200','hex'),Buffer.from('00fe','hex')])
  assert.equal(decodeLocalText(bytes,{utf8:'replace'}),bytes.toString('utf8'));
 assert.equal(decodeLocalText(Buffer.from('4241','hex'),{utf8:'strict'}),'BA','unmarked bytes can validly be UTF-8; no encoding guess is claimed');
});

test('UTF-32 marker-only input is unsupported, with precedence over the NUL overlap',()=>{
 for(const hex of ['fffe0000','0000feff'])assert.throws(()=>decodeLocalText(Buffer.from(hex,'hex'),{utf8:'strict'}),error=>error.code==='UNSUPPORTED_TEXT_ENCODING');
});

test('reversed UTF-16 surrogate pairs are invalid and a failed decode does not poison the next one',()=>{
 for(const hex of ['fffe00dc00d8','feffdc00d800']){
  assert.throws(()=>decodeLocalText(Buffer.from(hex.replaceAll(' ',''),'hex'),{utf8:'strict'}),error=>error.code==='INVALID_UTF16');
  assert.equal(decodeLocalText(encodedText('🧪','utf16le-bom'),{utf8:'strict'}),'🧪');
 }
});

test('a caller must explicitly choose its UTF-8 policy before any decoding',()=>{
 for(const bytes of [Buffer.from('source'),Buffer.from([0xff,0xfe])])assert.throws(()=>decodeLocalText(bytes),TypeError);
 assert.throws(()=>decodeLocalText(Buffer.from('x'),{utf8:'guess'}),TypeError);
 assert.throws(()=>decodeLocalText('text',{utf8:'strict'}),TypeError);
});
