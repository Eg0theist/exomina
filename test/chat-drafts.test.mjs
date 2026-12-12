import test from 'node:test';
import assert from 'node:assert/strict';
import { createDraftStore, updateDraft, restoreDraft, moveDraft } from '../src/chat-drafts.js';

test('drafts keep separate text for existing chats and the unsent new chat', () => {
  let drafts = updateDraft({}, 'a', 'Half a message');
  drafts = updateDraft(drafts, 'b', 'Another draft');
  drafts = updateDraft(drafts, 'new', 'A new conversation');
  drafts = updateDraft(drafts, 'a', current => current + ' continued');
  assert.deepEqual(drafts, { a: 'Half a message continued', b: 'Another draft', new: 'A new conversation' });
  drafts = updateDraft(drafts, 'b', '');
  assert.equal(drafts.a, 'Half a message continued');
  assert.equal(drafts.new, 'A new conversation');
  assert.equal(drafts.b, undefined);
});

test('a failed background send restores to its original chat and preserves newer typing', () => {
  const drafts = restoreDraft({ a: 'Typed while sending', b: 'Current chat' }, 'a', 'Unsent message');
  assert.equal(drafts.a, 'Unsent message\n\nTyped while sending');
  assert.equal(drafts.b, 'Current chat');
  assert.deepEqual(restoreDraft(drafts, 'b', 'Current chat'), drafts);
});

test('typing during new-chat creation moves to the confirmed chat or returns on failure', () => {
  const drafts = { 'pending-1': 'Next thought', new: 'Another new draft', other: 'Elsewhere' };
  assert.deepEqual(moveDraft(drafts, 'pending-1', 'confirmed'), { confirmed: 'Next thought', new: 'Another new draft', other: 'Elsewhere' });
  assert.deepEqual(restoreDraft(moveDraft(drafts, 'pending-1', 'new'), 'new', 'Failed first message'), { new: 'Failed first message\n\nNext thought\n\nAnother new draft', other: 'Elsewhere' });
  assert.equal(drafts['pending-1'], 'Next thought');
});

test('draft subscriptions publish synchronously only to changed chats and unsubscribe cleanly', () => {
  const store = createDraftStore(), observed = [], other = [];
  const stop = store.subscribe('a', () => observed.push(store.get('a')));
  store.subscribe('b', () => other.push(store.get('b')));
  store.update(previous => updateDraft(previous, 'a', 'First'));
  store.update(previous => updateDraft(previous, 'a', 'First'));
  store.update(previous => updateDraft(previous, 'b', 'Elsewhere'));
  assert.deepEqual(observed, ['First']);
  assert.deepEqual(other, ['Elsewhere']);
  store.update(previous => restoreDraft(previous, 'a', 'Failed message'));
  assert.equal(store.get('a'), 'Failed message\n\nFirst');
  store.update(previous => moveDraft(previous, 'a', 'b'));
  assert.equal(store.get('a'), '');
  assert.equal(store.get('b'), 'Failed message\n\nFirst\n\nElsewhere');
  stop();
  store.update(previous => updateDraft(previous, 'a', 'After unmount'));
  assert.deepEqual(observed, ['First', 'Failed message\n\nFirst', '']);
});

test('moving identical drafts preserves the input snapshot, including frozen state', () => {
  for (const freeze of [value => value, Object.freeze]) {
    const drafts = freeze({ pending: 'Next thought', confirmed: 'Next thought', other: 'Elsewhere' });
    const moved = moveDraft(drafts, 'pending', 'confirmed');
    assert.notEqual(moved, drafts);
    assert.deepEqual(drafts, { pending: 'Next thought', confirmed: 'Next thought', other: 'Elsewhere' });
    assert.deepEqual(moved, { confirmed: 'Next thought', other: 'Elsewhere' });
  }
});

test('identical transfers notify the source editor once and leave unchanged editors quiet', () => {
  const store = createDraftStore();
  const initial = { pending: 'Next thought', confirmed: 'Next thought', other: 'Elsewhere' };
  store.update(initial);
  const source = [], destination = [], unrelated = [];
  store.subscribe('pending', () => source.push([store.get('pending'), store.get('confirmed')]));
  store.subscribe('confirmed', () => destination.push(store.get('confirmed')));
  store.subscribe('other', () => unrelated.push(store.get('other')));

  store.update(previous => moveDraft(previous, 'pending', 'confirmed'));
  assert.equal(store.get('pending'), '');
  assert.equal(store.get('confirmed'), 'Next thought');
  assert.deepEqual(source, [['', 'Next thought']]);
  assert.deepEqual(destination, []);
  assert.deepEqual(unrelated, []);
  assert.equal(initial.pending, 'Next thought');

  // Repeating a completed transfer is a no-op.
  store.update(previous => moveDraft(previous, 'pending', 'confirmed'));
  assert.deepEqual(source, [['', 'Next thought']]);
});

test('moves to empty and different destinations preserve frozen input and merge order', () => {
  for (const [target, expected] of [
    [undefined, 'Next thought'], ['', 'Next thought'], ['  ', 'Next thought'],
    ['Already typing', 'Next thought\n\nAlready typing'],
  ]) {
    const drafts = Object.freeze({ pending: 'Next thought', confirmed: target, other: 'Elsewhere' });
    const moved = moveDraft(drafts, 'pending', 'confirmed');
    assert.deepEqual(drafts, { pending: 'Next thought', confirmed: target, other: 'Elsewhere' });
    assert.deepEqual(moved, { confirmed: expected, other: 'Elsewhere' });
  }
});

test('self transfers and missing or empty sources preserve snapshot identity', () => {
  const drafts = Object.freeze({ a: 'Keep me', empty: '' });
  assert.equal(moveDraft(drafts, 'a', 'a'), drafts);
  assert.equal(moveDraft(drafts, 'missing', 'a'), drafts);
  assert.equal(moveDraft(drafts, 'empty', 'a'), drafts);
});

test('failed-send restoration deduplicates identical follow-ups without mutating pending state', () => {
  const drafts = Object.freeze({ pending: 'Next thought', new: 'Next thought', other: 'Elsewhere' });
  const restored = restoreDraft(moveDraft(drafts, 'pending', 'new'), 'new', 'Failed first message');
  assert.deepEqual(restored, { new: 'Failed first message\n\nNext thought', other: 'Elsewhere' });
  assert.deepEqual(drafts, { pending: 'Next thought', new: 'Next thought', other: 'Elsewhere' });
});
