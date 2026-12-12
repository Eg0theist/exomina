import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { loadPhoneSession, savePhoneSession, phoneDraftKey } from '../src/phone-session.js';
import { toggleLift, FURTHER } from '../desktop/ambition.mjs';

const source = await readFile(new URL('../src/RemoteApp.jsx', import.meta.url), 'utf8');
const storageKey = device => 'exomina-phone-drafts-v1:' + device;
const LIMIT = 100000;
function sameText(actual, expected) {
  assert.equal(actual?.length, expected.length, 'full text length survives');
  assert.ok(actual === expected, 'full text is identical, without truncation or replacement');
}
function storageFixture() {
  const values = new Map();
  return {
    values, fail: false,
    getItem(key) { return values.get(key); },
    setItem(key, value) {
      if (this.fail) throw Object.assign(Error('Synthetic quota failure'), { name: 'QuotaExceededError' });
      values.set(key, value);
    }
  };
}
function section(start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, 'RemoteApp source markers exist: ' + start);
  return source.slice(from, to);
}

// Execute actual component handlers with controlled refs, state setters and API.
// This does not render React, open a phone or exercise a real storage quota.
function appFixture({ id = null, running = false, rejectSend = false } = {}) {
  const storage = storageFixture(), calls = [], notices = [];
  const context = {
    draft: '', draftSaved: true, busy: false, online: true, running,
    selected: { current: id }, drafts: { current: {} },
    sessionDevice: { current: 'synthetic-device' },
    state: { settings: { provider: 'synthetic-provider' } },
    chat: id ? { id, provider: 'synthetic-provider' } : null,
    followupMode: 'live', phoneDraftKey, savePhoneSession,
    tabStorage: () => storage,
    setDraft(value) { context.draft = value; },
    setDraftSaved(value) { context.draftSaved = value; },
    setNotice(value) { notices.push(value); },
    refresh: async () => {},
    remote: { current: { async invoke(method, payload) {
      calls.push({ method, ...payload });
      if (rejectSend) throw Error('Synthetic server refusal');
      return { conversationId: id || 'created-chat', followup: running };
    } } }
  };
  vm.createContext(context);
  // Read top-level message constants from the real component when present.
  // Before the fix there are none, and the original handlers need none.
  const constants = [...source.matchAll(/^const PHONE_MESSAGE_[A-Z_]+ = .*;$/gm)].map(match => match[0]).join('\n');
  vm.runInContext(constants + '\n' +
    section('  function persistDrafts() {', '  function clearLocal() {') + '\n' +
    section('  async function send() {', '  const questionSession =') +
    '\nglobalThis.change = changeDraft; globalThis.submit = send;', context);
  const button = source.match(/<button className="primary-button" disabled=\{([^}]+)\}>Send message<\/button>/);
  assert.ok(button, 'actual Send-button disabled expression exists');
  return {
    context, storage, calls, notices,
    change: value => context.change(value),
    send: () => context.submit(),
    reload: () => loadPhoneSession(storage, 'synthetic-device'),
    sendDisabled() {
      const tooLong = source.match(/^  const draftTooLong = .*;$/m)?.[0] || '';
      return vm.runInContext('(() => {' + tooLong + '\nreturn !!(' + button[1] + ');})()', context);
    }
  };
}

test('successful saves restore oversized text exactly, including legacy saved values and Unicode', () => {
  for (const text of [
    'x'.repeat(LIMIT + 1),
    toggleLift('x'.repeat(LIMIT), 'deeper'),
    '🔎'.repeat(50000) + '\nlast line\u0000\uD800',
    'x'.repeat(1000001)
  ]) {
    const storage = storageFixture();
    assert.equal(savePhoneSession(storage, 'device', 'chat', { chat: text }), true);
    sameText(loadPhoneSession(storage, 'device').drafts.chat, text);
    // Also recover the previous writer's unversioned schema directly.
    storage.setItem(storageKey('legacy'), JSON.stringify({ selectedId: 'chat', drafts: { chat: text } }));
    sameText(loadPhoneSession(storage, 'legacy').drafts.chat, text);
  }
});

test('actual changeDraft preserves direct paste, Aim higher, follow-up and note additions through reload', () => {
  for (const id of [null, 'existing-chat']) {
    const f = appFixture({ id }), base = 'x'.repeat(LIMIT);
    f.change(base + 'pasted text');
    sameText(f.reload().drafts[phoneDraftKey(id)], base + 'pasted text');
    f.change(base);
    f.change(value => toggleLift(value, 'deeper'));
    sameText(f.reload().drafts[phoneDraftKey(id)], toggleLift(base, 'deeper'));
    f.change(base);
    f.change(value => value + '\n\n' + FURTHER[0].text);
    sameText(f.reload().drafts[phoneDraftKey(id)], base + '\n\n' + FURTHER[0].text);
    f.change(base);
    f.change(value => value + '\n\n' + 'n'.repeat(LIMIT));
    sameText(f.reload().drafts[phoneDraftKey(id)], base + '\n\n' + 'n'.repeat(LIMIT));
    assert.equal(f.context.draftSaved, true);
  }
});

test('history still keeps 20 nonempty string drafts with the oversized selected draft retained', () => {
  const storage = storageFixture(), selected = 'x'.repeat(LIMIT + 1);
  const drafts = { selected, ...Object.fromEntries(Array.from({ length: 25 }, (_, i) => ['chat-' + i, 'Draft ' + i])), empty: '', invalid: 9 };
  assert.equal(savePhoneSession(storage, 'device', 'selected', drafts), true);
  const restored = loadPhoneSession(storage, 'device');
  assert.equal(restored.selectedId, 'selected');
  assert.equal(Object.keys(restored.drafts).length, 20);
  sameText(restored.drafts.selected, selected);
  assert.equal(restored.drafts['chat-5'], undefined);
  assert.equal(restored.drafts['chat-6'], 'Draft 6');
  assert.equal(Object.keys(restored.drafts).at(-1), 'selected');
  assert.equal(restored.drafts.empty, undefined);
  assert.equal(restored.drafts.invalid, undefined);
});

test('malformed storage and invalid keys or types retain existing defensive handling', () => {
  const storage = storageFixture();
  for (const raw of ['{', 'null', 'true', '[]']) {
    storage.setItem(storageKey('device'), raw);
    assert.deepEqual(loadPhoneSession(storage, 'device'), { selectedId: null, drafts: {} });
  }
  const validKey = 'a'.repeat(100), invalidKey = 'b'.repeat(101);
  storage.setItem(storageKey('device'), JSON.stringify({ selectedId: 'chat', drafts: { [validKey]: 'valid', [invalidKey]: 'ignored', chat: 42, nil: null } }));
  assert.deepEqual(loadPhoneSession(storage, 'device'), { selectedId: 'chat', drafts: { [validKey]: 'valid' } });
  assert.deepEqual(loadPhoneSession({ getItem() { throw Error('Unavailable'); } }, 'device'), { selectedId: null, drafts: {} });
  assert.equal(savePhoneSession(null, 'device', null, { $new: 'draft' }), false);
});

test('quota failure keeps full in-memory work and the previous stored checkpoint, then can recover', () => {
  const f = appFixture(), previous = 'Previous checkpoint', current = toggleLift('x'.repeat(LIMIT), 'deeper');
  f.change(previous);
  const checkpoint = f.storage.getItem(storageKey('synthetic-device'));
  f.storage.fail = true;
  f.change(current);
  assert.equal(f.context.draftSaved, false);
  sameText(f.context.draft, current);
  assert.equal(f.storage.getItem(storageKey('synthetic-device')), checkpoint);
  sameText(f.reload().drafts.$new, previous);
  f.storage.fail = false;
  f.change(value => value);
  assert.equal(f.context.draftSaved, true);
  sameText(f.reload().drafts.$new, current);
});

test('actual send blocks oversized text before dispatch in new, existing and running chats', async () => {
  for (const options of [{}, { id: 'existing-chat' }, { id: 'existing-chat', running: true }]) {
    for (const text of ['x'.repeat(LIMIT + 1), '🔎'.repeat(50000) + 'x']) {
      const f = appFixture(options);
      f.change(text);
      await assert.rejects(f.send(), /100,000/);
      assert.equal(f.calls.length, 0, 'no remote request or draft clearing');
      sameText(f.context.draft, text);
      sameText(f.context.drafts.current[phoneDraftKey(options.id)], text);
      sameText(f.reload().drafts[phoneDraftKey(options.id)], text);
      assert.equal(f.notices.length, 0);
    }
  }
});

test('actual send accepts the exact UTF-16 boundary and trims only as it already did', async () => {
  for (const text of ['x'.repeat(LIMIT), '🔎'.repeat(50000), ' \n' + 'x'.repeat(LIMIT) + '\n ']) {
    const f = appFixture();
    f.change(text);
    await f.send();
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].method, 'chat.send');
    sameText(f.calls[0].text, text.trim());
    assert.equal(f.context.selected.current, 'created-chat');
    assert.equal(f.context.draft, '');
    assert.deepEqual(f.reload(), { selectedId: 'created-chat', drafts: {} });
  }
});

test('a refused in-limit send preserves editable text and its saved copy', async () => {
  const f = appFixture({ id: 'existing-chat', rejectSend: true }), text = '  Keep this unsent request.  ';
  f.change(text);
  await assert.rejects(f.send(), /Synthetic server refusal/);
  assert.equal(f.calls.length, 1);
  assert.equal(f.context.selected.current, 'existing-chat');
  sameText(f.context.draft, text);
  sameText(f.reload().drafts['existing-chat'], text);
  assert.equal(f.notices.length, 0);
});

test('the actual Send-button condition blocks oversized text and re-enables after removing a lift', async () => {
  const f = appFixture(), base = 'x'.repeat(LIMIT);
  f.change(toggleLift(base, 'deeper'));
  assert.equal(f.sendDisabled(), true);
  f.change(value => toggleLift(value, 'deeper'));
  sameText(f.context.draft, base);
  assert.equal(f.sendDisabled(), false);
  await f.send();
  sameText(f.calls[0].text, base);
});

test('composer source preserves full paste and connects its editable oversize hint accessibly', () => {
  const textarea = source.match(/<textarea aria-label="Message"[\s\S]*?\/>/)?.[0];
  assert.ok(textarea, 'actual Message textarea exists');
  assert.doesNotMatch(textarea, /maxLength=/, 'native maxlength must not silently cut pasted input');
  assert.match(textarea, /onChange=\{e => changeDraft\(e.target.value\)\}/);
  assert.match(textarea, /aria-invalid=\{draftTooLong \|\| undefined\}/);
  assert.match(textarea, /aria-describedby=\{draftTooLong \? 'phone-message-size' : undefined\}/);
  assert.match(source, /draftTooLong && <p id="phone-message-size"[^>]*role="status">\{PHONE_MESSAGE_SIZE_HINT\}<\/p>/);
  assert.match(source, /PHONE_MESSAGE_SIZE_HINT = '.*100,000.*full draft stays editable/);
  // Persistence failure is a separate state, never implied by the size hint.
  assert.match(source, /draftSaved \? 'Draft kept in this phone tab, including after a reload\.' : 'Tab storage is unavailable\. Keep this page open to retain your draft\.'/);
});

test('empty input and an unloaded selected chat still do not dispatch', async () => {
  const empty = appFixture(); empty.change(' \n ');
  await empty.send(); assert.equal(empty.calls.length, 0);
  const loading = appFixture({ id: 'existing-chat' }); loading.context.chat = null; loading.change('Not loaded yet');
  await assert.rejects(loading.send(), /Wait for this conversation to load/);
  assert.equal(loading.calls.length, 0);
  sameText(loading.context.draft, 'Not loaded yet');
});
