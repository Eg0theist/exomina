// Source-aware validity for scheduled tasks and folder triggers. The host
// optionally supplies sourceState(item) -> [{kind,id,version,available}] for the
// sources an automation depends on. An explicit enable binds the current set;
// later admissions compare against it and never read a revoked or replaced
// source. Without a host provider, or for items never bound, nothing changes.
import {createHash} from 'node:crypto';

const MAX_SOURCES = 20, MAX_TEXT = 200;
export const SOURCE_UNAVAILABLE = 'source_unavailable';
export const SOURCE_CHANGED = 'source_changed';
export const sourceBlocked = status => status === SOURCE_UNAVAILABLE || status === SOURCE_CHANGED;

const text = (value, label) => {
  if (typeof value !== 'string' && typeof value !== 'number') throw Error(`Source ${label} is missing.`);
  const result = String(value).replace(/[\r\n\x00-\x1f]+/g, ' ').trim();
  if (!result || result.length > MAX_TEXT) throw Error(`Source ${label} is invalid.`);
  return result;
};
const key = source => source.kind + '\u0000' + source.id;
const order = (a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;
const digestOf = sources => createHash('sha256').update(JSON.stringify(sources.map(s => [s.kind, s.id, s.version]))).digest('hex');
const short = version => version.length > 16 ? version.slice(0, 12) + '…' : version;

/** Validated, sorted descriptors. Anything malformed throws (callers fail closed). */
export function normalizeSources(list) {
  if (!Array.isArray(list)) throw Error('Source state must be a list.');
  if (list.length > MAX_SOURCES) throw Error(`Use at most ${MAX_SOURCES} sources.`);
  const seen = new Set();
  const sources = list.map(item => {
    const source = {kind: text(item?.kind, 'kind'), id: text(item?.id, 'id'), version: text(item?.version, 'version'), available: item?.available === true};
    if (seen.has(key(source))) throw Error(`Source ${source.kind} "${source.id}" is listed twice.`);
    seen.add(key(source)); return source;
  });
  return sources.sort(order);
}

/** Compact binding for the explicit enable action. Refuses unavailable sources. */
export async function bindSources(sourceState, item) {
  const sources = normalizeSources(await sourceState(item));
  const missing = sources.find(source => !source.available);
  if (missing) throw Error(`The ${missing.kind} source "${missing.id}" is unavailable. Make it available before enabling this automation.`);
  const bound = sources.map(({kind, id, version}) => ({kind, id, version}));
  return {sources: bound, sha256: digestOf(bound)};
}

/** null when admission may continue; otherwise {status, reason, source}. Never throws. */
export async function checkSources(sourceState, item) {
  const binding = item?.sourceBinding;
  if (typeof sourceState !== 'function' || !binding) return null;
  const blocked = (status, source, detail) => ({status, source:{kind:source.kind, id:source.id},
    reason:`${detail} Nothing was read or started. Review this automation and enable it again to bind its current sources.`});
  let current;
  try { current = normalizeSources(await sourceState(item)); }
  catch (error) { return blocked(SOURCE_UNAVAILABLE, {kind:'source-state', id:'host'}, `Source state could not be checked (${String(error?.message || error).slice(0, 200).replace(/[.!?]+$/, '')}).`); }
  const bound = Array.isArray(binding.sources) ? binding.sources : [];
  if (binding.sha256 !== digestOf(bound)) return blocked(SOURCE_CHANGED, {kind:'source-binding', id:'stored'}, 'The stored source binding does not match its checksum.');
  const now = new Map(current.map(source => [key(source), source]));
  for (const source of bound) {
    const found = now.get(key(source));
    if (!found) return blocked(SOURCE_UNAVAILABLE, source, `The ${source.kind} source "${source.id}" no longer exists.`);
    if (!found.available) return blocked(SOURCE_UNAVAILABLE, source, `The ${source.kind} source "${source.id}" is unavailable.`);
  }
  for (const source of bound) {
    const found = now.get(key(source));
    if (found.version !== source.version) return blocked(SOURCE_CHANGED, source, `The ${source.kind} source "${source.id}" was replaced (bound version ${short(source.version)}, now ${short(found.version)}).`);
  }
  const known = new Set(bound.map(key));
  const added = current.find(source => !known.has(key(source)));
  if (added) return blocked(SOURCE_CHANGED, added, `A new ${added.kind} source "${added.id}" was added after this automation was enabled.`);
  return null;
}
