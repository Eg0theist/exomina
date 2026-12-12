import test from 'node:test';
import assert from 'node:assert/strict';
import {activityVisibility} from '../desktop/activity-visibility.mjs';

const standard = (message, running = false) => activityVisibility(message, {standard: true, running});

test('Standard streams one brief narration update while Advanced retains the full work log', () => {
  const prior = {id: 'prior', kind: 'note', text: 'I located the source.'};
  const thinking = {id: 'thought', kind: 'thinking', status: 'running', text: 'Detailed reasoning.'};
  const tool = {id: 'tool', kind: 'tool', status: 'running', title: 'Internal command', input: 'Detailed input'};
  const plan = {id: 'plan', kind: 'native', native: {kind: 'plan'}};
  const reroute = {id: 'reroute', kind: 'reroute', native: {kind: 'reroute'}};
  const latest = {id: 'latest', kind: 'note', text: 'I found the cause and am checking the fix.\n\nFull investigation notes.'};
  const message = {activity: [prior, thinking, tool, plan, reroute, latest]};

  const live = standard(message, true);
  assert.deepEqual(live.updates, [latest]);
  assert.deepEqual(live.progress, {step: latest, text: 'I found the cause and am checking the fix.'});
  assert.deepEqual(live.details, [prior, thinking, tool, plan, reroute]);
  const advanced = activityVisibility(message, {running: true});
  assert.deepEqual(advanced.updates, [prior, reroute, latest]);
  assert.deepEqual(advanced.details, [thinking, tool, plan]);
  assert.deepEqual(standard(message).details, message.activity);

  const longNote = {...latest, text: 'a'.repeat(179) + '😀 followed by additional detail'};
  const longProgress = standard({activity: [longNote]}, true).progress;
  assert.equal(longProgress.text, 'a'.repeat(179) + '…');
});

test('Standard does not surface a tool failure before its recovery is known', () => {
  const failed = {id: 'failed', kind: 'tool', status: 'error', operationKey: 'same', output: 'Raw failure log'};
  const pending = {id: 'pending', kind: 'tool', status: 'running', operationKey: 'same'};
  const settled = {...pending, status: 'done', outcomeConfirmed: true};
  const otherSuccess = {...settled, operationKey: 'different'};

  for (const activity of [[failed], [failed, pending], [failed, settled]]) {
    assert.deepEqual(standard({activity}, true).updates, []);
    assert.deepEqual(activityVisibility({activity}, {running: true}).updates, [failed]);
  }
  const recovered = standard({activity: [failed, settled]});
  assert.deepEqual(recovered.updates, []);
  assert.ok(recovered.recovered.has(failed.id));
  assert.equal(recovered.details[0].output, 'Raw failure log');

  assert.deepEqual(standard({activity: [failed, otherSuccess]}).updates, [failed]);
  const stopped = {id: 'stopped', kind: 'tool', status: 'stopped'};
  const unconfirmed = {id: 'unknown', kind: 'tool', status: 'done', outcomeConfirmed: false};
  const activity = [stopped, unconfirmed];
  assert.deepEqual(standard({activity}, true).updates, []);
  assert.deepEqual(standard({activity}).updates, activity);
});

test('Standard hides retry diagnostics until a retry contributes to a terminal failure', () => {
  const retry = {id: 'retry', kind: 'status', notice: 'retry', status: 'running', text: 'Provider retry detail.'};
  for (const status of ['running', 'done', 'error', 'stopped']) {
    const activity = [{...retry, status}];
    assert.deepEqual(standard({activity}, true).updates, []);
    assert.deepEqual(standard({activity}).updates, []);
    assert.deepEqual(activityVisibility({activity}, {running: true}).updates, activity);
  }

  const exhausted = {...retry, status: 'error'};
  const handoff = {id: 'handoff', kind: 'status', notice: 'handoff', status: 'done', text: 'Continuing with a fallback.'};
  assert.deepEqual(standard({activity: [exhausted, handoff]}, true).updates, []);
  assert.deepEqual(standard({activity: [exhausted, handoff]}).updates, [handoff]);
  for (const errorField of ['error', 'continuationError']) {
    const message = {activity: [exhausted], [errorField]: 'The provider could not continue.'};
    assert.deepEqual(standard(message).updates, [exhausted]);
  }
});

test('Standard keeps user decisions and explicit permission blocks visible during work', () => {
  const explicit = {id: 'explicit', kind: 'tool', status: 'denied', permission: 'You declined this operation.'};
  const unclassified = {id: 'unclassified', kind: 'tool', status: 'denied'};
  const blocker = {id: 'blocker', kind: 'status', status: 'denied', text: 'A guard blocked this operation.'};
  const followup = {id: 'followup', kind: 'followup', followupId: 'f'};
  const question = {id: 'question', kind: 'question', questionId: 'q'};
  const embedded = {id: 'embedded', kind: 'note', text: 'Which format do you prefer?\n\n- PDF\n- Text'};
  const latest = {id: 'latest', kind: 'note', text: 'Checking the output.'};
  const message = {id: 'reply', role: 'assistant', activity: [explicit, unclassified, blocker, followup, question, embedded, latest]};

  assert.deepEqual(standard(message, true).updates, [explicit, blocker, followup, question, embedded, latest]);
  assert.deepEqual(standard(message).updates, [explicit, unclassified, blocker, followup, question, embedded]);
  const latestQuestion = standard({...message, activity: [embedded]}, true);
  assert.deepEqual(latestQuestion.updates, [embedded]);
  assert.equal(latestQuestion.progress, null);
});
