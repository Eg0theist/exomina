import test from 'node:test';
import assert from 'node:assert/strict';
import {RunActivity} from '../desktop/activity.mjs';
import {extractNextPrompt, stripNextPrompt} from '../desktop/next-prompt.mjs';

function startReply() {
  const message = {content: ''};
  return {
    message,
    activity: new RunActivity(message, {conversationId: 'fixture', emit() {}}),
  };
}

test('joining a new block does not search the preceding reply with a regex', t => {
  const {activity, message} = startReply();
  const history = 'A report entry with several words.\n'.repeat(2048) + 'Last entry.';
  activity.delta(history, 'report');
  const matcher = t.mock.method(RegExp.prototype, 'test');

  assert.equal(activity.delta('\tMore detail', 'conclusion'), '\n\nMore detail');
  assert.equal(message.content, history + '\n\nMore detail');
  assert.equal(matcher.mock.calls.some(call => call.arguments[0] === history), false);
});

test('join spacing depends on a line feed in the preceding whitespace', () => {
  const cases = [
    ['entry\n\r \u2003\uFEFF\u2029', '\tNext'],
    ['entry\n\t  x \u00a0', '\n\nNext'],
    ['entry\n\u200b', '\n\nNext'],
    ['entry\r\u2028', '\n\nNext'],
    ['entry \u2003', '\n\nNext'],
    ['\n', '\tNext'],
  ];
  for (const [preceding, joining] of cases) {
    const {activity, message} = startReply();
    activity.delta(preceding, 'before');
    assert.equal(activity.delta('\tNext', 'after'), joining);
    assert.equal(activity.delta('  words', 'after'), '  words');
    assert.equal(message.content, preceding + joining + '  words');
  }

  const {activity, message} = startReply();
  activity.delta('Retained answer \u2003', 'reply');
  activity.seal();
  assert.equal(activity.delta('  Continued', 'reply'), '\n\nContinued');
  activity.finish();
  assert.equal(message.content, 'Retained answer\n\nContinued');
});

test('a live ordinary tag does not split the preceding Markdown into lines', t => {
  const lines = 'An example row.\n'.repeat(2048);
  const markup = lines + '<section data-count="41">Rendered';
  const split = t.mock.method(String.prototype, 'split');

  assert.equal(stripNextPrompt(markup), markup);
  assert.deepEqual(extractNextPrompt(markup), {text: markup, suggestion: ''});
  assert.equal(split.mock.calls.some(call => call.arguments[0] === '\n'), false);
});

test('partial and complete suggestions keep their fence and line boundaries', () => {
  const marker = '<next-prompt>';
  const plain = 'Answer about markup.';
  const fence = 'Example:\n' + '~~~xml';
  for (let length = 1; length <= marker.length; length++) {
    const partial = '\n' + marker.slice(0, length);
    assert.equal(stripNextPrompt(plain + partial), plain);
    assert.equal(stripNextPrompt(fence + partial), fence + partial);
    assert.deepEqual(extractNextPrompt(plain + partial), {
      text: plain + partial, suggestion: '',
    });
  }

  const complete = '\n' + marker + 'Review the table</next-prompt> \r\n';
  assert.equal(stripNextPrompt(plain + complete), plain);
  assert.deepEqual(extractNextPrompt(plain + complete), {
    text: plain, suggestion: 'Review the table',
  });
  assert.equal(stripNextPrompt(fence + complete), fence + complete);
  assert.equal(stripNextPrompt('Example:\n~~~text\ninput\n~~~' + complete),
    'Example:\n~~~text\ninput\n~~~');
  for (const ordinary of ['\n<next-prompting>', '\n <next-prompt>',
    '\n<NEXT-PROMPT>', '\n<next-prompt>unfinished suffix </broken>']) {
    assert.equal(stripNextPrompt(plain + ordinary), plain + ordinary);
  }
});
