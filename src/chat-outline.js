// Display helpers for Topics. The sections themselves come from the app (desktop/chat-outline-ai.mjs).
import { literalSearchExpression } from './chat-search.js';

const firstLine = (text, max = 110) => {
  const line = String(text || '').replace(/```[\s\S]*?```/g, ' ').split(/\r?\n/)
    .filter(part => !/^\s*>/.test(part)).map(part => part.replace(/[#*_`]/g, '').trim()).find(Boolean) || '';
  return line.length > max ? line.slice(0, max - 1).replace(/\s+\S*$/, '') + '…' : line;
};

export function dayKey(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function dayLabel(key, now = new Date()) {
  if (!key) return 'Undated';
  const [year, month, day] = key.split('-').map(Number), date = new Date(year, month - 1, day);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((today - date) / 86400000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', ...(year !== now.getFullYear() ? { year: 'numeric' } : {}) });
}

/** "12 Nov" or "11–12 Nov" or "30 Oct – 2 Nov" for a run of requests. */
export function spanLabel(fromKey, toKey, now = new Date()) {
  if (!fromKey) return '';
  const parse = key => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d); };
  const a = parse(fromKey), b = parse(toKey || fromKey), year = a.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {};
  const full = date => date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...year });
  if (fromKey === (toKey || fromKey)) return full(a);
  if (a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear()) return `${a.getDate()}–${full(b)}`;
  return `${full(a)} – ${full(b)}`;
}

/** The user's requests among the displayed messages, with their display index. */
export function requestRows(messages) {
  const rows = [];
  (Array.isArray(messages) ? messages : []).forEach((message, index) => {
    if (message?.role !== 'user' || typeof message.id !== 'string') return;
    const content = typeof message.content === 'string' ? message.content : '';
    rows.push({
      id: message.id,
      index,
      at: message.createdAt || '',
      day: dayKey(message.createdAt),
      text: firstLine(content) || '(attachment)',
      content: content.replace(/\s+/g, ' ').trim(),
    });
  });
  return rows;
}

/** One result per matching request or section, with direct request jumps first. */
export function findOutlineMatches({ sections, pending }, query, topic = '', labels = new Map()) {
  const needle = query.trim().replace(/\s+/g, ' ');
  if (!needle) return [];
  const pattern = literalSearchExpression(needle);

  function matchText(text) {
    pattern.lastIndex = 0;
    return pattern.exec(text);
  }

  const requests = [];
  const titles = [];
  function addRequests(rows, context) {
    for (let order = rows.length - 1; order >= 0; order--) {
      const row = rows[order];
      const match = matchText(row.content);
      if (!match) continue;
      const start = Math.max(0, match.index - 24);
      const end = match.index + Math.max(match[0].length, 108);
      const text = (start ? '…' : '') + row.content.slice(start, end)
        + (end < row.content.length ? '…' : '');
      requests.push({ kind: 'request', id: row.id, index: row.index, text, context });
    }
  }

  if (!topic) addRequests(pending, 'Untitled request');
  for (let order = sections.length - 1; order >= 0; order--) {
    const section = sections[order];
    if (topic && section.topic !== topic) continue;
    const label = labels.get(section.topic);
    addRequests(section.requests, section.title);
    if (matchText(section.title) || (label && matchText(label))) {
      titles.push({
        kind: 'section',
        id: section.id,
        index: section.index,
        text: section.title,
        context: label || 'Section',
      });
    }
  }
  return [...requests, ...titles];
}

/**
 * Sections laid over the displayed requests. Each section gets its requests, display index and dates;
 * requests after the outline's last covered one are returned as `pending`.
 */
export function layoutSections(outline, rows) {
  const at = new Map(rows.map((row, order) => [row.id, order]));
  const sections = (outline?.sections || []).filter(section => at.has(section.start)).sort((a, b) => at.get(a.start) - at.get(b.start));
  const throughOrder = sections.length
    ? at.get(outline.through) ?? rows.length - 1
    : -1;
  const laid = sections.map((section, order) => {
    const from = at.get(section.start), next = sections[order + 1];
    const to = Math.min(next ? at.get(next.start) - 1 : rows.length - 1, Math.max(throughOrder, from));
    const requests = rows.slice(from, to + 1);
    return { ...section, index: rows[from].index, requests, from: requests[0]?.day || '', to: requests.at(-1)?.day || '' };
  });
  return { sections: laid, pending: rows.slice(throughOrder + 1) };
}

/** The section the reader is in, by the display index of the topmost message they're reading. */
export function sectionAt(sections, messageIndex) {
  let low = 0, high = sections.length - 1, found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (sections[middle].index <= messageIndex) { found = middle; low = middle + 1; } else high = middle - 1;
  }
  return found;
}
