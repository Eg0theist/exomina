const DISPLAY_LIMIT = 2000;

// TaskWorkspaces supplies ordinary two-sided Git patches. Unsupported/quoted
// paths stay visible without guessed anchors; this does not apply patches.
function filePath(header, prefix) {
  const name = header.split('\t')[0];
  return name.startsWith(prefix) ? name.slice(prefix.length) : '';
}

export function parseDiffReview({ diff, truncated }) {
  const rawLines = diff.split('\n');
  let oldFile = '', newFile = '', oldLine = 0, newLine = 0;
  let oldRemaining = 0, newRemaining = 0, inHunk = false;
  const lines = rawLines.slice(0, DISPLAY_LIMIT).map((text, index) => {
    let anchor = null;
    const kind = text[0];
    // Counts distinguish a real ---/+++ file header from removed/added code
    // beginning with those characters. Clickability must not control counters.
    if (inHunk && ((kind === '-' && oldRemaining > 0) ||
        (kind === '+' && newRemaining > 0) ||
        (kind === ' ' && oldRemaining > 0 && newRemaining > 0))) {
      const file = kind === '-' ? oldFile : newFile;
      if (file) anchor = { file, line: kind === '-' ? oldLine : newLine,
        side: kind === '-' ? 'old' : 'new', index };
      if (kind !== '+') { oldLine++; oldRemaining--; }
      if (kind !== '-') { newLine++; newRemaining--; }
      inHunk = oldRemaining > 0 || newRemaining > 0;
    } else if (!text.startsWith('\\ No newline at end of file')) {
      inHunk = false;
      const header = text.replace(/\r$/, '');
      if (header.startsWith('diff --git ')) {
        oldFile = ''; newFile = ''; oldRemaining = 0; newRemaining = 0;
      } else if (header.startsWith('--- ')) {
        oldFile = filePath(header.slice(4), 'a/');
        newFile = '';
      } else if (header.startsWith('+++ ')) {
        newFile = filePath(header.slice(4), 'b/');
      } else {
        const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:.*)$/.exec(header);
        if (hunk) {
          oldLine = Number(hunk[1]); oldRemaining = Number(hunk[2] ?? 1);
          newLine = Number(hunk[3]); newRemaining = Number(hunk[4] ?? 1);
          inHunk = [oldLine, oldRemaining, newLine, newRemaining,
            oldLine + oldRemaining, newLine + newRemaining].every(Number.isSafeInteger) &&
            (!oldRemaining || oldLine > 0) &&
            (!newRemaining || newLine > 0) &&
            (oldRemaining > 0 || newRemaining > 0);
        }
      }
    }
    return { text, anchor, selectable: !!anchor && !truncated };
  });
  return { lines, clipped: rawLines.length > DISPLAY_LIMIT };
}
