import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  FollowupQueue, assertQueuedDelivery, persistTurnStart, queuedMessageFields,
} from '../desktop/followup-queue.mjs';
import { runWithFallback } from '../desktop/model-preferences.mjs';
import { Store } from '../desktop/store.mjs';
import { temporaryDirectory } from './support/temporary-directory.mjs';

const attachment = {uploadId: 'sample-file', name: 'sample.txt', kind: 'file', bytes: 12};

for (const journal of [false, true]) {
  const mode = journal ? 'journal' : 'snapshot';
  const stages = ['admission', 'claim', 'turn save', 'memory sync', 'dispatch',
    'fallback', 'cleanup'];
  for (const stage of stages) {
    test(mode + ' Quit during queued follow-up ' + stage, {timeout: 10_000}, async t => {
      const dir = await temporaryDirectory(t, 'exomina-queue-quit-');
      async function open() {
        const store = new Store(dir, {journal, journalAgeMs: Infinity});
        await store.init();
        return store;
      }
      const store = await open();
      const chat = store.create('fixture');
      await store.save();
      const input = {
        conversationId: chat.id, queueId: 'sample-item', provider: 'fixture',
        text: 'Review the sample note after this reply.', attachments: [attachment.uploadId],
      };
      const held = Promise.withResolvers();
      const released = Promise.withResolvers();
      async function holdAt(at) {
        if (at === stage) {
          held.resolve();
          await released.promise;
        }
      }

      let closing = false, dispatch;
      const calls = [];
      const saveTurn = () => store.save({recent: true});
      const queue = new FollowupQueue({
        getChat: id => store.conversation(id),
        attachment: id => id === attachment.uploadId ? attachment : null,
        async save() {
          const state = chat.queuedFollowups?.items[0]?.state;
          await saveTurn();
          await holdAt({pending: 'admission', starting: 'claim'}[state] ?? 'cleanup');
        },
        async send(payload) {
          assertQueuedDelivery(payload);
          chat.messages.push({
            role: 'user', content: payload.text, attachments: [attachment],
            ...queuedMessageFields(payload),
          });
          await persistTurnStart(payload, {
            async save() {
              await saveTurn();
              await holdAt('turn save');
            },
            sync: () => holdAt('memory sync'),
          });
          // The desktop acknowledges the saved turn before provider preparation finishes.
          dispatch = runWithFallback({
            initial: {provider: 'fixture', model: 'sample'},
            enabled: stage === 'fallback',
            candidates: () => [{provider: 'alternate', model: 'sample'}],
            refreshUsage: () => holdAt('fallback'),
            async run(selection) {
              await holdAt('dispatch');
              assertQueuedDelivery(payload);
              calls.push({provider: selection.provider, closing});
              if (stage === 'fallback' && selection.provider === 'fixture') {
                throw Object.assign(Error('Synthetic usage limit.'), {usageLimited: true});
              }
              return {text: 'Example reply.'};
            },
          }).then(() => null, error => error);
        },
      });

      const operation = (async () => {
        await queue.enqueue(input);
        await queue.drain(chat.id);
      })().then(() => null, error => error);
      const afterHandoff = stage === 'dispatch' || stage === 'fallback';
      const hasMessage = stage !== 'admission' && stage !== 'claim';
      const hasRecovery = !afterHandoff && stage !== 'cleanup';
      let close, checkpoint, checkpointStarted = false, checkpointBeforeRelease;
      try {
        await Promise.race([
          held.promise,
          operation.then(() => assert.fail('The operation returned before the held stage.')),
        ]);
        if (afterHandoff) {
          assert.equal(await operation, null);
        }
        closing = true;
        close = queue.close?.();
        checkpoint = Promise.resolve(close).then(() => {
          checkpointStarted = true;
          return store.checkpoint();
        });
        await Promise.resolve();
        checkpointBeforeRelease = checkpointStarted;
      } finally {
        released.resolve();
        await operation;
        await dispatch;
        await checkpoint;
        await store.queue;
      }

      assert.deepEqual(calls, ['cleanup', 'fallback'].includes(stage)
        ? [{provider: 'fixture', closing: false}] : [], 'Quit must prevent new provider calls.');
      if (!afterHandoff) {
        assert.equal(checkpointBeforeRelease, false, 'Quit must wait for the queue operation.');
      }
      assert.equal(queue.close(), close, 'One Close drains the accepted operations.');
      assert.equal(queue.blockingCount, 0);
      if (stage === 'turn save' || stage === 'memory sync') {
        assert.match((await operation)?.message, /closing/);
      }
      if (afterHandoff) {
        assert.match((await dispatch)?.message, /closing/);
      }
      await assert.rejects(queue.enqueue({...input, queueId: 'late-item'}), /closing/);
      await queue.drain(chat.id);

      const next = await open();
      const saved = next.conversation(chat.id);
      const snapshot = JSON.parse(await readFile(path.join(dir, 'state.json'), 'utf8'))
        .conversations.find(item => item.id === chat.id);
      assert.deepEqual(saved.queuedFollowups, snapshot.queuedFollowups);
      assert.deepEqual(saved.messages, snapshot.messages);
      const messages = saved.messages.filter(item => item.followupQueueId === input.queueId);
      assert.equal(messages.length, hasMessage ? 1 : 0);
      if (hasMessage) {
        assert.equal(messages[0].content, input.text);
        assert.deepEqual(messages[0].attachments, [attachment]);
      }
      const recovered = new FollowupQueue({
        getChat: id => next.conversation(id),
        attachment: () => attachment,
        save: () => next.save({recent: true}),
        send: () => assert.fail('Reopen must leave queued follow-ups for explicit review.'),
      });
      assert.deepEqual(recovered.restore(next.state.conversations), []);
      await recovered.drain(chat.id);
      const rows = recovered.view(chat.id);
      assert.equal(rows.length, hasRecovery ? 1 : 0);
      if (hasRecovery) {
        const [row] = rows;
        assert.equal(row.id, input.queueId);
        assert.equal(row.recovered, true);
        assert.equal(row.messageSaved, hasMessage);
        assert.equal(row.uncertain, stage !== 'admission');
        const copy = await recovered.copy(chat.id, row.id);
        assert.equal(copy.text, input.text);
        assert.deepEqual(copy.attachments, [attachment]);
      }
      await next.queue;
    });
  }
}
