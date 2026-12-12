import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { PhoneRemote, PhoneStorage } from '../src/remote-transport.js';

const base = 'https://relay.example';
const clone = value => structuredClone(value);
const offlineCount = f => f.events.filter(event => event.type === 'transport.offline').length;
function clock(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
}
async function until(read) {
  for (let turn = 0; turn < 100; turn++) {
    if (read()) return;
    await nextTurn();
  }
  assert.fail('The controlled phone loop did not reach the expected boundary.');
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

// Exercise the actual receive/invoke loop. Only the relay, channel and browser
// storage boundaries are synthetic; there is no network or real account state.
function fixture(t, { seen = {}, values = new Map(), write = async () => {}, start = true } = {}) {
  const record = { base, desktopId: 'desktop', deviceId: 'phone' };
  if (!values.has('connection')) values.set('connection', clone(record));
  const writes = [], events = [], acknowledgements = [], sends = [], inboxes = [], waiting = [];
  const storage = {
    async get(key) { return clone(values.get(key)); },
    async set(key, value) {
      const attempt = { key, value: clone(value), reference: value };
      writes.push(attempt);
      await write(attempt, writes.length);
      values.set(key, clone(value));
    }
  };
  const remote = new PhoneRemote({ base, storage, timeoutMs: 45000 });
  const client = {
    async send(to, body) { sends.push({ to, body: clone(body) }); },
    inbox(waitSeconds, signal) {
      inboxes.push({ waitSeconds, signal });
      return new Promise(resolve => {
        const finish = messages => { signal.removeEventListener('abort', abort); resolve(messages); };
        const abort = () => finish([]);
        signal.addEventListener('abort', abort, { once: true });
        waiting.push(finish);
      });
    },
    async ack(seqs) { acknowledgements.push(clone(seqs)); }
  };
  remote.record = record; remote.client = client; remote.seen = seen;
  remote.channel = { seal: async body => body, open: async blob => blob };
  remote.onEvent(event => events.push(event));
  t.after(() => remote.stop());
  if (start) remote.start();
  return {
    remote, client, values, writes, events, acknowledgements, sends, inboxes,
    async poll(messages) {
      await until(() => waiting.length > 0);
      waiting.shift()(messages);
    },
    async request(method = 'notes.create') {
      const outcome = { settled: false, values: [], errors: [] };
      outcome.completion = remote.invoke(method, { text: 'Synthetic action' }).then(
        value => { outcome.settled = true; outcome.values.push(value); },
        error => { outcome.settled = true; outcome.errors.push(error.message); }
      );
      await until(() => sends.some(send => send.body.kind === 'invoke' && !send.used));
      const sent = sends.find(send => send.body.kind === 'invoke' && !send.used); sent.used = true;
      outcome.rid = sent.body.rid;
      return outcome;
    }
  };
}
function result(rid, { id = 'receipt', seq = 1, ok = true, value = 'Saved' } = {}) {
  return { seq, from: 'desktop', blob: { id, body: { kind: 'result', rid, ok, ...(ok ? { value } : { error: value }) } } };
}
function notice({ id = 'notice', seq = 1 } = {}) {
  return { seq, from: 'desktop', blob: { id, body: { kind: 'events', events: [{ type: 'notes.changed', marker: id }] } } };
}
const notices = f => f.events.filter(event => event.type === 'notes.changed');

test('an in-flight receipt write cannot claim, deliver or acknowledge a reply', async t => {
  clock(t);
  const gate = deferred(), initial = { 'desktop:previous': 999999 };
  const f = fixture(t, { seen: initial, write: () => gate.promise });
  const request = await f.request();
  await f.poll([result(request.rid)]);
  await until(() => f.writes.length === 1);
  assert.equal(f.remote.seen, initial);
  assert.deepEqual(initial, { 'desktop:previous': 999999 });
  assert.equal(request.settled, false);
  assert.deepEqual(f.acknowledgements, []);
  assert.notEqual(f.writes[0].reference, initial);
  gate.resolve();
  await until(() => f.acknowledgements.length === 1);
  await request.completion;
  assert.deepEqual(request.values, ['Saved']);
  assert.deepEqual(f.remote.seen, { 'desktop:previous': 999999, 'desktop:receipt': 1000000 });
  assert.deepEqual(f.values.get('seen'), f.remote.seen);
  assert.deepEqual(initial, { 'desktop:previous': 999999 });
});

test('a failed receipt write retries the reply once without resending the action', async t => {
  clock(t);
  const f = fixture(t, { write: async (_attempt, count) => { if (count === 1) throw Error('Synthetic storage failure'); } });
  const request = await f.request(), message = result(request.rid);
  await f.poll([message]);
  await until(() => offlineCount(f) === 1);
  assert.deepEqual(f.remote.seen, {});
  assert.equal(f.values.has('seen'), false);
  assert.equal(request.settled, false);
  assert.deepEqual(f.acknowledgements, []);
  t.mock.timers.tick(2000);
  await f.poll([message]);
  await until(() => f.acknowledgements.length === 1);
  await request.completion;
  assert.deepEqual(request.values, ['Saved']); assert.deepEqual(request.errors, []);
  assert.equal(f.writes.length, 2);
  assert.deepEqual(f.acknowledgements, [[1]]);
  // Relay acknowledgement loss can expose the same encrypted ID again.
  await f.poll([{ ...message, seq: 2 }, { ...message, seq: 3 }]);
  await until(() => f.acknowledgements.length === 2);
  assert.equal(f.writes.length, 2);
  assert.deepEqual(request.values, ['Saved']);
  assert.equal(f.sends.filter(send => send.body.kind === 'invoke').length, 1);
});

test('failed event persistence emits no event until the same reply is saved', async t => {
  clock(t);
  const f = fixture(t, { write: async (_attempt, count) => { if (count === 1) throw Error('Synthetic abort'); } });
  const message = notice();
  await f.poll([message]);
  await until(() => offlineCount(f) === 1);
  assert.deepEqual(f.remote.seen, {}); assert.deepEqual(notices(f), []);
  assert.deepEqual(f.acknowledgements, []);
  t.mock.timers.tick(2000);
  await f.poll([message, { ...message, seq: 2 }]);
  await until(() => f.acknowledgements.length === 1);
  assert.deepEqual(notices(f), [{ type: 'notes.changed', marker: 'notice' }]);
  assert.equal(f.writes.length, 2);
  assert.deepEqual(f.acknowledgements, [[1, 2]]);
});

test('a mid-batch failure preserves earlier saved replies and retries only unclaimed replies', async t => {
  clock(t);
  const f = fixture(t, { write: async (_attempt, count) => { if (count === 2) throw Error('Synthetic second-write failure'); } });
  const first = await f.request(), second = await f.request();
  const a = result(first.rid, { id: 'first', seq: 1 });
  const b = result(second.rid, { id: 'second', seq: 2, ok: false, value: 'Refused for testing' });
  await f.poll([a, b]);
  await until(() => offlineCount(f) === 1);
  assert.deepEqual(first.values, ['Saved']); assert.equal(second.settled, false);
  assert.deepEqual(f.remote.seen, { 'desktop:first': 1000000 });
  assert.deepEqual(f.values.get('seen'), f.remote.seen);
  assert.deepEqual(f.acknowledgements, []);
  t.mock.timers.tick(2000);
  await f.poll([a, b]);
  await until(() => f.acknowledgements.length === 1);
  await Promise.all([first.completion, second.completion]);
  assert.deepEqual(first.values, ['Saved']);
  assert.deepEqual(second.errors, ['Refused for testing']);
  assert.deepEqual(second.values, []);
  assert.equal(f.writes.length, 3);
  assert.equal(f.sends.filter(send => send.body.kind === 'invoke').length, 2);
  assert.deepEqual(f.acknowledgements, [[1, 2]]);
});

test('repeated storage failure stays retryable and stop cancels recovery', async t => {
  clock(t);
  const f = fixture(t, { write: async () => { throw Error('Synthetic persistent storage failure'); } });
  const request = await f.request(), message = result(request.rid);
  await f.poll([message]);
  await until(() => offlineCount(f) === 1);
  t.mock.timers.tick(2000);
  await f.poll([message]);
  await until(() => offlineCount(f) === 2 || f.acknowledgements.length > 0);
  assert.equal(f.writes.length, 2);
  assert.deepEqual(f.remote.seen, {}); assert.deepEqual(f.acknowledgements, []);
  assert.equal(request.settled, false);
  const reads = f.inboxes.length;
  f.remote.stop();
  t.mock.timers.tick(60000); await nextTurn(); await request.completion;
  assert.equal(f.inboxes.length, reads);
  assert.ok(f.inboxes.every(inbox => inbox.signal.aborted));
  assert.deepEqual(request.values, []);
  assert.match(request.errors[0], /disconnected/);
  assert.equal(f.sends.filter(send => send.body.kind === 'invoke').length, 1);
});

test('a saved receipt loaded by init suppresses replay after a phone reload', async t => {
  clock(t);
  const f = fixture(t), message = notice();
  await f.poll([message]);
  await until(() => f.acknowledgements.length === 1);
  assert.equal(notices(f).length, 1);
  f.remote.stop();
  const reloaded = fixture(t, { values: f.values, start: false });
  reloaded.remote.clientFor = () => reloaded.client;
  await reloaded.remote.init();
  assert.deepEqual(reloaded.remote.seen, f.values.get('seen'));
  reloaded.remote.start();
  await reloaded.poll([{ ...message, seq: 2 }]);
  await until(() => reloaded.acknowledgements.length === 1);
  assert.equal(reloaded.writes.length, 0);
  assert.deepEqual(notices(reloaded), []);
  assert.deepEqual(reloaded.acknowledgements, [[2]]);
});

test('receipt expiry is pruned only in the successfully saved snapshot', async t => {
  clock(t);
  const initial = Object.freeze({ 'desktop:expired': 399999, 'desktop:boundary': 400000, 'desktop:recent': 999999 });
  const gate = deferred(), f = fixture(t, { seen: initial, write: () => gate.promise });
  await f.poll([notice()]);
  await until(() => f.writes.length > 0 || offlineCount(f) > 0);
  assert.equal(f.writes.length, 1, 'a frozen prior snapshot must be accepted');
  assert.equal(f.remote.seen, initial);
  assert.deepEqual(initial, { 'desktop:expired': 399999, 'desktop:boundary': 400000, 'desktop:recent': 999999 });
  assert.deepEqual(f.writes[0].value, { 'desktop:boundary': 400000, 'desktop:recent': 999999, 'desktop:notice': 1000000 });
  gate.resolve();
  await until(() => f.acknowledgements.length === 1);
  assert.deepEqual(f.remote.seen, f.writes[0].value);
  assert.deepEqual(f.values.get('seen'), f.remote.seen);
});

function transactionStorage() {
  const calls = [], request = {}, tx = { error: null, objectStore(name) {
    assert.equal(name, 'private');
    return { put(value, key) { calls.push({ key, value }); return request; } };
  } };
  const storage = new PhoneStorage();
  storage.db = { transaction(name, mode) { assert.equal(name, 'private'); assert.equal(mode, 'readwrite'); return tx; } };
  return { storage, tx, request, calls };
}

test('PhoneStorage waits for transaction completion after a successful put request', async () => {
  const f = transactionStorage(); let settled = false;
  const pending = f.storage.set('seen', { receipt: 1 }).then(() => { settled = true; });
  await nextTurn();
  assert.deepEqual(f.calls, [{ key: 'seen', value: { receipt: 1 } }]);
  f.request.onsuccess?.({ target: f.request });
  await nextTurn(); assert.equal(settled, false);
  f.tx.oncomplete(); await pending;
  assert.equal(settled, true);
});

test('PhoneStorage rejects a transaction abort even without a transaction error', async () => {
  const f = transactionStorage();
  const rejected = assert.rejects(f.storage.set('seen', {}), /could not be saved/);
  await nextTurn(); f.tx.onabort();
  await rejected;
});

test('PhoneStorage preserves the transaction error on a failed write', async () => {
  const f = transactionStorage(), error = Error('Synthetic quota failure');
  const rejected = assert.rejects(f.storage.set('seen', {}), failure => failure === error);
  await nextTurn(); f.tx.error = error; f.tx.onerror(); f.tx.onabort();
  await rejected;
});
