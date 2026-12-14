import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {MemoryStore} from '../desktop/note-store.mjs';
import {OutcomeMarks} from '../desktop/outcome-marks.mjs';
import {planSharedContext, rememberSharedContext} from '../desktop/shared-context.mjs';
import {deliveredEntries} from './support/memory-freshness-cases.mjs';

const at = '2026-03-10T12:00:00Z';
const first = 'Quartz build ab12cd34 installed.';
const second = 'Quartz build cd34ef56 installed.';
const observed = {
  id: 'check', at, kind: 'update_installed', status: 'verified',
  subject: 'installed build ab12cd34', observed: {buildId: 'ab12cd34'},
};
const reported = 'reported; no Exomina check';

async function fixture(t, source = () => [observed]) {
  const dir = await mkdtemp(path.join(tmpdir(), 'exomina-assessment-'));
  const store = new MemoryStore(dir);
  const peer = new MemoryStore(dir);
  t.after(async () => {
    store.close();
    peer.close();
    await rm(dir, {recursive: true, force: true});
  });
  for (const memory of [store, peer]) {
    memory.setOutcomeSource(source);
    await memory.init();
  }
  return {store, peer};
}

async function recall(store) {
  const result = await store.call('memory_recall', {query: 'Quartz'});
  assert.equal(result.isError, false);
  assert.ok(Buffer.byteLength(result.content[0].text) <= 8192);
  return JSON.parse(result.content[0].text).results;
}

test('rotating an earlier chat refreshes recall, review and resumed prompt evidence', async t => {
  const conversations = [{id: 'active'}, {id: 'other'}];
  const outcomes = new OutcomeMarks({
    store: {state: {conversations}},
    save: async () => {},
    evaluate: () => ({decision: 'allow'}),
    now: () => new Date(at),
    updater: () => ({installed: {id: 'ab12cd34'}}),
  });
  const record = (chat, buildId) => outcomes.call({
    action: 'check', kind: 'update_installed', buildId,
  }, chat);
  const {mark: oldest} = await record('active', 'ab12cd34');
  for (let i = 0; i < 99; i++) {
    await record('active', 'ef56789a');
  }
  await record('other', 'ef56789a');
  const source = () => conversations.flatMap(chat => chat.outcomeMarks);
  const {store, peer} = await fixture(t, source);
  await store.note(first, {id: 'one', createdAt: at});
  await store.note(second, {id: 'two', createdAt: at});
  for (let i = 0; i < 6; i++) {
    await store.note('Recent filler ' + i, {createdAt: at});
  }
  const originals = await store.list();
  const chat = {};
  const options = {mode: 'relevant', query: 'Quartz'};
  const plan = async () => {
    const context = await store.turnContext(options);
    return planSharedContext(chat, 'local', 'session', context.parts, context);
  };
  const before = source();
  const initial = await plan();
  const [unconfirmed, confirmed] = deliveredEntries(initial.text);
  assert.equal(unconfirmed.check, reported);
  assert.match(confirmed.check, /^Exomina-verified/);
  const session = {selection: {provider: 'local'}, sessionId: 'session'};
  rememberSharedContext(chat, 'local', initial, session, false);

  const {mark: added} = await record('active', 'cd34ef56');
  assert.equal(added.status, 'contradicted');
  const after = source();
  assert.equal(after.length, before.length);
  assert.equal(after.at(-1).id, before.at(-1).id);
  assert.ok(!after.some(mark => mark.id === oldest.id));

  const next = await plan();
  const current = deliveredEntries((await peer.brief(options)).relevant);
  assert.match(current[0].check, /^Contradicted/);
  assert.equal(current[1].check, reported);
  assert.deepEqual(deliveredEntries(next.text).map(row => [row.id, row.check]),
    current.map(row => [row.id, row.check]));
  rememberSharedContext(chat, 'local', next, session, false);
  assert.deepEqual((await plan()).skipped, ['memory', 'memoryRelevant']);
  const rows = await recall(store);
  assert.deepEqual(rows, await recall(peer));
  assert.equal(rows[0].assessment.evidence[0].markId, added.id);
  assert.deepEqual(rows[1].assessment.evidence, []);
  assert.deepEqual(await store.quality('Quartz'), await peer.quality('Quartz'));
  assert.deepEqual(await store.list(), originals);
});

test('syncing only a note time refreshes evidence across connections and keeps summaries',
  async t => {
    const {store, peer} = await fixture(t);
    await store.note(first, {id: 'one', createdAt: at});
    await store.note('Other source.', {id: 'two', createdAt: at});
    const pending = JSON.parse((await store.run(['nap'])).text);
    const summary = 'Synthetic summary';
    const saved = await store.run(['nap', pending.range, summary, pending.version]);
    assert.equal(saved.error, false);
    assert.match((await recall(store))[0].assessment.check, /^Exomina-verified/);
    const before = store.meta();
    const earlier = '2026-03-10T11:00:00Z';
    const update = {id: 'one', text: first, createdAt: earlier};
    await peer.applySyncedNote(update);

    const [row] = await recall(store);
    assert.equal(row.date, earlier);
    assert.equal(row.assessment.check, reported);
    assert.equal(row.assessment.relations[0].kind, 'observation');
    assert.deepEqual([row], await recall(peer));
    assert.equal(store.appendedSince(before), null);
    const zoom = JSON.parse((await store.run(['zoom', pending.range])).text);
    assert.equal(zoom.summary, summary);
    const revision = store.meta().revision;
    await peer.applySyncedNote(update);
    assert.equal(store.meta().revision, revision);
    await store.applySyncedNote({...update, createdAt: at});
    assert.match((await recall(store))[0].assessment.check, /^Exomina-verified/);
  });

test('review does not attach a concurrent replacement’s check to older text', async t => {
  const {store, peer} = await fixture(t);
  await store.note(second, {id: 'entry', createdAt: at});
  const select = store.recallRows.bind(store);
  const selection = t.mock.method(store, 'recallRows', (...args) => {
    const rows = select(...args);
    peer.db.prepare('UPDATE notes SET text=? WHERE id=?').run(first, 'entry');
    return rows;
  });
  const [before] = (await store.quality('Quartz')).notes;
  selection.mock.restore();
  assert.equal(before.text, second);
  assert.equal(before.assessment.check, reported);
  const [after] = (await store.quality('Quartz')).notes;
  assert.equal(after.text, first);
  assert.match(after.assessment.check, /^Exomina-verified/);
});

test('each projection samples the receipt source once across all selected notes', async t => {
  const source = t.mock.fn(() => [observed]);
  const {store} = await fixture(t, source);
  await store.note(first, {id: 'one', createdAt: at});
  await store.note(second, {id: 'two', createdAt: at});
  const counts = [];
  for (const read of [
    () => store.brief({query: 'Quartz'}), () => recall(store),
    () => store.quality('Quartz'), () => store.quality(),
  ]) {
    source.mock.resetCalls();
    await read();
    counts.push(source.mock.callCount());
  }
  assert.deepEqual(counts, [1, 1, 1, 1]);
});

test('reusing the assessment depends on receipt contents, including observed identity', async t => {
  const mark = structuredClone(observed);
  const marks = [mark];
  const {store} = await fixture(t, () => structuredClone(marks));
  await store.note(first, {id: 'one', createdAt: at});
  const cached = store.assessment();
  assert.equal(cached.get('one').claim, 'checked');
  assert.equal(store.assessment(), cached);
  mark.observed.buildId = 'ab12cd35';
  assert.equal((await recall(store))[0].assessment.check, reported);
  mark.status = 'contradicted';
  assert.match((await recall(store))[0].assessment.check, /^Contradicted/);
});

test('a concurrent append cannot hide a changed check on a recent note', async t => {
  const marks = [observed, {...observed, id: 'tail', kind: 'file'}];
  const {store} = await fixture(t, () => marks);
  const chat = {};
  const plan = async () => {
    const context = await store.turnContext({mode: 'relevant', query: 'Quartz'});
    return planSharedContext(chat, 'local', 'session', context.parts, context);
  };
  const remember = turn => rememberSharedContext(chat, 'local', turn,
    {selection: {provider: 'local'}, sessionId: 'session'}, false);
  await store.note(first, {id: 'one', createdAt: at});
  const initial = await plan();
  assert.match(initial.text, /Exomina-verified/);
  remember(initial);

  await store.note('An ordinary addition.', {id: 'two', createdAt: at});
  const addition = await plan();
  assert.deepEqual(addition.partial, ['memory']);
  assert.match(addition.text, /An ordinary addition/);
  assert.doesNotMatch(addition.text, /ab12cd34/);
  remember(addition);

  marks[0] = {...observed, id: 'replacement', status: 'contradicted'};
  await store.note('A simultaneous addition.', {id: 'three', createdAt: at});
  const corrected = await plan();
  assert.match(corrected.text, /Contradicted by an Exomina check/);
  assert.match(corrected.text, /A simultaneous addition/);
  assert.doesNotMatch(corrected.text, /everything shown earlier still applies/);
  assert.equal((await plan()).text, corrected.text, 'unsent evidence must be retried');
  remember(corrected);
  assert.deepEqual((await plan()).skipped, ['memory', 'memoryRelevant']);
});

test('chronological turns keep the wake payload and their ordinary append updates', async t => {
  const {store} = await fixture(t);
  await store.note(first, {id: 'one', createdAt: at});
  const options = {mode: 'chronological', query: 'Quartz'};
  const before = await store.turnContext(options);
  assert.deepEqual(Object.keys(before.parts), ['memory']);
  assert.ok(before.parts.memory.endsWith((await store.run(['wake'])).text + '\n'));
  await store.note(second, {id: 'two', createdAt: at});
  const after = await store.turnContext(options);
  const text = after.delta('memory', before.versions.memory);
  assert.match(text, /cd34ef56/);
  assert.doesNotMatch(text, /ab12cd34/);
  assert.equal(after.delta('archive', before.versions.memory), null);
});

test('refreshing recent evidence retains additions older than the six recent slots', async t => {
  const {store} = await fixture(t);
  const options = {mode: 'relevant', query: 'Unrelated'};
  await store.note('Start of the session.', {id: 'start', createdAt: at});
  const before = await store.turnContext(options);
  for (let i = 0; i < 8; i++) {
    await store.note('Batch item ' + i, {id: 'item-' + i, createdAt: at});
  }
  await store.note(first, {id: 'last', createdAt: at});
  const after = await store.turnContext(options);
  const text = after.delta('memory', before.versions.memory) ?? after.parts.memory;
  assert.match(text, /Exomina-verified/);
  assert.equal(text.match(/Quartz build/g).length, 1);
  assert.deepEqual(text.match(/Batch item \d/g).sort(),
    Array.from({length: 8}, (_, i) => 'Batch item ' + i));
});
