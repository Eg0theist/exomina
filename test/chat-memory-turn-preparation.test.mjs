import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {ChatMemoryTree} from '../desktop/chat-memory-tree.mjs';
import {ChatMemoryService} from '../desktop/chat-memory-service.mjs';
import {chatMemoryPrompt, formatChatView} from '../desktop/chat-memory-context.mjs';
import {realtimeConversationContext} from '../desktop/realtime-voice-context.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

const turnBytes = 128000;

async function fixture(t, {treeOptions, ...options} = {}) {
  let service;
  const dir = await temporaryDirectory(t, 'exomina-turn-memory-', {
    dispose: () => service.close(),
  });
  const tree = new ChatMemoryTree(dir, treeOptions);
  service = new ChatMemoryService({tree, ...options});
  return {tree, service};
}

function source(id, text, date = null) {
  return {key: 'source-' + id, role: 'user', kind: 'message', text, date};
}

test('fitting preparation counts flattened Unicode and day markers exactly', async t => {
  const {tree, service} = await fixture(t);
  const localNoon = day => new Date(2026, 0, day, 12).toISOString();
  const dates = [localNoon(1), null, localNoon(1), localNoon(2)];
  const markers = ['(2026-01-01) ', '', '', '(2026-01-02) '];
  const count = 320;
  const entries = Array.from({length: count}, (_, id) => {
    return source(id, 'Unicode 界 🌒\r\n\nsegment ', dates[id]);
  });
  const lines = entries.map((_, id) => {
    return `${id}+1|${markers[id] ?? ''}[user/message] Unicode 界 🌒 segment `;
  });
  const remaining = turnBytes - Buffer.byteLength('<chat>\n' + lines.join('\n') + '\n</chat>\n');
  const each = Math.floor(remaining / count);
  for (let id = 0; id < count; id++) {
    const padding = 'x'.repeat(each + Number(id < remaining % count));
    entries[id].text += padding;
    lines[id] += padding;
  }
  await tree.sync('fitting', entries);
  // Raw tree size cannot determine whether the one-line prompt fits.
  assert.ok((await tree.stats('fitting')).viewBytes > turnBytes);
  const plan = await service.prepare({id: 'fitting', messages: []});
  const expected = '<chat>\n' + lines.join('\n') + '\n</chat>\n';
  assert.equal(Buffer.byteLength(expected), turnBytes);
  assert.equal(plan.usable, true);
  assert.equal(plan.bytes, turnBytes);
  assert.equal(plan.text, expected);
  const prompt = chatMemoryPrompt({prompt: 'Prefix\nTail', stableContext: 'Prefix\n',
    memoryPlan: plan});
  assert.equal(prompt.prompt, 'Prefix\n' + expected + 'Tail');
  assert.equal(prompt.promptBlocks.map(block => block.text).join(''), prompt.prompt);
});

test('overflow stops a streaming formatter and releases its row iterator', () => {
  let closed = false;
  function* entries() {
    try {
      const row = {id: 0, count: 1, text: ''};
      const fixed = Buffer.byteLength('<chat>\n0+1|\n</chat>\n');
      row.text = 'a'.repeat(turnBytes - fixed + 1);
      yield row;
      assert.fail('The row after the overflow must not be read');
    } finally {
      closed = true;
    }
  }
  const plan = formatChatView({entries: entries()});
  assert.equal(closed, true);
  assert.equal(plan.usable, false);
  assert.equal(plan.text, '');
  assert.deepEqual(plan.lines, []);
});

test('overflow preserves the text fallback, recall boundary, and complete voice view', async t => {
  const total = 400;
  const olderId = total - 40;
  const hits = [
    {id: olderId + 1, role: 'user', snippet: 'from the recent window'},
    {id: olderId, role: 'user', snippet: 'from the earlier window'},
  ];
  const search = {find: () => ({results: hits}), touch() {}, async close() {}};
  const {tree, service} = await fixture(t, {search});
  const chat = {id: 'overflow', title: 'Synthetic chat', messages: []};
  const sources = Array.from({length: total}, (_, id) => {
    return source(id, `Source ${id} ` + '界🌒'.repeat(60));
  });
  await tree.sync(chat.id, sources);
  const full = await tree.view(chat.id);
  const baselineVoice = realtimeConversationContext({chat, memoryPlan: {view: full}});
  assert.equal(full.entries.length, total);
  assert.match(baselineVoice, /Source 399/);

  const plan = await service.prepare(chat);
  assert.equal(plan.usable, false);
  assert.equal(plan.text.length, 0);
  assert.equal(plan.lines.length, 0);
  assert.equal(plan.view.total, total);
  const prompt = chatMemoryPrompt({prompt: 'Stable\n', stableContext: 'Stable\n',
    memoryPlan: plan});
  assert.deepEqual(prompt, {
    prompt: 'Stable\nChat memory is still preparing its bounded view. '
      + 'The following recent-message handoff is a preview; '
      + 'use conversation_read/search or conversation_zoom for originals.\n',
    treeViewBytes: null,
  });
  const recall = service.recall(chat, [{role: 'user', content: 'Check artifact_v2.'}], plan.view);
  assert.match(recall, /from the earlier window/);
  assert.doesNotMatch(recall, /from the recent window/);
  const readFullView = t.mock.method(tree, 'view');
  const voice = await service.prepare(chat, {voice: true});
  assert.equal(realtimeConversationContext({chat, memoryPlan: voice}), baselineVoice);
  assert.equal(readFullView.mock.callCount(), 0, 'voice needs summary text, not the full tree view');

  assert.deepEqual(await tree.view(chat.id), full);
  assert.equal((await tree.audit(chat.id)).valid, true);
  assert.equal((await tree.zoom(chat.id, 399)).text, sources[399].text);
});

test('voice summaries preserve joined ranges, pending leaves and short middle text on reopen', async t => {
  const {tree, service} = await fixture(t, {treeOptions: {turnHigh: 6000, turnLow: 3000}});
  const chat = {id: 'mixed-voice', title: 'Mixed synthetic chat', messages: []};
  const sources = Array.from({length: 64}, (_, id) => source(id, 'Full range ' + 'x'.repeat(350)));
  sources[0].text = 'Start\0following text 🌒';
  sources[1].text = 'Next line\r\npassword=voice-fixture-placeholder\nEnd of summary.';
  sources[26].text = 'Separate range ' + 'x'.repeat(477);
  sources[27].text = 'Middle detail.';
  sources[63].text = 'Pending original '.repeat(60);
  await tree.sync(chat.id, sources);
  const full = await tree.view(chat.id);
  assert.equal(full.entries[0].count, 2);
  assert.equal(full.entries.at(-1).pending, true);
  const expected = realtimeConversationContext({chat, memoryPlan: {view: full}});
  assert.match(expected, /0\+2\|[^\n]*Start\0following text 🌒/);
  assert.match(expected, /27\+1\|\[user\/message\] Middle detail/);
  assert.match(expected, /63\+1\|\[Summary pending/);
  assert.match(expected, /\[credential redacted\]/);
  assert.match(expected, /Some memory ranges omitted/);
  assert.doesNotMatch(expected, /voice-fixture-placeholder|Pending original/);

  await tree.close();
  const voice = await service.prepare(chat, {voice: true});
  assert.equal(realtimeConversationContext({chat, memoryPlan: voice}), expected);
});

test('voice avoids per-row decoding in a wide UTF-8 view and keeps a late redacted line', async t => {
  const {tree, service} = await fixture(t);
  const chat = {id: 'wide-voice', title: 'Synthetic voice benchmark', messages: []};
  const sources = Array.from({length: 640}, (_, id) => (
    source(id, 'Full range ' + 'voice detail 🌒 '.repeat(24))
  ));
  sources[0].text = 'Beginning \uFEFF before\0after 🌒';
  sources[1].text = 'x'.repeat(490);
  sources[320].text = 'password=' + 'x'.repeat(450);
  sources[639].text = 'Pending original '.repeat(60);
  await tree.sync(chat.id, sources);
  await service.catchUp(chat.id);
  const full = await tree.view(chat.id);
  const expected = realtimeConversationContext({chat, memoryPlan: {view: full}});
  assert.equal(full.entries.length, 640);
  assert.match(expected, /0\+1\|[^\n]*\uFEFF before\0after 🌒/);
  assert.match(expected, /320\+1\|\[user\/message\] password=\[credential redacted\]/);
  assert.match(expected, /639\+1\|\[Summary pending/);
  assert.doesNotMatch(expected, /Pending original/);

  const decode = t.mock.method(TextDecoder.prototype, 'decode');
  const voice = await service.prepare(chat, {voice: true});
  assert.equal(realtimeConversationContext({chat, memoryPlan: voice}), expected);
  assert.ok(decode.mock.callCount() <= 2,
    'a wide voice view does not decode each stored summary');
});

for (const encoding of ['UTF-8', 'UTF-16LE', 'UTF-16BE']) {
  test('voice preserves empty text and literal frame controls in ' + encoding, async t => {
    const {tree, service} = await fixture(t);
    const chat = {id: 'encoded-voice', messages: []};
    await mkdir(tree.dir, {recursive: true});
    const filename = path.join(tree.dir, 'tree.sqlite');
    const initial = new DatabaseSync(filename);
    try {
      initial.exec("PRAGMA encoding='" + encoding + "'; CREATE TABLE encoding_fixture(id)");
    } finally {
      initial.close();
    }
    await tree.sync(chat.id, [source(0, 'First'), source(1, 'Second'),
      source(2, 'Pending original '.repeat(60)), source(3, 'Fourth')]);
    await service.catchUp(chat.id);
    const writer = new DatabaseSync(filename);
    try {
      const set = writer.prepare('UPDATE tree_nodes SET text=? WHERE chat_id=? AND id=?');
      set.run('', chat.id, 0);
      set.run('\uFEFFliteral\x1fpipe|line\r\n\u0000🙂', chat.id, 1);
    } finally {
      writer.close();
    }
    await tree.close();
    const full = await tree.view(chat.id);
    const expected = realtimeConversationContext({chat, memoryPlan: {view: full}});
    assert.match(expected, /^0\+1\|$/m);
    assert.ok(expected.includes('1+1|\uFEFFliteral\x1fpipe|line \u0000🙂'));
    assert.match(expected, /^2\+1\|\[Summary pending/m);
    const voice = await service.prepare(chat, {voice: true});
    assert.equal(realtimeConversationContext({chat, memoryPlan: voice}), expected);
  });
}

test('invalid UTF-8 in an omitted voice range keeps the existing recent-message fallback', async t => {
  const {tree, service} = await fixture(t);
  const chat = {id: 'invalid-voice', messages: []};
  const sources = Array.from({length: 400}, (_, id) => (
    source(id, 'Full range ' + 'voice detail 🌒 '.repeat(26))
  ));
  await tree.sync(chat.id, sources);
  await service.catchUp(chat.id);
  const before = await service.prepare(chat, {voice: true});
  assert.doesNotMatch(realtimeConversationContext({chat, memoryPlan: before}), /^200\+1\|/m);
  const writer = new DatabaseSync(path.join(tree.dir, 'tree.sqlite'));
  try {
    writer.prepare("UPDATE tree_nodes SET text=CAST(x'ff' AS TEXT) WHERE chat_id=? AND id=200")
      .run(chat.id);
  } finally {
    writer.close();
  }
  chat.messages.push({role: 'user', content: 'Keep the recent question.'});
  const after = await service.prepare(chat, {voice: true});
  assert.equal(after.usable, false);
  assert.match(after.stats.lastError, /encoded data|encoding/i);
  const snapshot = realtimeConversationContext({chat, memoryPlan: after});
  assert.match(snapshot, /overview is unavailable/);
  assert.match(snapshot, /Keep the recent question/);
});

test('an oversized legacy voice summary retains the beginning and the end', async t => {
  const {tree, service} = await fixture(t);
  const chat = {id: 'legacy-wide-voice', messages: []};
  await tree.sync(chat.id, [source(0, 'First'), source(1, 'Second')]);
  await service.catchUp(chat.id);
  const writer = new DatabaseSync(path.join(tree.dir, 'tree.sqlite'));
  try {
    writer.prepare('UPDATE tree_nodes SET text=? WHERE chat_id=? AND id=0').run(
      'Beginning ' + '🌒'.repeat(450) + ' Latest correction.', chat.id,
    );
  } finally {
    writer.close();
  }
  const full = await tree.view(chat.id);
  const expected = realtimeConversationContext({chat, memoryPlan: {view: full}});
  assert.match(expected,
    /0\+1\|Beginning .*\[Excerpt clipped; middle omitted\.\].*Latest correction/);
  const voice = await service.prepare(chat, {voice: true});
  assert.equal(realtimeConversationContext({chat, memoryPlan: voice}), expected);
});
