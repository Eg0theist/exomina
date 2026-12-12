import test from 'node:test';
import assert from 'node:assert/strict';
import {Scratchpad} from '../desktop/scratchpad.mjs';

const bytesLimit = 8_192;
const chat = 'sample-reader';
const createdAt = '2025-01-06T12:00:00.000Z';
const sample = '\u6a39\ud83e\uddea\\\u0001\t" sample\n';

function fixture() {
  const store = {state: {}, save: async () => {}};
  return new Scratchpad({store, now: () => new Date(createdAt)});
}

async function add(pad, title, text, allowAI = true) {
  const note = await pad.create();
  return pad.update({...note, title, text, allowAI});
}

function apply(pad, notes, overview, groups = []) {
  const applied = {
    id: 'sample-plan', createdAt, overview, groups,
    sources: notes.map(({id, revision}) => ({id, revision}))
  };
  pad.data().organization = {applied};
  return applied;
}

const wrap = value => ({content: [{type: 'text', text: JSON.stringify(value)}]});
const encode = result => JSON.stringify(result);
const size = result => Buffer.byteLength(encode(result), 'utf8');

function page(pad, tool, args, reader = chat) {
  const result = pad.readTool(tool, reader, args);
  assert.ok(size(result) <= bytesLimit, tool + ' result bytes: ' + size(result));
  return JSON.parse(result.content[0].text);
}

function pages(read, follow) {
  const results = [];
  let args = {};
  do {
    const result = read(args);
    results.push(result);
    if (result.nextOffset !== null) {
      assert.ok(result.nextOffset > (args.offset ?? 0), 'page must advance');
    }
    args = {offset: result.nextOffset, ...follow(result)};
  } while (args.offset !== null);
  return results;
}

async function manyNotes(pad) {
  const notes = [];
  for (let index = 0; index < 48; index++) {
    const title = '\u6a39\ud83e\uddea\u0001"\\'.repeat(16) + index;
    notes.push(await add(pad, title, 'Row ' + index));
  }
  await add(pad, 'Private fixture', 'Excluded row', false);
  return notes;
}

test('fitting notebook read replies keep their serialized representation', async () => {
  const pad = fixture();
  const note = await add(pad, 'Small sample', sample);
  const applied = apply(pad, [note], 'Summary ' + sample);
  pad.data().organization.proposal = {...applied, id: 'sample-next'};

  for (const [tool, args, old] of [
    ['notes_list', {}, pad.readNotes(chat)],
    ['notes_read', {id: note.id}, pad.readNotes(chat, {id: note.id})],
    ['notes_overview', {}, pad.readOverview(chat)],
    ['notes_overview', {selection: 'proposal'}, pad.readOverview(chat, {selection: 'proposal'})]
  ]) {
    assert.ok(size(wrap(old)) <= bytesLimit);
    assert.equal(encode(pad.readTool(tool, chat, args)), encode(wrap(old)));
  }
});

test('notes_read pages recover exact text and preserve UTF-16 offsets', async () => {
  const pad = fixture();
  const text = sample.repeat(1800) + '\ud83e';
  const note = await add(pad, 'Long sample', text);
  const replies = pages(
    args => page(pad, 'notes_read', {id: note.id, limit: 16000, ...args}),
    value => ({revision: value.revision})
  );
  assert.ok(replies.length > 1);
  assert.equal(replies.map(value => value.text).join(''), text);
  let offset = 0;
  for (const value of replies) {
    const end = offset + value.text.length;
    assert.equal(value.text, text.slice(offset, end));
    assert.equal(value.nextOffset, end === text.length ? null : end);
    assert.equal(value.revision, note.revision);
    assert.equal(value.totalCharacters, text.length);
    offset = end;
  }
});

test('notes_read keeps a fitting reply at the wire limit and pages one byte over', async () => {
  const pad = fixture();
  let note = await add(pad, 'ASCII boundary', '');
  const args = {id: note.id, limit: 16000};
  const overhead = size(wrap(pad.readNotes(chat, args)));
  const budget = bytesLimit - overhead;
  const chars = budget - (String(budget).length - 1);
  note = await pad.update({...note, text: 'x'.repeat(chars)});
  const fitting = pad.readTool('notes_read', chat, args);
  assert.equal(size(fitting), bytesLimit);
  assert.equal(encode(fitting), encode(wrap(pad.readNotes(chat, args))));

  note = await pad.update({...note, text: note.text + 'x'});
  assert.equal(size(wrap(pad.readNotes(chat, args))), bytesLimit + 1);
  const first = page(pad, 'notes_read', args);
  assert.ok(first.nextOffset > 0);
  const end = page(pad, 'notes_read', {
    ...args, offset: first.nextOffset, revision: first.revision
  });
  assert.equal(end.nextOffset, null);
  assert.equal(first.text + end.text, note.text);
});

test('notes_overview shortens oversized body pages and keeps a small source list', async () => {
  const pad = fixture();
  const note = await add(pad, 'Sample source', 'Source excerpt');
  const groups = Array.from({length: 6}, (_, index) => ({
    title: 'Group ' + index,
    summary: '\u6a39"\\'.repeat(175),
    items: Array.from({length: 4}, (_, item) => ({
      id: 'item-' + index + '-' + item, noteId: note.id, noteTitle: note.title,
      title: '\u6a39'.repeat(60), summary: sample.repeat(26),
      quote: note.text, offset: 0
    }))
  }));
  apply(pad, [note], 'Projection sample', groups);
  const expected = pages(args => pad.readOverview(chat, {limit: 16000, ...args}),
    value => ({snapshot: value.snapshot}));

  const replies = pages(args => page(pad, 'notes_overview', {limit: 16000, ...args}),
    value => ({snapshot: value.snapshot}));
  assert.ok(replies.length > expected.length);
  assert.equal(replies.map(value => value.text).join(''),
    expected.map(value => value.text).join(''));
  for (const value of replies) {
    assert.deepEqual(value.sources, expected[0].sources);
    assert.equal(value.totalCharacters, expected[0].totalCharacters);
    assert.equal(value.snapshot, expected[0].snapshot);
  }
});

test('a separate Overview source stream restores the ordered revisions exactly', async () => {
  const pad = fixture();
  const notes = await manyNotes(pad);
  const applied = apply(pad, notes.slice(0, 1), 'Inventory sample');
  pad.data().organization.proposal = {...applied, id: 'sample-proposal'};
  const expected = pages(args => pad.readOverview(chat, {limit: 16000, ...args}),
    value => ({snapshot: value.snapshot}));
  const head = page(pad, 'notes_overview', {limit: 1});
  assert.equal(head.sources, undefined);
  assert.equal(head.sourceCount, notes.length);
  assert.equal(head.text, expected[0].text.slice(0, 1));
  assert.equal(head.nextOffset, 1);

  const textPages = pages(args => page(pad, 'notes_overview', {limit: 16000, ...args}),
    value => ({snapshot: value.snapshot}));
  assert.equal(textPages.map(value => value.text).join(''),
    expected.map(value => value.text).join(''));
  assert.ok(textPages.every(value => value.snapshot === head.snapshot));

  const readSources = args => page(pad, 'notes_overview', {
    part: 'sources', snapshot: head.snapshot, ...args
  });
  const sourcePages = pages(readSources, value => ({snapshot: value.snapshot}));
  assert.ok(sourcePages.length > 1);
  assert.ok(sourcePages.every(value => value.sourceCount === notes.length));
  assert.deepEqual(sourcePages.flatMap(value => value.sources), expected[0].sources);
  assert.throws(() => readSources({selection: 'proposal'}), /changed/);
  assert.throws(() => page(pad, 'notes_overview', {part: 'sources', offset: 1}), /snapshot/);
  await pad.update({...notes[1], allowAI: false});
  assert.throws(() => readSources({offset: sourcePages[0].nextOffset}), /changed/);
  assert.throws(() => page(pad, 'notes_overview', {
    snapshot: head.snapshot, offset: head.nextOffset
  }), /changed/);

  const current = page(pad, 'notes_overview', {part: 'sources'});
  assert.equal(current.sourceCount, notes.length - 1);
  assert.ok(!current.sources.some(row => row.id === notes[1].id));
});

test('notes_list pages keep note order and reject a stale or foreign snapshot', async () => {
  const pad = fixture();
  const notes = await manyNotes(pad);
  const expected = pad.readNotes(chat);
  const replies = pages(args => page(pad, 'notes_list', args),
    value => ({snapshot: value.snapshot}));
  assert.ok(replies.length > 1);
  assert.deepEqual(replies.flatMap(value => value.notes), expected);
  assert.ok(replies.every(value => value.total === notes.length));
  assert.throws(() => page(pad, 'notes_list', {offset: 1}), /snapshot/);

  const {snapshot, nextOffset: offset} = replies[0];
  assert.throws(() => page(pad, 'notes_list', {snapshot, offset}, 'other-reader'),
    /another chat/);
  await pad.update({...notes.at(-1), text: 'A newer row'});
  assert.throws(() => page(pad, 'notes_list', {snapshot, offset}), /changed/);
  assert.ok(Array.isArray(pad.readNotes(chat)), 'Feature inventory contract');
});

test('notebook read continuations respect revisions and task scope', async () => {
  const pad = fixture();
  let note = await add(pad, 'Shared sample', 'Selected text.\nWhole note.');
  const other = await add(pad, 'Shared second', 'Other note.');
  apply(pad, [note, other], 'Summary');
  const first = page(pad, 'notes_read', {id: note.id, limit: 14});
  note = await pad.update({...note, text: note.text + '\nNew edit.'});
  assert.throws(() => page(pad, 'notes_read', {
    id: note.id, offset: first.nextOffset, revision: first.revision
  }), /changed/);
  assert.equal(page(pad, 'notes_read', {
    id: note.id, offset: first.nextOffset
  }).text, note.text.slice(first.nextOffset));
  await pad.update({...other, allowAI: false});
  assert.throws(() => page(pad, 'notes_read', {id: other.id, offset: 1}), /private/);
  assert.throws(() => page(pad, 'notes_read', {}), /by its id/);

  const scoped = 'scoped-reader';
  pad.active = {job: {
    conversationId: scoped, noteId: note.id, title: note.title, goal: 'Selected text.'
  }};
  assert.deepEqual(page(pad, 'notes_list', {}, scoped).map(row => row.id), [note.id]);
  assert.equal(page(pad, 'notes_read', {id: note.id}, scoped).text, 'Selected text.');
  assert.throws(() => page(pad, 'notes_overview', {part: 'sources'}, scoped),
    /outside that scope/);
});

test('saved Overview text and source pages do not consult the refresh provider', () => {
  const pad = fixture();
  const note = {id: 'daily-example', title: 'Daily log', text: 'Source entry',
    allowAI: true, revision: 1};
  pad.data().notes = [note];
  const items = Array.from({length: 32}, (_, index) => ({
    id: 'example-' + index, noteId: note.id, noteTitle: note.title,
    title: 'Entry ' + index, summary: sample.repeat(29), quote: note.text, offset: 0
  }));
  const applied = apply(pad, [note], 'Daily overview', [
    {title: 'Daily entries', summary: 'Recent activity', items}
  ]);
  pad.data().organization.proposal = {...applied, id: 'daily-proposal',
    overview: 'Draft overview'};
  const providerCalls = [];
  pad.organizationProvider = () => {
    providerCalls.push('provider');
    throw Error('Synthetic provider list unavailable');
  };

  for (const selection of ['applied', 'proposal']) {
    const first = page(pad, 'notes_overview', {selection, limit: 16000});
    assert.ok(first.nextOffset > 0);
    assert.ok(first.text.startsWith(selection === 'applied' ? 'Daily' : 'Draft'));
    pad.organizer.refreshPending = true;
    pad.organizer.refreshState = 'waiting';
    pad.organizer.refreshMessage = 'Awaiting the next refresh.';
    const continuation = page(pad, 'notes_overview', {
      selection, offset: first.nextOffset, snapshot: first.snapshot, limit: 16000
    });
    assert.equal(continuation.snapshot, first.snapshot);
    assert.equal(continuation.refreshPending, true);
    assert.equal(continuation.refreshStatus, 'waiting');
    assert.equal(continuation.refreshMessage, 'Awaiting the next refresh.');
    const sources = page(pad, 'notes_overview', {
      selection, part: 'sources', snapshot: first.snapshot
    });
    assert.deepEqual(sources.sources.map(row => row.id), [note.id]);
  }
  assert.deepEqual(providerCalls, []);
});
