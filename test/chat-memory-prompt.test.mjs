import test from 'node:test';
import assert from 'node:assert/strict';
import { chatMemoryPrompt, formatChatView } from '../desktop/chat-memory-context.mjs';
import { planSharedContext, rememberSharedContext, CONTEXT_REFRESH_TURNS } from '../desktop/shared-context.mjs';

const stableContext = 'HOST INSTRUCTIONS\n';
const memoryPlan = formatChatView({ entries: Array.from({ length: 40 }, (_, id) => ({ id, count: 1, text: `Historical source ${id}: ${'x'.repeat(100)}` })) });
const parts = { memory: 'MEMORY v1\n', archive: 'ARCHIVE\n' };
const compose = (chat, provider, sessionId, next = parts, options) => {
  const plan = planSharedContext(chat, provider, sessionId, next, options);
  const result = chatMemoryPrompt({ prompt: stableContext + plan.text + 'CURRENT SETTINGS\n', stableContext, memoryPlan, sessionId, sharedPlan: plan });
  return { ...result, plan };
};

test('fresh sessions get the full tree and exact ordered cache blocks', () => {
  const result = compose({}, 'claude');
  assert.ok(result.prompt.includes(memoryPlan.text));
  assert.match(result.prompt, /MEMORY v1\nARCHIVE\nCURRENT SETTINGS/);
  assert.equal(result.promptBlocks.map(block => block.text).join(''), result.prompt);
  assert.equal(result.treeViewBytes, Buffer.byteLength(memoryPlan.text));
});

test('proven same-task resume omits the duplicate tree and uses current shared-memory changes', () => {
  const chat = {}, first = compose(chat, 'claude');
  rememberSharedContext(chat, 'claude', first.plan, { selection: { provider: 'claude' }, sessionId: 's1' });
  const resumed = compose(chat, 'claude', 's1', { ...parts, memory: 'CORRECTION: newest fact replaces old fact\n' });
  assert.equal(resumed.plan.current, true);
  assert.doesNotMatch(resumed.prompt, /<chat>|MEMORY v1|ARCHIVE/);
  assert.match(resumed.prompt, /CORRECTION: newest fact replaces old fact/);
  assert.match(resumed.prompt, /CURRENT SETTINGS/);
  assert.equal(resumed.treeViewBytes, 0);
  assert.equal(resumed.promptBlocks, undefined);
  assert.ok(Buffer.byteLength(first.prompt) - Buffer.byteLength(resumed.prompt) > 4500);
});

test('append deltas survive tree composition and source retrieval remains named', () => {
  const chat = {}, first = compose(chat, 'claude');
  first.plan.versions = { memory: 1 };
  rememberSharedContext(chat, 'claude', first.plan, { selection: { provider: 'claude' }, sessionId: 's1' });
  const resumed = compose(chat, 'claude', 's1', { ...parts, memory: 'MEMORY v1\nNEW FACT\n' }, { versions: { memory: 2 }, delta: name => name === 'memory' ? 'NEW FACT\n' : null });
  assert.match(resumed.prompt, /NEW FACT/);
  assert.match(resumed.prompt, /archive_search/);
  assert.doesNotMatch(resumed.prompt, /MEMORY v1|<chat>/);
});

test('session changes, fallback, compaction and periodic refresh each restore full tree and memories', () => {
  const chat = {}, first = compose(chat, 'claude');
  const remember = compacted => rememberSharedContext(chat, 'claude', first.plan, { selection: { provider: 'claude' }, sessionId: 's1' }, compacted);
  remember();
  for (const [provider, session] of [['claude', 's2'], ['codex', 's1'], ['claude', undefined]]) {
    const result = compose(chat, provider, session);
    assert.ok(result.prompt.includes(memoryPlan.text));
    assert.match(result.prompt, /MEMORY v1\nARCHIVE/);
  }
  remember(true);
  assert.ok(compose(chat, 'claude', 's1').prompt.includes(memoryPlan.text));
  remember(); chat.contextSent.claude.turns = CONTEXT_REFRESH_TURNS;
  assert.ok(compose(chat, 'claude', 's1').prompt.includes(memoryPlan.text));
});

test('unavailable tree keeps the preparation notice and never claims zero bytes sent', () => {
  const result = chatMemoryPrompt({ prompt: 'CURRENT', stableContext: '', memoryPlan: null, sessionId: 's1', sharedPlan: { current: true } });
  assert.match(result.prompt, /CURRENT.*still preparing/s);
  assert.equal(result.treeViewBytes, null);
});
