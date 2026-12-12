import test from 'node:test';
import assert from 'node:assert/strict';
import { chatSidebarSignature, sidebarSignature } from '../src/sidebar-signature.js';

const base = () => ({ id: 'a', title: 'Hello', archived: false, pinned: false, pinnedOrder: 2, updatedAt: '2026-01-01T00:00:00Z', private: false, startedBy: { name: 'Feat' }, messages: [{ role: 'user', content: 'hi' }] });

test('signature ignores message text and other unrendered fields', () => {
  const a = base(), b = { ...base(), messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'streaming…' }], guards: [1], provider: 'x', messagesLoaded: true };
  assert.equal(chatSidebarSignature(a), chatSidebarSignature(b));
  assert.equal(sidebarSignature([a]), sidebarSignature([b]));
});

test('signature changes when any rendered, sorted or filtered field changes', () => {
  const ref = sidebarSignature([base()]);
  for (const change of [{ id: 'b' }, { title: 'Other' }, { archived: true }, { pinned: true }, { pinnedOrder: 3 }, { updatedAt: '2026-01-02T00:00:00Z' }, { private: true }, { startedBy: { name: 'Other' } }, { startedBy: undefined }]) {
    assert.notEqual(sidebarSignature([{ ...base(), ...change }]), ref, JSON.stringify(change));
  }
});

test('signature is order and membership sensitive and treats missing flags as false', () => {
  const x = { ...base(), id: 'x' }, y = { ...base(), id: 'y' };
  assert.notEqual(sidebarSignature([x, y]), sidebarSignature([y, x]));
  assert.notEqual(sidebarSignature([x]), sidebarSignature([x, y]));
  assert.equal(chatSidebarSignature({ id: 'x' }), chatSidebarSignature({ id: 'x', archived: false, pinned: undefined }));
});
