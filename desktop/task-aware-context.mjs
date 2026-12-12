import { createHash } from 'node:crypto';
import { localDay } from './time-context.mjs';

const content = e => String(e.text ?? e.summary ?? '(not summarized yet: zoom it)');
const protectedRecord = r => r.globalInstruction || r.preference || r.unresolvedDecision || ['instruction', 'preference'].includes(r.kind) || r.kind === 'decision' && r.status !== 'resolved';
const overlaps = (a, b) => a.id < b.id + b.count && b.id < a.id + a.count;
export function digestKey(members) {
  // Include actual content as well as caller versions: missing/broken version
  // bookkeeping must not cause reuse of a digest after a member changes.
  return createHash('sha256').update(JSON.stringify(members.map(e => [e.id, e.count, e.contentVersion ?? e.sourceHash ?? null, content(e)]))).digest('hex');
}
export function chatLines(entries) {
  let day = null;
  return entries.map(entry => {
    const date = localDay(entry.date), marker = date && date !== day ? `(${date}) ` : '';
    if (date) day = date;
    return `${entry.id}+${entry.count}|${marker}${content(entry).replace(/[\r\n]+/g, ' ')}`;
  });
}
const characters = entries => '<chat>\n'.length + chatLines(entries).reduce((n, line) => n + line.length + 1, 0) + '</chat>\n'.length;

/** Pure overlay, no tree writes. Records: {id, status, kind, sources:[{id,count}],
 * dependsOn:[recordId]}. Include settled dependencies too. Only explicitly
 * settled entries are eligible; unclassified entries fail conservatively.
 * Protection flags may be placed on entries or records. Budget includes framing
 * and date markers, counts UTF-16 characters. Impossible budgets are reported,
 * never met by deleting protected information. Cache is caller-owned per chat. */
export function selectTaskContext({ entries, openItems = [], budget = 128000, digestCache = new Map() }) {
  if (!Number.isSafeInteger(budget) || budget < 0) throw Error('Invalid character budget.');
  const records = new Map(openItems.map(r => [r.id, r])), visited = new Set(), ranges = [];
  let incomplete = false;
  const visit = id => {
    if (visited.has(id)) return;
    visited.add(id);
    const r = records.get(id);
    if (!r) { incomplete = true; return; }
    if (!r.sources?.length) incomplete = true;
    ranges.push(...(r.sources || []));
    for (const ancestor of r.dependsOn || []) visit(ancestor);
  };
  for (const r of openItems) if (protectedRecord(r) || !['done', 'resolved', 'settled', 'cancelled'].includes(r.status)) visit(r.id);
  const decisions = entries.map(e => ({
    id: e.id, count: e.count, detail: 'detailed',
    protected: incomplete || !!protectedRecord(e) || e.settled !== true || !!e.pending || ranges.some(r => overlaps(e, r)),
    text: content(e), digestKey: digestKey([e]),
  }));
  const output = entries.map(e => ({ ...e }));
  let used = characters(output);
  // Chronological order makes older settled branches the first candidates.
  for (let i = 0; i < output.length && used > budget; i++) {
    const d = decisions[i];
    if (d.protected) continue;
    const coarse = '(settled branch; zoom for details)';
    // Cache only deterministic navigation digests, never caller-authored facts.
    if (digestCache.get(d.digestKey) !== coarse) digestCache.set(d.digestKey, coarse);
    if (coarse.length >= content(output[i]).length) continue;
    output[i].text = coarse;
    d.text = coarse; d.detail = 'coarse';
    used = characters(output);
  }
  while (digestCache.size > 2048) digestCache.delete(digestCache.keys().next().value);
  return { entries: output, decisions, characters: used, overBudget: used > budget, incompleteDependencies: incomplete };
}
