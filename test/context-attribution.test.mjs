import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {recentConversation} from '../desktop/context.mjs';
import {recordContextMetrics, contextMetricsView} from '../desktop/context-metrics.mjs';
import {assembleReplyPrompt} from '../desktop/prompt-budget.mjs';

const bytes = text => Buffer.byteLength(text, 'utf8');
const statusTail = '\nTime: fixture day.\n';
const request = '\nCurrent user request:\nReview the synthetic entries exactly. 🧭';
const attachmentText = 'Fixture attachment: é' + 'a'.repeat(1_300) + '\n';
const sharedOpening = 'Shared fixture begins. 雪\n';
const sharedEnding = 'Shared fixture ends. 🧭\n';
const tools = [{name: 'read_fixture'}];

function measure(t, {
  heading, sharedText = '', prefix = heading + sharedText, recentText = '',
  rebuildRecent, treeViewBytes = null, treeStart, treeLength, promptBlocks,
  provider = 'antigravity', originalAttachmentText = '',
}) {
  const requestTail = attachmentText + (originalAttachmentText
    ? 'Original request:\nCheck the earlier file.\n' + originalAttachmentText : '') + request;
  const result = assembleReplyPrompt({
    prefix, recentText, rebuildRecent, statusTail, requestTail, attachmentText,
    originalAttachmentText, sharedText, sharedStart: prefix.length - sharedText.length,
    provider, treeViewBytes, treeRange: treeLength ? [treeStart, treeStart + treeLength] : null,
    promptBlocks, tools,
  });
  const {prompt, breakdown} = result;
  const receipt = recordContextMetrics({}, {...result, provider, lane: 'tools'});
  const stored = contextMetricsView(JSON.parse(JSON.stringify(receipt))).snapshots[0];
  const {chatBytes, memoryBytes, attachmentsBytes, systemBytes, unclassifiedBytes} = breakdown;
  assert.equal(stored.promptBytes, bytes(prompt));
  assert.deepEqual(stored.breakdown, breakdown);
  assert.equal(chatBytes + memoryBytes + attachmentsBytes + systemBytes
    + (unclassifiedBytes || 0), stored.promptBytes);
  assert.equal(breakdown.toolsBytes, bytes(JSON.stringify(tools)));
  assert.ok(prompt.endsWith(statusTail + requestTail));
  assert.equal(prompt.includes('\uFFFD'), false);
  if (provider === 'antigravity') {
    assert.equal(breakdown.maxBytes, 156_000);
    assert.ok(stored.promptBytes <= 156_000);
  }
  t.diagnostic(JSON.stringify({
    bytes: stored.promptBytes, sha256: createHash('sha256').update(prompt).digest('hex'),
    breakdown,
  }));
  return {...result, stored};
}

test('the chat row counts the rebuilt preview in the actual prompt', t => {
  const heading = 's'.repeat(136_000) + '\n';
  const sharedText = sharedOpening + sharedEnding;
  const previewHeader = 'Recent fixture messages:\n';
  const previous = Array.from({length: 6}, (_, i) => ({
    id: 'm' + i, role: i % 2 ? 'assistant' : 'user', content: 'Turn ' + i + ': '
      + 'é🧭'.repeat(1_800),
  }));
  const preview = messages => previewHeader + recentConversation(messages) + '\n';
  const recentText = preview(previous);
  const rebuilt = preview(previous.slice(-1));
  assert.ok(bytes(heading + recentText + request) > 156_000);
  const {prompt, breakdown} = measure(t, {
    heading, sharedText, recentText, rebuildRecent: () => rebuilt,
  });
  assert.equal(prompt, heading + sharedText + rebuilt + statusTail + attachmentText + request);
  assert.equal(breakdown.chatBytes, bytes(rebuilt));
  assert.equal(breakdown.memoryBytes, bytes(sharedText));
  assert.equal(breakdown.attachmentsBytes, bytes(attachmentText));
});

test('the memory row counts what remains after archive and ranked notes are shed', t => {
  const heading = 's'.repeat(152_000) + '\n';
  const archive = 'Imported saved context.\n' + 'α'.repeat(6_000)
    + '\nFull imported conversations are not included in this context.\n';
  const relevant = 'Shared memory notes matching this request:\n[{"text":"'
    + 'ω'.repeat(2_100) + '"}]\n';
  const sharedText = sharedOpening + archive + relevant + sharedEnding;
  const {prompt, breakdown} = measure(t, {heading, sharedText});
  assert.equal(prompt.includes(archive), false);
  assert.equal(prompt.includes(relevant), false);
  const memoryStart = prompt.indexOf(sharedOpening);
  const memoryEnd = prompt.indexOf(sharedEnding) + sharedEnding.length;
  assert.equal(memoryStart, heading.length);
  assert.ok(memoryEnd > memoryStart);
  const keptShared = prompt.slice(memoryStart, memoryEnd);
  assert.ok(bytes(keptShared) < 400);
  assert.equal(breakdown.memoryBytes, bytes(keptShared));
  assert.equal(breakdown.systemBytes, bytes(heading + statusTail + request));
});

test('the final safety cut keeps the total and leaves attribution unclassified', t => {
  const heading = 's'.repeat(158_000) + '\n';
  const sharedText = sharedOpening + sharedEnding;
  const {stored, prompt, breakdown} = measure(t, {heading, sharedText});
  assert.ok(!prompt.includes(sharedOpening));
  assert.equal(stored.promptBytes, 156_000);
  assert.equal(breakdown.unclassifiedBytes, stored.promptBytes);
  assert.equal(breakdown.memoryBytes, 0);
  assert.equal(breakdown.chatBytes, 0);
  assert.equal(breakdown.systemBytes, 0);
  assert.equal(breakdown.attachmentsBytes, 0);
  assert.equal(stored.treeViewBytes, null);
});

test('a tree reduction before the shared section preserves the shared byte count', t => {
  const heading = 's'.repeat(102_000) + '\n';
  const lines = Array.from({length: 100}, (_, i) =>
    `${i * 3}+3|2026 fixture headline ${i} ${'résumé '.repeat(112)}`);
  const tree = '<chat>\n' + lines.join('\n') + '\n</chat>\n';
  const sharedText = sharedOpening + sharedEnding;
  const {prompt, breakdown, stored} = measure(t, {
    prefix: heading + tree + sharedText, sharedText,
    treeViewBytes: bytes(tree), treeStart: heading.length, treeLength: tree.length,
  });
  const finalTree = prompt.slice(prompt.indexOf('<chat>\n'), prompt.indexOf(sharedOpening));
  assert.ok(bytes(finalTree) < bytes(tree));
  assert.match(finalTree, /fixture headline 99/u);
  assert.equal(breakdown.chatBytes, bytes(finalTree));
  assert.equal(stored.treeViewBytes, bytes(finalTree));
  assert.equal(breakdown.memoryBytes, bytes(sharedText));
});

test('a fitting turn counts current and original attachment text and preserves cache marks', t => {
  const heading = 'Short fitting fixture heading.\n';
  const sharedText = sharedOpening + sharedEnding;
  const originalAttachmentText = 'Earlier attached excerpt. 雪\n';
  const {prompt, breakdown, stored} = measure(t, {
    heading, sharedText, originalAttachmentText, provider: 'claude',
    promptBlocks: [{text: heading, cache: true}],
  });
  assert.equal(prompt.slice(0, heading.length + sharedText.length), heading + sharedText);
  assert.equal(breakdown.attachmentsBytes, bytes(attachmentText + originalAttachmentText));
  assert.equal(breakdown.memoryBytes, bytes(sharedText));
  assert.equal(stored.cacheMarkedBytes, bytes(prompt));
  assert.equal(stored.cacheMarkedBlocks, 2);
  assert.equal(breakdown.maxBytes, undefined);
});
