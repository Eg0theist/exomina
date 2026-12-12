import test from 'node:test';
import assert from 'node:assert/strict';
import { realtimeConversationContext, realtimeRecentConversation, REALTIME_CONTEXT_LIMIT } from '../desktop/realtime-voice-context.mjs';
import { SubscriptionRealtimeVoice } from '../desktop/realtime-voice.mjs';

test('a huge latest reply retains the current question, reply beginning, and latest correction', () => {
  const messages = [{ role: 'user', id: 'question', content: 'We are fixing voice context in this chat.' }, { role: 'assistant', id: 'reply', content: 'Beginning of relevant answer. ' + 'x'.repeat(50000) + ' Latest correction: live replies are still unverified.' }];
  const text = realtimeRecentConversation(messages), entries = JSON.parse(text);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].content, messages[0].content);
  assert.match(entries[1].content, /Beginning of relevant answer/);
  assert.match(entries[1].content, /Latest correction: live replies are still unverified/);
  assert.match(entries[1].content, /middle omitted/);
  assert.ok(text.length <= 12000);
});

test('voice handoff keeps the newest turn when its excerpt expands in JSON', () => {
  const messages = [
    { role: 'assistant', id: 'earlier', content: 'Keep the earlier observation.' },
    {
      role: 'user',
      id: 'latest',
      content: 'Start of the typed turn. ' + '\u0001'.repeat(3700)
        + ' Finish with the revised detail.\npassword=synthetic-value\n',
      attachments: [{ name: 'map.txt', kind: 'file' }],
    },
  ];
  const recent = realtimeRecentConversation(messages, 8500);
  const snapshot = realtimeConversationContext({ chat: { id: 'test', messages } });
  assert.ok(snapshot.includes(recent));
  assert.ok(snapshot.length <= REALTIME_CONTEXT_LIMIT);
  assert.ok(recent.length <= 8500);
  const entries = JSON.parse(recent);
  assert.deepEqual(entries.map(entry => entry.id), ['earlier', 'latest']);
  const latest = entries.at(-1);
  assert.match(latest.content, /^Start of the typed turn\./);
  assert.match(latest.content, /Finish with the revised detail\./);
  assert.equal(latest.content.match(/middle omitted/g)?.length, 1);
  assert.match(latest.content, /\[credential redacted\]/);
  assert.doesNotMatch(snapshot, /synthetic-value/);
  assert.deepEqual(latest.attachments, [{ name: 'map.txt', kind: 'file' }]);
});

test('oversized follow-up details leave the latest voice turn and fitting attachments', () => {
  const content = 'Current turn starts. ' + 'x'.repeat(1800) + ' Current turn ends.';
  const attachments = [{ name: 'drawing.txt', kind: 'file' }];
  const messages = [{
    role: 'assistant',
    id: 'current',
    content,
    attachments,
    followups: Array.from({ length: 2 }, () => ({
      text: '\u0001'.repeat(400),
      answer: '\u0001'.repeat(500),
    })),
  }];
  const recent = realtimeRecentConversation(messages, 8500);
  const snapshot = realtimeConversationContext({ chat: { id: 'test', messages } });
  assert.ok(snapshot.includes(recent));
  assert.ok(recent.length <= 8500);
  assert.deepEqual(JSON.parse(recent), [{ role: 'assistant', id: 'current', content, attachments }]);
});

test('fitting recent voice rows keep their exact JSON', () => {
  const content = 'Small "quoted" detail.\n';
  const attachments = [{ name: 'diagram.txt', kind: 'file' }];
  const result = realtimeRecentConversation([{
    role: 'user', id: 'small', content, attachments, voice: { mode: 'realtime' },
    followups: [{ text: 'Which detail?', answer: 'This one.' }],
  }], 8500);
  assert.equal(result, JSON.stringify([{
    role: 'user', id: 'small', content, voice: true,
    followups: [{ question: 'Which detail?', answer: 'This one.' }], attachments,
  }]));
});

test('recent voice context stops once it has sixteen eligible messages', () => {
  const oldest = {get role() { assert.fail('an older message was inspected'); }};
  const recent = Array.from({length: 16}, (_, index) => ({
    role: index % 2 ? 'assistant' : 'user',
    id: 'recent-' + index,
    content: 'Current detail ' + index,
  }));
  const messages = [oldest, ...recent.slice(0, 8),
    {role: 'assistant', error: true, content: 'Failed answer'},
    ...recent.slice(8), {role: 'system', content: 'Internal event'}];
  assert.deepEqual(JSON.parse(realtimeRecentConversation(messages)), recent);
});

test('voice context uses both earlier tree decisions and recent originals across model switches', () => {
  const context = realtimeConversationContext({ chat: { id: 'current', title: 'Voice repair', messages: [{ role: 'user', provider: 'claude', content: 'Keep the private GitHub repository.' }, { role: 'assistant', provider: 'codex', content: 'Voice replies need current context.', voice: { mode: 'realtime' } }] }, memoryPlan: { view: { entries: [{ id: 0, count: 16, text: 'Earlier decision: preserve existing chat history.' }, { id: 16, count: 1, pending: true, text: 'Do not invent this pending content.' }] } } });
  assert.match(context, /continues the currently open Exomina chat/);
  assert.match(context, /preserve existing chat history/);
  assert.match(context, /Keep the private GitHub repository/);
  assert.match(context, /"voice":true/);
  assert.match(context, /Summary pending; this range is unavailable/);
  assert.doesNotMatch(context, /Do not invent this pending content/);
  assert.match(context, /no retrieval tools/);
});

test('large memory and preference records remain bounded without dropping newest chat context', () => {
  const entries = Array.from({ length: 1000 }, (_, id) => ({ id, count: 1, text: `Decision ${id}: ` + 'y'.repeat(2000) }));
  const context = realtimeConversationContext({ chat: { id: 'scope', messages: [{ role: 'user', content: 'Newest question must survive.' }] }, memoryPlan: { view: { entries } }, personalization: 'p'.repeat(8000), projectInstructions: 'i'.repeat(8000), savedMemory: 's'.repeat(50000), importedContext: 'a'.repeat(20000) });
  assert.ok(context.length <= REALTIME_CONTEXT_LIMIT);
  assert.match(context, /Newest question must survive/);
  assert.match(context, /Decision 0:/);
  assert.match(context, /Decision 999:/);
  assert.match(context, /memory ranges omitted/);
  assert.match(context, /permissions/);
});

test('source context redacts credentials and binary content without reading attachment pixels', () => {
  const context = realtimeConversationContext({ chat: { id: 'current', messages: [{ role: 'user', content: 'api_key=sk-thisisasecretkey12345678\nAttached: data:audio/wav;base64,YWJjZA==', attachments: [{ name: 'recording.wav', kind: 'audio', dataBase64: 'c2VjcmV0' }] }] } });
  assert.doesNotMatch(context, /sk-thisisasecretkey|YWJjZA==|c2VjcmV0|dataBase64/);
  assert.match(context, /credential redacted/);
  assert.match(context, /recording.wav/);
});

test('missing or disabled memory still supplies usable recent chat context', () => {
  const context = realtimeConversationContext({ chat: { id: 'current', messages: [{ role: 'user', content: 'We discussed the new installer.' }] } });
  assert.match(context, /We discussed the new installer/);
  assert.match(context, /overview is unavailable/);
  assert.match(context, /bounded/);
});

async function captureVoiceSnapshots(t, chat, context) {
  const calls = new Map();
  const rpc = {
    async request(method, params) {
      calls.set(method, params);
      if (method === 'account/read') {
        return {account: {type: 'chatgpt'}};
      }
      if (method === 'thread/realtime/listVoices') {
        return {voices: {v1: ['cove'], defaultV1: 'cove'}};
      }
      if (method === 'thread/start') {
        return {thread: {id: 'synthetic-voice-thread'}, sandbox: {type: 'readOnly'}};
      }
      return {};
    },
  };
  const voice = new SubscriptionRealtimeVoice({getRpc: async () => rpc});
  t.after(() => voice.stop());
  const ready = await voice.prepare();
  await voice.start({
    sessionId: ready.sessionId,
    conversationId: chat.id,
    workspace: 'C:/synthetic',
    context,
    sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n',
  });
  const delegated = calls.get('thread/start');
  const speech = calls.get('thread/realtime/start');
  const sourceBlock = text =>
    /<exomina_chat_source>\n([\s\S]*?)\n<\/exomina_chat_source>/.exec(text)?.[1];
  const snapshots = [
    JSON.parse(sourceBlock(delegated.developerInstructions)),
    JSON.parse(sourceBlock(speech.prompt)),
  ];
  return {delegated, snapshots};
}

test('long current-chat snapshot reaches both native handoffs identically', async t => {
  const chat = {
    id: 'current-chat',
    messages: [
      {role: 'user', content: 'The current chat is about fixing Exomina voice.'},
      {
        role: 'assistant',
        content: 'Earlier reply start. ' + 'x'.repeat(50000)
          + ' Correction: published beta installers remain unchanged.',
      },
    ],
  };
  const context = realtimeConversationContext({
    chat,
    memoryPlan: {view: {entries: [{
      id: 0,
      count: 64,
      text: 'Prior decision: preserve the user’s existing shared notes.',
    }]}},
  });
  const {delegated, snapshots} = await captureVoiceSnapshots(t, chat, context);
  assert.match(delegated.developerInstructions, /preferred register and depth/);
  assert.doesNotMatch(delegated.developerInstructions, /Speak naturally and briefly/);
  assert.deepEqual(snapshots, [context, context]);
  assert.match(snapshots[0], /current chat is about fixing Exomina voice/);
  assert.match(snapshots[0], /Correction: published beta installers remain unchanged/);
  assert.match(snapshots[0], /preserve the user/);
  assert.equal(delegated.ephemeral, true);
  assert.deepEqual(delegated.dynamicTools, []);
  assert.equal(delegated.approvalPolicy, 'never');
  assert.equal(delegated.sandbox, 'read-only');
});

test('sparse voice memory preserves complete trailing context in both handoffs', async t => {
  const messages = Array.from({length: 3}, (_, index) => ({
    role: index === 1 ? 'assistant' : 'user',
    id: 'turn-' + index,
    content: 'Recent passage ' + 'a'.repeat(2000) + '\u0001'.repeat(115)
      + ' Final turn detail ' + index + ' 🧭',
  }));
  const entries = Array.from({length: 112}, (_, id) => ({
    id,
    count: 1,
    text: id < 4 || id >= 109 || id % 2 ? 'd'.repeat(650) : 'x',
  }));
  const endsWith = (units, tail) => 'x'.repeat(units - tail.length) + tail;
  const projectInstructions = endsWith(1500, ' Follow the blue route. 🧭');
  const savedMemory = endsWith(700, ' The spare key is in drawer 2. 🗝️');
  const importedContext = endsWith(400, ' The diagram is revision B. 🧪');
  const recent = realtimeRecentConversation(messages, 8500);
  assert.deepEqual(JSON.parse(recent), messages);

  for (const title of ['Reference project', '\u0002'.repeat(150)]) {
    await t.test(title.startsWith('R') ? 'ordinary title' : 'escaped title', async subtest => {
      const chat = {id: 'voice-budget', title, messages};
      const context = realtimeConversationContext({
        chat,
        memoryPlan: {view: {entries}},
        personalization: 'p'.repeat(9800),
        projectInstructions,
        savedMemory,
        importedContext,
      });
      const {snapshots} = await captureVoiceSnapshots(subtest, chat, context);
      for (const snapshot of snapshots) {
        assert.ok(snapshot.length <= REALTIME_CONTEXT_LIMIT);
        assert.ok(snapshot.isWellFormed());
        assert.ok(snapshot.includes(recent), 'recent turns must arrive exactly');
        assert.ok(snapshot.includes(projectInstructions), 'project instructions must arrive whole');
        assert.ok(snapshot.includes(savedMemory), 'saved notes must arrive whole');
        assert.ok(snapshot.endsWith(importedContext), 'imported context must arrive whole');
        const overview = snapshot
          .split('pending ranges have no available summary):\n')[1]
          .split('\n\nUser project instructions')[0];
        assert.ok(overview.length <= 5000);
        assert.match(overview, /^0\+1\|/m);
        assert.match(overview, /^111\+1\|/m);
        assert.match(overview, /Some memory ranges omitted/);
      }
      assert.deepEqual(snapshots, [context, context]);
    });
  }
});
