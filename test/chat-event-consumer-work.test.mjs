import test from 'node:test';
import assert from 'node:assert/strict';
import {ChatMemoryService} from '../desktop/chat-memory-service.mjs';
import {ChatMemoryTree} from '../desktop/chat-memory-tree.mjs';
import {DiscordTasks} from '../desktop/discord-tasks.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

const delta = {
  type: 'chat.delta',
  conversationId: 'fixture-chat',
  text: 'Synthetic reply fragment.',
};

test('chat memory skips privacy lookups for events it will never record', () => {
  const lookups = [];
  const memory = new ChatMemoryService({
    isPrivate(id) {
      lookups.push(id);
      return false;
    },
  });
  const queue = memory.queue;
  for (const event of [
    delta,
    {type: 'chat.activity', step: {kind: 'note', text: 'Work in progress'}},
    {type: 'chat.followup'},
    {type: 'chat.question'},
    {type: 'chat.helper', helper: {status: 'running', text: 'In progress'}},
  ]) {
    memory.emitted({...event, conversationId: delta.conversationId});
  }
  assert.deepEqual(lookups, []);
  assert.equal(memory.queue, queue);
});

test('chat memory records all eligible events and respects current privacy', async t => {
  let memory;
  const directory = await temporaryDirectory(t, 'exomina-chat-event-consumers-', {
    dispose: () => memory?.close(),
  });
  const tree = new ChatMemoryTree(directory);
  const privateChats = new Set(['already-private']);
  memory = new ChatMemoryService({
    tree,
    settings: () => ({chatMemoryEnabled: true}),
    isPrivate: id => privateChats.has(id),
  });
  const events = [
    {type: 'chat.followup', followup: {id: 'followup', text: 'Follow-up source.'}},
    {
      type: 'chat.question',
      question: {id: 'card', questions: [{id: 'choice', question: 'Pick a color.'}]},
    },
    {
      type: 'chat.helper',
      helper: {
        id: 'fixture-helper', status: 'complete', provider: 'codex',
        model: 'synthetic-model', text: 'Helper evidence.',
      },
    },
  ];

  for (const event of events) {
    memory.emitted({...event, conversationId: 'public'});
    const queue = memory.queue;
    memory.emitted({...event, conversationId: 'already-private'});
    assert.equal(memory.queue, queue, 'a private event never joins the recording queue');
    memory.emitted({...event, conversationId: 'private-before-write'});
  }
  privateChats.add('private-before-write');
  await memory.queue;

  assert.equal(memory.failures, 0);
  assert.equal((await tree.stats('already-private')).total, 0);
  assert.equal((await tree.stats('private-before-write')).total, 0);
  assert.equal((await tree.stats('public')).total, 3);
  const rows = await Promise.all(events.map((_, id) => tree.zoom('public', id, 1)));
  assert.deepEqual(rows.map(row => row.text), [
    'Follow-up source.',
    'Question card card:\n[{"id":"choice","question":"Pick a color."}]',
    '[codex/synthetic-model] Helper evidence.',
  ]);
});

test('Discord ignores unrelated events before looking up a task chat', () => {
  const lookups = [];
  const tasks = new DiscordTasks({
    getChat(id) {
      lookups.push(id);
      return {id};
    },
  });
  for (const event of [
    delta,
    {type: 'chat.done'},
    {type: 'chat.activity', step: {kind: 'thinking'}},
    {type: 'chat.segment', step: {kind: 'message'}},
    {type: 'chat.question', question: {id: 'answered', status: 'answered'}},
  ]) {
    tasks.event({...event, conversationId: delta.conversationId});
  }
  assert.deepEqual(lookups, []);
});

test('Discord still sends eligible progress and questions in order', async () => {
  const conversationId = delta.conversationId;
  const channel = {type: 'discord', userId: 'fixture-user', chatKey: 'fixture-dm'};
  const identity = {userId: channel.userId, chatKey: channel.chatKey};
  const sent = [];
  const tasks = new DiscordTasks({
    getChat: id => id === conversationId ? {id, channel} : undefined,
    now: () => 60_000,
  });
  tasks.attach({
    desktopIdentity: () => null,
    taskIdentity: requested => requested === channel ? identity : null,
    currentIdentity: requested => requested === identity,
    async sendTask(requested, text) {
      sent.push({chat: requested.chatKey, text});
    },
  });

  tasks.event({
    type: 'chat.segment',
    conversationId,
    step: {kind: 'note', text: 'Progress note.'},
  });
  tasks.event({
    type: 'chat.activity',
    conversationId,
    step: {kind: 'tool', title: 'Rate-limited repeat'},
  });
  const question = {
    id: 'fixture-card', status: 'waiting', questions: [{id: 'q', question: 'Ready?'}],
  };
  tasks.event({type: 'chat.question', conversationId, question});
  tasks.event({type: 'chat.question', conversationId, question});
  await tasks.deliveries.get(channel.chatKey);
  assert.deepEqual(sent, [
    {chat: channel.chatKey, text: 'Working: Progress note.'},
    {
      chat: channel.chatKey,
      text: 'Question fixture-card\nq: Ready?\n\n/answer fixture-card your answer\n' +
        'Answers do not approve actions.',
    },
  ]);
});
