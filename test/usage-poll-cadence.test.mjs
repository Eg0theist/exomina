import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ANTIGRAVITY_USAGE_INTERVAL_MS,
  UsageTracker,
  antigravityUsage,
} from '../desktop/usage.mjs';
import {UsagePoller} from '../desktop/usage-poller.mjs';

const epoch = Date.parse('2031-03-04T10:00:00Z');
const hour = 3_600_000;
const due = ANTIGRAVITY_USAGE_INTERVAL_MS - 5_000;
const text = 'Gemini Models\tWeekly Limit Remaining\t64%\t2031-03-11T10:00:00Z';

function clock(t) {
  let elapsed = 0;
  t.mock.timers.enable({apis: ['Date'], now: epoch});
  t.mock.method(performance, 'now', () => elapsed);
  return (wall, monotonic) => {
    t.mock.timers.setTime(epoch + wall);
    elapsed = monotonic;
  };
}

function fixture(t, initial = {}) {
  const tracker = new UsageTracker({initial});
  let reads = 0;
  let failed = false;
  let connected = true;
  const poller = new UsagePoller({
    tracker,
    connected: id => id === 'antigravity' && connected,
    providers: {
      async antigravityUsage() {
        reads++;
        if (failed) {
          throw Error('Synthetic usage read failed');
        }
        return {text, observedAt: new Date().toISOString()};
      },
    },
  });
  t.after(() => poller.stop());
  return {
    read: async options => (await poller.refresh(options)).antigravity,
    count: () => reads,
    fail: value => { failed = value; },
    reconnect() {
      connected = false;
      tracker.forget('antigravity');
      connected = true;
    },
  };
}

function cache(wall) {
  return {antigravity: antigravityUsage({text, observedAt: epoch + wall})};
}

for (const [label, offset] of [
  ['without a clock correction', 0],
  ['after a backward clock correction', -hour],
  ['after a forward clock correction', hour],
]) {
  test('Gemini usage follows the elapsed interval ' + label, async t => {
    const time = clock(t);
    const f = fixture(t);
    assert.equal((await f.read()).fetchStatus, 'ready');
    const counts = [f.count()];

    time(offset + due - 1, due - 1);
    await f.read();
    counts.push(f.count());
    time(offset + due, due);
    await f.read();
    counts.push(f.count());
    await f.read();
    counts.push(f.count());

    assert.deepEqual(counts, [1, 1, 2, 2]);
  });
}

test('a failed manual read after a backward clock correction starts one cooldown', async t => {
  const time = clock(t);
  const f = fixture(t);
  const before = await f.read();
  time(-hour + 1_000, 1_000);
  f.fail(true);
  const failure = await f.read({details: true});
  assert.equal(f.count(), 2);
  assert.equal(failure.fetchStatus, 'error');
  assert.equal(failure.updatedAt, before.updatedAt);
  assert.deepEqual(failure.windows, before.windows);

  f.fail(false);
  time(-hour + 1_000 + due - 1, 1_000 + due - 1);
  assert.equal((await f.read()).fetchStatus, 'error');
  assert.equal(f.count(), 2);
  time(-hour + 1_000 + due, 1_000 + due);
  assert.equal((await f.read()).fetchStatus, 'ready');
  assert.equal(f.count(), 3);
});

test('a plausible cached read keeps only its remaining interval after reopen', async t => {
  const time = clock(t);
  const age = 60_000;
  const f = fixture(t, cache(-age));
  assert.equal((await f.read()).fetchStatus, 'cached');
  assert.equal(f.count(), 0);

  time(-hour + due - age - 1, due - age - 1);
  assert.equal((await f.read()).fetchStatus, 'cached');
  time(-hour + due - age, due - age);
  assert.equal((await f.read()).fetchStatus, 'ready');
  assert.equal(f.count(), 1);
});

test('a cached read dated in the future permits one fresh poll on reopen', async t => {
  clock(t);
  const f = fixture(t, cache(hour));

  assert.equal((await f.read()).fetchStatus, 'ready');
  assert.equal((await f.read()).fetchStatus, 'ready');
  assert.equal(f.count(), 1);
});

test('reconnect reads immediately even if the previous account was just checked', async t => {
  clock(t);
  const f = fixture(t);
  await f.read();
  f.reconnect();

  assert.equal((await f.read()).fetchStatus, 'ready');
  assert.equal(f.count(), 2);
});
