import test from 'node:test';
import assert from 'node:assert/strict';
import { patchConversations, shallowSame } from '../src/patch-conversations.js';

const state = () => ({ other: 1, conversations: [{ id: 'a', n: 1 }, { id: 'b', n: 2 }] });

test('returns the same state object when update returns the same chat', () => {
  const previous = state();
  assert.equal(patchConversations(previous, 'a', chat => chat), previous);
});

test('returns the same state object when the target id is absent', () => {
  const previous = state();
  let called = false;
  assert.equal(patchConversations(previous, 'zzz', chat => { called = true; return chat; }), previous);
  assert.equal(called, false);
});

test('changed chat produces new state and list, other chats keep identity', () => {
  const previous = state();
  const next = patchConversations(previous, 'a', chat => ({ ...chat, n: 9 }));
  assert.notEqual(next, previous);
  assert.deepEqual(next.conversations[0], { id: 'a', n: 9 });
  assert.equal(next.conversations[1], previous.conversations[1]);
  assert.equal(next.other, 1);
});

test('finish post-processing can change or keep the chat', () => {
  const previous = state();
  assert.equal(patchConversations(previous, 'a', chat => chat, chat => chat), previous);
  const next = patchConversations(previous, 'a', chat => chat, chat => ({ ...chat, compact: true }));
  assert.equal(next.conversations[0].compact, true);
});

test('shallowSame compares own values by identity', () => {
  const m = { x: 1 };
  assert.ok(shallowSame({ a: m, b: 2 }, { a: m, b: 2 }));
  assert.ok(!shallowSame({ a: m }, { a: { x: 1 } }));
  assert.ok(!shallowSame({ a: 1 }, { a: 1, b: 2 }));
});

// The path a streamed chunk takes for a chat that is not on screen: App keeps such a chat as a
// summary without messages, applies the chunk, then summarises again.
const { conversationSummary } = await import('../desktop/library-view.mjs');
const { sameSummary } = await import('../src/patch-conversations.js');
const streamChunk = text => chat => { const messages = [...(chat.messages || [])]; let index = messages.length - 1; if (messages[index]?.role !== 'assistant') { messages.push({ role: 'assistant', content: '' }); index = messages.length - 1; } messages[index] = { ...messages[index], content: messages[index].content + text }; return { ...chat, messages }; };

test('a streamed chunk for a chat held only as a summary leaves the window state untouched', () => {
  const background = conversationSummary({ id: 'desk-run', title: 'Desk run', updatedAt: '2026-11-22T17:12:00Z', messages: [{ role: 'user', content: 'go' }] });
  const previous = { libraryCompact: true, conversations: [{ id: 'open', messages: [{ role: 'user', content: 'hi' }] }, background] };
  let state = previous;
  for (let chunk = 0; chunk < 50; chunk++) state = patchConversations(state, 'desk-run', streamChunk('more text '), next => conversationSummary(next));
  assert.equal(state, previous, 'fifty chunks cause no new state, so nothing redraws');
  assert.equal(state.conversations[1], background);
  assert.deepEqual(state.conversations[1].messages, []);
});

test('a real change to a summarised chat, and any chunk for the open chat, still update the window', () => {
  const background = conversationSummary({ id: 'desk-run', title: 'Desk run', messages: [] });
  const previous = { libraryCompact: true, conversations: [{ id: 'open', messages: [] }, background] };
  const retitled = patchConversations(previous, 'desk-run', chat => ({ ...chat, title: 'Renamed' }), next => conversationSummary(next));
  assert.notEqual(retitled, previous);
  assert.equal(retitled.conversations[1].title, 'Renamed');
  const streamed = patchConversations(previous, 'open', streamChunk('hello'));
  assert.notEqual(streamed, previous);
  assert.equal(streamed.conversations[0].messages[0].content, 'hello');
  assert.equal(sameSummary(background, { ...background, messages: [] }), true);
  assert.equal(sameSummary(background, { ...background, messages: [], provider: 'codex' }), false);
  assert.equal(sameSummary({ id: 'open', messages: [] }, { id: 'open', messages: [] }), false, 'a loaded chat is never treated as an unchanged summary');
});
