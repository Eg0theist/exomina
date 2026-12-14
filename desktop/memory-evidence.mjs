import {memoryQuery} from './memory-relevance.mjs';

const GENERIC = new Set([
  'installed', 'verified', 'unverified', 'source', 'update', 'beta', 'build',
  'passed', 'tests', 'notes', 'said', 'oct', 'exomina', 'currently', 'still',
  'the', 'with', 'that', 'this', 'from', 'were', 'have', 'after', 'before',
  'only', 'requests', 'remains', 'prefers', 'prefer',
]);
const QUANTITY = /\b\d+(?:\.\d+)?\s*(?:%|gb|mb|hours?|days?|\/hour|\/day)\b|\b\d+%/gi;
const NEGATIVE =
  /\b(?:not|never|no longer|disabled|off|false|unverified|cannot|can't|kein\w*|nicht)\b/i;

/** A review cue, never a truth judgment. Different dates/scopes can explain it. */
export function memoryConflicts(rows, {limit = 30, ignored = new Set()} = {}) {
  const candidates = rows.slice(0, 300).filter(row => !row.evidence?.supersededBy)
    .map(row => {
      const {text} = row;
      const terms = memoryQuery(text).terms.filter(term =>
        term.length > 2 && !GENERIC.has(term) && !/^\d+$/.test(term));
      const amounts = (String(text).match(QUANTITY) ?? [])
        .map(value => value.toLowerCase().replaceAll(' ', '')).sort().join('|');
      return {row, terms, words: new Set(terms), amounts, negative: NEGATIVE.test(text)};
    });

  // Equal scores keep encounter order. Later ties beyond the limit cannot surface.
  const byOverlap = [];
  for (let i = 0; i < candidates.length; i++) {
    const left = candidates[i];
    for (let j = i + 1; j < candidates.length; j++) {
      const right = candidates[j];
      const different = left.amounts && right.amounts && left.amounts !== right.amounts;
      if (!different && left.negative === right.negative) {
        continue;
      }
      const shared = left.terms.filter(term => right.words.has(term));
      if (shared.length < 2) {
        continue;
      }
      const ties = byOverlap[shared.length] ??= [];
      if (ties.length === limit) {
        continue;
      }
      const a = left.row, b = right.row;
      const id = [a.id, b.id].sort().join(':');
      if (ignored.has(id)) {
        continue;
      }
      ties.push({
        id, a, b, shared,
        reason: different ? 'Different quantities for a related topic'
          : 'Different affirmative and negative wording',
        notice: 'Possible change or difference in scope. Check the original chats before deciding.',
      });
    }
  }
  return byOverlap.reverse().flat().slice(0, limit);
}
