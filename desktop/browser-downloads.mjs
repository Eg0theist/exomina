import { randomUUID } from 'node:crypto';
import { createWriteStream, existsSync as fsExistsSync } from 'node:fs';
import { copyFile, link, lstat, mkdtemp, realpath, rmdir, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const DOWNLOAD_TOOL = {
  name: 'browser_download',
  description: 'Download an HTTP(S) file link through this chat’s signed-in built-in browser to an exact existing local folder and new filename. Start follows this chat’s browser permissions. Query status or cancel with the returned downloadId in the same tab. Uses the browser session without exposing credentials. Never overwrites. Connected browsers keep their own download interface.',
  inputSchema: {
    type: 'object',
    required: ['action'],
    additionalProperties: false,
    properties: {
      action: { type: 'string', enum: ['start', 'status', 'cancel'] },
      url: { type: 'string', description: 'Direct file link from the page or supplied by the user. Required for start.' },
      path: { type: 'string', description: 'Absolute local file path, in an existing folder. Required for start.' },
      downloadId: { type: 'string', description: 'The exact ID returned by start. Required for status and cancel.' },
    },
  },
};

function requestDestination(value) {
  if (typeof value !== 'string' || value.length > 2000 || !path.isAbsolute(value) || /[\u0000-\u001f]/.test(value)
    || /[\\/]$/.test(value) || ['.', '..'].includes(path.basename(value))) {
    throw Error('Provide an absolute local path with a filename in an existing folder.');
  }
  if (process.platform === 'win32' && (!/^[a-z]:[\\/]/i.test(value) || /[:<>|?*"]/.test(value.slice(2))
    || value.slice(3).split(/[\\/]/).some(part => /[ .]$/.test(part))
    || /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])([.]|$)/i.test(path.basename(value)))) {
    throw Error('Choose a normal file on a local drive.');
  }
  return path.resolve(value);
}

async function unusedFile(file) {
  if (await lstat(file).then(() => true, error => {
    if (error.code === 'ENOENT') return false;
    throw error;
  })) throw Error('That destination already exists. Choose a new filename.');
}

async function resolveDestination(file, checkPath) {
  checkPath(file);
  const directory = await realpath(path.dirname(file));
  if (!(await lstat(directory)).isDirectory()) throw Error('The download folder is not a directory.');
  const destination = path.join(directory, path.basename(file));
  checkPath(destination);
  await unusedFile(destination);
  return destination;
}

export class BrowserDownloads {
  constructor({ session, approve, checkPath, enabled, active, validateUrl }) {
    Object.assign(this, { session, approve, checkPath, enabled, active, validateUrl });
    this.jobs = new Map();
  }

  receipt({ id, state, file, bytes, total, error }) {
    return { downloadId: id, state, path: file, bytes, total, ...(error ? { error } : {}) };
  }

  async call(input, conversationId) {
    if (!this.enabled() || !this.active(conversationId)) throw Error('The browser request was stopped.');
    if (input.action === 'status' || input.action === 'cancel') {
      const job = this.jobs.get(input.downloadId);
      if (!job || job.conversationId !== conversationId) {
        throw Error('Unknown download. Use its ID in the browser tab that started it.');
      }
      if (input.action === 'cancel') job.controller?.abort();
      return this.receipt(job);
    }
    if (input.action !== 'start' || typeof input.url !== 'string' || input.url.length > 6000) {
      throw Error('Provide a direct browser file link and destination to start a download.');
    }
    const url = this.validateUrl(input.url);
    const file = await resolveDestination(requestDestination(input.path), this.checkPath);
    if (!await this.approve({
      conversationId, title: 'Save browser download?',
      detail: 'Download using this chat’s signed-in browser session.\n\nFrom: ' + url + '\nSave to: ' + file,
      action: { kind: 'browser', tool: 'browser_download', target: url, denyTargets: [file] },
    })) throw Error('Browser download declined.');
    if (!this.enabled() || !this.active(conversationId)) throw Error('The browser request was stopped.');
    if (await resolveDestination(file, this.checkPath) !== file) throw Error('The download folder changed.');
    if (this.jobs.size >= 32) {
      const finished = [...this.jobs.values()].find(job => !job.controller);
      if (finished) this.jobs.delete(finished.id);
      else throw Error('Wait for a download to finish before starting another.');
    }
    const job = {
      id: randomUUID(), conversationId, state: 'requesting', file, bytes: 0, total: null,
      controller: new AbortController(),
    };
    this.jobs.set(job.id, job);
    void this.transfer(job, url);
    return this.receipt(job);
  }

  async transfer(job, url) {
    const { file, controller } = job;
    const { signal } = controller;
    let staging, temporary, body;
    try {
      const response = await this.session.fetch(url, { credentials: 'include', signal, cache: 'no-store' });
      body = response.body;
      const { status } = response;
      if (status === 206 || !response.ok || !body) {
        job.error = status === 206
          ? 'The server returned a partial file (HTTP 206). Use a link to the complete file.'
          : 'The download server returned HTTP ' + status + '.';
        job.state = 'failed';
        return;
      }
      const directory = path.dirname(file);
      if (await resolveDestination(file, this.checkPath) !== file) throw Error('The download folder changed.');
      staging = await mkdtemp(path.join(directory, '.exomina-download-'));
      temporary = path.join(staging, 'payload');
      const length = Number(response.headers.get('content-length'));
      if (Number.isSafeInteger(length) && length > 0 && !response.headers.get('content-encoding')) {
        job.total = length;
      }
      job.state = 'downloading';
      const count = new Transform({
        transform: (chunk, _encoding, done) => {
          if (!this.enabled()) return done(Error('Browser tools were turned off.'));
          job.bytes += chunk.length;
          done(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(body), count, createWriteStream(temporary, { flags: 'wx' }), { signal });
      signal.throwIfAborted();
      if (!this.enabled() || (job.total !== null && job.bytes !== job.total)) {
        throw Error('The transfer did not complete.');
      }
      if (await resolveDestination(file, this.checkPath) !== file) throw Error('The download folder changed.');
      signal.throwIfAborted();
      try {
        await link(temporary, file);
      } catch (error) {
        if (!['ENOSYS', 'ENOTSUP', 'EPERM', 'EXDEV'].includes(error.code)) throw error;
        await copyFile(temporary, file, constants.COPYFILE_EXCL);
      }
      job.state = 'complete';
    } catch (error) {
      job.state = signal.aborted ? 'cancelled' : 'failed';
      if (!signal.aborted) {
        job.error = error.code === 'EEXIST' ? 'The destination already exists.' :
          'The browser could not finish the download. Check the destination and network.';
      }
    } finally {
      if (body && !body.locked) await body.cancel().catch(() => {});
      if (temporary) await unlink(temporary).catch(() => {});
      if (staging) await rmdir(staging).catch(() => {});
      job.controller = null;
    }
  }

  cancel(conversationId) {
    for (const job of this.jobs.values()) {
      if (conversationId === undefined || job.conversationId === conversationId) job.controller?.abort();
    }
  }
}

const RESERVED_WIN_NAMES = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i;

/** Build a sanitized, collision-free file path inside downloadsDir for Electron's
 * synchronous will-download setSavePath() so no Windows Explorer Save As dialog opens. */
export function prepareSilentDownloadPath(downloadsDir, rawFilename, {
  existsSync = fsExistsSync,
  checkPath = null,
  platform = process.platform,
} = {}) {
  const dir = path.resolve(String(downloadsDir || ''));
  if (!dir || !path.isAbsolute(dir)) throw Error('A valid Downloads folder is required.');
  const rawBase = path.basename(String(rawFilename || '').replace(/[\\/]+/g, '/'));
  let safe = rawBase
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 180);
  if (!safe || safe === '.' || safe === '..') safe = 'download';
  if (platform === 'win32' && RESERVED_WIN_NAMES.test(safe)) {
    const ext = path.extname(safe);
    safe = 'download' + (ext && !/[<>:"/\\|?*]/.test(ext) ? ext : '');
  }
  const ext = path.extname(safe);
  const stem = (ext ? safe.slice(0, -ext.length) : safe).replace(/[.\s]+$/g, '') || 'download';

  const pick = candidateName => {
    const full = path.join(dir, candidateName);
    if (checkPath) checkPath(full);
    return { savePath: full, filename: candidateName };
  };

  const first = pick(stem + ext);
  if (!existsSync(first.savePath)) return first;
  for (let n = 1; n < 1000; n++) {
    const next = pick(`${stem} (${n})${ext}`);
    if (!existsSync(next.savePath)) return next;
  }
  return pick(`${stem}-${randomUUID().slice(0, 8)}${ext}`);
}

/** Synchronous handler for Electron's session 'will-download' event.
 * Calls item.setSavePath() directly (never setSaveDialogOptions) so downloads save
 * straight to Downloads without popping up a Windows Explorer Save As window, while
 * honoring Read-only mode and explicit deny rules on agent-triggered downloads. */
export function handleBrowserDownload(item, contents, {
  ownsContents,
  downloadsDir,
  checkPath = null,
  agentActive = false,
  checkAgentDownload = null,
  onUpdate = () => {},
  onError = () => {},
  existsSync = fsExistsSync,
  platform = process.platform,
} = {}) {
  if (!contents || (typeof ownsContents === 'function' && !ownsContents(contents))) return null;
  const url = String(item.getURL?.() || '');
  let target;
  try {
    target = prepareSilentDownloadPath(downloadsDir, item.getFilename?.(), { existsSync, checkPath, platform });
  } catch (error) {
    item.cancel?.();
    onError(error?.message || 'The browser download destination is unavailable.');
    return { url, path: '', filename: '', state: 'blocked', error: error?.message || 'Blocked' };
  }

  if (agentActive && typeof checkAgentDownload === 'function') {
    const verdict = checkAgentDownload({ url, path: target.savePath });
    if (verdict && verdict.allowed === false) {
      item.cancel?.();
      const reason = verdict.reason || 'Browser download was blocked by your permissions.';
      onError(reason);
      return { url, path: target.savePath, filename: target.filename, state: 'blocked', error: reason };
    }
  }

  item.setSavePath(target.savePath);
  const record = {
    url,
    path: target.savePath,
    filename: target.filename,
    state: 'downloading',
    receivedBytes: Number(item.getReceivedBytes?.() || 0),
    totalBytes: Number(item.getTotalBytes?.() || 0) || null,
    startedAt: new Date().toISOString(),
  };
  onUpdate(record);
  item.on?.('updated', (_event, state) => {
    record.receivedBytes = Number(item.getReceivedBytes?.() || record.receivedBytes);
    record.totalBytes = Number(item.getTotalBytes?.() || 0) || record.totalBytes;
    if (state === 'interrupted') record.state = 'interrupted';
    onUpdate(record);
  });
  item.once?.('done', (_event, state) => {
    record.receivedBytes = Number(item.getReceivedBytes?.() || record.receivedBytes);
    record.totalBytes = Number(item.getTotalBytes?.() || 0) || record.totalBytes;
    record.state = state || 'completed';
    record.finishedAt = new Date().toISOString();
    onUpdate(record);
    if (state === 'interrupted') {
      onError('The download was interrupted. Try downloading the file again.');
    }
  });
  return record;
}
