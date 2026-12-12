const space = code => code === 32 || code === 9 || code === 10 || code === 13;
const punctuation = code => code === 123 || code === 125 || code === 91 || code === 93 || code === 58 || code === 44;

/** Compare a complete text block with existing JSON.stringify output. Only
 * JSON whitespace BETWEEN tokens may differ. Token spelling, member order,
 * string escapes and numbers must match; this is not semantic JSON equality.
 * No parsing, recursion, normalization buffer or source mutation is used.
 * The second argument must be the already-produced valid serialization.
 */
export function sameJsonCopy(text, serialized) {
  if (typeof text !== 'string' || typeof serialized !== 'string') return false;
  if (text === serialized) return true;
  if (text.length < serialized.length || !serialized.length) return false;
  let source = 0, target = 0;
  while (target < serialized.length) {
    while (space(text.charCodeAt(source))) source++;
    const code = serialized.charCodeAt(target);
    if (code === 34) {
      // Strings are indivisible, including escape spelling and their spaces.
      if (text.charCodeAt(source++) !== 34) return false;
      target++;
      while (target < serialized.length) {
        const current = serialized.charCodeAt(target++);
        if (text.charCodeAt(source++) !== current) return false;
        if (current === 92) {
          if (text.charCodeAt(source++) !== serialized.charCodeAt(target++)) return false;
        } else if (current === 34) break;
      }
    } else if (punctuation(code)) {
      if (text.charCodeAt(source++) !== code) return false;
      target++;
    } else {
      // Consume primitives atomically: removing whitespace would turn invalid
      // `1 2` or `tru e` into a different, apparently matching token.
      do {
        if (text.charCodeAt(source++) !== serialized.charCodeAt(target++)) return false;
      } while (target < serialized.length && !punctuation(serialized.charCodeAt(target)) && !space(serialized.charCodeAt(target)));
    }
  }
  while (space(text.charCodeAt(source))) source++;
  return source === text.length;
}
