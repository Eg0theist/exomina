import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveFollowups, restartResumptions, RESTART_RESUME_HOURS } from '../desktop/live-followups.mjs';

function fixture(overrides = {}) {
  const run = { message: { id: 'main-reply', content: 'Working.', activity: [] }, cancelled: false };
  const chat = { id: 'chat', messages: [{ role: 'user', content: 'Original task.' }, run.message] };
  const agent = new LiveFollowups({ getRun: id => id === 'chat' ? run : null, getChat: () => chat, prepare: async p => ({ selection: { provider: 'claude', model: 'm' }, prompt: p.text, attachments: [] }),
    steer: async () => true, execute: async () => ({ text: 'Tracked for the main task.' }), save: async () => {}, emit: () => {}, stop: () => {}, ...overrides });
  return { agent, run, chat, send: text => agent.send({ conversationId: 'chat', text, provider: 'claude' }) };
}
const settle = f => Promise.all([...f.agent.pending.values()].map(w => w.promise));

test('a follow-up the task never picked up is listed until the task marks it', async () => {
  const f = fixture(); const sent = await f.send('Also build a blue theme.'); await settle(f);
  assert.deepEqual(f.agent.untouched('chat').map(item => item.id), [sent.followup]);
  await f.agent.update('chat', { id: sent.followup, status: 'working', summary: 'Design started; build remains.' });
  assert.deepEqual(f.agent.untouched('chat'), []);
  assert.deepEqual(f.agent.untouched('another-chat'), []);
});

test('a restart approved over an untouched follow-up is withdrawn once and the task continues', async () => {
  let boundary = { kind: 'update_restart', buildId: 'new-build' }, postponements = 0; const prompts = [];
  const f = fixture({ completionBoundary: () => boundary, postponeBoundary: async () => { postponements++; boundary = null; return true; } });
  const sent = await f.send('Also build a blue theme.'); await settle(f);
  const result = await f.agent.beforeComplete('chat', { text: 'Restart approved.' }, async ({ items, prompt }) => {
    prompts.push(prompt);
    await f.agent.update('chat', { id: items[0].id, status: 'handled', summary: 'Theme built and checked.' });
    boundary = { kind: 'update_restart', buildId: 'newer-build' };
    return { text: 'Theme done; restart approved again.' };
  });
  const item = f.run.message.followups[0];
  assert.equal(postponements, 1); assert.equal(prompts.length, 1);
  assert.match(prompts[0], /restart approved earlier in this reply was withdrawn/);
  assert.equal(item.id, sent.followup); assert.equal(item.taskStatus, 'handled'); assert.equal(item.completionDeferred, undefined);
  assert.equal(result.text, 'Theme done; restart approved again.');
});

test('a second restart over still-unfinished work parks it instead of postponing again', async () => {
  let boundary = { kind: 'update_restart', buildId: 'new-build' }, postponements = 0, turns = 0;
  const f = fixture({ completionBoundary: () => boundary, postponeBoundary: async () => { postponements++; boundary = null; return true; } });
  await f.send('Also build a blue theme.'); await settle(f);
  await f.agent.beforeComplete('chat', { text: 'Restart approved.' }, async () => { turns++; boundary = { kind: 'update_restart', buildId: 'new-build' }; return { text: 'Restarting.' }; });
  const item = f.run.message.followups[0];
  assert.equal(postponements, 1); assert.equal(turns, 1);
  assert.equal(item.taskStatus, 'working'); assert.equal(item.completionDeferred.kind, 'update_restart');
});

test('a restart that cannot be withdrawn still parks the request durably', async () => {
  const f = fixture({ completionBoundary: () => ({ kind: 'update_restart', buildId: 'new-build' }), postponeBoundary: async () => false });
  await f.send('Also build a blue theme.'); await settle(f);
  await f.agent.beforeComplete('chat', { text: 'Restart approved.' }, () => assert.fail('must not resume'));
  assert.equal(f.run.message.followups[0].completionDeferred.buildId, 'new-build');
});

test('work the task had picked up is parked without withdrawing the restart', async () => {
  let postponements = 0;
  const f = fixture({ completionBoundary: () => ({ kind: 'update_restart', buildId: 'new-build' }), postponeBoundary: async () => { postponements++; return true; } });
  const sent = await f.send('Verify the install.'); await settle(f);
  await f.agent.update('chat', { id: sent.followup, status: 'working', summary: 'Packaged; install check remains.' });
  await f.agent.beforeComplete('chat', { text: 'Restart approved.' }, () => assert.fail('must not resume'));
  assert.equal(postponements, 0); assert.match(f.run.message.followups[0].summary, /Previous progress: Packaged/);
});

test('parked requests continue once after reopening, in their own chat only', () => {
  const at = new Date('2026-11-10T18:00:00Z'), now = at.getTime() + 60000;
  const card = (id, extra = {}) => ({ id, text: 'Request ' + id, taskStatus: 'working', completionDeferred: { kind: 'update_restart', at: at.toISOString() }, ...extra });
  const chats = [
    { id: 'a', messages: [{ followups: [card('one'), card('two'), card('done', { taskStatus: 'handled' }), { id: 'plain', text: 'Old card', taskStatus: 'pending' }] }] },
    { id: 'private', private: true, messages: [{ followups: [card('p')] }] },
    { id: 'rnd', rndProgramId: 'x', messages: [{ followups: [card('r')] }] },
    { id: 'none', messages: [{ role: 'user', content: 'hi' }] },
  ];
  const first = restartResumptions(chats, now);
  assert.deepEqual(first.map(entry => [entry.conversationId, entry.items.map(item => item.id)]), [['a', ['one', 'two']]]);
  assert.match(first[0].text, /reopened after the approved restart/); assert.match(first[0].text, /- Request one\n- Request two$/);
  // Not marked until the continuation was accepted, so a failed start can be retried.
  assert.equal(restartResumptions(chats, now).length, 1);
  first[0].resumed(new Date(now));
  assert.equal(restartResumptions(chats, now).length, 0);
  assert.equal(chats[0].messages[0].followups[0].completionDeferred.resumedAt, new Date(now).toISOString());
});

test('requests parked long ago wait for the user instead of starting unprompted', () => {
  const at = new Date('2026-11-10T18:00:00Z');
  const chats = [{ id: 'a', messages: [{ followups: [{ id: 'old', text: 'Old', taskStatus: 'working', completionDeferred: { kind: 'update_restart', at: at.toISOString() } }] }] }];
  assert.equal(restartResumptions(chats, at.getTime() + RESTART_RESUME_HOURS * 3600000 + 1).length, 0);
  assert.equal(restartResumptions(chats, at.getTime() + RESTART_RESUME_HOURS * 3600000 - 1).length, 1);
});
