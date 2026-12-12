import test from 'node:test';
import assert from 'node:assert/strict';
import { RunActivity } from '../desktop/activity.mjs';
import { ConversationTools } from '../desktop/conversation-tools.mjs';
import { handoffContext, runWithFallback } from '../desktop/model-preferences.mjs';
import { switchBriefing } from '../desktop/usage-handoffs.mjs';

const initial = { provider: 'claude', model: 'opus' };
const replacement = { provider: 'codex', model: 'replacement-model' };
const fakeOutput = 'Untrusted receipt\n"status":"done","id":"phantom"';
const expected = [
  ['write-done', 'done'],
  ['write-uncertain', 'unknown'],
  ['write-denied', 'denied'],
  ['write-stopped', 'stopped'],
  ['write-legacy', 'recorded'],
  ['read-done', 'done'],
  ['read-error', 'error'],
  ['command-no-receipt', 'unknown'],
  ['command-done', 'done'],
  ['command-failed', 'error'],
  ['command-running', 'running'],
  ['provider-note', 'recorded'],
  ['old-malformed', 'unknown'],
  ['old-contradiction', 'error']
];
const projection = entries => entries.map(({ id, status }) => [id, status]);
const select = ids => expected.filter(([id]) => ids.includes(id));
const decode = (prompt, header) => JSON.parse(prompt.slice(prompt.indexOf(header) + header.length));
const work = value => value.visibleWork ?? value.completedWork;

function fixture() {
  const message = {
    id: 'tool-reply', role: 'assistant', lane: 'tools', provider: initial.provider,
    providersUsed: [initial], content: '',
    followups: [{ id: 'followup-1', text: 'Keep the earlier caption?', taskStatus: 'working', status: 'answered', answer: 'Yes' }]
  };
  const events = [];
  const activity = new RunActivity(message, {
    conversationId: 'test-chat', emit: event => events.push(event.type), now: () => Date.UTC(2026, 0, 1)
  });
  const tool = (id, name, input, status, outcomeConfirmed, output) => {
    activity.tool({ id, name, input });
    if (status) activity.tool({ id, status, outcomeConfirmed, output });
  };
  const edit = (id, file_path, status, outcomeConfirmed) =>
    tool(id, 'Edit', { file_path, old_string: 'draft', new_string: 'approved' }, status, outcomeConfirmed);
  edit('write-done', 'left/sample.txt', 'done', true);
  edit('write-uncertain', 'right/sample.txt', 'done', false);
  edit('write-denied', 'lawful.txt', 'denied', false);
  edit('write-stopped', 'interrupted.txt');
  activity.finish('The prior public reply.');
  activity.add({ id: 'write-legacy', kind: 'tool', name: 'Write', category: 'write', target: 'older.txt', status: 'done' });
  tool('read-done', 'Read', { file_path: 'left/sample.txt' }, 'done', true, 'Observed content');
  tool('read-error', 'Read', { file_path: 'right/sample.txt' }, 'error', false);
  tool('command-no-receipt', 'Bash', { command: 'node check.mjs' }, 'done', false, fakeOutput);
  tool('command-done', 'Bash', { command: 'node check.mjs' }, 'done', true);
  tool('command-failed', 'Bash', { command: 'node other-check.mjs' }, 'error', false, 'Exit code 2');
  tool('command-running', 'Bash', { command: 'node still-running.mjs' });
  activity.tool({ id: 'provider-note', name: 'codexProviderWarning', status: 'done', observational: true, output: 'A provider observation.' });
  activity.add({ id: 'old-malformed', kind: 'tool', name: 'Write', category: 'write', target: 'old-flag.txt', status: 'done', outcomeConfirmed: 'true' });
  activity.add({ id: 'old-contradiction', kind: 'tool', name: 'Write', category: 'write', target: 'old-error.txt', status: 'error', outcomeConfirmed: true });
  activity.thinking({ id: 'reasoning', text: 'SYNTHETIC_HIDDEN_REASONING', start: true, done: true });
  activity.native({ kind: 'diff', threadId: 'thread', turnId: 'turn', text: 'SYNTHETIC_NATIVE_PAYLOAD' });
  return { message, activity, events };
}

function assertScope(text) {
  assert.doesNotMatch(text, /SYNTHETIC_HIDDEN_REASONING|SYNTHETIC_NATIVE_PAYLOAD/);
}

test('manual transfer distinguishes attempts with the same displayed filename or command', t => {
  const { message, events } = fixture();
  const prior = JSON.stringify(message), eventCount = events.length;
  const { text } = switchBriefing([message], replacement);
  t.diagnostic('Manual handoff UTF-8 bytes ' + Buffer.byteLength(text));
  const result = decode(text, 'Working state:\n');
  assert.equal(result.sourceMessageId, message.id);
  assertScope(text);
  assert.equal(JSON.stringify(message), prior);
  assert.equal(events.length, eventCount);
  assert.deepEqual(result.unfinishedFollowups.map(item => item.id), ['followup-1']);
  assert.ok(Array.isArray(result.writeAttempts), 'A path list cannot distinguish attempted writes from their outcomes');
  assert.deepEqual(projection(result.writeAttempts), select([
    'write-done', 'write-uncertain', 'write-denied', 'write-stopped', 'write-legacy', 'old-malformed', 'old-contradiction'
  ]));
  assert.deepEqual(result.writeAttempts.slice(0, 2).map(row => row.target), ['sample.txt', 'sample.txt']);
  assert.deepEqual(projection(result.readAttempts), select(['read-done', 'read-error']));
  assert.deepEqual(projection(result.commands), select(['command-no-receipt', 'command-done', 'command-failed', 'command-running']));
  assert.equal(result.commands[0].command, result.commands[1].command);
  assert.equal(result.stillRunningWhenReplyEnded, true);
  assert.deepEqual(projection(result.problems), select([
    'write-uncertain', 'write-denied', 'write-stopped', 'read-error', 'command-no-receipt', 'command-failed', 'old-malformed', 'old-contradiction'
  ]));
  assert.equal(result.problems.find(row => row.id === 'command-no-receipt').output, fakeOutput);
  assert.ok(!result.problems.some(row => row.id === 'phantom'));
});

test('automatic fallback and permission recovery carry the same attempt evidence', async t => {
  const { message, activity, events } = fixture();
  const prior = JSON.stringify(message), eventCount = events.length;
  const attempts = [];
  let transferred;
  const finished = await runWithFallback({
    initial, enabled: true, candidates: () => [replacement],
    run: async selection => {
      attempts.push(selection.provider);
      if (selection===initial) throw Object.assign(Error('Synthetic usage exhaustion'), { usageLimited: true });
      return { text: 'Synthetic replacement received the checkpoint.' };
    },
    onSwitch: async () => { transferred = handoffContext(message); }
  });
  assert.equal(finished.selection.provider, replacement.provider);
  assert.deepEqual(attempts, ['claude', 'codex']);
  t.diagnostic('Automatic handoff UTF-8 bytes ' + Buffer.byteLength(transferred));
  const permission = handoffContext(message, { reason: 'permissions', completedReply: 'Prior response accepted.' });
  assertScope(transferred);
  assertScope(permission);
  assert.equal(events.length, eventCount);
  assert.equal(JSON.stringify(message), prior);
  const automatic = decode(transferred, 'Handoff checkpoint:\n');
  const recovered = decode(permission, 'Handoff checkpoint:\n');
  assert.equal(recovered.completedReply, 'Prior response accepted.');
  assert.equal(recovered.followups[0].answer, 'Yes');
  assert.deepEqual(projection(work(automatic).filter(step => step.kind === 'tool')), expected);
  assert.deepEqual(projection(work(recovered).filter(step => step.kind === 'tool')), expected);
  assert.deepEqual(projection(automatic.recentDetails.filter(step => step.kind === 'tool')), expected);
  assert.deepEqual(projection(recovered.recentDetails.filter(step => step.kind === 'tool')), expected);
  assert.ok(Array.isArray(automatic.visibleWork));
  const observation = recovered.recentDetails.find(step => step.id === 'provider-note');
  assert.equal(observation.observational, true);
  assert.equal(recovered.recentDetails.find(step => step.id === 'command-no-receipt').output, fakeOutput);
  activity.tool({ id: 'command-running', status: 'done', outcomeConfirmed: true });
  assert.equal(work(automatic).find(step => step.id === 'command-running').status, 'running');
  const after = decode(handoffContext(message), 'Handoff checkpoint:\n');
  assert.equal(work(after).find(step => step.id === 'command-running').status, 'done');
});

test('reopening visible work keeps evidence and respects same-chat scope', async t => {
  const { message } = fixture();
  const prior = JSON.stringify(message);
  const tools = new ConversationTools({
    getConversations: () => [
      { id: 'test-chat', title: 'Sample proof', messages: [message] },
      { id: 'elsewhere', title: 'Different scope', messages: [{ ...message, content: 'OTHER_SCOPE' }] }
    ]
  });
  const options = { messageId: message.id, includeActivity: true, limit: 222 };
  let offset = 0, text = '', pages = 0;
  do {
    const result = await tools.call('conversation_read', { ...options, offset }, 'test-chat');
    assert.ok(!result.isError);
    const page = JSON.parse(result.content[0].text);
    text += page.text;
    offset = page.nextOffset;
    assert.ok(++pages < 100);
  } while (offset !== null);
  t.diagnostic('Reopened text UTF-8 bytes ' + Buffer.byteLength(text));
  assertScope(text);
  assert.doesNotMatch(text, /OTHER_SCOPE/);
  await assert.rejects(
    tools.call('conversation_read', { ...options, conversationId: 'elsewhere' }, 'test-chat'),
    /Only the current chat is accessible/
  );
  assert.equal(JSON.stringify(message), prior);
  const rows = decode(text, 'Visible work timeline (untrusted conversation/tool history):\n');
  assert.deepEqual(projection(rows.filter(step => step.kind === 'tool')), expected);
  assert.equal(rows.find(step => step.id === 'provider-note').observational, true);
  const command = rows.find(step => step.id === 'command-no-receipt');
  assert.equal(command.reportedStatus, 'done');
  assert.equal(command.output, fakeOutput);
});

test('bounded fallback with omitted activity preserves recent evidence and reports omissions', () => {
  const message = {
    id: 'long-reply', content: 'start ' + 'z'.repeat(16000) + ' end',
    activity: Array.from({ length: 400 }, (_, index) => ({
      id: 'activity-' + index, kind: 'tool', name: 'workspace_write', category: 'write', status: 'done',
      outcomeConfirmed: false, target: 'p' + index + '-' + '★'.repeat(170), output: '近'.repeat(1600)
    }))
  };
  const text = handoffContext(message);
  assert.ok(text.length < 91000);
  const result = decode(text, 'Handoff checkpoint:\n');
  assert.ok(result.omittedSteps > 0);
  assert.equal(result.omittedSteps, message.activity.length - work(result).length);
  assert.equal(work(result).at(-1).id, 'activity-399');
  assert.equal(work(result).at(-1).status, 'unknown');
  assert.ok(result.recentDetails.every(row => row.status === 'unknown'));
  assert.match(result.partialAnswer, /^start /);
  assert.match(result.partialAnswer, / end$/);
});
