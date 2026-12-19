import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile,readdir,link,mkdir,unlink} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {AssetStore,assetMimeType,normalizeLocalImageBytes,validateImageAsset,MAX_ASSET_BYTES,defaultAssetFilename,uniqueAssetDefaultPath} from '../desktop/assets.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';
const PNG='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lscAAAAASUVORK5CYII=';
async function fixture(t){const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-assets-')),stores=[];t.after(async()=>{for(const store of stores)store.close();assert.equal(path.dirname(path.resolve(dir)),path.resolve(os.tmpdir()));await rm(dir,{recursive:true,force:true});});const open=async()=>{const store=new AssetStore(dir);stores.push(store);await store.init();return store;};return {dir,open};}
test('images round-trip, deduplicate and reopen with metadata-only indexes',async t=>{
 const f=await fixture(t),a=await f.open(),meta=await a.put(PNG,{mimeType:'image/png'});assert.equal(meta.bytes,68);assert.equal(meta.id,meta.sha256);assert.deepEqual(Object.keys(meta).sort(),['bytes','id','mimeType','sha256']);assert.deepEqual(await a.put(Buffer.from(PNG,'base64')),meta);assert.deepEqual(a.index(),[meta]);assert.equal((await a.get(meta.id)).dataBase64,PNG);assert.deepEqual(await a.import(await a.export(meta.id)),meta);a.close();const b=await f.open();assert.deepEqual(b.index(),[meta]);assert.equal((await b.get(meta.id)).dataBase64,PNG);assert.equal((await readdir(path.join(f.dir,'assets'))).filter(name=>name.endsWith('.asset')).length,1);assert.equal((await readdir(path.join(f.dir,'assets'))).some(name=>name.endsWith('.tmp')),false);
 await b.remove(meta.id);assert.deepEqual(b.index(),[]);assert.equal(await b.get(meta.id),null);
});
test('invalid base64, oversize data, SVG and MIME mismatches never persist',async t=>{
 const f=await fixture(t),a=await f.open();for(const value of ['',PNG+'\n','!!!!','Zg===','Zh==','data:image/png;base64,'+PNG])await assert.rejects(a.put(value),/base64/);await assert.rejects(a.put(Buffer.alloc(MAX_ASSET_BYTES+1)),/20 MiB/);await assert.rejects(a.put(Buffer.from('<svg/>')),/PNG, JPEG and WebP/);await assert.rejects(a.put(PNG,{mimeType:'image/jpeg'}),/MIME/);await assert.rejects(a.put(Buffer.from(PNG,'base64').subarray(0,40)),/Truncated|Incomplete/);assert.deepEqual(a.index(),[]);
});
test('safe IDs, checksums and file integrity prevent path access and silent corruption',async t=>{
 const f=await fixture(t),a=await f.open();for(const id of ['../private','C:\\private','a'.repeat(64)+'..','a/b','A'.repeat(64)]){await assert.rejects(a.get(id),/ID/);await assert.rejects(a.remove(id),/ID/);}
 const meta=await a.put(PNG);await assert.rejects(a.import({...meta,dataBase64:PNG,id:'b'.repeat(64)}),/ID/);await assert.rejects(a.import({...meta,dataBase64:PNG,sha256:'b'.repeat(64)}),/checksum/);await assert.rejects(a.import({...meta,dataBase64:PNG,bytes:1}),/byte count/);
 const file=path.join(f.dir,'assets',meta.id+'.asset'),bytes=await readFile(file);bytes[45]^=1;await writeFile(file,bytes);await assert.rejects(a.get(meta.id),/content/);
});
test('hard-linked assets are refused and concurrent identical writes stay consistent',async t=>{
 const f=await fixture(t),a=await f.open(),b=await f.open();const results=await Promise.all(Array.from({length:100},(_,n)=>(n%2?a:b).put(PNG))),one=results[0];assert.ok(results.every(value=>JSON.stringify(value)===JSON.stringify(one)));assert.equal(a.index().length,1);assert.equal((await readdir(path.join(f.dir,'assets'))).filter(name=>name.endsWith('.asset')).length,1);assert.equal((await readdir(path.join(f.dir,'assets'))).some(name=>name.endsWith('.tmp')),false);const file=path.join(f.dir,'assets',one.id+'.asset');await link(file,path.join(f.dir,'external-link'));await assert.rejects(a.get(one.id),/redirected|invalid/);await assert.rejects(a.remove(one.id),/redirected|invalid/);
});
test('JPEG and WebP recognition checks their frame/container headers',()=>{
 const jpeg=Buffer.from([255,216,255,192,0,11,8,0,1,0,1,1,1,17,0,255,218,0,8,1,1,0,0,63,0,0,255,217]);assert.equal(validateImageAsset(jpeg).metadata.mimeType,'image/jpeg');
 const webp=Buffer.alloc(26);webp.write('RIFF');webp.writeUInt32LE(18,4);webp.write('WEBPVP8L',8);webp.writeUInt32LE(5,16);webp[20]=47;assert.equal(validateImageAsset(webp).metadata.mimeType,'image/webp');webp.writeUInt32LE(100,4);assert.throws(()=>validateImageAsset(webp),/Truncated WebP/);
});

async function unopenedStore(t) {
 const opened = new Set();
 const exec = DatabaseSync.prototype.exec;
 t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
  opened.add(this);
  return exec.call(this, sql);
 });
 let store;
 const dir = await temporaryDirectory(t, 'asset-index-', {
  dispose() {
   store?.close();
   for (const db of opened) {
    if (db.isOpen) {
     db.close();
    }
   }
  },
 });
 store = new AssetStore(dir);
 return {store, opened};
}

test('concurrent first reads share one asset index connection', async t => {
 const {store, opened} = await unopenedStore(t);
 const reads = Array.from({length: 8}, () => store.get('a'.repeat(64)));
 assert.deepEqual(await Promise.allSettled(reads),
  Array(8).fill({status: 'fulfilled', value: null}));
 store.close();
 assert.deepEqual({
  opened: opened.size,
  stillOpen: [...opened].filter(db => db.isOpen).length,
 }, {opened: 1, stillOpen: 0});
});

test('a failed asset index open stays failed until the index is readable', async t => {
 const {store, opened} = await unopenedStore(t);
 await mkdir(store.dir);
 const index = path.join(store.dir, 'index.sqlite');
 const damaged = Buffer.alloc(512, 0x42);
 await writeFile(index, damaged);

 await assert.rejects(store.init(), {code: 'ERR_SQLITE_ERROR'});
 await assert.rejects(store.init(), {code: 'ERR_SQLITE_ERROR'});
 assert.equal(store.db, null);
 assert.equal([...opened].some(db => db.isOpen), false);
 assert.deepEqual(await readFile(index), damaged);

 await unlink(index);
 const saved = await store.put(PNG);
 assert.equal((await store.get(saved.id)).dataBase64, PNG);
});

test('defaultAssetFilename generates unique timestamped media names per asset and mime type', () => {
 const when = new Date(2026, 11, 9, 1, 16, 42);
 const first = defaultAssetFilename({id: '7e9bc8dd' + 'a'.repeat(56), mimeType: 'image/png'}, when);
 const second = defaultAssetFilename({id: '12345678' + 'b'.repeat(56), mimeType: 'image/jpeg'}, when);
 const webp = defaultAssetFilename({id: 'abcdef01' + 'c'.repeat(56), mimeType: 'image/webp'}, when);
 const video = defaultAssetFilename({id: 'deadbeef' + 'd'.repeat(56), mimeType: 'video/mp4'}, when);
 assert.equal(first, 'Exomina-image-20261209-011642-7e9bc8dd.png');
 assert.equal(second, 'Exomina-image-20261209-011642-12345678.jpg');
 assert.equal(webp, 'Exomina-image-20261209-011642-abcdef01.webp');
 assert.equal(video, 'Exomina-video-20261209-011642-deadbeef.mp4');
 assert.notEqual(first, second);
 assert.equal(defaultAssetFilename({mimeType: 'image/png'}, when), 'Exomina-image-20261209-011642.png');
});

test('uniqueAssetDefaultPath avoids collisions in an existing folder and falls back when missing', async t => {
 const dir = await temporaryDirectory(t, 'asset-save-name-');
 const when = new Date(2026, 11, 9, 1, 16, 42);
 const asset = {id: '7e9bc8dd' + 'a'.repeat(56), mimeType: 'image/png'};
 assert.equal(await uniqueAssetDefaultPath('', asset, when), 'Exomina-image-20261209-011642-7e9bc8dd.png');
 assert.equal(await uniqueAssetDefaultPath(path.join(dir, 'missing-folder'), asset, when), 'Exomina-image-20261209-011642-7e9bc8dd.png');

 const first = await uniqueAssetDefaultPath(dir, asset, when);
 assert.equal(first, path.join(dir, 'Exomina-image-20261209-011642-7e9bc8dd.png'));
 await writeFile(first, 'one');

 const second = await uniqueAssetDefaultPath(dir, asset, when);
 assert.equal(second, path.join(dir, 'Exomina-image-20261209-011642-7e9bc8dd-2.png'));
 await writeFile(second, 'two');

 const third = await uniqueAssetDefaultPath(dir, asset, when);
 assert.equal(third, path.join(dir, 'Exomina-image-20261209-011642-7e9bc8dd-3.png'));
});

test('normalizeLocalImageBytes trims post-IEND trailing bytes safely while keeping strict asset validation unchanged', async t => {
 const clean = Buffer.from(PNG, 'base64');
 const zeroPadded = Buffer.concat([clean, Buffer.alloc(1024, 0)]);
 const junkPadded = Buffer.concat([clean, Buffer.from('UNREAL_TRAILING_BUFFER_BYTES_XYZ')]);

 // Stored/uploaded asset validation stays strictly exact-length.
 assert.throws(() => assetMimeType(zeroPadded), /Malformed PNG image ending/);
 assert.throws(() => validateImageAsset(zeroPadded), /Malformed PNG image ending/);
 assert.throws(() => validateImageAsset(junkPadded), /Malformed PNG image ending/);
 const f = await fixture(t), store = await f.open();
 await assert.rejects(store.put(zeroPadded), /Malformed PNG image ending/);

 // Local normalization trims everything past a valid IEND (length 0 + canonical CRC) into an independent buffer.
 const cleanNorm = normalizeLocalImageBytes(clean);
 assert.equal(cleanNorm.mimeType, 'image/png');
 assert.equal(cleanNorm.trailingBytes, 0);
 assert.deepEqual(cleanNorm.bytes, clean);

 const zeroNorm = normalizeLocalImageBytes(zeroPadded);
 assert.equal(zeroNorm.mimeType, 'image/png');
 assert.equal(zeroNorm.trailingBytes, 1024);
 assert.deepEqual(zeroNorm.bytes, clean);
 assert.equal(zeroNorm.bytes.buffer.byteLength, clean.length);

 const junkNorm = normalizeLocalImageBytes(junkPadded);
 assert.equal(junkNorm.mimeType, 'image/png');
 assert.equal(junkNorm.trailingBytes, 32);
 assert.deepEqual(junkNorm.bytes, clean);
 assert.equal(junkNorm.bytes.buffer.byteLength, clean.length);

 // Corrupted IEND CRC, non-zero IEND length, missing IDAT, or non-ASCII chunk type must still be rejected.
 const badCrc = Buffer.from(zeroPadded);
 badCrc[clean.length - 1] ^= 0xff;
 assert.throws(() => normalizeLocalImageBytes(badCrc), /Malformed PNG image ending/);

 const badIendLen = Buffer.concat([
  clean.subarray(0, clean.length - 12),
  Buffer.from([0, 0, 0, 1, 0x49, 0x45, 0x4e, 0x44, 0x00, 0xae, 0x42, 0x60, 0x82]),
  Buffer.alloc(16, 0),
 ]);
 assert.throws(() => normalizeLocalImageBytes(badIendLen), /Malformed PNG image ending/);

 const noIdat = Buffer.concat([
  clean.subarray(0, 33), // PNG signature (8) + IHDR chunk (25)
  clean.subarray(clean.length - 12), // valid IEND chunk
  Buffer.alloc(32, 0),
 ]);
 assert.throws(() => normalizeLocalImageBytes(noIdat), /Incomplete PNG image/);

 const badChunkType = Buffer.concat([
  clean.subarray(0, 33),
  Buffer.from([0, 0, 0, 0, 0x00, 0x41, 0x42, 0x43, 0, 0, 0, 0]),
  clean.subarray(33),
  Buffer.alloc(16, 0),
 ]);
 assert.throws(() => normalizeLocalImageBytes(badChunkType), /Malformed PNG/);
});
