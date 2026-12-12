import test from 'node:test';
import assert from 'node:assert/strict';
import {RunActivity} from '../desktop/activity.mjs';
import {LiveFollowups} from '../desktop/live-followups.mjs';
import {finalizeReply} from '../desktop/next-prompt.mjs';
import {finishRunFailure} from '../desktop/reply-outcomes.mjs';

// The Plannet Demolition reply (Dec 1): the task asked an asynchronous question,
// wrote its finished report after that last tool call, and the user answered the
// card while the reply was finishing. Exomina continued the reply to handle the
// answer, and the report ended up filed as a work note while the short follow-up
// text became the whole reply.

const REPORT_BODY = 'The Kenney yard is built and rendered at native 5120x1440.\n\n### What changed\n\n- 297 actors from one asset family.\n- Four look-first stills are saved for comparison.';
const REPORT = REPORT_BODY + '\n\n<next-prompt>Approve the Kenney look and start the Chaos pass</next-prompt>';
const CARD_ANSWER = 'Your answer to:\nHow do the Kenney stills compare against the Quaternius yard?\nUser answer: Hold so I can playtest live first\nUse these answers for the current task if relevant. They do not grant tool permissions.';
const FOLLOWUP_REPLY = 'Holding here until you have walked the yard live. The launcher now opens the Kenney map.';

function fixture({report = REPORT, ...overrides} = {}) {
  const events = [];
  const message = {id: 'reply', role: 'assistant', content: '', provider: 'antigravity'};
  const activity = new RunActivity(message, {conversationId: 'chat', emit: event => events.push(event), now: () => Date.parse('2026-12-01T07:24:05Z')});
  const run = {message, activity, cancelled: false};
  const chat = {id: 'chat', messages: [{role: 'user', content: 'Try the Kenney pack first.'}, message]};
  const agent = new LiveFollowups({
    getRun: id => id === 'chat' ? run : null, getChat: () => chat,
    prepare: async payload => ({selection: {provider: 'antigravity', model: 'gemini'}, prompt: payload.text, attachments: []}),
    steer: async () => false, execute: async () => ({text: 'Holding here.'}), save: async () => {}, emit: event => events.push(event), stop: () => {},
    ...overrides,
  });
  // What the main task streamed: narration, the asynchronous question, then the finished report.
  activity.delta('Recapturing the four stills now.', 'b1');
  activity.tool({id: 'ask', name: 'ask_user_question_async'});
  activity.tool({id: 'ask', name: 'ask_user_question_async', status: 'done'});
  activity.delta(report, 'b2');
  return {agent, run, message, activity, events};
}

// main.mjs resumeCompletion: seal the reply, record the status row, run the continuation.
const resumeWith = (activity, continuation) => async request => {
  activity.seal();
  activity.permission(`Handling ${request.items.length} ${request.items.length === 1 ? 'follow-up' : 'follow-ups'} before finishing.`);
  return continuation(request);
};
async function tool(activity, id, name, work = async () => {}) {
  activity.tool({id, name});
  await work();
  activity.tool({id, name, status: 'done'});
}
const notes = message => message.activity.filter(step => step.kind === 'note').map(step => step.text);
const answerCard = agent => agent.send({conversationId: 'chat', text: CARD_ANSWER, provider: 'antigravity', questionId: 'card'});

test('an answer arriving as the reply finishes adds to the finished report instead of replacing it', async () => {
  const f = fixture();
  await answerCard(f.agent);
  const result = await f.agent.beforeComplete('chat', {text: REPORT}, resumeWith(f.activity, async ({items}) => {
    await tool(f.activity, 'pick', 'followup_update', () => f.agent.update('chat', {id: items[0].id, status: 'working'}));
    f.activity.delta('The launcher still pointed at the old map; fixing that first.', 'c1');
    await tool(f.activity, 'edit', 'edit_file');
    await tool(f.activity, 'done', 'followup_update', () => f.agent.update('chat', {id: items[0].id, status: 'handled', summary: 'Hold confirmed; launcher opens the Kenney map.'}));
    f.activity.delta(FOLLOWUP_REPLY, 'c2');
    return {text: FOLLOWUP_REPLY};
  }));
  const suggestion = finalizeReply(f.activity, f.message, result);
  assert.equal(f.message.content, REPORT_BODY + '\n\n' + FOLLOWUP_REPLY, 'the report stays the reply and the follow-up text is added below it');
  assert.deepEqual(notes(f.message), ['Recapturing the four stills now.', 'The launcher still pointed at the old map; fixing that first.'], 'only narration is filed as work notes');
  assert.equal(suggestion, '', 'the report\'s suggested next step is stale once the answer changed course');
  const card = f.message.activity.findIndex(step => step.kind === 'followup');
  const status = f.message.activity.findIndex(step => step.kind === 'status' && /^Handling 1 follow-up/.test(step.text));
  assert.ok(card >= 0 && card < status, 'the follow-up card is still anchored above the continuation');
  assert.equal(f.message.activity[card].status, 'done');
  assert.equal(f.message.followups[0].taskStatus, 'handled');
});

test('a failed second follow-up round keeps the report and the first follow-up reply', async () => {
  const f = fixture();
  await answerCard(f.agent);
  let round = 0;
  await assert.rejects(f.agent.beforeComplete('chat', {text: REPORT}, resumeWith(f.activity, async ({items}) => {
    if (++round === 1) {
      await f.agent.send({conversationId: 'chat', text: 'Also lower the sun a little.', provider: 'antigravity'});
      await tool(f.activity, 'done', 'followup_update', () => f.agent.update('chat', {id: items[0].id, status: 'handled', summary: 'Hold confirmed.'}));
      f.activity.delta(FOLLOWUP_REPLY, 'c2');
      return {text: FOLLOWUP_REPLY};
    }
    f.activity.delta('Lowering the sun angle now.', 'd1');
    throw Error('The connection closed before the reply finished.');
  })), /connection closed/);
  await f.agent.failed('chat', 'The connection closed before the reply finished.');
  finishRunFailure(f.run, 'The connection closed before the reply finished.');
  assert.equal(f.message.content, REPORT_BODY + '\n\n' + FOLLOWUP_REPLY, 'neither completed part of the reply is lost');
  assert.equal(f.message.continuationError, 'The connection closed before the reply finished.');
  assert.equal(f.message.error, undefined);
  assert.ok(notes(f.message).includes('Lowering the sun angle now.'), 'the failed round\'s narration stays visible');
  assert.ok(!notes(f.message).some(text => text.includes('Kenney yard is built')), 'the report is not filed as a work note');
  assert.deepEqual(f.message.followups.map(item => item.taskStatus), ['handled', 'blocked']);
});

test('a failed continuation restores the whole sealed reply, its notices and an unstreamed final part', () => {
  const sealedRun = content => {
    const message = {id: 'reply', role: 'assistant', content: ''};
    const activity = new RunActivity(message, {conversationId: 'chat', emit: () => {}});
    activity.delta(content, 'a');
    activity.seal();
    return {message, activity};
  };
  {
    // The delivery check failed after follow-ups finished with one still blocked.
    const notice = 'Follow-ups needing attention:\n- Lower the sun: blocked on a lighting decision.';
    const {message, activity} = sealedRun('Report.\n\nFirst follow-up done.');
    activity.delta('Checking the package.', 'b');
    finishRunFailure({message, activity, completedResult: {text: 'First follow-up done.\n\n' + notice, modelText: 'First follow-up done.', hostNotices: [notice]}}, 'Failed.');
    assert.equal(message.content, 'Report.\n\nFirst follow-up done.\n\n' + notice);
  }
  {
    // Streamed blocks and the provider's final text differ only in spacing.
    const {message, activity} = sealedRun('Report.\n\nLine one.\nLine two.');
    finishRunFailure({message, activity, completedResult: {text: 'Line one.\n\nLine two.'}}, 'Failed.');
    assert.equal(message.content, 'Report.\n\nLine one.\nLine two.');
  }
  {
    // A final part returned without being streamed is not lost.
    const {message, activity} = sealedRun('Report.');
    finishRunFailure({message, activity, completedResult: {text: 'Unstreamed follow-up reply.\n<next-prompt>Walk the yard live</next-prompt>'}}, 'Failed.');
    assert.equal(message.content, 'Report.\n\nUnstreamed follow-up reply.');
  }
  {
    // Text that merely occurs earlier in the reply is not the latest completed part.
    const {message, activity} = sealedRun('Earlier status: pending review. Then the yard was rebuilt.');
    finishRunFailure({message, activity, completedResult: {text: 'pending review'}}, 'Failed.');
    assert.equal(message.content, 'Earlier status: pending review. Then the yard was rebuilt.\n\npending review');
  }
});

test('a stop before Exomina seals a long finished answer keeps it as the reply without a clipped note', async () => {
  const lines = Array.from({length: 400}, (_, index) => `- Placed actor ${index + 1} with its calibrated pivot and scale.`).join('\n');
  const body = REPORT_BODY + '\n\n' + lines;
  let release;
  const f = fixture({report: body, execute: () => new Promise(resolve => { release = resolve; })});
  await answerCard(f.agent);
  // The stop lands while finishing waits for the follow-up's side answer.
  const finishing = f.agent.beforeComplete('chat', {text: body}, () => assert.fail('A stopped task must not continue.'));
  while (!release) await new Promise(resolve => setImmediate(resolve));
  f.run.cancelled = true;
  release({text: 'Holding here.'});
  await assert.rejects(finishing, /Stopped/);
  await f.agent.failed('chat', 'Stopped.').catch(() => {});
  finishRunFailure(f.run, 'Stopped.');
  assert.equal(f.message.content, body);
  assert.deepEqual(notes(f.message), ['Recapturing the four stills now.'], 'the answer is not also filed as a clipped work note');
  assert.equal(f.message.continuationError, 'Stopped.');
});

test('a stop right after a follow-up turn finished keeps that turn\'s answer in the reply', async () => {
  const f = fixture();
  await answerCard(f.agent);
  await assert.rejects(f.agent.beforeComplete('chat', {text: REPORT}, resumeWith(f.activity, async ({items}) => {
    await tool(f.activity, 'done', 'followup_update', () => f.agent.update('chat', {id: items[0].id, status: 'handled', summary: 'Hold confirmed.'}));
    f.activity.delta(FOLLOWUP_REPLY, 'c2');
    // The provider turn has completed; the stop arrives while Exomina waits on a question window.
    f.run.cancelled = true;
    return {text: FOLLOWUP_REPLY};
  })), /Stopped/);
  await f.agent.failed('chat', 'Stopped.').catch(() => {});
  finishRunFailure(f.run, 'Stopped.');
  assert.equal(f.message.content, REPORT_BODY + '\n\n' + FOLLOWUP_REPLY);
  assert.ok(!notes(f.message).some(text => text.includes('Holding here until')), 'the finished follow-up answer is not filed as a work note');
  assert.equal(f.message.followups[0].taskStatus, 'handled');
});

test('a restart that ends the reply with a follow-up pending keeps a long report as the reply only', async () => {
  // Work notes are clipped at 20,000 characters, so a long report filed as a note
  // could not be matched back and stayed in the work details as a cut-off copy.
  const lines = Array.from({length: 400}, (_, index) => `- Placed actor ${index + 1} with its calibrated pivot and scale.`).join('\n');
  const body = REPORT_BODY + '\n\n' + lines;
  assert.ok(body.length > 20000);
  const f = fixture({report: body + '\n\n<next-prompt>Walk the Kenney yard live</next-prompt>', completionBoundary: () => ({kind: 'update_restart', buildId: 'new-build'})});
  await answerCard(f.agent);
  const result = await f.agent.beforeComplete('chat', {text: f.message.content}, () => assert.fail('An approved restart must not resume inference.'));
  finalizeReply(f.activity, f.message, result);
  assert.equal(f.message.content, body);
  assert.deepEqual(notes(f.message), ['Recapturing the four stills now.'], 'the report is not also kept as a clipped work note');
  assert.equal(f.message.followups[0].completionDeferred.kind, 'update_restart');
  assert.equal(f.message.followups[0].taskStatus, 'working');
});
