import { parseExominaLink } from './app-destinations.mjs';

const VALID_FILE_PREFIX = /^(?:[a-z]:[\\/]|\/(?!\/)|\\\\[^\\]+\\|\.{1,2}[\\/])/i;
const DEVICE_PREFIX = /^\\\\[?.]\\/;

function isSafeFilePath(filePath) {
  if (!filePath || /[\x00-\x1f]/.test(filePath)) return false;
  if (DEVICE_PREFIX.test(filePath) || !VALID_FILE_PREFIX.test(filePath)) return false;
  if (filePath.includes(':', /^[a-z]:/i.test(filePath) ? 2 : 0)) return false;
  return true;
}

/** Safely decode percent-encoded segments in a local file path (e.g. `%20` -> space),
 * leaving stray literal `%` signs untouched and rejecting unsafe decoded forms. */
export function decodeChatFilePath(input) {
  if (typeof input !== 'string' || !/%[0-9a-f]{2}/i.test(input)) return null;
  const decoded = input.replace(/(?:%[0-9a-f]{2})+/gi, chunk => {
    try { return decodeURIComponent(chunk); } catch { return chunk; }
  });
  if (decoded === input) return null;
  const normalized = decoded.replace(/^\/([a-z]:[\\/])/i, '$1');
  return isSafeFilePath(normalized) ? normalized : null;
}

/** Shared link classification; never interpret a chat link as a shell command. */
export function parseChatLink(input) {
  if (typeof input !== 'string' || input.length > 8000 || /[\x00-\x1f]/.test(input)) return null;
  let value = input.trim();
  if (value.startsWith('<') && value.endsWith('>')) value = value.slice(1, -1).trim();
  if (/^exomina:\/\//i.test(value)) {
    const app = parseExominaLink(value);
    return app ? { kind: 'app', ...app } : null;
  }
  if (/^https?:\/\//i.test(value)) {
    try { const url = new URL(value); return url.username || url.password ? null : { kind: 'web', url: url.href }; } catch { return null; }
  }
  if (/^mailto:/i.test(value)) { try { return { kind: 'mail', url: new URL(value).href }; } catch { return null; } }
  if (/^file:\/\//i.test(value)) {
    try { const url = new URL(value); if (url.hostname && url.hostname !== 'localhost') return null; value = decodeURIComponent(url.pathname).replace(/^\/([a-z]:[\/])/i, '$1'); } catch { return null; }
  }
  value = value.replace(/^\/([a-z]:[\\/])/i, '$1');
  const hashLine = value.match(/#L(\d+)(?:C(\d+))?(?:-L?\d+(?:C\d+)?)?$/i);
  const withoutHash = hashLine ? value.slice(0, -hashLine[0].length) : value;
  const suffix = hashLine ? null : withoutHash.match(/:(\d+)(?::(\d+))?$/);
  const filePath = suffix ? withoutHash.slice(0, -suffix[0].length) : withoutHash;
  if (!isSafeFilePath(filePath)) return null;
  const line = hashLine ? Number(hashLine[1]) : suffix ? Number(suffix[1]) : undefined;
  const column = hashLine?.[2] ? Number(hashLine[2]) : suffix?.[2] ? Number(suffix[2]) : undefined;
  return { kind: 'file', path: filePath, ...(line !== undefined ? { line, ...(column !== undefined ? { column } : {}) } : {}) };
}

/** Normalize an explicit local file path (such as a Task Board highlight path) into a
 * form accepted by parseChatLink(), turning bare workspace-relative paths like
 * `folder/file.png` into `./folder/file.png` without weakening markdown parsing or
 * allowing URI schemes, UNC/device prefixes, or alternate data streams. */
export function normalizeLocalFileLink(input) {
  if (typeof input !== 'string' || input.length > 8000 || /[\x00-\x1f]/.test(input)) return null;
  let value = input.trim();
  if (!value) return null;
  if (value.startsWith('<') && value.endsWith('>')) value = value.slice(1, -1).trim();
  if (!value) return null;
  const direct = parseChatLink(value);
  if (direct) return direct.kind === 'file' ? value : null;
  if (value.includes(':') || /^[\\/]/.test(value)) return null;
  const candidate = `./${value}`;
  return parseChatLink(candidate)?.kind === 'file' ? candidate : null;
}
