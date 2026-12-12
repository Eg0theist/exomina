import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {ArchiveStore} from '../desktop/archive.mjs';
import {ChatMemoryService} from '../desktop/chat-memory-service.mjs';
import {ChatMemoryTree} from '../desktop/chat-memory-tree.mjs';
import {cleanChat, createDataExport, writeDataExportFile} from '../desktop/data-export.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

const decision = {
  request: 'Steeringmarker – use the Königsweg 🌱',
  reply: 'Replymarker\n```text\nExact réponse 你好\n```',
  outcome: 'Outcomemarker – 已处理',
  question: 'Questionmarker – which alternative?',
  answer: 'Selectionmarker – custom 🌙\nSecond line',
  pending: 'Pendingmarker – choose later?',
};
const excluded = /HIDDEN_DECISION|UNSENT_CHOICE|PARTIAL_ANSWER|PRIVATE_CHAT|PRIVATE_LOCATION/;

function fixture() {
  const parent = {
    id: 'parent', role: 'assistant', content: 'Ordinary parent reply',
    followups: [
      {
        id: 'steering', status: 'answered', taskStatus: 'handled',
        text: decision.request, answer: decision.reply, summary: decision.outcome,
        finishedAt: '2026-10-20T13:42:00Z',
        completionDeferred: {checkpoint: 'HIDDEN_DECISION'},
        reads: [{output: 'HIDDEN_DECISION'}],
        attachments: [{
          id: 'upload-1', kind: 'file', name: 'PRIVATE_LOCATION/plan.md',
          mimeType: 'text/markdown', bytes: 12, dataBase64: 'HIDDEN_DECISION',
        }],
      },
      {id: 'stream', text: 'In progress', status: 'answering', answer: 'PARTIAL_ANSWER'},
    ],
    questions: [
      {
        id: 'choice', status: 'answered', receipt: {runtime: 'HIDDEN_DECISION'},
        questions: [{
          id: 'reasoning', question: decision.question,
          options: [{label: 'Standard', description: 'Use the usual route'}],
        }],
        answers: {reasoning: {answers: [decision.answer], opaque: 'HIDDEN_DECISION'}},
      },
      {
        id: 'later', status: 'open',
        questions: [{id: 'choice', question: decision.pending, options: []}],
        answers: {choice: {answers: ['UNSENT_CHOICE']}},
      },
    ],
  };
  const chat = {
    id: 'transcript', title: 'Synthetic conversation', provider: 'codex',
    messages: [parent, {id: 'next', role: 'user', content: 'Next ordinary message'}],
  };
  const privateChat = {
    id: 'temporary', private: true,
    messages: [{id: 'private', role: 'assistant', content: 'PRIVATE_CHAT'}],
  };
  const conversations = [chat, privateChat];
  const store = {state: {conversations}, conversation: id => conversations.find(c => c.id === id)};
  return {store, chat};
}

async function setup(t, enabled = false) {
  let tree, archive;
  const dir = await temporaryDirectory(t, 'exomina-decision-transfer-', {
    dispose: async () => {
      try {
        archive?.close();
      } finally {
        await tree?.close();
      }
    },
  });
  const {store, chat} = fixture();
  tree = new ChatMemoryTree(dir);
  const memory = new ChatMemoryService({
    tree, settings: () => ({chatMemoryEnabled: enabled}),
  });
  await memory.sync(chat);
  return {
    store, chat, dir, chatMemoryTree: tree,
    async openArchive() {
      archive ??= new ArchiveStore(path.join(dir, 'target'));
      await archive.init();
      return archive;
    },
  };
}

function assertDecisionText(text) {
  for (const value of Object.values(decision)) {
    assert.ok(text.includes(value), `Missing ${JSON.stringify(value)}`);
  }
  assert.doesNotMatch(text, excluded);
}

test('file and collected JSON export retain decisions with chat memory off', async t => {
  const data = await setup(t);
  const input = {scope: 'chats', format: 'json'};
  const file = path.join(data.dir, 'decisions.json');
  const before = structuredClone(data.store.state);
  await writeDataExportFile(data, input, file);
  const disk = JSON.parse(await readFile(file, 'utf8'));
  const collected = JSON.parse((await createDataExport(data, input)).content);
  assert.equal(disk.version, 1);
  assert.equal(disk.chats.length, 1);
  assert.deepEqual(disk.chats, collected.chats);
  assert.equal(disk.chats[0].chatMemory.originalCount, 0);
  const [parent, next] = disk.chats[0].messages;
  assert.deepEqual(next, {id: 'next', role: 'user', content: 'Next ordinary message'});
  assert.deepEqual(parent.followups?.[0], {
    id: 'steering', status: 'answered', taskStatus: 'handled', text: decision.request,
    answer: decision.reply, summary: decision.outcome,
    attachments: [{id: 'upload-1', kind: 'file', mimeType: 'text/markdown',
      bytes: 12, name: 'plan.md'}],
  });
  assert.deepEqual(parent.followups[1], {id: 'stream', text: 'In progress', status: 'answering'});
  assert.deepEqual(parent.questions, [
    {id: 'choice', status: 'answered', questions: [{
      id: 'reasoning', question: decision.question,
      options: [{label: 'Standard', description: 'Use the usual route'}],
      answers: [decision.answer],
    }]},
    {id: 'later', status: 'open', questions: [{id: 'choice', question: decision.pending}]},
  ]);
  assert.doesNotMatch(JSON.stringify(disk), excluded);
  assert.deepEqual(data.store.state, before);
  await assert.rejects(createDataExport(data, {scope: 'chat', conversationId: 'temporary'}),
    /Temporary chats cannot be exported/);
  data.store.state.clientScopes = {bindings: [{}]};
  await assert.rejects(createDataExport(data, input), /preserve client boundaries/);
});

test('file and collected Markdown retain verbatim decision text with chat memory off', async t => {
  const data = await setup(t);
  const input = {scope: 'chat', conversationId: 'transcript', format: 'markdown'};
  const file = path.join(data.dir, 'decisions.md');
  await writeDataExportFile(data, input, file);
  const disk = await readFile(file, 'utf8');
  const {content} = await createDataExport(data, input);
  for (const text of [disk, content]) {
    assertDecisionText(text);
    assert.ok(text.indexOf('Ordinary parent reply') < text.indexOf(decision.request));
    assert.ok(text.indexOf(decision.pending) < text.indexOf('Next ordinary message'));
    assert.match(text, /\*\*Question card\*\* · open\n\nPendingmarker/);
    assert.match(text, /\*\*User answer\*\*\n\nSelectionmarker/);
  }
});

test('decision transcript coexists with unchanged chat memory originals', async t => {
  const data = await setup(t, true);
  const input = {scope: 'chat', conversationId: 'transcript'};
  const before = await data.chatMemoryTree.originals('transcript', {limit: 128});
  assert.ok(before.originals.length > 0);
  const {content} = await createDataExport(data, input);
  const [chat] = JSON.parse(content).chats;
  assert.equal(chat.messages[0].followups?.[0].answer, decision.reply);
  assert.deepEqual(chat.chatMemory.originals.map(row => row.sourceHash),
    before.originals.map(row => row.sourceHash));
  const markdown = (await createDataExport(data, {...input, format: 'markdown'})).content;
  const [transcript, journal] = markdown.split('## Synthetic conversation: original chat memory');
  assertDecisionText(transcript);
  assert.equal(transcript.split(decision.reply).length - 1, 1);
  assert.ok(journal.includes(decision.reply));
});

test('an export with the new fields still imports the ordinary version 1 transcript', async t => {
  const data = await setup(t);
  const file = path.join(data.dir, 'version-1.json');
  await writeDataExportFile(data, {scope: 'chats'}, file);
  const target = await data.openArchive();
  const preview = await target.previewFile(file, {exominaOnly: true});
  assert.equal(preview.conversationCount, 1);
  assert.equal((await target.commit(preview.token)).added, 1);
  assert.equal(target.search('Ordinary parent reply').total, 1);
});

test('cloud chat projection retains its original fields for the same message', () => {
  const {chat} = fixture();
  const [message] = [chat].map(cleanChat)[0].messages;
  assert.deepEqual(Object.keys(message), ['id', 'role', 'content', 'provider']);
});
