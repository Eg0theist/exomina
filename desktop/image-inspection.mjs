import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import { assetMimeType, normalizeLocalImageBytes, MAX_ASSET_BYTES } from './assets.mjs';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_COLOR_TYPES = Object.freeze({
  0: 'Grayscale',
  2: 'RGB',
  3: 'Indexed',
  4: 'Grayscale+Alpha',
  6: 'RGBA',
});
const MAX_PNG_CHUNKS = 2048;
const MAX_TEXT_CHUNKS = 16;
const MAX_TEXT_PREVIEW = 500;
const MAX_DECODE_PIXELS = 16_777_216; // 4096 x 4096
const MAX_DECODE_BYTES = 67_108_864 + 16_384; // 64 MiB + filter bytes

function sanitizePreview(buffer) {
  return buffer
    .toString('utf8')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TEXT_PREVIEW);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function unfilterPngScanlines(raw, width, height, bpp) {
  const stride = width * bpp;
  const expected = height * (stride + 1);
  if (raw.length < expected) throw Error('Truncated PNG image data.');
  const recon = Buffer.allocUnsafe(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x++) {
      const v = raw[rowIn + x];
      const a = x >= bpp ? recon[rowOut + x - bpp] : 0;
      const b = y > 0 ? recon[rowOut - stride + x] : 0;
      const c = x >= bpp && y > 0 ? recon[rowOut - stride + x - bpp] : 0;
      let out;
      if (filter === 0) out = v;
      else if (filter === 1) out = (v + a) & 255;
      else if (filter === 2) out = (v + b) & 255;
      else if (filter === 3) out = (v + ((a + b) >> 1)) & 255;
      else if (filter === 4) out = (v + paethPredictor(a, b, c)) & 255;
      else throw Error(`Unsupported PNG scanline filter (${filter}).`);
      recon[rowOut + x] = out;
    }
  }
  return recon;
}

function inspectPng(buf) {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) throw Error('Invalid PNG header.');
  let off = 8;
  let chunkCount = 0;
  let ihdr = null;
  let hasTRNS = false;
  let trnsTransparentEntries = 0;
  let dpi = null;
  const idatParts = [];
  let idatBytes = 0;
  const textChunks = [];

  while (off + 12 <= buf.length && chunkCount < MAX_PNG_CHUNKS) {
    chunkCount++;
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString('ascii');
    const dataStart = off + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > buf.length) break;
    const data = buf.subarray(dataStart, dataEnd);

    if (type === 'IHDR' && len === 13 && !ihdr) {
      const colorType = data[9];
      ihdr = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType,
        colorTypeName: PNG_COLOR_TYPES[colorType] || 'Unknown',
        compression: data[10],
        filter: data[11],
        interlace: data[12],
      };
    } else if (type === 'tRNS') {
      hasTRNS = true;
      for (let i = 0; i < data.length; i++) {
        if (data[i] < 255) trnsTransparentEntries++;
      }
    } else if (type === 'pHYs' && len === 9) {
      const ppuX = data.readUInt32BE(0);
      const ppuY = data.readUInt32BE(4);
      const unit = data[8];
      dpi = unit === 1
        ? { x: Math.round(ppuX * 0.0254), y: Math.round(ppuY * 0.0254), pixelsPerMeterX: ppuX, pixelsPerMeterY: ppuY }
        : { unit, ratioX: ppuX, ratioY: ppuY };
    } else if (type === 'IDAT') {
      idatBytes += len;
      if (idatBytes <= MAX_ASSET_BYTES) idatParts.push(data);
    } else if (['tEXt', 'iTXt', 'zTXt', 'eXIf', 'caBX'].includes(type) && textChunks.length < MAX_TEXT_CHUNKS) {
      textChunks.push({ type, bytes: len, preview: sanitizePreview(data) });
    }

    off = dataEnd + 4;
    if (type === 'IEND') break;
  }

  if (!ihdr || ihdr.width < 1 || ihdr.height < 1) throw Error('PNG is missing a valid IHDR chunk.');
  const hasAlphaChannel = ihdr.colorType === 4 || ihdr.colorType === 6;
  const hasAlpha = hasAlphaChannel || hasTRNS;
  let alpha = null;

  if (hasAlphaChannel && (ihdr.bitDepth === 8 || ihdr.bitDepth === 16) && ihdr.interlace === 0 && idatParts.length) {
    const totalPixels = ihdr.width * ihdr.height;
    const channels = ihdr.colorType === 6 ? 4 : 2;
    const bytesPerChannel = ihdr.bitDepth / 8;
    const bpp = channels * bytesPerChannel;
    const expectedRawBytes = ihdr.height * (ihdr.width * bpp + 1);
    if (totalPixels > MAX_DECODE_PIXELS || expectedRawBytes > MAX_DECODE_BYTES) {
      alpha = { hasAlphaChannel: true, skipped: 'Image exceeds the pixel decode limit for per-pixel alpha statistics.' };
    } else {
      try {
        const raw = zlib.inflateSync(Buffer.concat(idatParts), { maxOutputLength: expectedRawBytes });
        const recon = unfilterPngScanlines(raw, ihdr.width, ihdr.height, bpp);
        const maxAlphaVal = ihdr.bitDepth === 16 ? 65535 : 255;
        let fullyTransparent = 0;
        let semiTransparent = 0;
        let fullyOpaque = 0;
        let minAlpha = maxAlphaVal;
        let maxAlpha = 0;
        const alphaOffset = (channels - 1) * bytesPerChannel;
        for (let i = 0; i < totalPixels; i++) {
          const pos = i * bpp + alphaOffset;
          const a = bytesPerChannel === 2 ? recon.readUInt16BE(pos) : recon[pos];
          if (a < minAlpha) minAlpha = a;
          if (a > maxAlpha) maxAlpha = a;
          if (a === 0) fullyTransparent++;
          else if (a === maxAlphaVal) fullyOpaque++;
          else semiTransparent++;
        }
        const sampleAt = (px, py) => {
          const base = (py * ihdr.width + px) * bpp;
          const values = [];
          for (let c = 0; c < channels; c++) {
            const p = base + c * bytesPerChannel;
            values.push(bytesPerChannel === 2 ? recon.readUInt16BE(p) : recon[p]);
          }
          return values;
        };
        alpha = {
          hasAlphaChannel: true,
          totalPixels,
          fullyTransparent,
          semiTransparent,
          fullyOpaque,
          transparentPercent: Number(((fullyTransparent / totalPixels) * 100).toFixed(2)),
          nonOpaquePercent: Number((((fullyTransparent + semiTransparent) / totalPixels) * 100).toFixed(2)),
          minAlpha,
          maxAlpha,
          maxPossibleAlpha: maxAlphaVal,
          corners: {
            topLeft: sampleAt(0, 0),
            topRight: sampleAt(ihdr.width - 1, 0),
            bottomLeft: sampleAt(0, ihdr.height - 1),
            bottomRight: sampleAt(ihdr.width - 1, ihdr.height - 1),
            center: sampleAt(Math.floor(ihdr.width / 2), Math.floor(ihdr.height / 2)),
          },
        };
      } catch (error) {
        alpha = { hasAlphaChannel: true, decodeError: String(error?.message || 'Could not decode PNG pixel data.') };
      }
    }
  } else if (!hasAlpha) {
    alpha = { hasAlphaChannel: false, transparentPercent: 0, nonOpaquePercent: 0 };
  } else if (hasTRNS) {
    alpha = { hasAlphaChannel: false, hasTRNS: true, trnsTransparentEntries };
  } else {
    alpha = { hasAlphaChannel: true, skipped: `Interlaced or ${ihdr.bitDepth}-bit alpha decoding is not summarized.` };
  }

  return {
    width: ihdr.width,
    height: ihdr.height,
    bitDepth: ihdr.bitDepth,
    colorType: ihdr.colorType,
    colorTypeName: ihdr.colorTypeName,
    interlace: ihdr.interlace,
    hasAlpha,
    hasTRNS,
    ...(dpi ? { dpi } : {}),
    alpha,
    textChunks,
  };
}

function inspectJpeg(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) throw Error('Invalid JPEG header.');
  let off = 2;
  let width = null;
  let height = null;
  let components = null;
  while (off + 4 <= buf.length) {
    if (buf[off] !== 0xff) { off++; continue; }
    while (off < buf.length && buf[off] === 0xff) off++;
    if (off >= buf.length) break;
    const marker = buf[off++];
    if (marker === 0xd9 || marker === 0xda) break; // EOI / SOS
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (off + 2 > buf.length) break;
    const segLen = buf.readUInt16BE(off);
    if (segLen < 2 || off + segLen > buf.length) break;
    if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
      if (segLen >= 8) {
        height = buf.readUInt16BE(off + 3);
        width = buf.readUInt16BE(off + 5);
        components = buf[off + 7];
        break;
      }
    }
    off += segLen;
  }
  return { width, height, ...(components != null ? { components } : {}), hasAlpha: false };
}

function inspectWebp(buf) {
  if (buf.length < 30 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') {
    throw Error('Invalid WebP header.');
  }
  const chunk = buf.toString('ascii', 12, 16);
  let width = null;
  let height = null;
  let hasAlpha = false;
  let animated = false;
  if (chunk === 'VP8X' && buf.length >= 30) {
    const flags = buf[20];
    hasAlpha = Boolean(flags & 0x10);
    animated = Boolean(flags & 0x02);
    width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
  } else if (chunk === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
    const bits = buf.readUInt32LE(21);
    width = 1 + (bits & 0x3fff);
    height = 1 + ((bits >> 14) & 0x3fff);
    hasAlpha = Boolean((bits >> 28) & 1);
  } else if (chunk === 'VP8 ' && buf.length >= 30 && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
    width = buf.readUInt16LE(26) & 0x3fff;
    height = buf.readUInt16LE(28) & 0x3fff;
    hasAlpha = false;
  }
  return { width, height, hasAlpha, ...(animated ? { animated } : {}), container: chunk.trim() };
}

/** Pure, bounded binary inspection for PNG, JPEG, and WebP images. */
export function inspectImageBytes(input, { allowTrailingPngBytes = false } = {}) {
  const raw = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (!raw.length || raw.length > MAX_ASSET_BYTES) {
    throw Error('Images must be non-empty and at most 20 MiB.');
  }
  const { mimeType, bytes: buf, trailingBytes } = allowTrailingPngBytes
    ? normalizeLocalImageBytes(raw)
    : { mimeType: assetMimeType(raw), bytes: raw, trailingBytes: 0 };
  if (!mimeType.startsWith('image/')) {
    throw Error('image_inspect supports PNG, JPEG, and WebP images only.');
  }
  const sha256 = createHash('sha256').update(buf).digest('hex');
  let details;
  if (mimeType === 'image/png') details = inspectPng(buf);
  else if (mimeType === 'image/jpeg') details = inspectJpeg(buf);
  else if (mimeType === 'image/webp') details = inspectWebp(buf);
  else throw Error('Unsupported image format.');

  const aspectRatio = details.width && details.height
    ? Number((details.width / details.height).toFixed(4))
    : null;
  return {
    mimeType,
    bytes: buf.length,
    sha256,
    ...(trailingBytes > 0 ? { trailingBytesTrimmed: trailingBytes, originalBytes: raw.length } : {}),
    ...details,
    ...(aspectRatio != null ? { aspectRatio } : {}),
  };
}
