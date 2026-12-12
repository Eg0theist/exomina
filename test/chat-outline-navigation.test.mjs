import test from 'node:test';
import assert from 'node:assert/strict';
import { findOutlineMatches, layoutSections, requestRows } from '../src/chat-outline.js';

const messages = [
  { id: 'intro', role: 'user', content: 'Start here' },
  { id: 'reply', role: 'assistant', content: 'Assistant-only phrase' },
  {
    id: 'request',
    role: 'user',
    content: `Overview\n${'Background information. '.repeat(12)}\nCheck\n  the café [v2].`,
  },
  { id: 'other', role: 'user', content: 'Check the café [v2] for the mobile view' },
  { id: 'other-reply', role: 'assistant', content: 'Done' },
  { id: 'pending', role: 'user', content: 'Check the café [v2] on Windows' },
];
const rows = requestRows(messages);
const outline = {
  sections: [
    { id: 'desktop-section', start: 'intro', title: 'Desktop review', topic: 'desktop' },
    { id: 'mobile-section', start: 'other', title: 'Mobile review', topic: 'mobile' },
  ],
  through: 'other',
};
const labels = new Map([['desktop', 'Windows app'], ['mobile', 'Mobile app']]);
const laid = layoutSections(outline, rows);

test('request matches use the full text and jump to each request rather than its section', () => {
  const matches = findOutlineMatches(laid, '  CHECK the CAFÉ [v2]  ');
  assert.deepEqual(matches.map(({ kind, id, index }) => [kind, id, index]), [
    ['request', 'pending', 5],
    ['request', 'other', 3],
    ['request', 'request', 2],
  ]);
  assert.equal(laid.sections[0].index, 0);
  assert.match(matches[2].text, /Check the café \[v2\]/);
  assert.equal(matches[2].context, 'Desktop review');
  for (const match of matches) assert.equal(messages[match.index].id, match.id);
  assert.deepEqual(findOutlineMatches(laid, 'Assistant-only phrase'), []);
  assert.deepEqual(findOutlineMatches(laid, '   '), []);
});

test('section title and topic label matches jump to the section start', () => {
  for (const query of [' desktop REVIEW ', 'WINDOWS APP']) {
    const matches = findOutlineMatches(laid, query, '', labels);
    assert.deepEqual(matches, [{
      kind: 'section', id: 'desktop-section', index: 0,
      text: 'Desktop review', context: 'Windows app',
    }]);
    assert.equal(messages[matches[0].index].id, 'intro');
  }
  assert.deepEqual(findOutlineMatches(laid, 'desktop review', 'mobile', labels), []);
});

test('a topic filter scopes request results and leaves untitled requests to All topics', () => {
  const matches = findOutlineMatches(laid, 'café [v2]', 'desktop', labels);
  assert.deepEqual(matches.map(match => match.index), [2]);
  assert.equal(messages[matches[0].index].id, 'request');
});

test('an entirely untitled chat can jump to an older request outside the recent list', () => {
  const untitled = [
    { id: 'old', role: 'user', content: 'First line\nFind this older request' },
    ...Array.from({ length: 65 }, (_, index) => ({
      id: `later-${index}`, role: 'user', content: 'Later request',
    })),
  ];
  const staleOutline = {
    sections: [{ id: 'missing-section', start: 'missing-request', title: 'Old section' }],
    through: 'old',
  };
  for (const outline of [null, staleOutline]) {
    const matches = findOutlineMatches(layoutSections(outline, requestRows(untitled)), 'older request');
    assert.equal(matches.length, 1);
    assert.equal(matches[0].kind, 'request');
    assert.equal(matches[0].context, 'Untitled request');
    assert.equal(untitled[matches[0].index].id, 'old');
  }
});

test('direct request matches come before section matches for the same query', () => {
  const matches = findOutlineMatches(laid, 'Windows', '', labels);
  assert.deepEqual(matches.map(({ kind, index }) => [kind, index]), [
    ['request', 5],
    ['section', 0],
  ]);
});
