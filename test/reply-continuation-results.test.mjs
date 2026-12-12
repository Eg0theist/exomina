import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { RunActivity } from '../desktop/activity.mjs';
import {
  DeliveryCompletionGuard,
  DELIVERY_INCOMPLETE_NOTICE,
} from '../desktop/delivery-completion.mjs';
import { LiveFollowups } from '../desktop/live-followups.mjs';
import { appendHostNotice, finalizeReply } from '../desktop/next-prompt.mjs';
import { ProviderManager } from '../desktop/providers.mjs';
import { finishRunFailure, sealCompletedReply } from '../desktop/reply-outcomes.mjs';
import { Store } from '../desktop/store.mjs';

const PREFIX = 'The sample ran.';
const REPORT = PREFIX + '\n\nThe final count is 42 out of 42.';
const CHECKED = 'The sample labels match the report.';
const SECOND = 'The checks agree.\n\nThe corrected count is 12.';
const THIRD = 'The quiet case also passed.';
const TAG = '\n<next-prompt>Read the sample report</next-prompt>';

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'exomina-continuation-result-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const options = { journal: true };
  const store = new Store(dir, options);
  await store.init();
  const chat = store.create('codex');
  const message = { id: 'reply', role: 'assistant', content: '', provider: 'codex' };
  chat.messages.push(message);
  const activity = new RunActivity(message, { conversationId: chat.id, emit() {} });
  const run = { message, activity };
  const provider = new ProviderManager({
    dataDir: dir,
    workspace: dir,
    spawnImpl() { throw Error('This fixture cannot launch a provider.'); },
    emit(event) {
      if (event.type === 'chat.delta') {
        activity.delta(event.text, event.block);
      }
    },
  });
  t.mock.method(provider, 'codexUsage', async () => ({}));

  function complete(turnId, streamed, text) {
    return new Promise((resolve, reject) => {
      const sessionId = 'synthetic-thread';
      provider.active.set(chat.id, {
        conversationId: chat.id, provider: 'codex', sessionId, turnId,
        text: '', items: new Map(), messages: new Map(), resolve, reject,
      });
      if (streamed) {
        provider.codexNotification('item/agentMessage/delta', {
          threadId: sessionId, turnId, itemId: turnId, delta: streamed,
        });
      }
      provider.codexNotification('turn/completed', {
        threadId: sessionId,
        turn: {
          id: turnId, status: 'completed',
          items: [{ type: 'agentMessage', id: turnId, phase: 'final_answer', text }],
        },
      });
    });
  }

  const followups = new LiveFollowups({
    getRun: () => run,
    getChat: () => chat,
    prepare: async input => ({ prompt: input.text, selection: { provider: 'codex' } }),
    steer: async () => false,
    execute: async () => ({ text: 'The main task will verify this.' }),
    save: () => store.save(),
    emit() {},
  });
  const send = text => followups.send({ conversationId: chat.id, provider: 'codex', text });
  const handle = id => followups.update(chat.id, { id, status: 'handled', summary: 'Checked.' });
  async function reopen() {
    await store.save();
    const next = new Store(dir, options);
    await next.init();
    return next.conversation(chat.id).messages.at(-1);
  }
  return { chat, run, message, activity, complete, followups, send, handle, reopen };
}

for (const [label, streamed] of [
  ['a partial stream', PREFIX],
  ['completion-only text', ''],
  ['a matching stream', REPORT + TAG],
]) {
  test('a follow-up keeps the completed Codex answer with ' + label, async t => {
    const f = await fixture(t);
    const original = await f.complete('root', streamed, REPORT + TAG);
    assert.equal(original.text, REPORT + TAG);
    await f.send('Check the labels.');
    let kept;
    const final = await f.followups.beforeComplete(f.chat.id, original, async ({ items }) => {
      sealCompletedReply(f.run);
      kept = f.message.content;
      f.activity.permission('Checking the follow-up.');
      await f.handle(items[0].id);
      return f.complete('follow-up', CHECKED, CHECKED);
    });

    assert.equal(finalizeReply(f.activity, f.message, final), '');
    const saved = await f.reopen();
    assert.equal(saved.content, REPORT + '\n\n' + CHECKED);
    assert.equal(kept, REPORT);
    assert.deepEqual(saved.followups.map(item => item.taskStatus), ['handled']);
    assert.ok(!saved.activity.some(step => step.kind === 'note'));
  });
}

test('each completed answer survives two successive follow-up rounds', async t => {
  const f = await fixture(t);
  const original = await f.complete('root', REPORT, REPORT);
  await f.send('Check the total.');
  let rounds = 0;
  const final = await f.followups.beforeComplete(f.chat.id, original, async ({ items }) => {
    sealCompletedReply(f.run);
    f.activity.permission('Handling accepted follow-up.');
    await f.handle(items[0].id);
    if (++rounds === 1) {
      await f.send('Check the quiet case too.');
      return f.complete('first-continuation', 'The checks agree.', SECOND);
    }
    return f.complete('second-continuation', THIRD, THIRD);
  });

  finalizeReply(f.activity, f.message, final);
  assert.equal(rounds, 2);
  assert.equal((await f.reopen()).content, [REPORT, SECOND, THIRD].join('\n\n'));
});

test('a later continuation failure keeps the completed text and footer once', async t => {
  const f = await fixture(t);
  const report = await f.complete('root', PREFIX, REPORT + TAG);
  const footer = 'Some checks still need review.';
  await f.send('Check the annotations.');
  await assert.rejects(f.followups.beforeComplete(
    f.chat.id,
    appendHostNotice(report, footer),
    async () => {
      sealCompletedReply(f.run);
      f.activity.permission('Handling accepted follow-up.');
      f.activity.delta('Looking at the annotations.');
      throw Error('Fixture connection closed.');
    }
  ), /Fixture connection closed/);

  await f.followups.failed(f.chat.id, 'Fixture connection closed.');
  finishRunFailure(f.run, 'Fixture connection closed.');
  const saved = await f.reopen();
  assert.equal(saved.content, REPORT + '\n\n' + footer);
  assert.equal(saved.continuationError, 'Fixture connection closed.');
  assert.deepEqual(saved.activity.filter(step => step.kind === 'note').map(step => step.text), [
    'Looking at the annotations.',
  ]);
});

test('a delivery check retains completion-only text before appending its result', async t => {
  const f = await fixture(t);
  const root = '/synthetic-exomina';
  const delivery = new DeliveryCompletionGuard({
    globalPersonalization: { instructions: 'For updates, package and install them.' },
    request: 'Implement the sample change.',
    sourceRoots: [root],
    workspace: root,
  });
  f.activity.tool({
    id: 'edit', name: 'Write', status: 'done', outcomeConfirmed: true,
    input: { file_path: root + '/sample.mjs' },
  });
  f.run.completedResult = await f.complete('root', '', REPORT);
  assert.equal(delivery.check({ message: f.message }).status, 'continue');

  sealCompletedReply(f.run);
  f.activity.permission('Checking delivery.');
  const result = await f.complete('delivery', CHECKED, CHECKED);
  const final = delivery.finish(result, delivery.check({ message: f.message }));
  finalizeReply(f.activity, f.message, final);
  assert.equal(
    (await f.reopen()).content,
    [REPORT, CHECKED, DELIVERY_INCOMPLETE_NOTICE].join('\n\n')
  );
});

test('a seal with an empty provider answer retains the available stream', async t => {
  const f = await fixture(t);
  f.activity.delta('Available reply.');
  f.run.completedResult = { text: '' };
  sealCompletedReply(f.run);
  assert.equal(f.message.content, 'Available reply.');
  assert.equal(f.activity.kept, 'Available reply.'.length);
});

test('an ordinary completion still saves the provider answer without continuation', async t => {
  const f = await fixture(t);
  const original = await f.complete('root', PREFIX, REPORT + TAG);
  const final = await f.followups.beforeComplete(
    f.chat.id, original, () => assert.fail('Unexpected continuation.')
  );
  assert.equal(finalizeReply(f.activity, f.message, final), 'Read the sample report');
  assert.equal((await f.reopen()).content, REPORT);
});
