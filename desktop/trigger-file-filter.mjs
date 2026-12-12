import path from 'node:path';

// The old /i regexp is deliberately not Unicode-aware. Canonicalize one UTF-16
// unit, retaining expansions and non-ASCII units that uppercase to ASCII.
function canonicalUnit(unit) {
  const upper = unit.toUpperCase();
  return upper.length !== 1 || unit.charCodeAt(0) >= 128 && upper.charCodeAt(0) < 128 ? unit : upper;
}
function canonicalText(text) {
  let result = '';
  for (let i = 0; i < text.length; i++) result += canonicalUnit(text[i]);
  return result;
}
const lineTerminator = unit => unit === '\n' || unit === '\r' || unit === '\u2028' || unit === '\u2029';

function matches(pattern, name) {
  // One row of the wildcard NFA. Each input/pattern position is visited once:
  // O(name length * pattern length) time and O(pattern length) scratch space.
  const states = new Uint8Array(pattern.length + 1);
  states[0] = 1;
  for (let j = 0; j < pattern.length && pattern[j] === '*'; j++) states[j + 1] = 1;
  for (let i = 0; i < name.length; i++) {
    const unit = name[i], dot = !lineTerminator(unit);
    let previous = states[0]; states[0] = 0;
    for (let j = 0; j < pattern.length; j++) {
      const before = states[j + 1], token = pattern[j];
      states[j + 1] = token === '*'
        ? states[j] || before && dot
        : previous && (token === '?' ? dot : token === unit);
      previous = before;
    }
  }
  return states[pattern.length] === 1;
}

/** Existing trigger language: basename, comma/semicolon OR, * and ? only.
 * Punctuation is literal, ? consumes one UTF-16 unit, and wildcards do not
 * consume line terminators. No recursive regexp backtracking or new glob syntax.
 * Across alternatives work is bounded by name length * sum(pattern lengths).
 */
export function fileFilter(pattern) {
  const parts = String(pattern || '').split(/[,;]/).map(part => part.trim()).filter(Boolean);
  if (!parts.length) return () => true;
  const compiled = parts.map(part => canonicalText(part).replace(/\*+/g, '*'));
  return name => {
    const basename = canonicalText(path.basename(name));
    return compiled.some(part => matches(part, basename));
  };
}
