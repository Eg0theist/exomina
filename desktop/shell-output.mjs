import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sliceUtf8End, sliceUtf8Start, utf8Bytes } from './prompt-budget.mjs';
import { normalizedPath } from './path-policy.mjs';

/** Default serialized UTF-8 byte ceiling for ordinary shell tool replies.
 * Connections with tighter wire ceilings (like Antigravity's 10,200B budget)
 * pass a smaller inlineBytes value. */
export const SHELL_DEFAULT_INLINE_BYTES = 24 * 1024;
export const SHELL_MAX_LOGS = 24;
const HEAD_RATIO = 0.35;
const SNAP_MARGIN_CHARS = 256;

function countLines(text) {
  if (!text) return 0;
  let count = 1;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 10) count++;
    else if (ch === 13) {
      count++;
      if (text.charCodeAt(i + 1) === 10) i++;
    }
  }
  return count;
}

function snapHeadToNewline(slice) {
  const cut = slice.lastIndexOf('\n');
  if (cut >= Math.max(1, slice.length - SNAP_MARGIN_CHARS)) {
    return slice.slice(0, cut + 1);
  }
  return slice;
}

function snapTailToNewline(slice) {
  const cut = slice.indexOf('\n');
  if (cut >= 0 && cut <= Math.min(slice.length - 1, SNAP_MARGIN_CHARS)) {
    return slice.slice(cut + 1);
  }
  return slice;
}

function buildSeparator({ omittedChars, omittedLines, totalOutputChars, totalOutputLines, outputLogPath }) {
  const omittedPart = omittedLines > 0
    ? `${omittedChars} chars (~${omittedLines} lines)`
    : `${omittedChars} chars`;
  if (outputLogPath) {
    return `\n\n... [Exomina omitted ${omittedPart} from middle; full output (${totalOutputChars} chars, ${totalOutputLines} lines) saved to: ${outputLogPath} — inspect with workspace_read using find, startLine/endLine, or offset/limit] ...\n\n`;
  }
  return `\n\n... [Exomina omitted ${omittedPart} from middle; total output was ${totalOutputChars} chars (${totalOutputLines} lines)] ...\n\n`;
}

/**
 * Keep a workspace_shell JSON payload inside `inlineBytes` (UTF-8) while
 * preserving valid JSON, exitCode/status fields, and both the head and tail of
 * the command output (where compiler banners and final test/error summaries live).
 */
export function formatShellResult(payload, { inlineBytes = SHELL_DEFAULT_INLINE_BYTES, outputLogPath = null } = {}) {
  if (!payload || typeof payload !== 'object' || typeof payload.output !== 'string') return payload;
  const limit = Number.isSafeInteger(inlineBytes) && inlineBytes > 512 ? inlineBytes : SHELL_DEFAULT_INLINE_BYTES;
  if (utf8Bytes(JSON.stringify(payload)) <= limit) return payload;

  const raw = payload.output;
  const totalOutputChars = raw.length;
  const totalOutputLines = countLines(raw);
  const logPath = typeof outputLogPath === 'string' && outputLogPath ? outputLogPath : null;

  const buildCandidate = rawBudgetBytes => {
    const headBytes = Math.max(0, Math.floor(rawBudgetBytes * HEAD_RATIO));
    const tailBytes = Math.max(0, rawBudgetBytes - headBytes);
    let head = headBytes > 0 ? sliceUtf8Start(raw, headBytes) : '';
    let tail = tailBytes > 0 ? sliceUtf8End(raw, tailBytes) : '';
    if (head.length + tail.length >= raw.length) {
      const half = Math.max(0, Math.floor((raw.length - 1) * HEAD_RATIO));
      head = raw.slice(0, half);
      tail = raw.slice(raw.length - Math.max(0, raw.length - 1 - half));
    } else {
      if (head.length > SNAP_MARGIN_CHARS) head = snapHeadToNewline(head);
      if (tail.length > SNAP_MARGIN_CHARS) tail = snapTailToNewline(tail);
    }
    const omittedChars = Math.max(0, raw.length - head.length - tail.length);
    const omittedLines = Math.max(0, totalOutputLines - countLines(head) - countLines(tail));
    const separator = buildSeparator({ omittedChars, omittedLines, totalOutputChars, totalOutputLines, outputLogPath: logPath });
    return {
      ...payload,
      output: head + separator + tail,
      outputCompacted: true,
      totalOutputChars,
      totalOutputLines,
      omittedChars,
      ...(logPath ? { outputLogPath: logPath } : {}),
    };
  };

  const emptyCandidate = buildCandidate(0);
  if (utf8Bytes(JSON.stringify(emptyCandidate)) > limit) {
    // Extremely tight budget or very long path: omit output body before breaking JSON.
    const minimal = {
      ...payload,
      output: '',
      outputCompacted: true,
      totalOutputChars,
      totalOutputLines,
      omittedChars: totalOutputChars,
      ...(logPath ? { outputLogPath: logPath } : {}),
    };
    return minimal;
  }

  let lo = 0;
  let hi = Math.min(utf8Bytes(raw), limit);
  let best = emptyCandidate;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = buildCandidate(mid);
    if (utf8Bytes(JSON.stringify(candidate)) <= limit) {
      best = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

/**
 * Manages temporary full-output log files for oversized workspace_shell runs.
 * Files live outside Exomina's Private folder and outside the user's git tree,
 * are bounded in count, scoped by conversationId, and cleaned up on close().
 */
export function createShellLogStore({ baseDir = os.tmpdir(), excludePrivate = async () => {}, maxLogs = SHELL_MAX_LOGS } = {}) {
  let dir = null;
  let creating = null;
  let seq = 0;
  let closed = false;
  const entries = new Map();

  async function ensureDir() {
    if (closed) return null;
    if (dir) return dir;
    if (!creating) {
      creating = (async () => {
        if (typeof baseDir !== 'string' || !baseDir.trim()) return null;
        const resolvedBase = await realpath(baseDir);
        await excludePrivate(resolvedBase);
        const created = await mkdtemp(path.join(resolvedBase, 'exomina-shell-logs-'));
        const canonical = await realpath(created);
        await excludePrivate(canonical);
        if (closed) {
          await rm(canonical, { recursive: true, force: true }).catch(() => {});
          return null;
        }
        dir = canonical;
        return dir;
      })().catch(() => null).finally(() => { creating = null; });
    }
    return creating;
  }

  return {
    async save(output, conversationId) {
      if (closed || typeof output !== 'string') return null;
      const root = await ensureDir();
      if (!root || closed) return null;
      const filename = `cmd-${String(++seq).padStart(4, '0')}-${randomUUID().slice(0, 8)}.log`;
      const target = path.join(root, filename);
      try {
        await writeFile(target, output, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
        const actual = await realpath(target);
        await excludePrivate(actual);
        if (closed) {
          await rm(actual, { force: true }).catch(() => {});
          return null;
        }
        const key = normalizedPath(actual);
        entries.set(key, { actual, conversationId: conversationId || null, createdAt: Date.now() });
        while (entries.size > maxLogs) {
          const oldestKey = entries.keys().next().value;
          const oldest = entries.get(oldestKey);
          entries.delete(oldestKey);
          if (oldest?.actual) rm(oldest.actual, { force: true }).catch(() => {});
        }
        return actual;
      } catch {
        return null;
      }
    },
    isAllowed(canonicalPath, conversationId) {
      if (closed || typeof canonicalPath !== 'string' || !canonicalPath) return false;
      const entry = entries.get(normalizedPath(canonicalPath));
      if (!entry) return false;
      return !entry.conversationId || entry.conversationId === conversationId;
    },
    close() {
      closed = true;
      entries.clear();
      const target = dir;
      dir = null;
      if (target) rm(target, { recursive: true, force: true }).catch(() => {});
    },
  };
}
