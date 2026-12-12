import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutSections, requestRows, sectionAt, spanLabel, dayLabel } from '../src/chat-outline.js';

const messages = [
  { id: 'u1', role: 'user', content: '> quoted\nFirst request', createdAt: '2026-11-10T10:00:00' },
  { id: 'a1', role: 'assistant', content: 'reply' },
  { id: 'u2', role: 'user', content: 'Second', createdAt: '2026-11-11T10:00:00' },
  { id: 'a2', role: 'assistant', content: 'reply' },
  { id: 'u3', role: 'user', content: 'Third', createdAt: '2026-11-12T10:00:00' },
  { id: 'u4', role: 'user', content: '```code only```', createdAt: '2026-11-12T11:00:00' },
];

test('request rows keep display indexes and readable first lines', () => {
  const rows = requestRows(messages);
  assert.deepEqual(rows.map(row => [row.id, row.index, row.text]), [['u1', 0, 'First request'], ['u2', 2, 'Second'], ['u3', 4, 'Third'], ['u4', 5, '(attachment)']]);
  assert.equal(rows[0].day, '2026-11-10');
});

test('sections cover requests up to the next section; requests after the covered one are pending', () => {
  const rows = requestRows(messages);
  const outline = { sections: [{ id: 's2', start: 'u2', title: 'B' }, { id: 's1', start: 'u1', title: 'A' }, { id: 'gone', start: 'missing', title: 'X' }], through: 'u3' };
  const { sections, pending } = layoutSections(outline, rows);
  assert.deepEqual(sections.map(section => [section.id, section.index, section.requests.map(request => request.id)]), [['s1', 0, ['u1']], ['s2', 2, ['u2', 'u3']]]);
  assert.deepEqual([sections[1].from, sections[1].to], ['2026-11-11', '2026-11-12']);
  assert.deepEqual(pending.map(request => request.id), ['u4']);
  assert.deepEqual(layoutSections(null, rows).pending.length, 4);
});

test('the reader\'s section is the last one starting at or above the message', () => {
  const sections = [{ index: 0 }, { index: 10 }, { index: 30 }];
  assert.equal(sectionAt(sections, 0), 0);
  assert.equal(sectionAt(sections, 29), 1);
  assert.equal(sectionAt(sections, 99), 2);
  assert.equal(sectionAt([], 5), -1);
});

test('date spans read naturally', () => {
  const now = new Date(2026, 10, 12);
  assert.equal(spanLabel('2026-11-12', '2026-11-12', now), new Date(2026, 10, 12).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }));
  assert.match(spanLabel('2026-11-11', '2026-11-12', now), /^11–/);
  assert.match(spanLabel('2026-10-30', '2026-11-02', now), / – /);
  assert.equal(dayLabel('2026-11-12', now), 'Today');
  assert.equal(dayLabel('', now), 'Undated');
});
