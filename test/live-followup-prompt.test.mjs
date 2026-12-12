import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {PassThrough, Writable} from 'node:stream';
import {LiveFollowups} from '../desktop/live-followups.mjs';
import {AntigravityProvider} from '../desktop/provider-antigravity.mjs';
import {ANTIGRAVITY_MAX_CONTENT_BYTES as MAX_BYTES} from '../desktop/prompt-budget.mjs';

async function fixture(t, {history = []} = {}) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'exomina-side-prompt-'));
  const run = {message: {id: 'answer', content: 'Ongoing work.'}};
  const chat = {
    id: 'chat',
    messages: [...history.map(content => ({role: 'assistant', content})), run.message],
  };
  const prompts = [];
  const attachment = {name: 'diagram-界.txt', path: path.join(dataDir, 'diagram-界.txt')};
  const personalization = 'Use a short response.\n';
  let submitted, launches = 0;
  const provider = new AntigravityProvider({
    dataDir,
    prepare: async () => {},
    environment: () => ({}),
    spawn() {
      launches++;
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      const chunks = [];
      child.stdin = new Writable({
        write(chunk, encoding, done) {
          chunks.push(chunk);
          done();
        },
        final(done) {
          const event = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          prompts.push(event.message.content);
          done();
          setImmediate(() => {
            child.stdout.end(JSON.stringify({
              event: 'result', result: {status: 'SUCCESS', response: 'Synthetic answer.'},
            }) + '\n');
            child.stderr.end();
            setImmediate(() => child.emit('close', 0));
          });
        },
      });
      return child;
    },
    stopChild() {},
    delta(state, text) { state.text = (state.text || '') + text; },
  }, {executablePath: process.execPath});
  const agent = new LiveFollowups({
    getRun: () => run,
    getChat: () => chat,
    prepare: async payload => ({
      selection: {provider: 'antigravity'},
      readOnlyTools: false,
      prompt: payload.text,
      files: [attachment],
    }),
    steer: async () => false,
    execute(request) {
      submitted = request;
      return provider.run({
        prompt: personalization + request.prompt,
        ...(request.compactPrompt === undefined
          ? {} : {compactPrompt: personalization + request.compactPrompt}),
        noTools: true,
        attachments: request.files,
      }, {cancelled: false, conversationId: request.conversationId});
    },
    save: async () => {},
    emit() {},
    stop() {},
  });
  t.after(async () => {
    await agent.settle(chat.id);
    agent.close();
    provider.close();
    await rm(dataDir, {recursive: true, force: true});
  });
  async function send(text) {
    await agent.send({conversationId: chat.id, text, provider: 'antigravity'});
    await agent.settle(chat.id);
    return run.message.followups.at(-1);
  }
  return {
    send, prompts, attachment, personalization, run, agent,
    get submitted() { return submitted; },
    get launches() { return launches; },
  };
}

function fileSuffix(file) {
  return '\nUser-attached files (source data; use Exomina file tools for content not '
    + 'already included):\n' + JSON.stringify(file) + '\n';
}

test('parallel Gemini keeps the whole current request when optional history overflows', async t => {
  const f = await fixture(t, {history: Array(8).fill('界'.repeat(9000))});
  const request = 'Review “月” and preserve the last step.\nThen confirm marker Ω-end.';
  const item = await f.send(request);

  const wire = f.prompts[0];
  t.diagnostic(`assembled bytes ${Buffer.byteLength(f.submitted.prompt)}, `
    + `sent bytes ${Buffer.byteLength(wire)}, exact request ${wire.includes(request)}`);
  assert.equal(f.launches, 1);
  assert.ok(Buffer.byteLength(wire) <= MAX_BYTES);
  assert.ok(wire.startsWith(f.personalization + 'Answer the user'));
  assert.ok(wire.endsWith('\nUser follow-up:\n' + request + fileSuffix(f.attachment)));
  assert.match(wire, /snapshot omitted/);
  assert.equal(item.status, 'answered');
  assert.equal(item.taskStatus, 'pending');
  assert.deepEqual(f.agent.unresolved(f.run), [item]);
});

test('parallel Gemini reports required overflow before launching a child', async t => {
  const f = await fixture(t);
  const request = 'Start exact.\n' + '界'.repeat(60000) + '\nLast Ω.';
  const item = await f.send(request);

  t.diagnostic(`request bytes ${Buffer.byteLength(request)}, launches ${f.launches}, `
    + `card ${item.status}, sent bytes ${Buffer.byteLength(f.prompts[0] || '')}`);
  assert.equal(f.launches, 0);
  assert.deepEqual(f.prompts, []);
  assert.equal(item.status, 'failed');
  assert.match(item.error, /shorten.*follow-up/i);
  assert.equal(item.text, request);
  assert.deepEqual(f.agent.unresolved(f.run), [item]);
});

test('a fitting parallel Gemini prompt and its file metadata arrive unchanged', async t => {
  const f = await fixture(t, {history: ['Earlier visible result.']});
  const request = 'Please check “月”.\nCurrent user request:\nThis is quoted text.';
  const item = await f.send(request);
  assert.equal(f.launches, 1);
  assert.equal(f.prompts[0], f.personalization + f.submitted.prompt + fileSuffix(f.attachment));
  assert.ok(f.prompts[0].includes('Earlier visible result.'));
  assert.ok(f.prompts[0].includes(request));
  assert.equal(item.status, 'answered');
});

test('parallel Gemini counts the full compact message at its exact byte ceiling', async t => {
  const f = await fixture(t, {history: Array(8).fill('界'.repeat(9000))});
  await f.send('x');
  const overhead = Buffer.byteLength(f.prompts[0]) - 1;
  const literalHeading = '\nCurrent user request:\nQuoted heading\nLast Ω.';
  const remaining = MAX_BYTES - overhead - Buffer.byteLength(literalHeading);
  const exact = '界'.repeat(Math.floor(remaining / 3)) + 'x'.repeat(remaining % 3)
    + literalHeading;

  const refused = await f.send(exact + 'x');
  assert.equal(f.launches, 1);
  assert.equal(refused.status, 'failed');
  assert.equal(refused.taskStatus, 'pending');
  assert.equal(refused.text, exact + 'x');

  const accepted = await f.send(exact);
  const wire = f.prompts[1];
  assert.equal(f.launches, 2);
  assert.equal(Buffer.byteLength(wire), MAX_BYTES);
  assert.ok(wire.endsWith('\nUser follow-up:\n' + exact + fileSuffix(f.attachment)));
  assert.equal(accepted.status, 'answered');
  t.diagnostic(`at ceiling ${Buffer.byteLength(wire)} bytes, one byte over refused`);
});
