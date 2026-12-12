import test from 'node:test';
import assert from 'node:assert/strict';
import {Scratchpad} from '../desktop/scratchpad.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const UNREADABLE = () => ({text: 'not json'});

function answer(request) {
  if (request.stage === 'group') {
    return {text: JSON.stringify({
      overview: 'Synthetic overview.',
      groups: [{title: 'Ideas', summary: 'Ideas.', itemIds: request.items.map(item => item.id)}],
    })};
  }
  return {text: JSON.stringify({
    overview: 'Synthetic overview.',
    groups: [{title: 'Ideas', summary: 'Ideas.', items: request.parts.map(part => ({
      sourceId: part.id, title: 'Idea', summary: 'A synthetic idea.',
      quote: part.text.slice(0, 80),
    }))}],
  })};
}

// Too many items for one overview: a permanent failure.
function oversized(request) {
  if (request.stage === 'group') {
    return answer(request);
  }
  const [part] = request.parts;
  const items = Array.from({length: 160}, (_, index) => ({
    sourceId: part.id, title: 'Idea ' + index, summary: 's'.repeat(600),
    quote: part.text.slice(0, 10),
  }));
  return {text: JSON.stringify({overview: 'Large.', groups: [{
    title: 'Ideas', summary: 'Ideas.', items,
  }]})};
}

// A restart reads only what the store last saved.
function open(t, f, state) {
  const store = {state, saves: []};
  store.save = async () => {
    store.saves.push(structuredClone(state));
  };
  const pad = new Scratchpad({
    store,
    choose: async request => {
      f.calls.push(f.clock.t);
      return f.reply(request);
    },
    available: () => true,
    organizationProvider: () => 'codex',
    now: () => new Date(f.clock.t),
  });
  pad.organizer.refreshDelay = 5;
  pad.organizer.start();
  t.after(() => pad.close());
  return pad;
}

async function fixture(t) {
  const f = {clock: {t: Date.parse('2026-11-20T09:00:00Z')}, calls: [], reply: answer};
  f.pad = open(t, f, {});
  const created = await f.pad.create();
  f.note = await f.pad.update({
    ...created, title: 'Product', text: 'Keep the layout clear.', allowAI: true,
  });
  await f.pad.organizer.prepare({provider: 'codex'});
  await f.pad.organizer.pending;
  await f.pad.organizer.apply({id: f.pad.view().organization.proposal.id});
  f.calls.length = 0;
  f.restart = () => {
    f.pad.close();
    f.pad = open(t, f, structuredClone(f.pad.store.saves.at(-1)));
    return f.pad;
  };
  return f;
}

async function tickAt(f, time) {
  const {organizer} = f.pad;
  f.clock.t = time;
  clearTimeout(organizer.refreshTimer);
  organizer.refreshTimer = null;
  await organizer.tick();
  await organizer.pending;
  await organizer.pauseSave;
}

async function drive(f, until, step = 10 * MINUTE) {
  while (f.clock.t + step <= until) {
    await tickAt(f, f.clock.t + step);
  }
}

const saved = f => f.pad.store.saves.at(-1).scratchpad.organization;

async function failFirstRefresh(f) {
  f.reply = UNREADABLE;
  await f.pad.update({...f.note, text: 'A revised layout idea.'});
  await tickAt(f, f.clock.t + 1);
  assert.equal(f.calls.length, 1, 'the edit dispatches one automatic refresh');
  return f.clock.t;
}

test('a failed refresh retries after 1, 6 and 24 hours across restarts, then stops',
  async t => {
    const f = await fixture(t);
    const failedAt = await failFirstRefresh(f);
    assert.equal(saved(f).pausedSignature, f.pad.organizer.fingerprint());
    const message = f.pad.view().organization.refreshMessage;
    assert.match(message, /unreadable notebook overview\. Your notes are unchanged\. /);
    assert.match(message, /retries automatically after .+, or use Refresh overview/);
    assert.doesNotMatch(message, /\.\./);

    await drive(f, failedAt + HOUR - MINUTE);
    await tickAt(f, failedAt + HOUR - 1);
    assert.equal(f.calls.length, 1, 'no retry before one hour');
    await tickAt(f, failedAt + HOUR);
    assert.equal(f.calls.length, 2, 'first automatic recovery at one hour');

    const second = f.clock.t;
    f.restart();
    await drive(f, second + 6 * HOUR - MINUTE);
    await tickAt(f, second + 6 * HOUR - 1);
    assert.equal(f.calls.length, 2, 'a restart does not refill or advance the budget');
    await tickAt(f, second + 6 * HOUR);
    assert.equal(f.calls.length, 3, 'second recovery six hours later');

    const third = f.clock.t;
    await tickAt(f, third + DAY - 1);
    assert.equal(f.calls.length, 3);
    await tickAt(f, third + DAY);
    assert.equal(f.calls.length, 4, 'third recovery a day later');

    f.restart();
    await drive(f, f.clock.t + 7 * DAY, HOUR);
    assert.equal(f.calls.length, 4, 'no further automatic requests after three recoveries');
    const view = f.pad.view().organization;
    assert.equal(view.refreshStatus, 'paused');
    assert.equal(view.appliedStale, true);
    assert.match(view.refreshMessage, /Automatic retries stopped after 3\. /);

    const current = f.pad.view().notes[0];
    await f.pad.update({...current, text: 'A newer revision.'});
    await tickAt(f, f.clock.t + 1);
    assert.equal(f.calls.length, 5, 'an edit refreshes immediately');
    await tickAt(f, f.clock.t + HOUR);
    assert.equal(f.calls.length, 6, 'an edit resets the recovery budget');
  });

test('a successful recovery applies the latest revisions and clears the saved pause',
  async t => {
    const f = await fixture(t);
    const failedAt = await failFirstRefresh(f);
    f.reply = answer;
    await tickAt(f, failedAt + HOUR);
    assert.equal(f.calls.length, 2);
    const view = f.pad.view().organization;
    assert.equal(view.appliedStale, false);
    assert.equal(view.refreshStatus, 'idle');
    assert.equal(saved(f).pausedSignature ?? null, null);
    assert.equal(saved(f).pauseRetry ?? null, null);
    await drive(f, f.clock.t + 2 * DAY, HOUR);
    assert.equal(f.calls.length, 2);
  });

test('a failure pause saved by an older build retries on the next start', async t => {
  const f = await fixture(t);
  await failFirstRefresh(f);
  const legacy = f.pad.store.saves.at(-1).scratchpad.organization;
  delete legacy.pauseRetry;
  legacy.pauseReason = 'Overview refresh failed (older wording without a cause).';
  f.reply = answer;
  f.restart();
  assert.equal(f.calls.length, 1);
  await tickAt(f, f.clock.t + 30_000);
  assert.equal(f.calls.length, 2, 'the legacy pause recovers on the first tick');
  assert.equal(f.pad.view().organization.appliedStale, false);
  assert.equal(saved(f).pausedSignature ?? null, null);
});

test('Stop and Undo pauses never retry automatically, even after a failure pause',
  async t => {
    for (const kind of ['stop', 'undo']) {
      const f = await fixture(t);
      await failFirstRefresh(f);
      f.reply = answer;
      if (kind === 'stop') {
        // A manual refresh clears the failure pause; Stop then saves its own pause.
        let release;
        f.reply = request => new Promise(resolve => {
          release = () => resolve(answer(request));
        });
        await f.pad.organizer.refresh();
        const pending = f.pad.organizer.pending;
        f.pad.organizer.stop();
        release();
        await pending;
        await f.pad.organizer.pauseSave;
      } else {
        await tickAt(f, f.clock.t + HOUR);
        assert.equal(f.pad.view().organization.appliedStale, false);
        await f.pad.organizer.undo();
      }
      const calls = f.calls.length;
      assert.equal(saved(f).pausedSignature, f.pad.organizer.fingerprint());
      await drive(f, f.clock.t + 3 * DAY, HOUR);
      f.restart();
      await drive(f, f.clock.t + 4 * DAY, HOUR);
      assert.equal(f.calls.length, calls, kind + ' stays manual-only');
      assert.equal(f.pad.view().organization.refreshStatus, 'paused');
    }
  });

test('a recovery attempt is saved before dispatch so a restart cannot repeat it',
  async t => {
    const f = await fixture(t);
    const failedAt = await failFirstRefresh(f);
    const dispatched = Promise.withResolvers();
    const held = Promise.withResolvers();
    t.after(() => held.resolve(UNREADABLE()));
    f.reply = () => {
      dispatched.resolve(saved(f).pauseRetry);
      return held.promise;
    };
    f.clock.t = failedAt + HOUR;
    clearTimeout(f.pad.organizer.refreshTimer);
    f.pad.organizer.refreshTimer = null;
    await f.pad.organizer.tick();
    assert.deepEqual(await dispatched.promise, {count: 1, at: failedAt + 7 * HOUR});
    assert.equal(f.calls.length, 2, 'the recovery request is in flight');

    // The app closes while the request is held; the next start reads that save.
    f.reply = answer;
    f.restart();
    await drive(f, failedAt + 7 * HOUR - MINUTE);
    assert.equal(f.calls.length, 2, 'the reserved attempt is not repeated after restart');
    await tickAt(f, failedAt + 7 * HOUR);
    assert.equal(f.calls.length, 3);
    assert.equal(f.pad.view().organization.appliedStale, false);
  });

test('a transient error during recovery waits for the next slot without fast retries',
  async t => {
    const f = await fixture(t);
    const failedAt = await failFirstRefresh(f);
    f.reply = () => {
      throw new TypeError('fetch failed');
    };
    await tickAt(f, failedAt + HOUR);
    assert.equal(f.calls.length, 2);
    await drive(f, f.clock.t + 6 * HOUR - MINUTE, 30_000);
    assert.equal(f.calls.length, 2, 'no 30 s, 60 s or 120 s retries inside a recovery');
    assert.equal(f.pad.view().organization.refreshPending, false);
    assert.match(saved(f).pauseReason, /fetch failed\. Exomina retries automatically/);
  });

test('an oversized topic list pauses without automatic retries', async t => {
  const f = await fixture(t);
  f.reply = oversized;
  const created = await f.pad.create();
  await f.pad.update({...created, title: 'Second', text: 'Many small ideas.', allowAI: true});
  await tickAt(f, f.clock.t + 1);
  assert.equal(f.calls.length, 1);
  assert.match(saved(f).pauseReason, /too many topics/);
  assert.match(saved(f).pauseReason, /Use Refresh overview to try again\.$/);
  await drive(f, f.clock.t + 2 * DAY, HOUR);
  assert.equal(f.calls.length, 1);
});

test('an oversized topic list during a recovery ends automatic retries', async t => {
  const f = await fixture(t);
  f.reply = UNREADABLE;
  const created = await f.pad.create();
  await f.pad.update({...created, title: 'Second', text: 'Many small ideas.', allowAI: true});
  await tickAt(f, f.clock.t + 1);
  assert.equal(f.calls.length, 1, 'the edit dispatches one automatic refresh');
  const failedAt = f.clock.t;
  f.reply = oversized;
  await tickAt(f, failedAt + HOUR);
  assert.equal(f.calls.length, 2, 'the first recovery runs');
  assert.match(saved(f).pauseReason, /too many topics/);
  assert.match(saved(f).pauseReason, /Use Refresh overview to try again\.$/);
  assert.equal(saved(f).pauseRetry.at, null);
  f.restart();
  await drive(f, f.clock.t + 7 * DAY, HOUR);
  assert.equal(f.calls.length, 2, 'no automatic request after a permanent failure');
});
