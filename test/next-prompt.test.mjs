import test from 'node:test';
import assert from 'node:assert/strict';
import * as nextPromptModule from '../desktop/next-prompt.mjs';
import { extractNextPrompt, stripNextPrompt, repeatsUserRequest } from '../desktop/next-prompt.mjs';
import { createNextPromptGate, nextPromptGateInput } from '../desktop/next-prompt-gate.mjs';
import { RunActivity } from '../desktop/activity.mjs';
import { finishRunFailure } from '../desktop/reply-outcomes.mjs';
import { workingInstructions } from '../desktop/context.mjs';

test('a finished reply loses its marker and yields the suggestion', () => {
  const reply = 'Done, beta.27 is packaged.\n\n<next-prompt>Install it now</next-prompt>';
  assert.deepEqual(extractNextPrompt(reply), { text: 'Done, beta.27 is packaged.', suggestion: 'Install it now' });
});

test('replies without a marker are untouched', () => {
  assert.deepEqual(extractNextPrompt('Plain answer.'), { text: 'Plain answer.', suggestion: '' });
});

test('suggestions are single-line, unquoted and bounded', () => {
  assert.equal(extractNextPrompt('x\n<next-prompt>  "Run the\t tests"  </next-prompt>').suggestion, 'Run the tests');
  assert.equal(extractNextPrompt('x\n<next-prompt>' + 'a'.repeat(300) + '</next-prompt>').suggestion, '');
  assert.equal(extractNextPrompt('x\n<next-prompt></next-prompt>').suggestion, '');
});

test('a nonterminal marker and its surrounding prose are preserved', () => {
  const text = 'A\n<next-prompt>Go</next-prompt>\nB';
  assert.deepEqual(extractNextPrompt(text), {text, suggestion: ''});
});

test('a marker still streaming in is hidden, ordinary angle brackets are not', () => {
  assert.equal(stripNextPrompt('Answer\n<next-pro'), 'Answer');
  assert.equal(stripNextPrompt('Answer\n<next-prompt>Inst'), 'Answer');
  assert.equal(stripNextPrompt('Use a < b'), 'Use a < b');
  assert.equal(stripNextPrompt('Tag <n'), 'Tag <n');
});

test('a suggestion repeating a recent user request is recognised', () => {
  assert.equal(repeatsUserRequest('Apply the update now', ['Fix it, restart and apply the update']), true);
  assert.equal(repeatsUserRequest('Run the tests', ['Install beta.40']), false);
  assert.equal(repeatsUserRequest('', ['anything']), false);
});

test('recent overlap counts distinct whole words from one request', () => {
  const suggestion = 'Alpha Beta Gamma Delta';
  assert.equal(repeatsUserRequest(suggestion, ['ALPHA; beta — GAmma']), true);
  assert.equal(repeatsUserRequest(suggestion, ['Alpha Alpha Alpha Beta']), false);
  assert.equal(repeatsUserRequest(suggestion, ['Alpha Beta', 'Gamma Delta']), false);
  assert.equal(repeatsUserRequest(suggestion, ['alpha30 betamax zgamma delta']), false);

  const unicode = 'ΒΗΤΑ 𐐀𐐀𐐀 ÖRTE ٣٢١';
  assert.equal(repeatsUserRequest(unicode, ['βητα 𐐨𐐨𐐨 ٣٢١']), true);
  assert.equal(repeatsUserRequest(unicode, ['βητα 𐐨𐐨𐐨 örteal 1٣٢١']), false);
  assert.equal(repeatsUserRequest('alpha', ['𐐀alpha', 'alpha𐐀']), false);
  assert.equal(repeatsUserRequest('alpha', ['🧪alpha🧪']), true);
});

test('classifier excerpts preserve whitespace, the length boundary and UTF-16 offsets', () => {
  const m = 'm'.repeat(599);
  const n = 'n'.repeat(598);
  const glyph = '𐐀';
  const cases = [
    ['\uFEFFfirst\u00A0\u2028second\u2003', 'first second'],
    ['\uFEFF\t \n\u2029'.repeat(2000), ''],
    ['\uFEFFt' + ' \t'.repeat(2000) + n + '\u2028', 't ' + n],
    ['discard' + ' \t'.repeat(2000) + m, '… ' + m],
    ['earlier' + glyph + m, '…' + glyph.slice(-1) + m],
    ['q  17\tvalue ✓\n'.repeat(16000) + 'q'.repeat(600), '…' + 'q'.repeat(600)],
  ];
  for (const [text, excerpt] of cases) {
    assert.equal(nextPromptGateInput({suggestion: 'Compare totals', request: text, reply: text}),
      'Suggestion: Compare totals\nRequest: ' + excerpt + '\nReply end: ' + excerpt);
  }
});

test('scoring and recording a suggestion send the same classifier input', async () => {
  const suggestion = 'Compare totals';
  const request = 'older ' + 'x'.repeat(600);
  const reply = 'previous' + '\t '.repeat(4000) + 'y'.repeat(599);
  const inputs = [];
  const gate = createNextPromptGate({
    async ask({input}) {
      inputs.push(input);
      return {abstained: false, answer: 'ignored'};
    },
    async record({input}) {
      inputs.push(input);
    },
  });
  assert.equal(await gate.shouldHide({suggestion, request, reply}), true);
  const messages = [
    {role: 'user', content: request},
    {role: 'assistant', content: reply, nextPrompt: suggestion},
  ];
  assert.equal(await gate.record(messages, suggestion, 'fixture'), 'used');
  const expected = 'Suggestion: Compare totals\nRequest: …' + 'x'.repeat(600)
    + '\nReply end: … ' + 'y'.repeat(599);
  assert.deepEqual(inputs, [expected, expected]);
});

test('working instructions cover the measured failure causes', () => {
  for (const phrase of ['do not guess paths', '-g or --glob', 'UTF-8', 'fails twice', 'two fix-and-recheck rounds', 'what was not'])
    assert.ok(workingInstructions.includes(phrase), phrase);
});

test('stacked host notices strip trailing next-prompt metadata before footers and preserve the suggestion', () => {
  const { appendHostNotice, finalizeReply } = nextPromptModule;
  assert.equal(typeof appendHostNotice, 'function');
  assert.equal(typeof finalizeReply, 'function');
  const message = { role: 'assistant', content: '' };
  const activity = new RunActivity(message, { conversationId: 'c1', emit() {} });
  activity.delta('Part 1 done.\n<next-prompt>Stale step</next-prompt>', 'm1');
  activity.seal();
  activity.delta('Part 2 done.\n<next-prompt>Verify 0.7.157</next-prompt>', 'm2');
  let result = { text: 'Part 2 done.\n<next-prompt>Verify 0.7.157</next-prompt>', sessionId: 's1' };
  result = appendHostNotice(result, 'Follow-ups needing attention:\n- ```js\nunclosed fence: blocked');
  result = appendHostNotice(result, 'Exomina delivery check: incomplete.');
  result = appendHostNotice(result, 'Questions still awaiting your answer:\n- Pick one');

  const suggestion = finalizeReply(activity, message, result);
  assert.equal(suggestion, 'Verify 0.7.157');
  assert.equal(message.content.includes('<next-prompt>'), false);
  assert.equal(message.content,
    'Part 1 done.\n\nPart 2 done.\n\nFollow-ups needing attention:\n- ```js\nunclosed fence: blocked\n\nExomina delivery check: incomplete.\n\nQuestions still awaiting your answer:\n- Pick one');
});

test('host notices preserve streamed replies on empty result.text, deduplicate cut notes, and never parse next-prompt twice', () => {
  const { appendHostNotice, finalizeReply } = nextPromptModule;
  assert.equal(typeof appendHostNotice, 'function');
  assert.equal(typeof finalizeReply, 'function');

  // 1. Empty result.text with streamed reply + host notice: must keep streamed text and strip its tag.
  {
    const message = { role: 'assistant', content: '' };
    const activity = new RunActivity(message, { conversationId: 'c1', emit() {} });
    activity.delta('Streamed reply.\n<next-prompt>Check logs</next-prompt>', 'm1');
    const result = appendHostNotice({ text: '' }, 'Questions still awaiting your answer:\n- Ready?');
    const suggestion = finalizeReply(activity, message, result);
    assert.equal(suggestion, 'Check logs');
    assert.equal(message.content, 'Streamed reply.\n\nQuestions still awaiting your answer:\n- Ready?');
  }

  // 2. Trailing cut narration matching stripped modelText: note must be promoted/removed instead of duplicated.
  {
    const message = { role: 'assistant', content: '' };
    const activity = new RunActivity(message, { conversationId: 'c2', emit() {} });
    activity.delta('All checks pass.\n<next-prompt>Restart app</next-prompt>', 'm1');
    activity.tool({ id: 't1', name: 'followup_update', status: 'running' });
    activity.tool({ id: 't1', status: 'error', output: 'unknown tool' });
    const result = appendHostNotice({ text: 'All checks pass.\n<next-prompt>Restart app</next-prompt>' }, 'Follow-ups needing attention:\n- Fix bug: blocked');
    const suggestion = finalizeReply(activity, message, result);
    assert.equal(suggestion, 'Restart app');
    assert.equal(message.content, 'All checks pass.\n\nFollow-ups needing attention:\n- Fix bug: blocked');
    assert.equal(message.activity.some(step => step.kind === 'note'), false);
  }

  // 3. Multiple standalone records + host notice: extract only the final record, never parse twice.
  {
    const message = { role: 'assistant', content: '' };
    const activity = new RunActivity(message, { conversationId: 'c3', emit() {} });
    const raw = 'Answer.\n<next-prompt>Literal earlier record</next-prompt>\n<next-prompt>Real suggestion</next-prompt>';
    activity.delta(raw, 'm1');
    const result = appendHostNotice({ text: raw }, 'Follow-ups needing attention:\n- Item: blocked');
    const suggestion = finalizeReply(activity, message, result);
    assert.equal(suggestion, 'Real suggestion');
    assert.equal(message.content, 'Answer.\n<next-prompt>Literal earlier record</next-prompt>\n\nFollow-ups needing attention:\n- Item: blocked');
  }

  // 4. Literal fenced example + host notice: keep fenced tag intact.
  {
    const message = { role: 'assistant', content: '' };
    const activity = new RunActivity(message, { conversationId: 'c4', emit() {} });
    const raw = 'Example:\n```xml\n<next-prompt>Show the report</next-prompt>\n```';
    activity.delta(raw, 'm1');
    const result = appendHostNotice({ text: raw }, 'Follow-ups needing attention:\n- Item: blocked');
    const suggestion = finalizeReply(activity, message, result);
    assert.equal(suggestion, '');
    assert.equal(message.content, raw + '\n\nFollow-ups needing attention:\n- Item: blocked');
  }

  // 5. Sealed reply with empty continuation must not re-parse kept content.
  {
    const message = { role: 'assistant', content: '' };
    const activity = new RunActivity(message, { conversationId: 'c5', emit() {} });
    activity.delta('Answer.\n<next-prompt>Literal earlier</next-prompt>\n<next-prompt>Stale</next-prompt>', 'm1');
    activity.seal();
    const suggestion = finalizeReply(activity, message, { text: '' });
    assert.equal(suggestion, '');
    assert.equal(message.content, 'Answer.\n<next-prompt>Literal earlier</next-prompt>');
  }

  // 6. Failed continuation after a completed reply strips raw trailing next-prompt from completedResult.
  {
    const message = { role: 'assistant', content: '' };
    const activity = new RunActivity(message, { conversationId: 'c6', emit() {} });
    activity.delta('Completed answer.\n<next-prompt>Next step</next-prompt>', 'm1');
    activity.seal();
    finishRunFailure({ message, activity, completedResult: { text: 'Completed answer.\n<next-prompt>Next step</next-prompt>' } }, 'Continuation failed');
    assert.equal(message.content, 'Completed answer.');
    assert.equal(message.continuationError, 'Continuation failed');
  }
});
