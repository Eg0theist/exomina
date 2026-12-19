import { open, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { parseChatLink, decodeChatFilePath, normalizeLocalFileLink } from './chat-links.mjs';
import { chatFileTarget } from './chat-link-open.mjs';

const STEP_STATUSES = new Set(['pending', 'active', 'done', 'blocked']);
const HIGHLIGHT_KINDS = new Set(['preview', 'decision', 'finding', 'warning', 'artifact']);
const MAX_STEPS = 24;
const MAX_HIGHLIGHTS = 30;
const MAX_PREVIEW_BYTES = 25 * 1024 * 1024;
const MAX_PREVIEW_EDGE = 16384;
const MAX_PREVIEW_PIXELS = 64_000_000;
const ASSET_ID_RE = /^[a-f0-9]{64}$/;
const WINDOWS_DEVICE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;

const cleanText = (value, max) => String(value ?? '')
  .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
  .trim()
  .slice(0, max);

function assertSafeLocalPathString(raw) {
  const value = String(raw || '').trim();
  if (!value) throw new Error('Path is required.');
  // Reject UNC paths (\\server\share or //server/share) and Windows device prefixes
  // before any filesystem call so model input cannot trigger SMB/NTLM probes or block on pipes.
  if (/^(?:\\\\|\/\/)/.test(value)) throw new Error('Network and device paths are not supported.');
  const colonAt = value.indexOf(':', /^[a-z]:/i.test(value) ? 2 : 0);
  if (colonAt >= 0) throw new Error('Alternate data stream paths are not supported.');
  const segments = value.split(/[\\/]+/).filter(Boolean);
  if (segments.some(seg => WINDOWS_DEVICE_RE.test(seg))) throw new Error('Reserved device paths are not supported.');
}

async function nativeRealpath(filePath) {
  return typeof realpath.native === 'function' ? realpath.native(filePath) : realpath(filePath);
}

export const TASK_BRIEF_TOOL = {
  name: 'task_brief',
  description: 'Update the user\'s live Task Board and sticky top status strip during multi-step or long-running work. Pass any combination of: phase (short current stage), summary (1-2 sentence overview), steps (ordered checklist items with id, label, status: pending|active|done|blocked, optional detail), highlights (important updates, decisions, findings, warnings, files or visual previews to inspect: id, kind, title, optional detail, path, url, assetId, attention:true to flag for user review), or removeHighlights (ids to retire). Updates merge incrementally by id. Pure chat presentation; never edits files or changes permissions.',
  inputSchema: {
    type: 'object',
    properties: {
      phase: { type: 'string', maxLength: 140 },
      summary: { type: 'string', maxLength: 600 },
      steps: {
        type: 'array',
        maxItems: MAX_STEPS,
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', minLength: 1, maxLength: 80 },
            label: { type: 'string', minLength: 1, maxLength: 180 },
            status: { type: 'string', enum: ['pending', 'active', 'done', 'blocked'] },
            detail: { type: 'string', maxLength: 300 },
          },
          required: ['id', 'label', 'status'],
          additionalProperties: false,
        },
      },
      highlights: {
        type: 'array',
        maxItems: 12,
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', minLength: 1, maxLength: 80 },
            kind: { type: 'string', enum: ['preview', 'decision', 'finding', 'warning', 'artifact'] },
            title: { type: 'string', minLength: 1, maxLength: 180 },
            detail: { type: 'string', maxLength: 800 },
            path: { type: 'string', maxLength: 4000 },
            url: { type: 'string', maxLength: 2000 },
            assetId: { type: 'string', pattern: '^[a-f0-9]{64}$' },
            attention: { type: 'boolean' },
          },
          required: ['id', 'title'],
          additionalProperties: false,
        },
      },
      removeHighlights: {
        type: 'array',
        maxItems: MAX_HIGHLIGHTS,
        items: { type: 'string', minLength: 1, maxLength: 80 },
      },
    },
    additionalProperties: false,
  },
};

export const taskBriefInstructions = 'For multi-step or sustained tasks, call task_brief at meaningful milestones to keep the user\'s live Task Board and top status strip current: set the phase, concise summary and checklist steps, and pin important findings, decisions, clickable files or visual previews (supplying path or assetId, with attention:true whenever you want the user to inspect an example, render or key result). Update existing ids as work evolves rather than calling it for every routine tool step.\n';

async function validateHighlightPath(rawPath, { workspace, excludePrivate }) {
  const cleaned = cleanText(rawPath, 4000);
  if (!cleaned) return '';
  const direct = parseChatLink(cleaned);
  if (direct && direct.kind !== 'file') {
    throw new Error('Highlight path must be a local file or folder path.');
  }
  const normalized = normalizeLocalFileLink(cleaned);
  const link = normalized ? parseChatLink(normalized) : null;
  const candidate = link?.kind === 'file' ? link.path : cleaned;
  assertSafeLocalPathString(candidate);
  if (link?.kind !== 'file') {
    throw new Error('Highlight path must be a local file or folder path.');
  }
  const resolved = workspace ? path.resolve(workspace, candidate) : path.resolve(candidate);
  assertSafeLocalPathString(resolved);
  if (excludePrivate) {
    await excludePrivate(resolved);
    try {
      const actual = await nativeRealpath(resolved);
      assertSafeLocalPathString(actual);
      await excludePrivate(actual);
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error;
    }
  }
  return normalized;
}

function validateHighlightUrl(rawUrl) {
  const cleaned = cleanText(rawUrl, 2000);
  if (!cleaned) return '';
  const parsed = parseChatLink(cleaned);
  if (!parsed || !['web', 'app'].includes(parsed.kind)) {
    throw new Error('Highlight url must be an http://, https://, or exomina:// link.');
  }
  return parsed.kind === 'web' ? parsed.url : cleaned;
}

function normalizeSteps(rawSteps) {
  if (!Array.isArray(rawSteps) || rawSteps.length > MAX_STEPS) {
    throw new Error(`Provide up to ${MAX_STEPS} task steps.`);
  }
  const seen = new Set();
  const steps = [];
  for (const entry of rawSteps) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Each task step must be an object.');
    const id = cleanText(entry.id, 80);
    const label = cleanText(entry.label, 180);
    if (!id || !label) throw new Error('Each task step requires an id and label.');
    if (seen.has(id)) throw new Error(`Duplicate task step id: ${id}.`);
    if (!STEP_STATUSES.has(entry.status)) throw new Error(`Unsupported step status: ${entry.status}.`);
    seen.add(id);
    const detail = cleanText(entry.detail, 300);
    steps.push({ id, label, status: entry.status, ...(detail ? { detail } : {}) });
  }
  return steps;
}

/** Merge a task_brief update onto the active reply message, persist and broadcast. */
export async function updateTaskBrief(run, args, {
  conversationId,
  workspace = '',
  excludePrivate,
  canReadAsset = () => false,
  save = async () => {},
  emit = () => {},
  now = () => Date.now(),
} = {}) {
  if (!run || run.cancelled || !run.message) throw new Error('This task is no longer active.');
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Provide task_brief fields as an object.');
  const allowedKeys = new Set(['phase', 'summary', 'steps', 'highlights', 'removeHighlights']);
  for (const key of Object.keys(args)) {
    if (!allowedKeys.has(key)) throw new Error(`Unsupported task_brief field: ${key}.`);
  }
  if (!Object.keys(args).length) throw new Error('Supply at least one field to update the task board.');

  const stamp = new Date(now()).toISOString();
  const prev = run.message.taskBrief && typeof run.message.taskBrief === 'object' ? run.message.taskBrief : {};
  const next = {
    phase: typeof prev.phase === 'string' ? prev.phase : '',
    summary: typeof prev.summary === 'string' ? prev.summary : '',
    steps: Array.isArray(prev.steps) ? prev.steps.map(item => ({ ...item })) : [],
    highlights: Array.isArray(prev.highlights) ? prev.highlights.map(item => ({ ...item })) : [],
    updatedAt: stamp,
  };

  if (args.phase !== undefined) {
    if (typeof args.phase !== 'string') throw new Error('phase must be a string.');
    next.phase = cleanText(args.phase, 140);
  }
  if (args.summary !== undefined) {
    if (typeof args.summary !== 'string') throw new Error('summary must be a string.');
    next.summary = cleanText(args.summary, 600);
  }
  if (args.steps !== undefined) {
    next.steps = normalizeSteps(args.steps);
  }

  if (args.removeHighlights !== undefined) {
    if (!Array.isArray(args.removeHighlights) || args.removeHighlights.length > MAX_HIGHLIGHTS) {
      throw new Error(`Provide up to ${MAX_HIGHLIGHTS} highlight ids to remove.`);
    }
    const remove = new Set(args.removeHighlights.map(id => cleanText(id, 80)).filter(Boolean));
    next.highlights = next.highlights.filter(item => !remove.has(item.id));
  }

  const attentionItems = [];
  if (args.highlights !== undefined) {
    if (!Array.isArray(args.highlights) || args.highlights.length > 12) {
      throw new Error('Provide up to 12 highlights per call.');
    }
    for (const raw of args.highlights) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Each highlight must be an object.');
      const id = cleanText(raw.id, 80);
      const title = cleanText(raw.title, 180);
      if (!id || !title) throw new Error('Each highlight requires an id and title.');
      const kind = raw.kind !== undefined ? raw.kind : 'finding';
      if (!HIGHLIGHT_KINDS.has(kind)) throw new Error(`Unsupported highlight kind: ${kind}.`);
      const detail = raw.detail !== undefined ? cleanText(raw.detail, 800) : '';
      const filePath = raw.path !== undefined ? await validateHighlightPath(raw.path, { workspace, excludePrivate }) : '';
      const url = raw.url !== undefined ? validateHighlightUrl(raw.url) : '';
      let assetId = '';
      if (raw.assetId !== undefined) {
        const candidate = cleanText(raw.assetId, 80);
        if (!ASSET_ID_RE.test(candidate) || !canReadAsset(conversationId, candidate)) {
          throw new Error('That image asset is unavailable in this chat.');
        }
        assetId = candidate;
      }
      const existingIndex = next.highlights.findIndex(item => item.id === id);
      const existing = existingIndex >= 0 ? next.highlights[existingIndex] : null;
      const item = {
        id,
        kind,
        title,
        ...(detail ? { detail } : {}),
        ...(filePath ? { path: filePath } : {}),
        ...(url ? { url } : {}),
        ...(assetId ? { assetId } : {}),
        ...(raw.attention === true ? { attention: true } : {}),
        createdAt: existing?.createdAt || stamp,
        updatedAt: stamp,
      };
      if (existingIndex >= 0) next.highlights[existingIndex] = item;
      else next.highlights.push(item);
      if (item.attention) attentionItems.push(item);
    }
    while (next.highlights.length > MAX_HIGHLIGHTS) {
      const evictIndex = next.highlights.findIndex(item => !item.attention);
      next.highlights.splice(evictIndex >= 0 ? evictIndex : 0, 1);
    }
  }

  run.message.taskBrief = next;

  // Mirror attention-flagged highlights into the chronological timeline without cutting
  // pending reply prose, so key previews/milestones also appear inline where they happened.
  for (const item of attentionItems) {
    const stepId = 'brief:' + item.id;
    const existingStep = run.activity?.find(stepId) || run.message.activity?.find(step => step.id === stepId);
    if (existingStep) {
      existingStep.title = item.title;
      existingStep.endedAt = stamp;
      run.activity?.send(existingStep);
    } else {
      const step = { id: stepId, kind: 'brief', highlightId: item.id, title: item.title, status: 'done', startedAt: stamp, endedAt: stamp };
      if (run.activity) run.activity.add(step);
      else { run.message.activity ??= []; run.message.activity.push(step); }
    }
  }

  await save();
  emit({ type: 'chat.brief', conversationId, messageId: run.message.id, taskBrief: structuredClone(next) });
  return {
    updated: true,
    phase: next.phase,
    steps: next.steps.length,
    highlights: next.highlights.length,
    attentionCount: next.highlights.filter(item => item.attention).length,
  };
}

function sniffImageHeader(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47
    && buf[4] === 0x0D && buf[5] === 0x0A && buf[6] === 0x1A && buf[7] === 0x0A) {
    const width = buf.length >= 24 ? buf.readUInt32BE(16) : 0;
    const height = buf.length >= 24 ? buf.readUInt32BE(20) : 0;
    return { mimeType: 'image/png', width, height };
  }
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) {
    let offset = 2, width = 0, height = 0;
    while (offset + 4 < buf.length) {
      if (buf[offset] !== 0xFF) break;
      const marker = buf[offset + 1];
      offset += 2;
      if (marker === 0xD9 || marker === 0xDA) break;
      if (offset + 2 > buf.length) break;
      const len = buf.readUInt16BE(offset);
      if (len < 2 || offset + len > buf.length) break;
      if (marker >= 0xC0 && marker <= 0xCF && ![0xC4, 0xC8, 0xCC].includes(marker) && len >= 7) {
        height = buf.readUInt16BE(offset + 3);
        width = buf.readUInt16BE(offset + 5);
        break;
      }
      offset += len;
    }
    return { mimeType: 'image/jpeg', width, height };
  }
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46
    && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) {
    let width = 0, height = 0;
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8X' && buf.length >= 30) {
      width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    } else if (chunk === 'VP8 ' && buf.length >= 30) {
      width = buf.readUInt16LE(26) & 0x3FFF;
      height = buf.readUInt16LE(28) & 0x3FFF;
    } else if (chunk === 'VP8L' && buf.length >= 25) {
      const bits = buf.readUInt32LE(21);
      width = 1 + (bits & 0x3FFF);
      height = 1 + ((bits >> 14) & 0x3FFF);
    }
    return { mimeType: 'image/webp', width, height };
  }
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38
    && (buf[4] === 0x37 || buf[4] === 0x39) && buf[5] === 0x61) {
    const width = buf.length >= 10 ? buf.readUInt16LE(6) : 0;
    const height = buf.length >= 10 ? buf.readUInt16LE(8) : 0;
    return { mimeType: 'image/gif', width, height };
  }
  return null;
}

function isInsideRoot(targetPath, rootPath) {
  if (!rootPath) return false;
  const rel = path.relative(path.resolve(rootPath), path.resolve(targetPath));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function chatReferencesPath(chat, resolvedTarget, workspace) {
  if (!chat || !Array.isArray(chat.messages)) return false;
  const norm = value => path.resolve(workspace || '', String(value || '')).toLowerCase();
  const wanted = path.resolve(resolvedTarget).toLowerCase();
  const candidates = [];
  for (const msg of chat.messages) {
    for (const h of msg?.taskBrief?.highlights || []) {
      if (h?.path) candidates.push(h.path);
    }
    for (const step of msg?.activity || []) {
      if (step?.kind === 'note' && typeof step.text === 'string') {
        const matches = step.text.match(/(?:[A-Za-z]:[\\/][^\s`"'<>()[\]]+|\.\/[^\s`"'<>()[\]]+)/g) || [];
        candidates.push(...matches);
      }
    }
    if (typeof msg?.content === 'string') {
      const matches = msg.content.match(/(?:[A-Za-z]:[\\/][^\s`"'<>()[\]]+|\.\/[^\s`"'<>()[\]]+)/g) || [];
      candidates.push(...matches);
    }
  }
  for (const raw of candidates) {
    const cleaned = String(raw || '').trim().replace(/[),.;:!?]+$/, '');
    const link = parseChatLink(cleaned);
    const p = link?.kind === 'file' ? link.path : cleaned;
    const decoded = decodeChatFilePath(p);
    try {
      if (norm(p) === wanted) return true;
      if (decoded && norm(decoded) === wanted) return true;
    } catch {}
  }
  return false;
}

/** Securely read a local image referenced by a chat/board highlight for thumbnail or lightbox display. */
export async function readPreviewImage(rawPath, {
  workspace,
  chat = null,
  excludePrivate,
  nativeImage = null,
  maxDimension = 480,
  full = false,
} = {}) {
  const normalized = normalizeLocalFileLink(rawPath);
  const link = normalized ? parseChatLink(normalized) : null;
  if (link?.kind !== 'file') throw new Error('This preview path is not a supported local file.');
  assertSafeLocalPathString(link.path);
  const target = await chatFileTarget(normalized, { workspace, excludePrivate });
  if (target.directory) throw new Error('Cannot preview a folder as an image.');
  const actual = await nativeRealpath(target.path);
  assertSafeLocalPathString(actual);
  await excludePrivate(actual);

  if (chat) {
    let realWorkspace = '';
    if (workspace) {
      try { realWorkspace = await nativeRealpath(workspace); } catch { realWorkspace = workspace; }
    }
    const allowed = isInsideRoot(actual, realWorkspace)
      || isInsideRoot(target.path, workspace)
      || chatReferencesPath(chat, target.path, workspace)
      || chatReferencesPath(chat, actual, workspace);
    if (!allowed) throw new Error('Image previews are limited to this chat\'s workspace or referenced files.');
  }

  // Open once and validate via fstat + bounded read on the same fd to avoid TOCTOU growth.
  const fh = await open(actual, constants.O_RDONLY);
  let buf, info;
  try {
    info = await fh.stat();
    if (!info.isFile()) throw new Error('Only regular image files can be previewed.');
    if (!info.size) throw new Error('This image file is empty.');
    if (info.size > MAX_PREVIEW_BYTES) throw new Error('This image is too large to preview inline (over 25 MB).');
    buf = Buffer.allocUnsafe(info.size);
    let offset = 0;
    while (offset < info.size) {
      const { bytesRead } = await fh.read(buf, offset, info.size - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset < info.size) buf = buf.subarray(0, offset);
  } finally {
    await fh.close();
  }

  const header = sniffImageHeader(buf);
  if (!header) throw new Error('Only PNG, JPEG, WebP, and GIF images can be previewed.');
  if (header.width > MAX_PREVIEW_EDGE || header.height > MAX_PREVIEW_EDGE
    || (header.width > 0 && header.height > 0 && header.width * header.height > MAX_PREVIEW_PIXELS)) {
    throw new Error('This image exceeds safe inline preview dimensions.');
  }

  let width = header.width || 0, height = header.height || 0, outBuf = buf, outMime = header.mimeType;
  if (nativeImage?.createFromBuffer) {
    try {
      const image = nativeImage.createFromBuffer(buf);
      if (image && !image.isEmpty()) {
        const size = image.getSize();
        width = size.width || width;
        height = size.height || height;
        if (!full && maxDimension > 0 && Math.max(width, height) > maxDimension) {
          const resized = width >= height
            ? image.resize({ width: maxDimension, quality: 'good' })
            : image.resize({ height: maxDimension, quality: 'good' });
          if (resized && !resized.isEmpty()) {
            outBuf = header.mimeType === 'image/png' ? resized.toPNG() : resized.toJPEG(86);
            outMime = header.mimeType === 'image/png' ? 'image/png' : 'image/jpeg';
          }
        }
      }
    } catch {
      // Fall back to verified raw image bytes when Electron decoding is unavailable.
    }
  }
  return {
    mimeType: outMime,
    dataBase64: outBuf.toString('base64'),
    width,
    height,
    bytes: info.size,
    mtimeMs: Math.round(info.mtimeMs || 0),
    path: target.path,
  };
}
