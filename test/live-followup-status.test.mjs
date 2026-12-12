import assert from 'node:assert/strict';
import test from 'node:test';
import { LiveFollowups } from '../desktop/live-followups.mjs';
import { liveStatus } from '../desktop/task-steering.mjs';

const PAGE_BYTES = 8192;
const encode = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
const bytes = result => Buffer.byteLength(JSON.stringify(result));
const decode = result => JSON.parse(result.content[0].text);
const fixedTime = Date.parse('2026-01-06T10:30:00.000Z');

function fixture(t, status) {
  const run = { message: { id: 'reply', activity: [] } };
  let currentRun = run;
  const chat = { messages: [] };
  const finished = Promise.withResolvers();
  const service = new LiveFollowups({
    getRun: id => id === 'fixture' ? currentRun : null,
    getChat: () => chat,
    save: async () => {},
    emit: () => {},
    stop: () => finished.resolve({ text: '' }),
    prepare: async () => ({ selection: { provider: 'codex' }, prompt: 'Progress?' }),
    steer: async () => true,
    steering: { status: () => status(run, chat) },
    execute: () => finished.promise,
  });
  t.after(async () => {
    finished.resolve({ text: '' });
    await service.settle('fixture');
  });
  return {
    run,
    chat,
    service,
    replaceRun() {
      currentRun = { message: { id: 'new-reply' } };
    },
    async open() {
      const { followup } = await service.send({ conversationId: 'fixture', text: 'Progress?' });
      return args => service.read(followup, 'task_status', args, assert.fail);
    },
  };
}

function readPage(result) {
  assert.ok(bytes(result) <= PAGE_BYTES, 'the complete tool result must fit');
  const value = decode(result);
  assert.ok(value.text.length > 0, 'a page must advance the cursor');
  assert.doesNotMatch(value.text, /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u);
  return value;
}

async function collect(read, first) {
  const pages = [first];
  while (pages.at(-1).nextCursor !== null) {
    assert.ok(pages.length < 20, 'the fixture should finish within twenty pages');
    const { nextCursor } = pages.at(-1);
    assert.equal(typeof nextCursor, 'string');
    pages.push(readPage(await read({ cursor: nextCursor })));
  }
  return pages;
}

test('task status pages an exact capture of running and recent work', async t => {
  const status = (run, chat) => liveStatus({ run, chat, now: fixedTime });
  const f = fixture(t, status);
  const output = '検証😀\\\n"';
  f.run.message.activity = Array.from({ length: 14 }, (_, index) => ({
    kind: 'tool',
    name: 'fixture',
    title: 'Check ' + index,
    status: index < 6 ? 'running' : 'done',
    startedAt: '2026-01-06T10:25:00.000Z',
    output: output.repeat(index < 6 ? 150 : 60),
  }));
  const read = await f.open();
  const expected = JSON.stringify(await status(f.run, f.chat));
  const first = readPage(await read({}));
  assert.equal(first.running, true);
  assert.equal(first.runningSteps, 6);
  assert.match(first.text, /"step":"Check 0"/);
  f.run.message.activity.length = 0;
  const pages = await collect(read, first);
  assert.ok(pages.length > 1);
  assert.equal(pages.map(page => page.text).join(''), expected);
  assert.deepEqual(readPage(await read({ cursor: first.nextCursor })), pages[1]);
  const refreshed = decode(await read({}));
  assert.deepEqual(refreshed.now, []);
  await assert.rejects(read({ cursor: first.nextCursor }), /cursor|snapshot/i);
});

test('task status preserves the exact fitting tool result', async t => {
  const status = { running: true, latestText: '' };
  status.latestText = 'a'.repeat(PAGE_BYTES - bytes(encode(status)));
  const read = await fixture(t, () => status).open();
  const expected = encode(status);
  assert.equal(bytes(expected), PAGE_BYTES);
  assert.deepEqual(await read({}), expected);
});

test('one additional byte moves task status to exact fragments', async t => {
  const status = { running: true, latestText: '' };
  status.latestText = 'a'.repeat(PAGE_BYTES + 1 - bytes(encode(status)));
  const read = await fixture(t, () => status).open();
  const pages = await collect(read, readPage(await read({})));
  assert.equal(pages.map(page => page.text).join(''), JSON.stringify(status));
  assert.ok(pages.length >= 2);
});

test('only the live side answer can use its cursor after six fresh reads', async t => {
  const status = { running: true, latestText: 'abc😀'.repeat(2500) };
  let captures = 0;
  const f = fixture(t, () => {
    captures++;
    return status;
  });
  const read = await f.open();
  const other = await f.open();
  let first;
  for (let index = 0; index < 6; index++) {
    first = readPage(await read({}));
  }
  await assert.rejects(read({}), /already read/);
  await assert.rejects(other({ cursor: first.nextCursor }), /cursor|snapshot/i);
  await assert.rejects(read({ cursor: 42 }), /cursor/i);
  await assert.rejects(read({ cursor: first.nextCursor, extra: true }), /cursor/i);
  const outside = first.nextCursor.replace(/:\d+$/, ':9999999');
  await assert.rejects(read({ cursor: outside }), /cursor/i);
  assert.ok((await collect(read, first)).length > 1);
  assert.equal(captures, 6);
  f.service.cancel('fixture');
  await assert.rejects(read({ cursor: first.nextCursor }), /stopped/);
});

test('a superseded or cancelled task status read cannot publish a capture', async t => {
  const pending = [];
  const f = fixture(t, () => {
    const result = Promise.withResolvers();
    pending.push(result);
    return result.promise;
  });
  const read = await f.open();
  const older = read({});
  const newer = read({});
  const newerStatus = { running: true, latestText: 'new '.repeat(3000) };
  pending[1].resolve(newerStatus);
  const fresh = await newer;
  pending[0].resolve({ running: true, latestText: 'old' });
  await assert.rejects(older, /newer|replaced/i);
  const pages = await collect(read, readPage(fresh));
  assert.equal(pages.map(page => page.text).join(''), JSON.stringify(newerStatus));

  const cancelled = read({});
  f.service.cancel('fixture');
  pending[2].resolve({ running: true, latestText: 'ending' });
  await assert.rejects(cancelled, /stopped/);
});

test('a task status cursor becomes unavailable when the parent run is replaced', async t => {
  const f = fixture(t, () => ({ running: true, latestText: 'x'.repeat(16384) }));
  const read = await f.open();
  const first = readPage(await read({}));
  f.replaceRun();
  await assert.rejects(read({ cursor: first.nextCursor }), /stopped/);
});

test('expired and oversized task status captures ask for a fresh read', async t => {
  let now = fixedTime;
  t.mock.method(Date, 'now', () => now);
  const status = { running: true, latestText: 'x'.repeat(16384) };
  const read = await fixture(t, () => status).open();
  const first = await read({});
  now += 2 * 60_000 + 1;
  await assert.rejects(read({ cursor: decode(first).nextCursor }), /expired|snapshot/i);
  status.latestText = 'x'.repeat(1024 * 1024);
  await assert.rejects(read({}), /too large/i);
});
