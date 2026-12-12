import path from 'node:path';
import {tmpdir} from 'node:os';
import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {lstat} from 'node:fs/promises';
import {buffer} from 'node:stream/consumers';
export const executionProof=(token,role,...fields)=>createHmac('sha256',token).update(JSON.stringify([1,role,...fields])).digest('hex');
export const equalProof=(a,b)=>typeof a==='string'&&typeof b==='string'&&/^[a-f0-9]{64}$/.test(a)&&/^[a-f0-9]{64}$/.test(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
export function executionEndpoint(root){const suffix=createHash('sha256').update(path.resolve(root)).digest('hex').slice(0,24);return process.platform==='win32'?'\\\\.\\pipe\\exomina-execution-'+suffix:path.join(tmpdir(),'exomina-execution-'+process.getuid()+'-'+suffix,'host.sock');}

export const EXECUTION_TRANSCRIPT_LIMIT = 512 * 1024;
const MAX_CWD_UNITS = 32_768;
// JSON can spend six bytes on one UTF-16 unit. Allow the largest startup
// directory and the fixed keys, version and two safe integer cursors too.
const MAX_TRANSCRIPT_BYTES = 6 * (EXECUTION_TRANSCRIPT_LIMIT + MAX_CWD_UNITS) + 128;

export function executionTranscriptPath(root, id) {
  const name = typeof id === 'string' && /^pty:([-a-f0-9]{36})$/.exec(id)?.[1];
  return name ? path.join(root, 'transcripts', name + '.json') : null;
}

/** The host and the offline client recover the same version 1 snapshot. */
export async function readExecutionTranscript(root, id) {
  const file = executionTranscriptPath(root, id);
  if (!file) {
    return null;
  }
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_TRANSCRIPT_BYTES) {
      return null;
    }
    const bytes = await buffer(createReadStream(file, { end: MAX_TRANSCRIPT_BYTES }));
    if (bytes.length > MAX_TRANSCRIPT_BYTES) {
      return null;
    }
    const json = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const { version, text, baseCursor, nextCursor, cwd } = JSON.parse(json) ?? {};
    if (version !== 1 || typeof text !== 'string' || text.length > EXECUTION_TRANSCRIPT_LIMIT
        || !Number.isSafeInteger(nextCursor) || nextCursor < text.length) {
      return null;
    }
    const start = nextCursor - text.length;
    if (baseCursor !== undefined && baseCursor !== start) {
      return null;
    }
    const savedCwd = typeof cwd === 'string' && cwd.length <= MAX_CWD_UNITS ? cwd : null;
    return { text, baseCursor: start, nextCursor, cwd: savedCwd };
  } catch {
    // Missing or damaged output must leave the session metadata available.
    return null;
  }
}
