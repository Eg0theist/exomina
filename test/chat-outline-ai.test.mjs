import test from 'node:test';
import assert from 'node:assert/strict';
import { requestsOf, normalizeOutline, pendingRequests, batchPrompt, parseBatch, applyBatch, applyEdit, batchSummaries, emptyOutline, ChatOutlineService, BATCH } from '../desktop/chat-outline-ai.mjs';
import { TitleService } from '../desktop/chat-titles.mjs';

let counter = 0;
const newId = () => `id${++counter}`;
const chatOf = count => ({ id: 'c1', title: 'Exomina Setup', messages: Array.from({ length: count }, (_, index) => [
  { id: `u${index + 1}`, role: 'user', content: `Request number ${index + 1} about the sidebar`, createdAt: `2026-11-${String(1 + (index % 9)).padStart(2, '0')}T10:00:00Z` },
  { id: `a${index + 1}`, role: 'assistant', content: `## Sidebar change ${index + 1}\nDone.` },
]).flat() });

test('requests carry a reply hint and skip quoted lines and code', () => {
  const chat = { messages: [
    { id: 'u1', role: 'user', content: '> old quote\nMake the feed cooler ```x=1```' },
    { id: 'a1', role: 'assistant', content: 'Intro\n## Feed cards\ntext\n## Verified\nok' },
    { id: 'u2', role: 'user', content: 'Go on' },
    { id: 'a2', role: 'assistant', content: 'Plain answer without headings.' },
  ] };
  const requests = requestsOf(chat);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].text, 'Make the feed cooler');
  assert.equal(requests[0].reply, 'Feed cards');
  assert.equal(requests[1].reply, 'Plain answer without headings.');
});

test('parseBatch keeps only sections inside the batch, in order, from fenced or chatty output', () => {
  const batch = requestsOf(chatOf(10));
  const text = 'Here you go:\n```json\n{"sections":[{"start":5,"title":"Usage meters","topic":"Sidebar"},{"start":"R1","title":"\\"Search merge\\"","topic":"Sidebar"},{"start":40,"title":"Out of range","topic":"X"},{"start":5,"title":"Dup","topic":"X"}]}\n```';
  assert.deepEqual(parseBatch(text, batch), [
    { start: 1, title: 'Search merge', topic: 'Sidebar' },
    { start: 5, title: 'Usage meters', topic: 'Sidebar' },
  ]);
  assert.equal(parseBatch('no json here', batch), null);
  assert.equal(parseBatch('{"sections":[]}', batch), null);
});

test('applyBatch reuses topics case-insensitively and forces the first section to start at the first request', () => {
  const requests = requestsOf(chatOf(6));
  let outline = applyBatch(emptyOutline(), [{ start: 2, title: 'Search', topic: 'Sidebar' }, { start: 4, title: 'Meters', topic: 'sidebar' }], requests, { newId });
  assert.equal(outline.sections[0].start, 'u1');
  assert.equal(outline.topics.length, 1);
  assert.equal(outline.sections[1].topic, outline.topics[0].id);
  assert.equal(outline.through, 'u6');
  assert.equal(pendingRequests(outline, requests).length, 0);
});

test('a later batch continues the previous section when it starts later, and keeps user edits', () => {
  const requests = requestsOf(chatOf(12));
  let outline = applyBatch(emptyOutline(), [{ start: 1, title: 'Search', topic: 'Sidebar' }], requests.slice(0, 6), { newId });
  outline = applyEdit(outline, { action: 'renameSection', id: outline.sections[0].id, title: 'My search' }, { newId });
  outline = applyEdit(outline, { action: 'renameTopic', id: outline.topics[0].id, label: 'Navigation' }, { newId });
  const next = pendingRequests(outline, requests);
  assert.equal(next[0].id, 'u7');
  const prompt = batchPrompt({ title: 'Exomina Setup', batch: next, topics: outline.topics, previous: { title: 'My search', topic: 'Navigation' } });
  assert.match(prompt, /- Navigation \(named by the user\)/);
  assert.match(prompt, /Previous section \(before R7\): "My search"/);
  outline = applyBatch(outline, [{ start: 9, title: 'Theme grid', topic: 'navigation' }], next, { newId });
  assert.deepEqual(outline.sections.map(section => [section.start, section.title, section.edited || false]), [['u1', 'My search', true], ['u9', 'Theme grid', false]]);
  assert.equal(outline.topics.length, 1);
});

test('edits: merge moves sections and keeps the pin, rename onto an existing name merges, remove leaves sections untagged', () => {
  const requests = requestsOf(chatOf(6));
  let outline = applyBatch(emptyOutline(), [
    { start: 1, title: 'A', topic: 'Sidebar' }, { start: 3, title: 'B', topic: 'Themes' }, { start: 5, title: 'C', topic: 'Updater' },
  ], requests, { newId });
  const [sidebar, themes, updater] = outline.topics;
  outline = applyEdit(outline, { action: 'pinTopic', id: themes.id }, { newId });
  outline = applyEdit(outline, { action: 'mergeTopics', from: themes.id, into: sidebar.id }, { newId });
  assert.equal(outline.topics.length, 2);
  assert.equal(outline.topics.find(topic => topic.id === sidebar.id).pinned, true);
  assert.deepEqual(outline.sections.map(section => section.topic), [sidebar.id, sidebar.id, updater.id]);
  outline = applyEdit(outline, { action: 'renameTopic', id: updater.id, label: 'sidebar' }, { newId });
  assert.equal(outline.topics.length, 1);
  outline = applyEdit(outline, { action: 'removeTopic', id: sidebar.id }, { newId });
  assert.equal(outline.topics.length, 0);
  assert.ok(outline.sections.every(section => section.topic === null));
  assert.throws(() => applyEdit(outline, { action: 'renameSection', id: 'missing', title: 'x' }), /no longer exists/);
});

test('edits: new topic for a section, split and join', () => {
  const requests = requestsOf(chatOf(6));
  let outline = applyBatch(emptyOutline(), [{ start: 1, title: 'A', topic: 'Sidebar' }], requests, { newId });
  const first = outline.sections[0].id;
  outline = applyEdit(outline, { action: 'splitSection', id: first, start: 'u4', title: 'Later part' }, { newId });
  assert.deepEqual(outline.sections.map(section => section.start), ['u1', 'u4']);
  outline = applyEdit(outline, { action: 'newTopicForSection', id: outline.sections[1].id, label: 'Updater' }, { newId });
  assert.equal(outline.topics.length, 2);
  outline = applyEdit(outline, { action: 'joinPrevious', id: outline.sections[1].id }, { newId });
  assert.equal(outline.sections.length, 1);
  // The user-named topic survives even with no section left in it.
  assert.equal(outline.topics.length, 2);
  assert.throws(() => applyEdit(outline, { action: 'joinPrevious', id: first }), /nothing before/);
});

test('normalize drops sections for deleted requests and repairs a missing first start', () => {
  const requests = requestsOf(chatOf(4));
  const raw = { v: 1, through: 'u4', topics: [{ id: 't1', label: 'Sidebar' }, { id: 't2', label: 'Unused' }], sections: [
    { id: 's1', start: 'gone', title: 'Lost', topic: 't1' }, { id: 's2', start: 'u2', title: 'Kept', topic: 't1' }, { id: 's3', start: 'u3', title: 'Also', topic: 'nope' },
  ] };
  const outline = normalizeOutline(raw, requests);
  assert.deepEqual(outline.sections.map(section => [section.start, section.topic]), [['u1', 't1'], ['u3', null]]);
  assert.deepEqual(outline.topics.map(topic => topic.id), ['t1']);
  assert.equal(normalizeOutline({ v: 99 }, requests).sections.length, 0);
});

test('summaries are labelled with the requests they cover and skip leaves and pending entries', () => {
  const requests = requestsOf(chatOf(8));
  const anchors = new Map(requests.map((request, index) => [request.id, index * 4]));
  const entries = [
    { id: 0, count: 8, text: 'Built the search merge [+12 tool steps]' },
    { id: 8, count: 1, text: '[user/user] exact leaf' },
    { id: 16, count: 8, text: '[Summary pending; original remains]' },
    { id: 24, count: 8, text: 'Usage meters redesigned' },
  ];
  const lines = batchSummaries(requests.slice(0, 4), { entries, anchors, requests });
  assert.deepEqual(lines, ['R1–R2: Built the search merge']);
  assert.deepEqual(batchSummaries(requests.slice(4), { entries, anchors, requests }), ['R7–R8: Usage meters redesigned']);
});

test('prompts stay under the quick-request limit for a full batch of long requests', () => {
  const long = { id: 'c', messages: Array.from({ length: BATCH }, (_, index) => [{ id: `u${index}`, role: 'user', content: 'word '.repeat(400) }, { id: `a${index}`, role: 'assistant', content: '## ' + 'Heading '.repeat(30) }]).flat() };
  const batch = requestsOf(long);
  const prompt = batchPrompt({ batch, summaries: Array.from({ length: 30 }, () => 'R1–R2: ' + 'x'.repeat(500)), topics: [] });
  assert.ok(prompt.length <= 19000, String(prompt.length));
  assert.match(prompt, new RegExp(`R${BATCH} `));
});

test('the service titles in batches, keeps an edit made between batches and reports progress', async () => {
  const chat = chatOf(BATCH + 20);
  const events = [];
  let calls = 0;
  const service = new ChatOutlineService({
    getChat: () => chat, save: async () => {}, emit: event => events.push(event),
    ask: async prompt => {
      calls++;
      const first = Number(/Requests:\nR(\d+)/.exec(prompt)[1]);
      if (calls === 2) {
        const outline = normalizeOutline(chat.outline, requestsOf(chat));
        chat.outline = applyEdit(outline, { action: 'renameSection', id: outline.sections[0].id, title: 'Edited meanwhile' });
      }
      return JSON.stringify({ sections: [{ start: first, title: `Part from R${first}`, topic: 'Sidebar' }] });
    },
  });
  const result = await service.generate('c1');
  assert.equal(calls, 2);
  assert.equal(result.pending, 0);
  assert.deepEqual(result.outline.sections.map(section => section.title), ['Edited meanwhile', `Part from R${BATCH + 1}`]);
  assert.ok(events.some(event => event.type === 'chat.outline.progress' && event.done === 2 && event.total === 2));
  // Nothing new: no AI call.
  await service.generate('c1');
  assert.equal(calls, 2);
});

test('rebuild keeps user-named and pinned topics but replaces sections; private chats are refused', async () => {
  const chat = chatOf(5);
  const service = new ChatOutlineService({ getChat: () => chat, save: async () => {}, isPrivate: item => item.private === true,
    ask: async () => '{"sections":[{"start":1,"title":"Fresh","topic":"Navigation"}]}' });
  await service.generate('c1');
  const outline = normalizeOutline(chat.outline, requestsOf(chat));
  chat.outline = applyEdit(outline, { action: 'renameTopic', id: outline.topics[0].id, label: 'Navigation' });
  const rebuilt = await service.generate('c1', { rebuild: true });
  assert.equal(rebuilt.outline.topics.length, 1);
  assert.equal(rebuilt.outline.topics[0].label, 'Navigation');
  assert.equal(rebuilt.outline.sections[0].topic, rebuilt.outline.topics[0].id);
  chat.private = true;
  await assert.rejects(service.generate('c1', { rebuild: true }), /Temporary chats/);
});

test('no usable AI answer is an error, not an empty outline', async () => {
  const chat = chatOf(3);
  const service = new ChatOutlineService({ getChat: () => chat, save: async () => {}, ask: async () => '' });
  await assert.rejects(service.generate('c1'), /No AI answered/);
  assert.equal(service.view('c1').pending, 3);
});

test('an empty answer continues the previous section, but only when there is one', async () => {
  const requests = requestsOf(chatOf(4));
  assert.deepEqual(parseBatch('{"sections":[]}', requests, { continues: true }), []);
  assert.equal(parseBatch('{"sections":[]}', requests), null);
  const chat = chatOf(BATCH + 12);
  let calls = 0;
  const service = new ChatOutlineService({ getChat: () => chat, save: async () => {},
    ask: async prompt => (++calls === 1 ? '{"sections":[{"start":1,"title":"Everything","topic":"Sidebar"}]}' : (assert.match(prompt, /reply \{"sections":\[\]\}/), '{"sections":[]}')) });
  const result = await service.generate('c1');
  assert.equal(result.pending, 0);
  assert.equal(result.outline.sections.length, 1);
  assert.equal(result.outline.through, `u${BATCH + 12}`);
});

test('Topics sends nothing when its chat disappears during memory lookup', async () => {
  const chat = chatOf(2);
  const memory = Promise.withResolvers();
  let current = chat;
  let requests = 0;
  const service = new ChatOutlineService({
    getChat: () => current,
    memory: () => memory.promise,
    ask: async () => {
      requests++;
      return '';
    },
    save: async () => assert.fail('No outline can be saved for a removed chat'),
  });
  const finished = service.generate(chat.id).catch(error => error);
  current = undefined;
  memory.resolve(null);
  const error = await finished;
  assert.equal(requests, 0);
  assert.match(error.message, /no longer available/i);
});

test('Topics abandons account fallback and its batch retry after removal', async () => {
  const chat = { ...chatOf(2), provider: 'codex' };
  const started = Promise.withResolvers();
  const answer = Promise.withResolvers();
  const providers = [];
  let current = chat;
  const titles = new TitleService({
    getConnections: () => ['codex', 'claude'].map(id => ({ id, connected: true })),
    getProviders: () => ({ oneShot: async provider => {
      providers.push(provider);
      started.resolve();
      return answer.promise;
    } }),
  });
  const service = new ChatOutlineService({
    getChat: () => current,
    ask: (prompt, source, canSend) => titles.askAny(prompt, {
      preferred: source.provider, canSend,
    }),
    save: async () => assert.fail('No outline can be saved for a removed chat'),
  });
  const finished = service.generate(chat.id).catch(error => error);
  await started.promise;
  current = undefined;
  answer.resolve('');
  const error = await finished;
  assert.deepEqual(providers, ['codex']);
  assert.match(error.message, /no longer available/i);
});

test('Topics skips the API model fallback when its chat becomes private', async () => {
  const chat = { ...chatOf(2), provider: 'openai-api' };
  const started = Promise.withResolvers();
  const answer = Promise.withResolvers();
  const models = [];
  let saves = 0;
  const titles = new TitleService({
    getConnections: () => [{ id: chat.provider, configured: true }],
    getApiAgent: () => ({ run: async ({ model }) => {
      models.push(model);
      started.resolve();
      return answer.promise;
    } }),
  });
  const service = new ChatOutlineService({
    getChat: () => chat,
    isPrivate: source => source.private === true,
    ask: (prompt, source, canSend) => titles.askAny(prompt, {
      preferred: source.provider, canSend,
    }),
    save: async () => { saves++; },
  });
  const finished = service.generate(chat.id).catch(error => error);
  await started.promise;
  chat.private = true;
  answer.resolve('');
  const error = await finished;
  assert.deepEqual(models, ['gpt-5-mini']);
  assert.equal(saves, 0);
  assert.match(error.message, /no longer available/i);
});

test('unusable continuation anchors preserve the last covered request', async () => {
  const chat = chatOf(BATCH + 12);
  const decisions = [
    [{start: 1, title: 'Calibration', topic: 'Measurements'}],
    [{start: BATCH, title: 'Outside this batch'}],
    [{start: BATCH + 1, title: '   '}],
    [{start: BATCH + 1, title: 'New readings', topic: 'Measurements'}],
  ];
  const starts = [], committed = [];
  const service = new ChatOutlineService({
    getChat: () => chat,
    save: async source => committed.push(source.outline.through),
    ask: async prompt => {
      starts.push(Number(/^R(\d+) /m.exec(prompt)[1]));
      return JSON.stringify({sections: decisions.shift()});
    },
  });

  const partial = await service.generate(chat.id);
  assert.deepEqual({
    through: partial.outline.through, pending: partial.pending, incomplete: partial.incomplete,
    committed, starts,
  }, {
    through: `u${BATCH}`, pending: 12, incomplete: true,
    committed: [`u${BATCH}`], starts: [1, BATCH + 1, BATCH + 1],
  });

  const retried = await service.generate(chat.id);
  assert.equal(retried.pending, 0);
  assert.equal(retried.outline.through, `u${BATCH + 12}`);
  assert.deepEqual(retried.outline.sections.map(section => section.title),
    ['Calibration', 'New readings']);
  assert.deepEqual(committed, [`u${BATCH}`, `u${BATCH + 12}`]);
  assert.deepEqual(starts, [1, BATCH + 1, BATCH + 1, BATCH + 1]);
});

test('Topics cannot save a late answer into a replacement chat', async () => {
  const chat = chatOf(2);
  const started = Promise.withResolvers();
  const answer = Promise.withResolvers();
  let current = chat;
  let saves = 0;
  const service = new ChatOutlineService({
    getChat: () => current,
    ask: () => {
      started.resolve();
      return answer.promise;
    },
    save: async () => { saves++; },
  });
  const finished = service.generate(chat.id).catch(error => error);
  await started.promise;
  current = { ...chat, title: 'Replacement fixture' };
  answer.resolve('{"sections":[{"start":1,"title":"Late result","topic":"Fixture"}]}');
  const error = await finished;
  assert.equal(saves, 0);
  assert.equal(current.outline, undefined);
  assert.match(error.message, /no longer available/i);
});

test('Topics still tries the next account and its default model for a current chat', async () => {
  const chat = { ...chatOf(2), provider: 'codex' };
  const attempts = [];
  const titles = new TitleService({
    getConnections: () => [{ id: 'codex', connected: true },
      { id: 'openai-api', configured: true }],
    getProviders: () => ({ oneShot: async provider => {
      attempts.push(provider);
      return '';
    } }),
    getApiAgent: () => ({ run: async ({ model }) => {
      attempts.push(model ?? 'default');
      if (model) throw Error('Fixture model unavailable');
      return { text: '{"sections":[{"start":1,"title":"Recovered","topic":"Fixture"}]}' };
    } }),
  });
  const service = new ChatOutlineService({
    getChat: () => chat,
    ask: (prompt, source, canSend) => titles.askAny(prompt, {
      preferred: source.provider, canSend,
    }),
    save: async () => {},
  });
  const result = await service.generate(chat.id);
  assert.deepEqual(attempts, ['codex', 'gpt-5-mini', 'default']);
  assert.equal(result.outline.sections[0].title, 'Recovered');
  assert.equal(result.pending, 0);
});
