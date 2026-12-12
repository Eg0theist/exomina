import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  ANTIGRAVITY_MAX_CONTENT_BYTES,
  ANTIGRAVITY_PROMPT_BUDGET_BYTES,
  providerPromptByteLimit,
  utf8Bytes,
  sliceUtf8Start,
  sliceUtf8End,
  fitPromptToBudget,
  boundAntigravityMessage,
} from '../desktop/prompt-budget.mjs';
import { recentConversation } from '../desktop/context.mjs';
import { AntigravityProvider } from '../desktop/provider-antigravity.mjs';

function fakeChild(lines) {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.written = '';
  child.stdin.on('data', chunk => { child.written += chunk; });
  child.stdin.on('finish', () => setImmediate(() => {
    for (const line of lines) child.stdout.write(JSON.stringify(line) + '\n');
    child.stdout.end(); child.stderr.end();
    setImmediate(() => child.emit('close', 0));
  }));
  return child;
}

test('providerPromptByteLimit applies to antigravity and leaves claude/codex untouched', () => {
  assert.equal(providerPromptByteLimit('antigravity'), ANTIGRAVITY_PROMPT_BUDGET_BYTES);
  assert.equal(providerPromptByteLimit('claude'), null);
  assert.equal(providerPromptByteLimit('codex'), null);
  assert.ok(ANTIGRAVITY_PROMPT_BUDGET_BYTES < ANTIGRAVITY_MAX_CONTENT_BYTES);
  assert.ok(ANTIGRAVITY_MAX_CONTENT_BYTES <= 165_000, 'stays well below agy CLI 191,581-byte truncation cutoff');
});

test('prompts already within budget are returned byte-for-byte unchanged', () => {
  const prefix = 'Host instructions\n<chat>\n0+1|(2026-11-19) hello\n</chat>\n';
  const recentText = 'Latest chat messages:\n[{"role":"user","content":"hi"}]\n';
  const tail = '\nCurrent user request:\nKeep this exact.\n';
  const res = fitPromptToBudget({ prefix, recentText, tail, maxBytes: ANTIGRAVITY_PROMPT_BUDGET_BYTES });
  assert.equal(res.trimmed, false);
  assert.equal(res.prompt, prefix + recentText + tail);
  assert.deepEqual(res.trimmedSections, []);
});

test('oversized 205 KB prompt trims recent preview and oldest <chat> lines while preserving Current user request intact', () => {
  const treeLines = [];
  for (let i = 0; i < 150; i++) {
    const date = i === 0 ? '(2026-10-06) ' : i === 40 ? '(2026-11-02) ' : i === 90 ? '(2026-11-19) ' : '';
    treeLines.push(`${i * 1000}+64|${date}Historical summary line ${i}: ${'detail '.repeat(140)}`);
  }
  const tree = '<chat>\n' + treeLines.join('\n') + '\n</chat>\n';
  const prefix = 'You are working in Exomina.\n' + tree
    + 'Exomina skill catalog (metadata):\n[{"name":"s1","description":"' + 'k'.repeat(4000) + '"}]\n'
    + 'Shared memory notes matching this request:\n[{"seq":1,"text":"' + 'm'.repeat(4000) + '"}]\n'
    + 'Imported saved context.\n[memory | claude | 1] ' + 'a'.repeat(12000) + '\nFull imported conversations are not included in this context.\n';
  const previous = Array.from({ length: 6 }, (_, i) => ({
    id: `m-${i}`, role: i % 2 === 0 ? 'user' : 'assistant', provider: 'antigravity',
    content: `Turn ${i}: ` + 'x'.repeat(6000),
  }));
  const header = 'Latest chat messages:\n';
  const recentText = header + recentConversation(previous, 32000) + '\n';
  const rebuildRecent = budget => header + recentConversation(previous, budget, Math.min(14000, Math.max(1500, Math.floor(budget * 0.45)))) + '\n';
  const userRequest = 'Start the Chief Mechanic setup: fix prompt truncation and zombie checkpoints, then split the R&D programs';
  const tail = '\nCurrent user request:\n' + userRequest;

  assert.ok(utf8Bytes(prefix + recentText + tail) > 192_000, 'fixture reproduces the >191.5 KB overflow');

  const res = fitPromptToBudget({ prefix, recentText, rebuildRecent, tail, maxBytes: ANTIGRAVITY_PROMPT_BUDGET_BYTES });
  assert.equal(res.trimmed, true);
  assert.ok(utf8Bytes(res.prompt) <= ANTIGRAVITY_PROMPT_BUDGET_BYTES, `expected <= ${ANTIGRAVITY_PROMPT_BUDGET_BYTES}, got ${utf8Bytes(res.prompt)}`);
  assert.ok(res.prompt.endsWith(tail), 'Current user request must survive intact at the end');
  assert.ok(res.prompt.includes('Historical summary line 149'), 'newest <chat> lines are kept');
  assert.ok(res.prompt.includes('older <chat> lines to fit provider message limit'), 'omission notice is present');
  assert.match(res.prompt, /\(2026-10-06\)|\(2026-11-02\)/, 'date context carries onto first retained <chat> line');
  assert.ok(res.trimmedSections.includes('recent-messages'));
  assert.ok(res.trimmedSections.includes('chat-tree'));
});

test('UTF-8 slicing never splits multi-byte characters and preserves tail under extreme pressure', () => {
  const multi = 'ÄÖÜß—🔥'.repeat(500);
  const start = sliceUtf8Start(multi, 100);
  const end = sliceUtf8End(multi, 100);
  assert.ok(utf8Bytes(start) <= 100);
  assert.ok(utf8Bytes(end) <= 100);
  assert.equal(start.includes('\uFFFD'), false);
  assert.equal(end.includes('\uFFFD'), false);

  const hugePrompt = 'Host rules.\n' + 'Ä'.repeat(120_000) + '\nCurrent user request:\nDo not lose this message!';
  const suffix = '\nUse Exomina MCP tools.\nAttached: report.md\n';
  const bounded = boundAntigravityMessage(hugePrompt, suffix, ANTIGRAVITY_MAX_CONTENT_BYTES);
  assert.ok(utf8Bytes(bounded) <= ANTIGRAVITY_MAX_CONTENT_BYTES);
  assert.equal(bounded.includes('\uFFFD'), false);
  assert.ok(bounded.endsWith('\nCurrent user request:\nDo not lose this message!' + suffix));
});

test('AntigravityProvider.run enforces the content byte ceiling while keeping user request, hostContext and attachments', async t => {
  const child = fakeChild([
    { event: 'init', conversation_id: 'conv-budget' },
    { event: 'result', result: { status: 'SUCCESS', response: 'ok', conversation_id: 'conv-budget' } },
  ]);
  const dataDir = path.join(process.cwd(), '.verification', `ag-budget-${randomUUID()}`);
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const provider = new AntigravityProvider({
    workspace: process.cwd(), dataDir, prepare: async () => {}, environment: () => ({}), modelCache: new Map(),
    spawn: () => child, stopChild: () => {}, delta(state, text) { state.text = (state.text || '') + text; }, toolStep() {},
  }, { executablePath: process.execPath });

  const oversizedPrompt = 'Host preamble\n' + 'z'.repeat(210_000) + '\nCurrent user request:\nExact user request survives.';
  const result = await provider.run({
    prompt: oversizedPrompt,
    attachments: [{ name: 'spec.md', path: 'C:/Workspace/spec.md' }],
  }, { cancelled: false });

  assert.equal(result.text, 'ok');
  const sent = JSON.parse(child.written.trim());
  assert.ok(utf8Bytes(sent.message.content) <= ANTIGRAVITY_MAX_CONTENT_BYTES);
  assert.ok(sent.message.content.includes('Current user request:\nExact user request survives.'));
  assert.ok(sent.message.content.includes('spec.md'));
});