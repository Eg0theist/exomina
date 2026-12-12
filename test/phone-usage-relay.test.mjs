import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter, once} from 'node:events';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {RemoteBridge} from '../desktop/remote-bridge.mjs';
import {generateIdentity, openChannel} from '../desktop/remote-crypto.mjs';

async function fixture(t, {invoke, publish} = {}) {
  const [desktop, phone] = await Promise.all([generateIdentity(), generateIdentity()]);
  const desktopId = 'test-desktop', phoneId = 'test-phone';
  const channel = await openChannel({
    own: phone, ownId: phoneId, peerId: desktopId, peerBoxKey: desktop.boxKey,
  });
  const queue = [], observations = [], events = new EventEmitter(), seen = new Set();
  let waiting = null, seq = 0;
  const peers = [{id: phoneId, boxKey: phone.boxKey}];
  const record = observation => {
    observations.push(observation);
    events.emit('observed');
  };
  const bridge = new RemoteBridge({
    client: {
      async inbox(_seconds, signal) {
        if (signal.aborted) {
          return [];
        }
        if (queue.length) {
          return queue.shift();
        }
        return new Promise(resolve => {
          const finish = batch => {
            waiting = null;
            signal.removeEventListener('abort', abort);
            resolve(batch);
          };
          const abort = () => finish([]);
          waiting = finish;
          signal.addEventListener('abort', abort, {once: true});
        });
      },
      async ack(seqs) {
        if (seqs.length) {
          record({stage: 'ack', seqs: [...seqs]});
        }
      },
      async send(to, blob) {
        assert.equal(to, phoneId);
        record({stage: 'send-start'});
        const {body} = await channel.open(blob);
        record({stage: 'sending', body});
        await publish?.(body);
        record({stage: 'reply', body});
      },
    },
    identity: desktop, ownId: desktopId, isEnabled: () => true,
    getPeers: () => peers,
    seen: {
      async claim(id) {
        const fresh = !seen.has(id);
        seen.add(id);
        record({stage: 'claim', id, fresh});
        return fresh;
      },
    },
    invoke(method, payload) {
      record({stage: 'invoke', method, payload});
      return invoke(method, payload);
    },
    log: message => record({stage: 'log', message}),
  });
  t.after(() => bridge.stop());

  async function waitFor(predicate, description) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3_000);
    try {
      for (;;) {
        const hit = observations.find(predicate);
        if (hit) {
          return hit;
        }
        await once(events, 'observed', {signal: controller.signal});
      }
    } catch (error) {
      if (error.name !== 'AbortError') {
        throw error;
      }
      const steps = observations.map(item => item.method || item.body?.rid || item.stage);
      assert.fail(`Awaited ${description}. Observed ${steps.join(', ')}.`);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    bridge, observations, peers, waitFor,
    async message(method, rid, payload = {}) {
      const blob = await channel.seal({kind: 'invoke', rid, method, payload});
      return {seq: ++seq, from: phoneId, blob};
    },
    deliver(...batch) {
      if (waiting) {
        waiting(batch);
      } else {
        queue.push(batch);
      }
    },
    reply: async rid => (await waitFor(
      item => item.stage === 'reply' && item.body.rid === rid, `reply ${rid}`,
    )).body,
    acknowledge: seq => waitFor(item => item.stage === 'ack' && item.seqs.includes(seq),
      `acknowledgement ${seq}`),
  };
}

for (const separate of [false, true]) {
  const delivery = separate ? 'the next poll' : 'the same batch';
  test(`phone Stop replies during a pending usage refresh in ${delivery}`, async t => {
    const hold = Promise.withResolvers();
    let refreshFinished = false;
    const f = await fixture(t, {
      async invoke(method) {
        if (method === 'usage.refresh') {
          await hold.promise;
          refreshFinished = true;
          return {figures: [29]};
        }
        return {stopped: true};
      },
    });
    try {
      const refresh = await f.message('usage.refresh', 'refresh', {details: true});
      const stop = await f.message('chat.cancel', 'stop', {conversationId: 'chat'});
      if (separate) {
        f.deliver(refresh);
      } else {
        f.deliver(refresh, stop);
      }
      f.bridge.start();
      const entered = await f.waitFor(
        item => item.stage === 'invoke' && item.method === 'usage.refresh', 'usage admission',
      );
      assert.deepEqual(entered.payload, {details: true});
      if (separate) {
        f.deliver(stop);
      }
      assert.deepEqual(await f.reply('stop'), {
        kind: 'result', rid: 'stop', ok: true, value: {stopped: true},
      });
      const ack = await f.acknowledge(refresh.seq);
      const claim = f.observations.findIndex(item => item.stage === 'claim');
      assert.ok(claim >= 0 && claim < f.observations.indexOf(ack));
      assert.equal(refreshFinished, false);
      hold.resolve();
      assert.deepEqual(await f.reply('refresh'), {
        kind: 'result', rid: 'refresh', ok: true, value: {figures: [29]},
      });
    } finally {
      hold.resolve();
    }
  });
}

test('a phone refresh holds its slot through reply delivery and deduplicates replay', async t => {
  const delivery = Promise.withResolvers();
  let calls = 0;
  const f = await fixture(t, {
    invoke() {
      return {call: ++calls};
    },
    async publish(body) {
      if (body.rid === 'first') {
        await delivery.promise;
      }
    },
  });
  try {
    const first = await f.message('usage.refresh', 'first');
    f.deliver(first);
    f.bridge.start();
    await f.waitFor(
      item => item.stage === 'sending' && item.body.rid === 'first', 'held refresh reply',
    );
    await f.acknowledge(first.seq);

    const second = await f.message('usage.refresh', 'busy', {details: true});
    f.deliver(first, second);
    const busy = await f.reply('busy');
    assert.equal(busy.ok, false);
    assert.match(busy.error, /refresh is already running/);
    assert.equal(calls, 1);
    assert.equal(f.observations.filter(item => item.stage === 'claim' && !item.fresh).length, 1);
    assert.equal(f.observations.filter(item => item.stage === 'sending' &&
      item.body.rid === 'first').length, 1);
    await f.acknowledge(second.seq);

    delivery.resolve();
    assert.deepEqual((await f.reply('first')).value, {call: 1});
    f.deliver(await f.message('usage.refresh', 'later'));
    assert.deepEqual((await f.reply('later')).value, {call: 2});
  } finally {
    delivery.resolve();
  }
});

test('refresh and reply failures release the slot without stopping other phone actions', async t => {
  let calls = 0;
  const f = await fixture(t, {
    invoke(method) {
      if (method === 'chat.cancel') {
        return {stopped: true};
      }
      if (++calls === 2) {
        throw Error('Synthetic usage error');
      }
      return {call: calls};
    },
    publish(body) {
      if (body.rid === 'lost-reply') {
        throw Error('Synthetic relay send failed');
      }
    },
  });
  f.deliver(await f.message('usage.refresh', 'lost-reply'));
  f.bridge.start();
  await f.waitFor(item => item.stage === 'log' &&
    item.message.includes('Synthetic relay send failed'), 'logged reply failure');
  f.deliver(await f.message('chat.cancel', 'stop'));
  assert.deepEqual((await f.reply('stop')).value, {stopped: true});
  f.deliver(await f.message('usage.refresh', 'failed-read'));
  assert.deepEqual(await f.reply('failed-read'), {
    kind: 'result', rid: 'failed-read', ok: false, error: 'Synthetic usage error',
  });
  f.deliver(await f.message('usage.refresh', 'recovered'));
  assert.deepEqual((await f.reply('recovered')).value, {call: 3});
});

test('ordinary phone actions still wait for the preceding action and its reply', async t => {
  const delivery = Promise.withResolvers();
  const f = await fixture(t, {
    invoke: method => ({method}),
    async publish(body) {
      if (body.rid === 'save-note') {
        await delivery.promise;
      }
    },
  });
  try {
    const save = await f.message('notes.save', 'save-note', {id: 'fixture-note', text: 'Example'});
    const stop = await f.message('chat.cancel', 'stop', {conversationId: 'chat'});
    f.deliver(save, stop);
    f.bridge.start();
    await f.waitFor(item => item.stage === 'sending' &&
      item.body.rid === 'save-note', 'held note reply');
    assert.equal(f.observations.filter(item => item.stage === 'invoke').length, 1);

    delivery.resolve();
    const stopped = await f.reply('stop');
    const saved = await f.reply('save-note');
    assert.deepEqual(stopped.value, {method: 'chat.cancel'});
    assert.deepEqual(saved.value, {method: 'notes.save'});
    const savedAt = f.observations.findIndex(item => item.stage === 'reply' && item.body === saved);
    const stoppedAt = f.observations.findIndex(item => item.stage === 'invoke' &&
      item.method === 'chat.cancel');
    assert.ok(savedAt >= 0 && savedAt < stoppedAt, 'note reply precedes the Stop handler');
  } finally {
    delivery.resolve();
  }
});

for (const invalidate of ['stop and restart', 'peer removal', 'peer key replacement']) {
  test(`a pending phone refresh drops its reply after ${invalidate}`, async t => {
    const hold = Promise.withResolvers();
    const finished = Promise.withResolvers();
    const f = await fixture(t, {
      async invoke() {
        await hold.promise;
        finished.resolve();
        return {figures: [17]};
      },
    });
    const channels = t.mock.method(f.bridge, 'channel');
    try {
      f.deliver(await f.message('usage.refresh', 'stale'));
      f.bridge.start();
      await f.waitFor(item => item.stage === 'invoke', 'held refresh');
      const before = channels.mock.callCount();
      if (invalidate === 'stop and restart') {
        f.bridge.stop();
        f.bridge.start();
      } else if (invalidate === 'peer removal') {
        f.peers.pop();
      } else {
        f.peers[0].boxKey = (await generateIdentity()).boxKey;
      }

      hold.resolve();
      await finished.promise;
      await nextTurn();
      // The old task must stop before it tries to obtain a channel for its reply.
      assert.equal(channels.mock.callCount(), before);
      assert.equal(f.observations.some(item => item.stage === 'sending'), false);
    } finally {
      hold.resolve();
    }
  });
}

test('peer removal during reply encryption prevents the relay send', async t => {
  const sealed = Promise.withResolvers();
  const release = Promise.withResolvers();
  const f = await fixture(t, {invoke: () => ({figures: [12]})});
  const channel = await f.bridge.channel(f.peers[0]);
  const seal = channel.seal;
  t.mock.method(channel, 'seal', async body => {
    const encrypted = await seal(body);
    sealed.resolve();
    await release.promise;
    return encrypted;
  });
  try {
    const refresh = await f.message('usage.refresh', 'pending-send');
    f.deliver(refresh);
    f.bridge.start();
    await f.acknowledge(refresh.seq);
    await sealed.promise;
    f.peers.pop();
    release.resolve();
    await nextTurn();
    assert.equal(f.observations.some(item => item.stage === 'send-start'), false);
  } finally {
    release.resolve();
  }
});
