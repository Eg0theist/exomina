import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { mkdtemp, mkdir, writeFile, readFile, rm, link, symlink } from 'node:fs/promises';
import { inspectImageBytes } from '../desktop/image-inspection.mjs';
import { ImageSupport } from '../desktop/image-support.mjs';
import { AssetStore } from '../desktop/assets.mjs';
import { WorkspaceTools } from '../desktop/workspace-tools.mjs';
import { packForTool } from '../desktop/tool-context-selection.mjs';
import { hostAction } from '../desktop/permissions.mjs';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 4, 'ascii');
  const body = Buffer.concat([head.subarray(4), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([head, data, crc]);
}

function buildPng({ width, height, colorType, rows, chunks = [] }) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.concat(rows.map(row => Buffer.concat([Buffer.from([0]), Buffer.from(row)])));
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    ...chunks,
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const TRANSPARENT_PNG = buildPng({
  width: 2,
  height: 2,
  colorType: 6, // RGBA
  rows: [
    // (0,0) transparent, (1,0) semi-transparent
    [0, 0, 0, 0, 200, 150, 50, 128],
    // (0,1) transparent, (1,1) opaque gold
    [0, 0, 0, 0, 212, 175, 55, 255],
  ],
  chunks: [
    // 300 DPI -> 11811 pixels/meter
    (() => {
      const p = Buffer.alloc(9);
      p.writeUInt32BE(11811, 0);
      p.writeUInt32BE(11811, 4);
      p[8] = 1;
      return pngChunk('pHYs', p);
    })(),
    pngChunk('tEXt', Buffer.from('Software\0Exomina Test')),
  ],
});

const OPAQUE_RGB_PNG = buildPng({
  width: 2,
  height: 1,
  colorType: 2, // RGB
  rows: [[255, 255, 255, 10, 20, 30]],
});

function buildVp8xWebp({ width, height, alpha = true }) {
  // VP8X header (18 bytes) + VP8L 1-chunk payload (14 bytes padded)
  const vp8x = Buffer.alloc(18);
  vp8x.write('VP8X', 0, 'ascii');
  vp8x.writeUInt32LE(10, 4);
  vp8x[8] = alpha ? 0x10 : 0x00;
  const w = width - 1, h = height - 1;
  vp8x[12] = w & 0xff; vp8x[13] = (w >> 8) & 0xff; vp8x[14] = (w >> 16) & 0xff;
  vp8x[15] = h & 0xff; vp8x[16] = (h >> 8) & 0xff; vp8x[17] = (h >> 16) & 0xff;
  const vp8l = Buffer.alloc(14);
  vp8l.write('VP8L', 0, 'ascii');
  vp8l.writeUInt32LE(6, 4);
  vp8l[8] = 0x2f;
  const bits = ((w & 0x3fff) | ((h & 0x3fff) << 14) | ((alpha ? 1 : 0) << 28)) >>> 0;
  vp8l.writeUInt32LE(bits, 9);
  const riff = Buffer.alloc(12);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(4 + vp8x.length + vp8l.length, 4);
  riff.write('WEBP', 8, 'ascii');
  return Buffer.concat([riff, vp8x, vp8l]);
}

function buildMinimalJpeg(width, height) {
  return Buffer.from([
    0xff, 0xd8, // SOI
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x11, 0x00,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, // SOS
    0xff, 0xd9, // EOI
  ]);
}

test('inspectImageBytes decodes PNG RGBA alpha stats, DPI, metadata, opaque RGB, WebP and JPEG', () => {
  const rgba = inspectImageBytes(TRANSPARENT_PNG);
  assert.equal(rgba.mimeType, 'image/png');
  assert.equal(rgba.width, 2);
  assert.equal(rgba.height, 2);
  assert.equal(rgba.colorType, 6);
  assert.equal(rgba.colorTypeName, 'RGBA');
  assert.equal(rgba.hasAlpha, true);
  assert.equal(rgba.dpi.x, 300);
  assert.equal(rgba.dpi.y, 300);
  assert.equal(rgba.alpha.fullyTransparent, 2);
  assert.equal(rgba.alpha.semiTransparent, 1);
  assert.equal(rgba.alpha.fullyOpaque, 1);
  assert.equal(rgba.alpha.transparentPercent, 50);
  assert.equal(rgba.alpha.nonOpaquePercent, 75);
  assert.deepEqual(rgba.alpha.corners.topLeft, [0, 0, 0, 0]);
  assert.deepEqual(rgba.alpha.corners.bottomRight, [212, 175, 55, 255]);
  assert.equal(rgba.textChunks.length, 1);
  assert.match(rgba.textChunks[0].preview, /Software Exomina Test/);

  const rgb = inspectImageBytes(OPAQUE_RGB_PNG);
  assert.equal(rgb.colorTypeName, 'RGB');
  assert.equal(rgb.hasAlpha, false);
  assert.equal(rgb.alpha.hasAlphaChannel, false);
  assert.equal(rgb.alpha.transparentPercent, 0);

  const webp = inspectImageBytes(buildVp8xWebp({ width: 640, height: 360, alpha: true }));
  assert.equal(webp.mimeType, 'image/webp');
  assert.equal(webp.width, 640);
  assert.equal(webp.height, 360);
  assert.equal(webp.hasAlpha, true);

  const jpg = inspectImageBytes(buildMinimalJpeg(1024, 768));
  assert.equal(jpg.mimeType, 'image/jpeg');
  assert.equal(jpg.width, 1024);
  assert.equal(jpg.height, 768);
  assert.equal(jpg.hasAlpha, false);

  assert.throws(() => inspectImageBytes(Buffer.from('not an image')), /supported|PNG|JPEG|WebP/i);
});

test('image_inspect flushes live generated images mid-turn, returns asset ID for image_read, and enforces workspace/private guards', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'exomina-img-inspect-'));
  const dataDir = path.join(root, 'Private', 'data');
  const accountsDir = path.join(root, 'Private', 'accounts');
  const workspace = path.join(root, 'Workspace');
  for (const dir of [dataDir, accountsDir, workspace]) await mkdir(dir, { recursive: true });

  const assets = new AssetStore(dataDir);
  await assets.init();
  t.after(async () => { assets.close(); await rm(root, { recursive: true, force: true }); });

  const workspaceTools = new WorkspaceTools({
    dataDir,
    privateDirs: [accountsDir],
    getSettings: () => ({ workspace }),
    approve: async () => true,
  });

  const run = { message: { attachments: [] } };
  let flushedCount = 0;
  let host;
  const fakeProviders = {
    flushGeneratedMedia: async (id, opts) => {
      flushedCount++;
      assert.equal(opts?.force, true);
      // Simulate Antigravity ACP discovering a brand-new brain PNG mid-turn
      host.handle({
        type: 'chat.media.generated',
        provider: 'antigravity',
        conversationId: id,
        mimeType: 'image/png',
        dataBase64: TRANSPARENT_PNG.toString('base64'),
      });
    },
  };
  const approvals = [];
  host = new ImageSupport({
    assets,
    getProviders: () => fakeProviders,
    getRun: id => (id === 'chat-1' ? run : null),
    getWorkspace: () => workspace,
    getWorkspaceTools: () => workspaceTools,
    getCurrentAttachments: id => (id === 'chat-1' ? run.message.attachments : []),
    getChatImages: () => [],
    canReadAsset: (id, assetId) => id === 'chat-1' && run.message.attachments.some(a => a.id === assetId),
    approve: async req => { approvals.push(req); return true; },
    publish: async (_id, attachment) => {
      if (!run.message.attachments.some(a => a.id === attachment.id)) run.message.attachments.push(attachment);
      return true;
    },
  });

  // 1. Mid-turn inspection with latest:true captures the newly generated image immediately
  const liveRes = await host.call('image_inspect', { latest: true }, 'chat-1');
  const liveInfo = JSON.parse(liveRes.content[0].text);
  assert.equal(flushedCount, 1);
  assert.equal(liveInfo.source, 'generated');
  assert.match(liveInfo.id, /^[a-f0-9]{64}$/);
  assert.deepEqual(liveInfo.generatedIds, [liveInfo.id]);
  assert.equal(liveInfo.hasAlpha, true);
  assert.equal(liveInfo.alpha.transparentPercent, 50);

  // 2. Returned ID works immediately with image_read and image_inspect({ id })
  const pixels = await host.call('image_read', { id: liveInfo.id }, 'chat-1');
  assert.equal(pixels.content[0].type, 'image');
  assert.equal(pixels.content[0].data, TRANSPARENT_PNG.toString('base64'));
  const byId = JSON.parse((await host.call('image_inspect', { id: liveInfo.id }, 'chat-1')).content[0].text);
  assert.equal(byId.source, 'chat');
  assert.equal(byId.id, liveInfo.id);

  // 3. Workspace inspection checks permissions and blocks Private paths, hardlinks, and symlinks
  const wsImg = path.join(workspace, 'logo.png');
  await writeFile(wsImg, OPAQUE_RGB_PNG);
  const wsRes = JSON.parse((await host.call('image_inspect', { path: 'logo.png' }, 'chat-1')).content[0].text);
  assert.equal(wsRes.source, 'workspace');
  assert.equal(wsRes.hasAlpha, false);
  assert.equal(wsRes.width, 2);
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].action.tool, 'image_inspect');
  assert.equal(approvals[0].action.kind, 'read');

  const secretImg = path.join(accountsDir, 'secret.png');
  await writeFile(secretImg, OPAQUE_RGB_PNG);
  await assert.rejects(host.call('image_inspect', { path: secretImg }, 'chat-1'), /outside/);
  await link(wsImg, path.join(workspace, 'hard.png'));
  await assert.rejects(host.call('image_inspect', { path: 'hard.png' }, 'chat-1'), /regular image file/);
  await symlink(wsImg, path.join(workspace, 'sym.png'), 'file');
  await assert.rejects(host.call('image_inspect', { path: 'sym.png' }, 'chat-1'), /regular image file|link|outside/i);

  // 4. Reject invalid argument combinations and unauthorized asset IDs
  await assert.rejects(host.call('image_inspect', { id: liveInfo.id, path: 'logo.png' }, 'chat-1'), /not both/);
  await assert.rejects(host.call('image_inspect', { id: 'f'.repeat(64) }, 'chat-1'), /not available/);

  // 5. Pack membership and permission classification
  assert.equal(packForTool('image_inspect'), 'media');
  assert.deepEqual(hostAction('image_inspect', { path: 'logo.png' }), { kind: 'read', tool: 'image_inspect', target: 'logo.png' });
});

test('image_export exports generated/chat images safely with extension, overwrite, backup, symlink and private-path guards', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'exomina-img-export-'));
  const dataDir = path.join(root, 'Private', 'data');
  const accountsDir = path.join(root, 'Private', 'accounts');
  const workspace = path.join(root, 'Workspace');
  for (const dir of [dataDir, accountsDir, workspace]) await mkdir(dir, { recursive: true });

  const assets = new AssetStore(dataDir);
  await assets.init();
  t.after(async () => { assets.close(); await rm(root, { recursive: true, force: true }); });

  const workspaceTools = new WorkspaceTools({
    dataDir,
    privateDirs: [accountsDir],
    getSettings: () => ({ workspace }),
    approve: async () => true,
  });

  const run = { message: { attachments: [] } };
  let flushed = 0;
  let allowApprove = true;
  let host;
  const fakeProviders = {
    flushGeneratedMedia: async (id, opts) => {
      flushed++;
      assert.equal(opts?.force, true);
      host.handle({
        type: 'chat.media.generated',
        provider: 'antigravity',
        conversationId: id,
        mimeType: 'image/png',
        dataBase64: TRANSPARENT_PNG.toString('base64'),
      });
    },
  };
  const approvals = [];
  host = new ImageSupport({
    assets,
    getProviders: () => fakeProviders,
    getRun: id => (id === 'chat-1' ? run : null),
    getWorkspace: () => workspace,
    getWorkspaceTools: () => workspaceTools,
    getCurrentAttachments: id => (id === 'chat-1' ? run.message.attachments : []),
    getChatImages: () => [],
    canReadAsset: (id, assetId) => id === 'chat-1' && run.message.attachments.some(a => a.id === assetId),
    approve: async req => { approvals.push(req); return allowApprove; },
    publish: async (_id, attachment) => {
      if (!run.message.attachments.some(a => a.id === attachment.id)) run.message.attachments.push(attachment);
      return true;
    },
  });

  // 1. Mid-turn export with latest:true creates nested folders and writes exact PNG bytes
  const firstRes = JSON.parse((await host.call('image_export', { latest: true, path: 'layers/frame.png' }, 'chat-1')).content[0].text);
  assert.equal(flushed, 1);
  assert.equal(firstRes.exported, 'layers/frame.png');
  assert.equal(firstRes.mimeType, 'image/png');
  assert.equal(firstRes.width, 2);
  assert.equal(firstRes.height, 2);
  assert.equal(firstRes.hasAlpha, true);
  assert.equal(firstRes.backup, null);
  assert.deepEqual(await readFile(path.join(workspace, 'layers', 'frame.png')), TRANSPARENT_PNG);
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].action.kind, 'write');
  assert.equal(approvals[0].action.tool, 'image_export');

  // 2. Existing destination refuses clobbering unless overwrite:true, then backs up original
  await assert.rejects(
    host.call('image_export', { id: firstRes.id, path: 'layers/frame.png' }, 'chat-1'),
    /already exists/i,
  );
  const jpgAsset = await assets.put(buildMinimalJpeg(320, 180).toString('base64'), { mimeType: 'image/jpeg' });
  run.message.attachments.push({ ...jpgAsset, kind: 'image' });
  const prevPngPath = path.join(workspace, 'layers', 'frame.png');
  await writeFile(prevPngPath, OPAQUE_RGB_PNG);
  const replaced = JSON.parse((await host.call('image_export', { id: firstRes.id, path: 'layers/frame.png', overwrite: true }, 'chat-1')).content[0].text);
  assert.ok(replaced.backup && replaced.backup.endsWith('.bak'));
  assert.deepEqual(await readFile(replaced.backup), OPAQUE_RGB_PNG);
  assert.deepEqual(await readFile(prevPngPath), TRANSPARENT_PNG);

  // 3. Extension must match actual MIME type (blocks .exe/.js/mismatched formats)
  await assert.rejects(
    host.call('image_export', { id: firstRes.id, path: 'layers/frame.jpg' }, 'chat-1'),
    /extension/i,
  );
  await assert.rejects(
    host.call('image_export', { id: firstRes.id, path: 'layers/evil.exe' }, 'chat-1'),
    /extension/i,
  );
  const jpgOut = JSON.parse((await host.call('image_export', { id: jpgAsset.id, path: 'layers/backdrop.jpg' }, 'chat-1')).content[0].text);
  assert.equal(jpgOut.mimeType, 'image/jpeg');
  assert.equal(jpgOut.width, 320);

  // 4. Blocks Private paths, escapes, symlinks, hardlinks, unauthorized asset IDs, and declined approvals
  await assert.rejects(
    host.call('image_export', { id: firstRes.id, path: path.join(accountsDir, 'leak.png') }, 'chat-1'),
    /outside/i,
  );
  await assert.rejects(
    host.call('image_export', { id: firstRes.id, path: '../escape.png' }, 'chat-1'),
    /outside/i,
  );
  await link(prevPngPath, path.join(workspace, 'layers', 'hard.png'));
  await assert.rejects(
    host.call('image_export', { id: firstRes.id, path: 'layers/hard.png', overwrite: true }, 'chat-1'),
    /regular file|hard link/i,
  );
  await symlink(prevPngPath, path.join(workspace, 'layers', 'sym.png'), 'file');
  await assert.rejects(
    host.call('image_export', { id: firstRes.id, path: 'layers/sym.png', overwrite: true }, 'chat-1'),
    /regular file|link|outside/i,
  );
  await assert.rejects(
    host.call('image_export', { id: 'f'.repeat(64), path: 'layers/unauth.png' }, 'chat-1'),
    /not available/i,
  );
  allowApprove = false;
  await assert.rejects(
    host.call('image_export', { id: firstRes.id, path: 'layers/declined.png' }, 'chat-1'),
    /declined/i,
  );

  // 5. Pack membership and permission classification
  assert.equal(packForTool('image_export'), 'media');
  assert.deepEqual(hostAction('image_export', { path: 'layers/frame.png' }), { kind: 'write', tool: 'image_export', target: 'layers/frame.png' });
});

test('local image_read and image_inspect trim post-IEND trailing PNG bytes safely while keeping strict inspection default', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'exomina-img-trailing-'));
  const dataDir = path.join(root, 'Private', 'data');
  const workspace = path.join(root, 'Workspace');
  for (const dir of [dataDir, workspace]) await mkdir(dir, { recursive: true });
  const assets = new AssetStore(dataDir);
  await assets.init();
  t.after(async () => { assets.close(); await rm(root, { recursive: true, force: true }); });

  const workspaceTools = new WorkspaceTools({
    dataDir,
    getSettings: () => ({ workspace }),
    approve: async () => true,
  });

  const padding = Buffer.concat([Buffer.alloc(512, 0), Buffer.from('UNREAL_RAM_TAIL')]);
  const paddedPng = Buffer.concat([TRANSPARENT_PNG, padding]);
  const badCrcPng = Buffer.from(paddedPng);
  badCrcPng[TRANSPARENT_PNG.length - 1] ^= 0xff;
  // Padding that pushes total file size past the 3.5 MiB fitLocalImage threshold while clean PNG stays tiny.
  const hugePadding = Buffer.alloc(3_700_000, 0);
  const hugePaddedPng = Buffer.concat([TRANSPARENT_PNG, hugePadding]);

  // Direct inspectImageBytes stays strict by default, and trims when allowTrailingPngBytes is enabled.
  assert.throws(() => inspectImageBytes(paddedPng), /Malformed PNG image ending/);
  const cleanInfo = inspectImageBytes(TRANSPARENT_PNG, { allowTrailingPngBytes: true });
  assert.equal(cleanInfo.trailingBytesTrimmed, undefined);
  assert.equal(cleanInfo.originalBytes, undefined);

  const trimmedInfo = inspectImageBytes(paddedPng, { allowTrailingPngBytes: true });
  assert.equal(trimmedInfo.mimeType, 'image/png');
  assert.equal(trimmedInfo.width, 2);
  assert.equal(trimmedInfo.height, 2);
  assert.equal(trimmedInfo.bytes, TRANSPARENT_PNG.length);
  assert.equal(trimmedInfo.sha256, cleanInfo.sha256);
  assert.equal(trimmedInfo.trailingBytesTrimmed, padding.length);
  assert.equal(trimmedInfo.originalBytes, paddedPng.length);
  assert.equal(trimmedInfo.alpha.transparentPercent, 50);

  await writeFile(path.join(workspace, 'padded.png'), paddedPng);
  await writeFile(path.join(workspace, 'huge-padded.png'), hugePaddedPng);
  await writeFile(path.join(workspace, 'bad-crc.png'), badCrcPng);

  const run = { message: { attachments: [] } };
  let fitCalls = 0;
  const host = new ImageSupport({
    assets,
    getProviders: () => null,
    getRun: id => (id === 'chat-1' ? run : null),
    getWorkspace: () => workspace,
    getWorkspaceTools: () => workspaceTools,
    approve: async () => true,
    publish: async () => true,
    fitLocalImage: async () => { fitCalls++; return null; },
  });

  // image_read trims trailing bytes and returns only the clean PNG bytes.
  const readRes = await host.call('image_read', { path: 'padded.png' }, 'chat-1');
  assert.equal(readRes.content[0].type, 'image');
  assert.equal(readRes.content[0].mimeType, 'image/png');
  assert.equal(readRes.content[0].data, TRANSPARENT_PNG.toString('base64'));

  // Trimming occurs before the 3.5 MiB fitLocalImage threshold, so padded files under 3.5 MiB clean stay lossless PNG.
  const hugeReadRes = await host.call('image_read', { path: 'huge-padded.png' }, 'chat-1');
  assert.equal(hugeReadRes.content[0].data, TRANSPARENT_PNG.toString('base64'));
  assert.equal(fitCalls, 0);

  // image_inspect on a local path trims trailing bytes and reports the trimmed byte count.
  const inspectRes = JSON.parse((await host.call('image_inspect', { path: 'padded.png' }, 'chat-1')).content[0].text);
  assert.equal(inspectRes.source, 'workspace');
  assert.equal(inspectRes.bytes, TRANSPARENT_PNG.length);
  assert.equal(inspectRes.sha256, cleanInfo.sha256);
  assert.equal(inspectRes.trailingBytesTrimmed, padding.length);
  assert.equal(inspectRes.originalBytes, paddedPng.length);
  assert.equal(inspectRes.alpha.transparentPercent, 50);

  // Corrupted IEND CRC followed by trailing bytes is still rejected by both tools.
  await assert.rejects(host.call('image_read', { path: 'bad-crc.png' }, 'chat-1'), /Malformed PNG image ending/);
  await assert.rejects(host.call('image_inspect', { path: 'bad-crc.png' }, 'chat-1'), /Malformed PNG image ending/);
});
