import test from 'node:test';
import assert from 'node:assert/strict';
import {timeContext} from '../desktop/time-context.mjs';
import {pendingQuestionContext} from '../desktop/user-questions.mjs';

const fixedClock = new Date(2031, 5, 20, 12);
const stamp = hour => new Date(2031, 5, 20, hour).toISOString();

function countMessages(history) {
  let visits = 0;
  const messages = new Proxy(history, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) {
        visits++;
      }
      return Reflect.get(target, key, receiver);
    },
  });
  return {messages, visits: () => visits};
}

function question(id, status = 'open') {
  return {
    id, status, questions: [{id: 'choice', question: 'Choose a sample 🟢'}],
    createdAt: stamp(9), requireAnswer: status === 'waiting',
  };
}

test('clock context reads the dated edges and keeps the original time precedence', () => {
  const first = {startedAt: stamp(6)};
  const last = {createdAt: stamp(10), startedAt: stamp(9)};
  const middle = Array(400).fill({createdAt: stamp(8)});
  const {messages, visits} = countMessages([{}, first, ...middle, last, {}]);
  const result = timeContext(messages, fixedClock);
  assert.equal(result, timeContext([first, last], fixedClock));
  assert.match(result, /previous message was 2031-06-20 10:00 \(2 hours ago\)/);
  assert.ok(visits() <= 4, 'read ' + visits() + ' messages for two edges');
});

test('clock context needs one pass for a history with no recorded dates', () => {
  const history = Array.from({length: 400}, () => ({}));
  const {messages, visits} = countMessages(history);
  assert.equal(timeContext(messages, fixedClock), timeContext([], fixedClock));
  assert.ok(visits() <= history.length, 'read ' + visits() + ' undated messages');
});

test('the prompt projects only the newest six open cards in saved order', () => {
  const groups = Array.from({length: 8}, (_, index) =>
    question('card-' + index, index % 2 ? 'waiting' : 'open'));
  const answered = question('answered', 'answered');
  const earlier = Array(400).fill({questions: [answered]});
  const history = [
    ...earlier,
    {questions: groups.slice(0, 2)},
    {questions: [groups[2], answered, ...groups.slice(3, 5)]},
    {questions: groups.slice(5).map(group => ({...group, expiresAt: stamp(11)}))},
  ];
  history.length++;
  const {messages, visits} = countMessages(history);
  const result = pendingQuestionContext(messages);
  assert.deepEqual(JSON.parse(result.split('\n')[1]), groups.slice(-6));
  assert.ok(visits() <= 4, 'read ' + visits() + ' messages for six recent cards');
});

test('an old waiting card remains eligible through undated and settled history', () => {
  const old = question('still-waiting', 'waiting');
  const earlier = {questions: [old]};
  const later = {questions: [question('closed', 'answered')]};
  const history = [earlier, ...Array(400).fill({}), later];
  assert.deepEqual(JSON.parse(pendingQuestionContext(history).split('\n')[1]), [old]);
  assert.equal(pendingQuestionContext(history.slice(1)), '');
});
