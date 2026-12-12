// Inline Annotate & Revise helpers for text spans and image regions,
// plus clean line-level before/after comparison. Zero Node built-ins.

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : lo));

/** Normalizes a drawn image bounding box to rounded percentages in [0, 100]. */
export function normalizeImageBox(box) {
  if (!box || typeof box !== 'object') return null;
  const x = Math.round(clamp(Number(box.x), 0, 100));
  const y = Math.round(clamp(Number(box.y), 0, 100));
  const w = Math.round(clamp(Number(box.w), 1, 100 - x));
  const h = Math.round(clamp(Number(box.h), 1, 100 - y));
  return { x, y, w, h };
}

/**
 * Formats a batch of text-span and image-region annotations into a clear,
 * compact revision prompt the user can inspect or send right away.
 */
export function formatRevisionPrompt(annotations = []) {
  const valid = (Array.isArray(annotations) ? annotations : []).filter(
    item => item && typeof item.note === 'string' && item.note.trim()
  );
  if (!valid.length) return '';

  const lines = [
    valid.length === 1
      ? 'Please revise based on this inline note:'
      : `Please revise based on these ${valid.length} inline notes:`,
    '',
  ];

  valid.forEach((item, index) => {
    const note = item.note.trim().replace(/\s+/g, ' ');
    if (item.kind === 'image') {
      const box = normalizeImageBox(item.box);
      const region = box
        ? `region x=${box.x}% y=${box.y}% w=${box.w}% h=${box.h}%`
        : 'selected area';
      const label = item.label || `Image ${(item.imageIndex ?? 0) + 1}`;
      const idRef = item.imageId ? ` (${String(item.imageId).slice(0, 10)})` : '';
      lines.push(`${index + 1}. [${label}${idRef}, ${region}] ${note}`);
    } else {
      const quote = String(item.quote || '').trim().replace(/\s+/g, ' ').slice(0, 280);
      if (quote) {
        lines.push(`${index + 1}. On "${quote}": ${note}`);
      } else {
        lines.push(`${index + 1}. ${note}`);
      }
    }
  });

  return lines.join('\n');
}

/**
 * Computes line-level before/after diff segments for inline revision comparison.
 */
export function computeInlineDiff(beforeText = '', afterText = '', { maxLines = 400 } = {}) {
  const a = String(beforeText || '').replace(/\r\n/g, '\n').split('\n');
  const b = String(afterText || '').replace(/\r\n/g, '\n').split('\n');

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1, endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) { endA--; endB--; }

  const midA = a.slice(start, endA + 1);
  const midB = b.slice(start, endB + 1);
  const segments = [];

  for (let i = 0; i < start; i++) segments.push({ type: 'unchanged', text: a[i] });

  if (midA.length * midB.length <= 500_000) {
    const m = midA.length, n = midB.length;
    const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) { segments.push({ type: 'unchanged', text: midA[i] }); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { segments.push({ type: 'removed', text: midA[i] }); i++; }
      else { segments.push({ type: 'added', text: midB[j] }); j++; }
    }
    while (i < m) segments.push({ type: 'removed', text: midA[i++] });
    while (j < n) segments.push({ type: 'added', text: midB[j++] });
  } else {
    for (const line of midA) segments.push({ type: 'removed', text: line });
    for (const line of midB) segments.push({ type: 'added', text: line });
  }

  for (let i = endA + 1; i < a.length; i++) segments.push({ type: 'unchanged', text: a[i] });

  const added = segments.filter(s => s.type === 'added').length;
  const removed = segments.filter(s => s.type === 'removed').length;
  const truncated = segments.length > maxLines;
  return {
    segments: truncated ? segments.slice(0, maxLines) : segments,
    added,
    removed,
    changed: added > 0 || removed > 0,
    truncated,
  };
}
