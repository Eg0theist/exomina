import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {RunActivity} from '../desktop/activity.mjs';
import {activitySummary} from '../desktop/describe.mjs';
import {recoveredActivity} from '../desktop/activity-visibility.mjs';
import {findTextQuestions, resolveTextQuestion, textQuestionGroup} from '../desktop/text-questions.mjs';
import {Store} from '../desktop/store.mjs';

const SAVED_LIMIT = 400_000;
const answer = 'The synthetic task finished.';
const prose = 'Measured rectangle α🚲: "width" and \\ units. '.repeat(190);
const current = 'Current reasoning remains readable.';

function run() {
  let now = Date.UTC(2026, 0, 1);
  const message = {id: 'reply', role: 'assistant', content: ''};
  const activity = new RunActivity(message, {
    conversationId: 'fixture',
    emit: () => {},
    now: () => now,
  });
  return {activity, message, advance: () => { now += 1_000; }};
}

function metadata(rows) {
  return JSON.parse(JSON.stringify(rows.map(({text, input, output, detail, ...row}) => row)));
}

for (const late of [false, true]) {
  const name = late ? 'late' : 'streamed';
  test(`oversized saved ${name} reasoning preserves row identities and duration`, () => {
    const {activity, message, advance} = run();
    for (let index = 0; index < 560; index++) {
      const id = 'thought-' + index;
      if (late) {
        activity.lateThinking(id, prose + index, {seconds: 1});
        advance();
      } else {
        activity.thinking({id, text: prose + index});
        advance();
        activity.thinking({id, done: true});
      }
    }
    activity.lateThinking('latest', current, {seconds: 2});
    const rows = metadata(activity.steps);
    const duration = activitySummary(message).thinkingMs;
    activity.finish(answer);

    assert.ok(JSON.stringify(message.activity).length <= SAVED_LIMIT, 'saved reasoning fits');
    assert.deepEqual(metadata(message.activity), rows);
    assert.equal(activitySummary(message).thinkingMs, duration);
    assert.ok(message.activity[0].text.length < 1_000);
    assert.equal(message.activity.at(-1).text, current);
    assert.equal(message.content, answer);
  });
}

test('oversized saved work keeps exact question sources and tool outcome evidence on reopen', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'exomina-saved-work-budget-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const store = new Store(dir, {workspace: dir});
  await store.init();
  const chat = store.create('codex');
  const {activity, message, advance} = run();
  const questionText = 'Which shape should the report use?\n- Circle\n- Square\n\n';
  activity.delta(prose + '\n\n' + questionText, 'question-note');
  activity.cut();
  const note = activity.steps.find(step => step.kind === 'note');
  const [question] = findTextQuestions(note.text);
  const group = textQuestionGroup(message, note.id, question);
  message.followups = [{id: 'followup', text: 'Keep the summary.', status: 'answered'}];

  const input = {path: 'measurements.txt'};
  activity.tool({id: 'failed', name: 'workspace_read', input, status: 'error'});
  activity.tool({id: 'recovered', name: 'workspace_read', input, status: 'done',
    outcomeConfirmed: true});
  activity.tool({id: 'denied', name: 'workspace_write', input, status: 'running'});
  activity.permission('The synthetic write was denied.', {denied: true});
  for (let index = 0; index < 160; index++) {
    activity.delta(prose + index, 'note-' + index);
    activity.tool({id: 'tool-' + index, name: 'workspace_read',
      input: {path: 'other.txt'}, status: 'done', outcomeConfirmed: true});
    advance();
  }
  activity.delta('Current progress remains readable.', 'latest-note');
  activity.cut();
  const rows = metadata(activity.steps);
  activity.finish(answer);
  assert.ok(JSON.stringify(message.activity).length <= SAVED_LIMIT, 'saved work fits');
  chat.messages.push(message);
  await store.save();

  const reopened = new Store(dir, {workspace: dir});
  await reopened.init();
  const saved = reopened.conversation(chat.id).messages[0];
  assert.deepEqual(metadata(saved.activity), rows);
  assert.equal(saved.content, answer);
  assert.equal(saved.activity.at(-1).text, 'Current progress remains readable.');
  assert.deepEqual(saved.followups, message.followups);
  assert.deepEqual(resolveTextQuestion(saved, group.source), group);
  assert.deepEqual([...recoveredActivity(saved.activity)], ['failed']);
  assert.equal(saved.activity.find(step => step.id === 'denied').permission,
    'The synthetic write was denied.');
});

test('older verbose tool commentary fits without altering its outcome or recent commentary', () => {
  const {activity, message} = run();
  for (let index = 0; index < 120; index++) {
    activity.tool({id: 'read-' + index, name: 'workspace_read',
      input: {path: 'fixture.txt'}, detail: prose, status: 'done', outcomeConfirmed: true});
  }
  activity.tool({id: 'recent-read', name: 'workspace_read',
    detail: 'Current observation.', status: 'done', outcomeConfirmed: true});
  const rows = metadata(activity.steps);
  activity.finish(answer);
  assert.ok(JSON.stringify(message.activity).length <= SAVED_LIMIT, 'tool commentary fits');
  assert.deepEqual(metadata(message.activity), rows);
  assert.equal(message.activity.at(-1).detail, 'Current observation.');
  assert.equal(message.content, answer);
});

test('fitting rows at the exact serialized budget keep every field', () => {
  const {activity, message} = run();
  for (let index = 0; index < 100; index++) {
    activity.lateThinking('fit-' + index, 'a'.repeat(3_800), {seconds: 1});
  }
  const last = activity.steps.at(-1);
  last.text += 'b'.repeat(SAVED_LIMIT - JSON.stringify(activity.steps).length);
  const before = JSON.stringify(activity.steps);
  assert.equal(before.length, SAVED_LIMIT);
  activity.finish(answer);

  assert.equal(JSON.stringify(message.activity), before);
  assert.equal(message.content, answer);
});

test('the previous compaction remains exact when it fits the budget', () => {
  const {activity, message} = run();
  for (let index = 0; index < 70; index++) {
    activity.lateThinking('trim-' + index, prose, {seconds: 1});
  }
  activity.tool({id: 'read', name: 'workspace_read', input: {path: 'fixture.txt'},
    output: 'The result.', status: 'done', outcomeConfirmed: true});
  const before = JSON.stringify(activity.steps);
  assert.ok(before.length > SAVED_LIMIT);
  const compacted = JSON.parse(before);
  for (const step of compacted) {
    delete step.input;
    delete step.output;
    if (step.text?.length > 4_000) {
      step.text = step.text.slice(0, 4_000) + '…';
    }
  }
  assert.ok(JSON.stringify(compacted).length <= SAVED_LIMIT);
  activity.finish(answer);

  assert.equal(JSON.stringify(message.activity) === JSON.stringify(compacted), true);
  assert.equal(message.content, answer);
});

test('saving an oversized activity note cannot turn a long list into a question', () => {
  const {activity, message} = run();
  for (let index = 0; index < 112; index++) {
    activity.lateThinking('older-' + index, prose, {seconds: 1});
  }
  const example = 'Which record should the report use?\n'
    + '- East\n- West\n- North\n- South\n- Round\n- Deep\n- Tall';
  const prefixLength = 4_000 - example.indexOf('\n- North') - 2;
  const prefix = 'Illustrative directions.'.padEnd(prefixLength, ' Sample.');
  activity.delta(prefix + '\n\n' + example, 'example');
  activity.cut();
  const note = activity.steps.at(-1);
  assert.deepEqual(findTextQuestions(note.text), []);
  assert.ok(JSON.stringify(activity.steps).length > SAVED_LIMIT);

  activity.finish(answer);

  assert.ok(JSON.stringify(message.activity).length <= SAVED_LIMIT);
  assert.deepEqual(findTextQuestions(note.text), []);
  assert.ok(note.text.startsWith('Illustrative directions.'));
  assert.equal(message.content, answer);
});

test('escaped short previews still fit when their optional text is pruned', () => {
  const {activity, message} = run();
  const packed = '\u0001'.repeat(180);
  for (let index = 0; index < 390; index++) {
    activity.lateThinking('escaped-' + index, packed, {seconds: 1});
  }
  activity.lateThinking('latest', current, {seconds: 2});
  const rows = metadata(activity.steps);
  activity.finish(answer);

  assert.ok(JSON.stringify(message.activity).length <= SAVED_LIMIT, 'escaped rows fit');
  assert.deepEqual(metadata(message.activity), rows);
  assert.equal(message.activity.at(-1).text, current);
  assert.equal(message.content, answer);
});
