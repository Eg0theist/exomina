import test from 'node:test';
import assert from 'node:assert/strict';
import {AppInspection} from '../desktop/app-inspection.mjs';

const MAX_BYTES = 8192;

function fixture() {
  const chat = {id: 'reader', title: 'Synthetic inspection', messages: []};
  const terminal = {id: 'terminal', conversationId: chat.id, buffer: ''};
  const state = {conversations: [chat], settings: {memoryEnabled: true}};
  let now = 1000;
  const inspector = new AppInspection({
    getState: () => state,
    getTerminal: () => ({sessions: [terminal]}),
    authorize: async () => true,
    now: () => now,
  });
  const call = args => inspector.call(args, chat.id);
  return {call, state, chat, terminal, inspector, setTime: value => { now = value; }};
}

async function page(call, args) {
  const {content} = await call(args);
  const bytes = Buffer.byteLength(content[0].text, 'utf8');
  assert.ok(bytes <= MAX_BYTES, 'Inspector page weighed ' + bytes + ' UTF-8 bytes');
  return {value: JSON.parse(content[0].text), bytes};
}

async function collect(call, args, initial) {
  const {value: first, bytes} = initial ?? await page(call, args);
  const chunks = [first.text];
  let current = first;
  let largest = bytes;
  while (current.nextOffset !== null) {
    assert.ok(current.nextOffset > current.offset);
    assert.equal(current.nextOffset, current.offset + current.text.length);
    assert.ok(chunks.length < 250, 'Snapshot must complete within the fixture page count');
    const next = await page(call, {
      ...args, snapshot: first.snapshot, offset: current.nextOffset,
    });
    assert.equal(next.value.offset, current.nextOffset);
    assert.equal(next.value.snapshot, first.snapshot);
    assert.equal(next.value.capturedAt, first.capturedAt);
    assert.equal(next.value.totalCharacters, first.totalCharacters);
    assert.equal(/[\uD800-\uDBFF]$/.test(current.text), false);
    assert.equal(/^[\uDC00-\uDFFF]/.test(next.value.text), false);
    largest = Math.max(largest, next.bytes);
    current = next.value;
    chunks.push(current.text);
  }
  const text = chunks.join('');
  assert.equal(first.offset + text.length, first.totalCharacters);
  return {text, largest, pages: chunks.length};
}

const terminalArgs = {section: 'terminal_output', id: 'terminal'};
const marker = '\u{1F319}';
const escaped = 'Example \\ quoted " line ' + marker + '\u754c \n';

test('R&D pages bound the whole escaped envelope and retain the original observation', async t => {
  const {state, call} = fixture();
  const report = escaped.repeat(790) + 'Final synthetic checkpoint';
  const steps = Array.from({length: 18}, (_, i) => ({
    id: 'step-' + i, conversationId: 'reader', status: 'complete', report,
  }));
  state.rndPrograms = [{id: 'program', steps}];
  const args = {section: 'rnd', limit: 32000};
  const first = await page(call, args);
  state.rndPrograms = [{id: 'new-observation', steps: []}];

  const result = await collect(call, args, first);
  assert.deepEqual(JSON.parse(result.text).programs[0].steps, steps);
  assert.ok(result.pages > 1);
  t.diagnostic(result.pages + ' pages, largest ' + result.largest + ' bytes');
});

test('default terminal pages bound multibyte text and preserve manual UTF-16 seek', async t => {
  const {terminal, call} = fixture();
  terminal.buffer = '\u754c'.repeat(6000) + escaped.repeat(200);
  const first = await page(call, terminalArgs);
  const result = await collect(call, terminalArgs, first);
  assert.equal(JSON.parse(result.text).text, terminal.buffer);

  const start = result.text.indexOf(marker);
  assert.ok(start >= 0);
  const seek = { ...terminalArgs, snapshot: first.value.snapshot, limit: 1 };
  const {value: aligned} = await page(call, {...seek, offset: start});
  const {value: rounded} = await page(call, {...seek, offset: start + 1});
  assert.deepEqual(rounded, aligned);
  assert.equal(aligned.offset, start);
  assert.equal(aligned.text, marker);
  assert.equal(aligned.nextOffset, start + marker.length);
  assert.equal((await page(call, {...seek, offset: aligned.nextOffset})).value.offset,
    aligned.nextOffset);
  t.diagnostic(result.pages + ' default pages, largest ' + result.largest + ' bytes');
});

function diagnostics(chat, count) {
  let output = {leaf: 'Deep synthetic content'};
  const keys = Array.from({length: 14}, (_, i) => 'level' + i + marker);
  for (const key of keys.toReversed()) {
    output = {[key]: output};
  }
  const activity = Array.from({length: count}, (_, i) => ({
    id: 'event-' + i, kind: 'tool', name: 'fixture', status: 'done',
    output: JSON.stringify(output),
  }));
  chat.messages = [{id: 'reply', role: 'assistant', activity}];
  return activity.map((_, i) => ({
    path: '$.messages[0].events[' + i + '].output.' + keys.slice(0, 9).join('.'),
    reason: 'depth or circular data',
  }));
}

test('one-character diagnostics page can refer to the complete truncation record stream', async t => {
  const {chat, call} = fixture();
  const expected = diagnostics(chat, 140);
  const args = {section: 'diagnostics', messageId: 'reply'};
  const tiny = await page(call, {...args, limit: 1});
  assert.equal(tiny.value.text, '{');
  assert.equal(tiny.value.truncationCount, expected.length);
  assert.deepEqual(tiny.value.truncations, []);
  const body = await collect(call, {...args, limit: 32000}, tiny);
  const events = JSON.parse(body.text).messages[0].events;
  assert.equal(events.length, expected.length);
  assert.match(events[0].output, /\[not expanded\]/);

  const part = {...args, part: 'truncations', snapshot: tiny.value.snapshot, limit: 32000};
  chat.messages = [];
  const firstDetail = await page(call, part);
  assert.equal(firstDetail.value.part, 'truncations');
  const details = await collect(call, part, firstDetail);
  assert.deepEqual(JSON.parse(details.text), expected);
  t.diagnostic(details.pages + ' metadata pages, largest ' + details.largest + ' bytes');
});

test('small truncation lists retain their inline fields', async () => {
  const {chat, call} = fixture();
  const expected = diagnostics(chat, 1);
  const {value} = await page(call, {section: 'diagnostics'});
  assert.deepEqual(value.truncations, expected);
  assert.equal(value.truncationCount, undefined);
  assert.equal(value.nextOffset, null);
});

test('the exact byte ceiling keeps a terminal page complete and a larger page recoverable', async () => {
  const {terminal, call} = fixture();
  const args = {...terminalArgs, limit: 32000};
  terminal.buffer = 'x';
  const {value: sample} = await page(call, args);
  const sizeFor = count => {
    const text = sample.text.replace('"text": "x"', '"text": "' + 'x'.repeat(count) + '"');
    return Buffer.byteLength(JSON.stringify({...sample, text, totalCharacters: text.length}));
  };
  const count = MAX_BYTES - sizeFor(1) + 1;
  const length = count - (sizeFor(count) - MAX_BYTES);
  terminal.buffer = 'x'.repeat(length);

  const exact = await page(call, args);
  assert.equal(exact.bytes, MAX_BYTES);
  assert.equal(exact.value.nextOffset, null);
  assert.equal(JSON.parse(exact.value.text).text, terminal.buffer);

  terminal.buffer += 'x';
  const larger = await page(call, args);
  assert.notEqual(larger.value.nextOffset, null);
  const result = await collect(call, args, larger);
  assert.equal(JSON.parse(result.text).text, terminal.buffer);
});

test('metadata reads recheck access, bind selectors, and share snapshot expiration', async () => {
  const {state, call, setTime, inspector} = fixture();
  state.conversations.push({id: 'other', title: 'Shared synthetic chat'});
  state.rndPrograms = [{id: 'program', steps: [{conversationId: 'other', report: 'Observed'}]}];
  const checks = [];
  inspector.check = action => checks.push(action.tool);
  const {value: first} = await page(call, {section: 'rnd', limit: 1});
  const args = {section: 'rnd', part: 'truncations', snapshot: first.snapshot};
  checks.length = 0;
  assert.equal((await page(call, args)).value.text, '[]');
  assert.ok(checks.includes('app_inspect'));
  assert.ok(checks.includes('conversation_read'));

  await assert.rejects(call({...args, section: 'settings'}), /another read/);
  await assert.rejects(call({...args, snapshot: undefined}), /snapshot/);
  await assert.rejects(call({...args, part: 'unknown'}), /part/);
  state.settings.memoryEnabled = false;
  await assert.rejects(call(args), /sharing changed/);
  state.settings.memoryEnabled = true;
  setTime(601001);
  await assert.rejects(call(args), /expired/);
});

test('evicting an inspection snapshot invalidates both of its streams', async () => {
  const {call} = fixture();
  const {value: first} = await page(call, {section: 'settings', limit: 1});
  for (let index = 0; index < 8; index++) {
    await page(call, {section: 'settings', limit: 1});
  }
  const stale = {section: 'settings', snapshot: first.snapshot, limit: 1};
  await assert.rejects(call(stale), /expired/);
  await assert.rejects(call({...stale, part: 'truncations'}), /expired/);
});

test('large truncation records count toward the snapshot cache budget', async () => {
  const {call, inspector} = fixture();
  let inputSchema = Object.fromEntries(Array.from({length: 420}, (_, i) => [
    'field' + i, {type: 'string'},
  ]));
  for (let depth = 0; depth < 12; depth++) {
    const key = depth === 11 ? 'a'.repeat(4080) : 'layer' + depth;
    inputSchema = {[key]: inputSchema};
  }
  inspector.getTools = () => [{name: 'synthetic-tool', inputSchema}];
  const args = {section: 'tools', id: 'synthetic-tool', limit: 1};
  const {value: first} = await page(call, args);
  assert.equal(first.truncationCount, 420);
  for (let index = 0; index < 3; index++) {
    await page(call, args);
  }
  const detail = {...args, snapshot: first.snapshot, part: 'truncations'};
  assert.equal((await page(call, detail)).value.text, '[');
  await page(call, args);
  await assert.rejects(call(detail), /expired/);
});

const oversizedView = /This app view is too large\. Narrow it with messageId, id or query\./;

test('oversized diagnostics stop before expanding later event payloads', async () => {
  const {chat, call, inspector} = fixture();
  const output = 'Read a synthetic record with a name, date and total.\n'.repeat(70);
  chat.messages = Array.from({length: 220}, (_, index) => ({
    id: 'reply-' + index,
    role: 'assistant',
    activity: Array.from({length: 6}, (_, event) => ({
      id: 'event-' + event, kind: 'tool', name: 'workspace_shell', output,
    })),
  }));
  let expanded = 0;
  chat.messages.push({
    id: 'later-reply',
    role: 'assistant',
    activity: [{
      id: 'later-event', kind: 'tool', name: 'workspace_shell',
      output: {
        get summary() {
          expanded++;
          return 'Exact synthetic evidence 🌙';
        },
      },
    }],
  });

  await assert.rejects(call({section: 'diagnostics'}), oversizedView);
  assert.equal(expanded, 0);
  assert.equal(inspector.snapshots.size, 0);

  const {value} = await page(call, {section: 'diagnostics', messageId: 'later-reply'});
  assert.equal(JSON.parse(value.text).messages[0].events[0].output.summary,
    'Exact synthetic evidence 🌙');
  assert.equal(expanded, 1);
});

test('oversized R&D reports stop inside structured text without skipping the limit',
  async () => {
    const {state, call, inspector} = fixture();
    const report = JSON.stringify({summary: 'Synthetic step evidence.\n'.repeat(5000)});
    const steps = Array.from({length: 40}, (_, index) => ({id: 'step-' + index, report}));
    let expanded = 0;
    steps.push({
      id: 'later-step',
      verification: {
        get summary() {
          expanded++;
          return 'Later verification';
        },
      },
    });
    state.rndPrograms = [{id: 'program', steps}];

    await assert.rejects(call({section: 'rnd'}), oversizedView);
    assert.equal(expanded, 0);
    assert.equal(inspector.snapshots.size, 0);
  });

test('structured reports that fit after redaction remain readable', async () => {
  const {state, call} = fixture();
  const summary = 'Synthetic evidence with "quotes", a backslash \\ and a moon 🌙';
  const report = JSON.stringify({summary, apiKey: 'x'.repeat(900000)});
  const steps = Array.from({length: 5}, (_, index) => ({id: 'step-' + index, report}));
  state.rndPrograms = [{id: 'program', steps}];

  const result = await collect(call, {section: 'rnd'});
  const records = JSON.parse(result.text).programs[0].steps;
  assert.deepEqual(records.map(record => JSON.parse(record.report)),
    steps.map(() => ({summary, apiKey: '[excluded]'})));
});
