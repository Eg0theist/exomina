import assert from 'node:assert/strict';
import test from 'node:test';
import { Scratchpad } from '../desktop/scratchpad.mjs';

const originalPreference = 'Use subject categories.';
const changedPreference = 'Separate entries marked ready for dispatch.';
const marker = 'Ready for dispatch.';
const markedSummary = 'Dispatch marker present.';
const provider = 'codex';

function modelReply(request) {
  const groups = new Map();
  function add(title, entry) {
    if (!groups.has(title)) groups.set(title, { title, summary: 'Fixture category.', entries: [] });
    groups.get(title).entries.push(entry);
  }
  function category(marked) {
    if (request.instructions !== changedPreference) return 'By subject';
    return marked ? 'Ready' : 'Other';
  }

  if (request.stage === 'outline') {
    for (const part of request.parts) {
      const marked = request.instructions === changedPreference && part.text.includes(marker);
      add(category(marked), {
        sourceId: part.id,
        title: part.title,
        summary: marked ? markedSummary : 'General entry.',
        quote: part.text.trim().slice(0, 80)
      });
    }
  } else {
    assert.equal(request.stage, 'group');
    for (const item of request.items) add(category(item.summary === markedSummary), item.id);
  }

  return { text: JSON.stringify({
    overview: 'Fixture overview.',
    groups: [...groups.values()].map(({ title, summary, entries }) => ({
      title, summary, [request.stage === 'outline' ? 'items' : 'itemIds']: entries
    }))
  }) };
}

function openPad(t, initial = {}) {
  const store = {
    state: structuredClone(initial),
    durable: structuredClone(initial),
    writes: 0,
    async save() {
      this.beforeSave?.(this.state);
      this.durable = structuredClone(this.state);
      this.writes++;
    }
  };
  const requests = [], cancelled = [];
  const pad = new Scratchpad({
    store,
    now: () => new Date('2026-01-01T12:00:00Z'),
    available: () => true,
    cancel: id => cancelled.push(id),
    choose: async request => {
      const { onStarted, cancelled: _isCancelled, ...input } = request;
      requests.push(structuredClone(input));
      onStarted('fixture-' + requests.length);
      return fixture.reply(request);
    }
  });
  pad.organizer.refreshDelay = 60_000;
  t.after(() => pad.close());

  const fixture = {
    store, pad, requests, cancelled,
    reply: modelReply,
    async add(title, text, allowAI = true) {
      return pad.update({ ...await pad.create(), title, text, allowAI });
    },
    async refresh(options) {
      await pad.organizer.refresh(options);
      await pad.organizer.pending;
    },
    async tick() {
      clearTimeout(pad.organizer.refreshTimer);
      pad.organizer.refreshTimer = null;
      const started = await pad.organizer.tick();
      if (started) await pad.organizer.pending;
      return started;
    }
  };
  return fixture;
}

async function fixture(t, { preference = originalPreference, firstText = 'Entry A. ' + marker } = {}) {
  const f = openPad(t);
  f.first = await f.add('Entry A', firstText);
  f.second = await f.add('Entry B', 'Entry B has a different subject.');
  f.private = await f.add('Private control', 'PRIVATE_FIXTURE_PAYLOAD', false);
  f.empty = await f.add('Empty control', '');
  await f.pad.organizer.prepare({ provider, instructions: preference });
  await f.pad.organizer.pending;
  await f.pad.organizer.apply({ id: f.pad.view().organization.proposal.id });
  f.requests.length = 0;
  return f;
}

function assertFullOutline(f, notes, preference, stages = ['outline']) {
  assert.deepEqual(f.requests.map(request => request.stage), stages);
  const parts = f.requests.flatMap(request => request.parts || []);
  assert.deepEqual(new Set(parts.map(part => part.noteId)), new Set(notes.map(note => note.id)));
  for (const note of notes) {
    assert.equal(parts.filter(part => part.noteId === note.id).map(part => part.text).join(''), note.text);
  }
  assert.ok(f.requests.every(request => request.instructions === preference));
  assert.ok(f.requests.every(request => !request.existingTopics?.length), 'old topic hints are excluded');
}

function assertCommitted(f, notes, preference) {
  const state = f.pad.data().organization, applied = state.applied;
  assert.equal(state.proposal, null);
  assert.equal(applied.instructions, preference);
  assert.deepEqual(new Map(applied.sources.map(source => [source.id, source.revision])),
    new Map(notes.map(note => [note.id, note.revision])));
  const byId = new Map(notes.map(note => [note.id, note]));
  const items = applied.groups.flatMap(group => group.items);
  assert.deepEqual(new Set(items.map(item => item.noteId)), new Set(byId.keys()));
  for (const item of items) {
    const note = byId.get(item.noteId);
    assert.equal(note.text.slice(item.offset, item.offset + item.quote.length), item.quote);
  }
  assert.deepEqual(f.store.durable.scratchpad.organization.applied, applied);
  return applied;
}

test('an unchanged preference preserves the plan, Undo and usage across explicit refreshes', async t => {
  const f = await fixture(t);
  const before = structuredClone(f.store.durable), writes = f.store.writes, used = f.pad.overviewUsed();
  await f.refresh({ provider, instructions: originalPreference });
  await f.refresh({ provider: 'claude' });
  assert.deepEqual(f.requests, []);
  assert.equal(f.store.writes, writes);
  assert.equal(f.pad.overviewUsed(), used);
  assert.deepEqual(f.store.durable, before);
});

test('an older plan without either preference field matches an empty preference after reopen', async t => {
  const f = await fixture(t, { preference: '' });
  const legacy = structuredClone(f.store.durable);
  delete legacy.scratchpad.organization.applied.instructions;
  delete legacy.scratchpad.organization.instructions;
  const reopened = openPad(t, legacy);
  await reopened.refresh({ provider });
  await reopened.refresh({ provider, instructions: '' });
  assert.deepEqual(reopened.requests, []);
  assert.equal(reopened.store.writes, 0);
  assert.deepEqual(reopened.store.durable, legacy);
});

test('an explicit preference change re-reads shared sources even when their revisions are unchanged', async t => {
  const f = await fixture(t);
  const notesBefore = structuredClone(f.pad.data().notes), previous = structuredClone(f.pad.data().organization.applied);
  const used = f.pad.overviewUsed();
  await f.refresh({ provider, instructions: changedPreference });
  assertFullOutline(f, [f.first, f.second], changedPreference);
  const applied = assertCommitted(f, [f.first, f.second], changedPreference);
  assert.deepEqual(applied.groups.find(group => group.title === 'Ready').items.map(item => item.noteId), [f.first.id]);
  assert.equal(f.pad.overviewUsed(), used + 1);
  assert.deepEqual(f.pad.data().notes, notesBefore);
  assert.deepEqual(f.store.durable.scratchpad.notes, notesBefore);
  assert.deepEqual(f.pad.data().organization.undo.applied, previous);
});

test('a simultaneous edit and preference change re-reads edited and unchanged sources', async t => {
  const f = await fixture(t);
  const edited = await f.pad.update({ ...f.second, text: 'Entry B revised. ' + marker });
  await f.refresh({ provider, instructions: changedPreference });
  assertFullOutline(f, [f.first, edited], changedPreference);
  const applied = assertCommitted(f, [f.first, edited], changedPreference);
  assert.deepEqual(applied.groups.map(group => group.title), ['Ready']);
});

test('clearing the preference explicitly re-reads sources under the default preference', async t => {
  const f = await fixture(t, { preference: changedPreference });
  await f.refresh({ provider, instructions: '' });
  assertFullOutline(f, [f.first, f.second], '');
  const applied = assertCommitted(f, [f.first, f.second], '');
  assert.deepEqual(applied.groups.map(group => group.title), ['By subject']);
});

test('manual refresh uses the configured preference after reopen', async t => {
  const f = await fixture(t);
  await f.pad.organizer.configure({ instructions: changedPreference });
  const reopened = openPad(t, f.store.durable);
  reopened.pad.organizer.start();
  assert.equal(await reopened.tick(), false);
  assert.deepEqual(reopened.requests, []);
  await reopened.refresh({ provider });
  assertFullOutline(reopened, [f.first, f.second], changedPreference);
  assertCommitted(reopened, [f.first, f.second], changedPreference);
});

test('configured preferences do not trigger idle work and take effect on the next shared edit', async t => {
  const f = await fixture(t);
  f.pad.organizer.start();
  await f.pad.organizer.configure({ instructions: changedPreference });
  assert.equal(await f.tick(), false);
  assert.deepEqual(f.requests, []);
  const added = await f.add('Entry D', 'Entry D just arrived.');
  assert.equal(await f.tick(), true);
  assertFullOutline(f, [f.first, f.second, added], changedPreference);
  assertCommitted(f, [f.first, f.second, added], changedPreference);
});

test('a later edit with the same preference still reuses the unchanged outline items', async t => {
  const f = await fixture(t);
  await f.refresh({ provider, instructions: changedPreference });
  const previous = f.pad.data().organization.applied;
  const oldItem = previous.groups.flatMap(group => group.items).find(item => item.noteId === f.first.id);
  f.requests.length = 0;
  const edited = await f.pad.update({ ...f.second, text: 'Entry B now has a new note.' });
  await f.refresh({ provider });
  assert.deepEqual(f.requests.map(request => request.stage), ['outline', 'group']);
  assert.deepEqual(f.requests[0].parts.map(part => [part.noteId, part.text]), [[edited.id, edited.text]]);
  assert.deepEqual(f.requests[1].existingTopics, previous.groups.map(group => group.title));
  const applied = assertCommitted(f, [f.first, edited], changedPreference);
  assert.deepEqual(applied.groups.flatMap(group => group.items).find(item => item.noteId === f.first.id), oldItem);
});

test('a preference change accounts for every part in a multi-packet notebook', async t => {
  const f = await fixture(t, { firstText: 'a'.repeat(24_100) + ' ' + marker });
  const used = f.pad.overviewUsed();
  await f.refresh({ provider, instructions: changedPreference });
  assertFullOutline(f, [f.first, f.second], changedPreference, ['outline', 'outline', 'group']);
  const applied = assertCommitted(f, [f.first, f.second], changedPreference);
  assert.equal(applied.groups.flatMap(group => group.items).length, 3);
  assert.equal(f.pad.overviewUsed(), used + 3);
});

test('a failed planning response keeps the old preference and lets an explicit retry re-read sources', async t => {
  const f = await fixture(t);
  const previous = structuredClone(f.pad.data().organization.applied);
  f.reply = () => { throw new Error('Fixture model interruption'); };
  await f.refresh({ provider, instructions: changedPreference });
  assert.deepEqual(f.store.durable.scratchpad.organization.applied, previous);
  assert.equal(f.store.durable.scratchpad.organization.instructions, originalPreference);
  assert.match(f.pad.view().organization.error, /Fixture model interruption/);
  f.requests.length = 0;
  f.reply = modelReply;
  await f.refresh({ provider, instructions: changedPreference });
  assertFullOutline(f, [f.first, f.second], changedPreference);
  assertCommitted(f, [f.first, f.second], changedPreference);
});

test('a rejected publication leaves the prior plan applied and a fresh process can retry', async t => {
  const f = await fixture(t);
  const previous = structuredClone(f.pad.data().organization.applied);
  f.store.beforeSave = state => {
    if (state.scratchpad.organization.applied.instructions === changedPreference) {
      throw new Error('Fixture rejection before publication');
    }
  };
  await f.refresh({ provider, instructions: changedPreference });
  assert.deepEqual(f.pad.data().organization.applied, previous);
  assert.deepEqual(f.store.durable.scratchpad.organization.applied, previous);
  assert.match(f.pad.view().organization.error, /Fixture rejection before publication/);
  const reopened = openPad(t, f.store.durable);
  await reopened.refresh({ provider, instructions: changedPreference });
  assertFullOutline(reopened, [f.first, f.second], changedPreference);
  assertCommitted(reopened, [f.first, f.second], changedPreference);
});

test('revocation during a preference change prevents publication and a retry uses eligible sources only', async t => {
  const f = await fixture(t);
  let entered, release;
  const requestStarted = new Promise(resolve => { entered = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  f.reply = async request => { entered(); await held; return modelReply(request); };
  await f.pad.organizer.refresh({ provider, instructions: changedPreference });
  const pending = f.pad.organizer.pending;
  await requestStarted;
  try {
    await f.pad.update({ ...f.first, allowAI: false });
  } finally {
    release();
  }
  await pending;
  assert.deepEqual(f.cancelled, ['fixture-1']);
  assert.equal(f.pad.view().organization.applied, null);
  assert.equal(f.store.durable.scratchpad.organization.applied, null);
  assert.equal(f.requests.length, 1);
  f.requests.length = 0;
  f.reply = modelReply;
  await f.refresh({ provider, instructions: changedPreference });
  assertFullOutline(f, [f.second], changedPreference);
  assertCommitted(f, [f.second], changedPreference);
});

test('Undo restores the prior plan, pauses idle work and allows a later explicit refresh', async t => {
  const f = await fixture(t);
  const previous = structuredClone(f.pad.data().organization.applied);
  await f.refresh({ provider, instructions: changedPreference });
  await f.pad.organizer.undo();
  assert.deepEqual(f.store.durable.scratchpad.organization.applied, previous);
  const reopened = openPad(t, f.store.durable);
  reopened.pad.organizer.start();
  assert.equal(reopened.pad.view().organization.refreshStatus, 'paused');
  assert.equal(await reopened.tick(), false);
  assert.deepEqual(reopened.requests, []);
  await reopened.refresh({ provider });
  assertFullOutline(reopened, [f.first, f.second], changedPreference);
  assertCommitted(reopened, [f.first, f.second], changedPreference);
});
