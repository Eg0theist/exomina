import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as afterTurn} from 'node:timers/promises';
import {Scratchpad} from '../desktop/scratchpad.mjs';

const DEBOUNCE = 50;
const POLL = 30_000;
const writeError = Error('Synthetic overview settings write failed');

async function fixture(t) {
  t.mock.timers.enable({apis: ['setTimeout', 'setInterval', 'Date']});
  let written, nextWrite, nextReply, tail = Promise.resolve();
  const store = {
    state: {},
    save() {
      const snapshot = structuredClone(this.state);
      const beforeWrite = nextWrite?.matches(snapshot) ? nextWrite.beforeWrite : null;
      if (beforeWrite) {
        nextWrite = null;
      }
      const write = tail.then(async () => {
        await beforeWrite?.();
        written = snapshot;
      });
      tail = write.catch(() => {});
      return write;
    },
  };
  const calls = [], cancellations = [];
  let available = true, failNextInference = false;
  const choose = async request => {
    calls.push(request);
    if (failNextInference) {
      failNextInference = false;
      throw Error('Provider busy');
    }
    if (nextReply) {
      const turn = nextReply;
      nextReply = null;
      request.onStarted('fixture-refresh');
      turn.entered.resolve();
      await turn.promise;
    }
    assert.equal(request.stage, 'outline');
    const items = request.parts.map(part => ({
      sourceId: part.id, title: part.title, summary: part.text, quote: part.text,
    }));
    return {
      text: JSON.stringify({
        overview: 'Synthetic overview',
        groups: [{title: 'Ideas', summary: 'Synthetic group', items}],
      }),
    };
  };
  const pad = new Scratchpad({
    store, choose, available: () => available, cancel: id => cancellations.push(id),
  });
  const organizer = pad.organizer;
  t.after(() => pad.close());
  organizer.refreshDelay = DEBOUNCE;
  const first = await pad.create();
  const shared = await pad.update({...first, text: 'First version', allowAI: true});
  await organizer.prepare({provider: 'codex'});
  await organizer.pending;
  await organizer.apply({id: organizer.view().proposal.id});
  const previous = organizer.view().applied;
  const updated = await pad.update({...shared, text: 'Second version'});
  await organizer.refresh();
  await organizer.pending;
  const applied = organizer.view().applied;
  calls.length = 0;
  pad.start();
  const latest = await pad.update({...updated, text: 'Latest saved version'});

  return {
    pad, organizer, calls, cancellations, latest, previous, applied,
    saved: () => written.scratchpad.organization,
    disable: () => organizer.configure({autoRefresh: false}),
    undo: () => organizer.undo(),
    setAvailable(value) { available = value; },
    failInferenceOnce() { failNextInference = true; },
    holdSave(matches = () => true) {
      const finished = Promise.withResolvers();
      const entered = Promise.withResolvers();
      nextWrite = {
        matches,
        beforeWrite() {
          entered.resolve();
          return finished.promise;
        },
      };
      t.after(finished.resolve);
      return {entered: entered.promise, ...finished};
    },
    async startHeldRefresh() {
      const turn = Promise.withResolvers();
      const entered = Promise.withResolvers();
      nextReply = {...turn, entered};
      t.after(turn.resolve);
      t.mock.timers.tick(DEBOUNCE);
      await entered.promise;
      return turn;
    },
    async advance(milliseconds) {
      t.mock.timers.tick(milliseconds);
      await afterTurn();
      await organizer.pending;
    },
    reopen() {
      pad.close();
      const state = structuredClone(written);
      const reopened = new Scratchpad({store: {state, save: async () => {}}, choose});
      t.after(() => reopened.close());
      reopened.organizer.refreshDelay = DEBOUNCE;
      reopened.start();
      return reopened.organizer;
    },
    checkLatest(note = latest, expectedCalls = 1, current = organizer) {
      assert.equal(calls.length, expectedCalls);
      assert.equal(calls.at(-1).parts[0].text, note.text);
      const view = current.view();
      assert.deepEqual(view.applied.sources, [{id: note.id, revision: note.revision}]);
      assert.equal(view.appliedStale, false);
      assert.equal(view.refreshPending, false);
    },
  };
}

for (const action of ['disable', 'undo']) {
  test('a rejected Overview ' + action + ' leaves its scheduled debounce intact', async t => {
    const f = await fixture(t);
    assert.equal(f.organizer.view().refreshPending, true);
    const disk = f.holdSave();
    const failure = assert.rejects(f[action](), writeError);
    await disk.entered;
    disk.reject(writeError);
    await failure;

    const view = f.organizer.view();
    assert.equal(view.applied.id, f.applied.id);
    assert.equal(view.autoRefresh, true);
    assert.equal(view.canUndo, true);
    assert.equal(view.appliedStale, true);
    assert.equal(view.refreshPending, true);
    await f.advance(DEBOUNCE - 1);
    assert.equal(f.calls.length, 0);
    await f.advance(1);
    f.checkLatest();
    await f.advance(POLL);
    f.checkLatest();
  });

  test('an acknowledged Overview ' + action + ' suppresses the queue after restart', async t => {
    const f = await fixture(t);
    const view = await f[action]();
    assert.equal(view.refreshPending, false);
    assert.equal(view.applied.id, (action === 'undo' ? f.previous : f.applied).id);
    await f.advance(POLL);
    const restarted = f.reopen();
    await f.advance(POLL);
    assert.equal(f.calls.length, 0);
    assert.equal(restarted.view().applied.id, view.applied.id);
    assert.equal(restarted.view().autoRefresh, action === 'undo');
    if (action === 'undo') {
      assert.equal(restarted.view().refreshStatus, 'paused');
    }
  });
}

test('a failed Overview save after the debounce expires recovers on the periodic tick', async t => {
  const f = await fixture(t);
  const disk = f.holdSave();
  const failure = assert.rejects(f.disable(), writeError);
  await disk.entered;

  await f.advance(DEBOUNCE);
  assert.equal(f.calls.length, 0);
  disk.reject(writeError);
  await failure;

  await f.advance(POLL - DEBOUNCE);
  f.checkLatest();
});

test('an unsuccessful Overview disable preserves the pending retry deadline', async t => {
  const f = await fixture(t);
  f.failInferenceOnce();
  await f.advance(DEBOUNCE);
  assert.equal(f.calls.length, 1);
  assert.equal(f.organizer.view().refreshStatus, 'waiting');

  const disk = f.holdSave();
  const failure = assert.rejects(f.disable(), writeError);
  await disk.entered;
  disk.reject(writeError);
  await failure;

  await f.advance(POLL - 1);
  assert.equal(f.calls.length, 1);
  assert.equal(f.organizer.view().refreshStatus, 'waiting');
  await f.advance(1);
  f.checkLatest(f.latest, 2);
});

test('an acknowledged Overview undo preserves a new edit queued during the save', async t => {
  const f = await fixture(t);
  const disk = f.holdSave();
  const undo = f.undo();
  await disk.entered;
  const edit = f.pad.update({...f.latest, text: 'Edited during Undo'});
  disk.resolve();
  const [, note] = await Promise.all([undo, edit]);

  assert.equal(f.organizer.view().refreshStatus, 'pending');
  assert.equal(f.organizer.view().refreshPending, true);
  await f.advance(DEBOUNCE);
  f.checkLatest(note);
});

const disabling = snapshot => snapshot.scratchpad.organization.autoRefresh === false;

for (const reopen of [false, true]) {
  test('a rejected disable of a live Overview refresh recovers '
    + (reopen ? 'after reopening' : 'in the current session'), async t => {
    const f = await fixture(t);
    const turn = await f.startHeldRefresh();
    const disk = f.holdSave(disabling);
    const failed = assert.rejects(f.disable(), writeError);
    await disk.entered;

    if (reopen) {
      turn.resolve();
      await f.organizer.pending;
    }
    disk.reject(writeError);
    await failed;
    assert.equal(f.organizer.view().autoRefresh, true);
    assert.deepEqual(f.cancellations, ['fixture-refresh']);
    assert.equal(f.saved().pausedSignature ?? null, null, 'no independent Stop write');
    assert.equal(f.saved().applied.id, f.applied.id);
    assert.equal(f.organizer.view().refreshPending, true);

    const latest = reopen ? f.latest : await f.pad.update({
      ...f.latest, text: 'Saved after the failed disable',
    });
    if (!reopen) {
      t.mock.timers.tick(DEBOUNCE);
      await afterTurn();
      assert.equal(f.calls.length, 1, 'the retired request must finish first');
      turn.resolve();
      await f.organizer.pending;
      assert.equal(f.organizer.view().applied.id, f.applied.id, 'ignore the retired result');
    }

    const current = reopen ? f.reopen() : f.organizer;
    await f.advance(DEBOUNCE);
    await current.pending;
    f.checkLatest(latest, 2, current);
    await f.advance(POLL);
    f.checkLatest(latest, 2, current);
  });
}

test('a committed disable retires a live Overview refresh and survives reopening', async t => {
  const f = await fixture(t);
  const turn = await f.startHeldRefresh();
  const disk = f.holdSave(disabling);
  const disabled = f.disable();
  await disk.entered;
  turn.resolve();
  await f.organizer.pending;
  disk.resolve();
  const view = await disabled;

  assert.deepEqual(f.cancellations, ['fixture-refresh']);
  assert.equal(view.applied.id, f.applied.id);
  assert.equal(view.autoRefresh, false);
  assert.equal(view.refreshStatus, 'paused');
  assert.match(view.error, /Notebook organization stopped/);
  assert.equal(view.refreshPending, false);
  const reopened = f.reopen();
  await f.advance(POLL);
  assert.equal(f.calls.length, 1);
  assert.equal(reopened.view().autoRefresh, false);
  assert.equal(reopened.view().refreshStatus, 'paused');
  assert.equal(reopened.view().applied.id, f.applied.id);
});

test('disabling during an Overview commit keeps the completed overview', async t => {
  const f = await fixture(t);
  const disk = f.holdSave(snapshot =>
    snapshot.scratchpad.organization.applied.sources[0].revision === f.latest.revision);
  t.mock.timers.tick(DEBOUNCE);
  await disk.entered;
  assert.equal(f.organizer.view().committing, true);

  const disabled = f.disable();
  disk.resolve();
  await disabled;
  await f.organizer.pending;
  f.checkLatest();
  assert.deepEqual(f.cancellations, []);
  const reopened = f.reopen();
  assert.equal(reopened.view().autoRefresh, false);
  assert.equal(reopened.view().applied.id, f.organizer.view().applied.id);
});

test('a rejected manual refresh keeps an explicit Overview Stop across restart', async t => {
  const f = await fixture(t);
  const stopped = f.organizer.stop();
  await f.organizer.pauseSave;
  f.setAvailable(false);
  await assert.rejects(f.organizer.refresh(), /No allowed subscription model/);
  assert.equal(f.calls.length, 0);

  await f.pad.create(); // Another save with no change to the shared notes.
  const restarted = f.reopen();
  await f.advance(POLL);
  await restarted.pending;
  assert.equal(f.calls.length, 0);
  const paused = restarted.view();
  assert.equal(paused.refreshStatus, 'paused');
  assert.equal(paused.refreshMessage, stopped.refreshMessage);
  assert.equal(paused.applied.id, f.applied.id);
  assert.equal(paused.appliedStale, true);

  await restarted.refresh();
  await restarted.pending;
  await f.advance(POLL);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].parts[0].text, f.latest.text);
  assert.equal(restarted.view().appliedStale, false);
});

test('a rejected manual refresh preserves the automatic Overview retry schedule', async t => {
  const f = await fixture(t);
  f.failInferenceOnce();
  await f.advance(DEBOUNCE);
  assert.equal(f.calls.length, 1);
  assert.equal(f.organizer.view().refreshStatus, 'waiting');

  f.setAvailable(false);
  await assert.rejects(f.organizer.refresh(), /No allowed subscription model/);
  f.setAvailable(true);
  assert.equal(await f.organizer.tick(), false);
  await f.advance(POLL - 1);
  assert.equal(f.calls.length, 1);

  f.failInferenceOnce();
  await f.advance(1);
  assert.equal(f.calls.length, 2);
  assert.equal(f.organizer.view().refreshStatus, 'waiting');
  await f.advance(2 * POLL - 1);
  assert.equal(f.calls.length, 2);
  await f.advance(1);
  f.checkLatest(f.latest, 3);
});
