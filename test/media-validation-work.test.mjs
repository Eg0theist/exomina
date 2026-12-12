import test from 'node:test';
import assert from 'node:assert/strict';
import {readdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {crc32} from 'node:zlib';
import {AssetStore, MAX_ASSET_BYTES} from '../desktop/assets.mjs';
import {
  inlineProviderMedia, readProviderMedia, stageProviderImages,
} from '../desktop/provider-media.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lscAAAAASUVORK5CYII=',
  'base64',
);
const mimeType = 'image/png';

function paddedPng(length, fill = 0x61) {
  const data = Buffer.alloc(length - png.length - 12, fill);
  data.write('fixture\0', 'latin1');
  const chunkHeader = Buffer.alloc(8);
  chunkHeader.writeUInt32BE(data.length);
  chunkHeader.write('tEXt', 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(data, crc32(chunkHeader.subarray(4))));
  return Buffer.concat([png.subarray(0, -12), chunkHeader, data, crc, png.subarray(-12)]);
}

function countPayloadConversions(t, bytes) {
  const stats = {decodes: 0, encodes: 0, copies: 0};
  const from = Buffer.from;
  const toString = Buffer.prototype.toString;
  t.mock.method(Buffer, 'from', function (value, ...args) {
    const result = from.call(this, value, ...args);
    if (result.length === bytes) {
      if (typeof value === 'string' && args[0] === 'base64') {
        stats.decodes++;
      } else if (Buffer.isBuffer(value)) {
        stats.copies++;
      }
    }
    return result;
  });
  t.mock.method(Buffer.prototype, 'toString', function (encoding, ...args) {
    if (encoding === 'base64' && this.length === bytes) {
      stats.encodes++;
    }
    return toString.call(this, encoding, ...args);
  });
  return stats;
}

test('duplicate asset saves avoid encoding or copying the verified stored bytes', async t => {
  let assets;
  const root = await temporaryDirectory(t, 'media-save-', {dispose: () => assets?.close()});
  assets = new AssetStore(root);
  const original = paddedPng(1024);
  const dataBase64 = original.toString('base64');
  const saved = await assets.put(original, {mimeType});
  const stats = countPayloadConversions(t, original.length);

  assert.deepEqual(await assets.put(original, {mimeType}), saved);
  assert.deepEqual(stats, {decodes: 0, encodes: 0, copies: 1});
  assert.deepEqual(await assets.get(saved.id), {...saved, dataBase64});
  assert.deepEqual(stats, {decodes: 0, encodes: 1, copies: 1});

  await writeFile(assets.file(saved.id), paddedPng(original.length, 0x62));
  await assert.rejects(assets.get(saved.id), /does not match its content/);
  await assert.rejects(assets.put(original, {mimeType}), /does not match its content/);
});

test('asset writes capture the caller-owned byte view before asynchronous work', async t => {
  let assets;
  const root = await temporaryDirectory(t, 'media-owned-', {dispose: () => assets?.close()});
  assets = new AssetStore(root);
  const original = paddedPng(1024);
  const backing = new Uint8Array(original.length + 2);
  const view = backing.subarray(1, -1);
  view.set(original);

  const pending = assets.put(view, {mimeType});
  backing.fill(0);
  const saved = await pending;
  assert.equal((await assets.get(saved.id)).dataBase64, original.toString('base64'));
});

test('cached provider references verify exact bytes without encoding file output', async t => {
  const root = await temporaryDirectory(t, 'media-cached-');
  const original = paddedPng(1024);
  const image = {mimeType, dataBase64: original.toString('base64')};
  const staged = await stageProviderImages([image], root);
  const stats = countPayloadConversions(t, original.length);

  assert.deepEqual(await stageProviderImages([image], root), staged);
  assert.deepEqual(stats, {decodes: 1, encodes: 1, copies: 0});
  assert.deepEqual(await readProviderMedia(staged[0].path, [root]), image);
  assert.deepEqual(stats, {decodes: 1, encodes: 2, copies: 0});

  await writeFile(staged[0].path, paddedPng(original.length, 0x62));
  await assert.rejects(stageProviderImages([image], root), /integrity check/);
});

test('inline media returns its canonical input after validation', t => {
  const original = paddedPng(1024);
  const data = original.toString('base64');
  const stats = countPayloadConversions(t, original.length);
  assert.deepEqual(inlineProviderMedia({type: 'image', mimeType, data}), {
    mimeType, dataBase64: data,
  });
  assert.deepEqual(stats, {decodes: 1, encodes: 1, copies: 0});
  assert.throws(() => inlineProviderMedia({type: 'image', mimeType, data: data + '\n'}),
    /canonical base64/);
});

test('provider references stop at the first over-budget prefix and publish nothing', async t => {
  const root = await temporaryDirectory(t, 'media-oversize-');
  const original = paddedPng(11 * 1024 * 1024);
  const image = {mimeType, dataBase64: original.toString('base64')};
  const stats = countPayloadConversions(t, original.length);

  await assert.rejects(stageProviderImages(Array(10).fill(image), root),
    /totaling at most 20 MiB/);
  assert.deepEqual(stats, {decodes: 2, encodes: 2, copies: 0});

  const malformed = {...image, dataBase64: 'invalid'};
  await assert.rejects(stageProviderImages([image, image, malformed], root),
    /totaling at most 20 MiB/);
  assert.deepEqual(await readdir(path.join(root, 'imagine-inputs')), []);
});

test('provider references accept exactly 20 MiB in request order', async t => {
  const root = await temporaryDirectory(t, 'media-limit-');
  const images = [0x61, 0x62].map(fill => ({
    mimeType,
    dataBase64: paddedPng(MAX_ASSET_BYTES / 2, fill).toString('base64'),
  }));

  const staged = await stageProviderImages(images, root);
  assert.equal(staged.length, 2);
  assert.notEqual(staged[0].path, staged[1].path);
  for (const [index, file] of staged.entries()) {
    assert.deepEqual(await readProviderMedia(file.path, [root]), images[index]);
  }
});
