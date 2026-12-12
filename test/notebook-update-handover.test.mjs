import test from 'node:test';
import assert from 'node:assert/strict';
import { Scratchpad } from '../desktop/scratchpad.mjs';
import { phoneNotebookView } from '../desktop/remote-notebook.mjs';
import { UPDATE_HANDOVER, UpdateRestartGuard } from '../desktop/update-restart-guard.mjs';

const START = Date.parse('2026-11-18T12:00:00Z');
const HOUR = 3_600_000;
const unreadable = () => ({ text: 'not json' });
const appliedTitle = 'Scene notes';
const appliedText = 'Keep the original scene description.';
const addedText = 'Show the revised scene at the end.';
const deniedMessage = 'Exomina is preparing the approved update. Send this after the app reopens.';

function answer(request) {
  const text = request.stage === 'group'
    ? { overview: 'Synthetic overview.', groups: [{ title: 'Scenes', summary: 'Scene ideas.', itemIds: request.items.map(item => item.id) }] }
    : { overview: 'Synthetic overview.', groups: [{ title: 'Scenes', summary: 'Scene ideas.', items: request.parts.map(part => ({
      sourceId: part.id, title: part.title, summary: 'Synthetic scene.', quote: part.text.slice(0, 80),
    })) }] };
  return { text: JSON.stringify(text) };
}

function open(t, initial = {}, time = START) {
  let durable = structuredClone(initial);
  let beforeSave;
  let available = true;
  let decide = answer;
  let resolveUpdate, rejectUpdate;
  const calls = [];
  const guard = new UpdateRestartGuard({
    launch: () => new Promise((resolve, reject) => { resolveUpdate = resolve; rejectUpdate = reject; }),
    finish: () => {},
  });
  const store = { state: structuredClone(durable), save: async () => {
    await beforeSave?.();
    durable = structuredClone(store.state);
  } };
  const pad = new Scratchpad({
    store, now: () => new Date(time), organizationProvider: () => 'codex',
    updating: () => guard.handingOver || guard.completed,
    available: () => available,
    admitPlanning: task => guard.work(task),
    choose: request => {
      calls.push({ stage: request.stage, parts: request.parts, items: request.items });
      request.onStarted('synthetic-planning-' + calls.length);
      return decide(request);
    },
  });
  const organizer = pad.organizer;
  organizer.refreshDelay = 60_000;
  t.after(() => pad.close());
  const saveNote = async (title, text, allowAI = true) => {
    const created = await pad.create();
    return pad.update({ ...created, title, text, allowAI });
  };
  const tick = async () => {
    // Deliver the debounce immediately. Admission is still through the real scheduler.
    clearTimeout(organizer.refreshTimer);
    organizer.refreshTimer = null;
    const started = await organizer.tick();
    if (started) await organizer.pending;
    return started;
  };
  return {
    calls, pad, organizer, saveNote, tick, start: () => pad.start(),
    setTime: value => { time = value; },
    setAvailable: value => { available = value; },
    setResponse: value => { decide = value; },
    atSave: callback => { beforeSave = callback; },
    beginUpdate() {
      const completion = guard.run(null);
      return {
        async complete() { resolveUpdate(); await completion; },
        async abort() {
          const observed = assert.rejects(completion, /synthetic update did not launch/);
          rejectUpdate(new Error('synthetic update did not launch'));
          await observed;
        },
      };
    },
    stored: () => structuredClone(durable),
    status: () => organizer.view(),
    reopened() {
      pad.close();
      const reopened = open(t, durable, time);
      reopened.start();
      return reopened;
    },
  };
}

async function fixture(t) {
  const f = open(t);
  const note = await f.saveNote(appliedTitle, appliedText);
  await f.organizer.prepare({ provider: 'codex' });
  await f.organizer.pending;
  await f.organizer.apply({ id: f.status().proposal.id });
  f.calls.length = 0;
  f.start();
  return { ...f, note };
}

function raceAtClaim(f, claim = 1) {
  const initial = f.pad.overviewUsed();
  let update;
  f.atSave(() => {
    if (f.pad.overviewUsed() !== initial + claim) return;
    f.atSave(undefined);
    update = f.beginUpdate();
  });
  return () => {
    assert.ok(update, 'the guard acquired handover during the local claim write');
    return update;
  };
}

function expectCurrent(f, notes, previous, stages = ['outline', 'group']) {
  const read = f.pad.readOverview('synthetic-chat');
  assert.equal(read.status, 'available');
  assert.equal(read.stale, false);
  assert.equal(read.refreshPending, false);
  assert.equal(read.refreshStatus, 'idle');
  assert.equal(read.canUndo, true);
  assert.deepEqual(f.calls.map(call => call.stage), stages);
  const state = f.stored().scratchpad;
  assert.deepEqual(state.notes, notes, 'refresh preserves the saved notes exactly');
  const plan = state.organization.applied;
  assert.deepEqual(plan.sources, notes.filter(note => note.allowAI && note.text.trim()).map(({ id, revision }) => ({ id, revision })));
  for (const item of plan.groups.flatMap(group => group.items)) {
    const source = notes.find(note => note.id === item.noteId);
    assert.equal(source.text.slice(item.offset, item.offset + item.quote.length), item.quote);
  }
  assert.deepEqual(state.organization.undo.applied, previous);
  assert.equal(state.organization.pausedSignature ?? null, null);
}

for (const outcome of ['abort', 'complete']) {
  test('already active update waits without overview writes and can recover after ' + outcome, async t => {
    const f = await fixture(t);
    const prior = structuredClone(f.status().applied);
    await f.saveNote('New scene', addedText);
    const before = f.stored().scratchpad;
    const update = f.beginUpdate();
    try {
      for (let poll = 0; poll < 4; poll++) await f.tick();
      assert.equal(f.calls.length, 0);
      assert.equal(f.status().refreshStatus, 'waiting');
      assert.equal(f.status().refreshPending, true);
      assert.match(f.status().refreshMessage, /approved update/);
      assert.deepEqual(f.stored().scratchpad, before, 'the blocked tick writes no attempt or pause');
    } finally {
      await update[outcome]();
    }
    const current = outcome === 'complete' ? f.reopened() : f;
    assert.equal(await current.tick(), true);
    expectCurrent(current, before.notes, prior);
    assert.equal(await current.tick(), false);
    assert.equal(current.calls.length, 2);
  });

  test('first planning dispatch refused after a saved claim can recover after ' + outcome, async t => {
    const f = await fixture(t);
    const prior = structuredClone(f.status().applied);
    await f.saveNote('New scene', addedText);
    const before = f.stored().scratchpad;
    const count = f.pad.overviewUsed();
    const getUpdate = raceAtClaim(f);
    await f.tick();
    const update = getUpdate();
    for (let poll = 0; poll < 4; poll++) await f.tick();
    const saved = f.stored().scratchpad;
    const desktop = f.pad.readOverview('synthetic-chat');
    const phone = phoneNotebookView(f.pad.view()).organization;
    const blocked = { calls: f.calls.length, usageChange: f.pad.overviewUsed() - count, error: f.status().error };
    await update[outcome]();
    const current = outcome === 'complete' ? f.reopened() : f;
    const stateOnReturn = current.status().refreshStatus;
    const resumed = await current.tick();
    t.diagnostic(JSON.stringify({
      outcome, calls: blocked.calls, status: desktop.refreshStatus, pending: desktop.refreshPending,
      durablePause: !!saved.organization.pausedSignature, usageChange: blocked.usageChange, stateOnReturn, resumed,
    }));
    assert.equal(blocked.calls, 0);
    assert.equal(blocked.usageChange, 1, 'only the already saved claim was charged');
    const { pausedSignature, pauseReason, ...overview } = saved.organization;
    const { pausedSignature: beforeSignature, pauseReason: beforeReason, ...previousOverview } = before.organization;
    assert.equal(pausedSignature ?? null, beforeSignature ?? null, 'no durable pause was added');
    assert.equal(pauseReason ?? '', beforeReason ?? '', 'no pause reason was added');
    assert.deepEqual(overview, previousOverview, 'the existing overview and Undo stay intact');
    for (const read of [desktop, phone]) {
      assert.equal(read.refreshStatus, 'waiting');
      assert.equal(read.refreshPending, true);
    }
    assert.equal(blocked.error, '');
    assert.equal(resumed, true);
    expectCurrent(current, before.notes, prior);
    assert.equal(await current.tick(), false);
    assert.equal(current.calls.length, 2);
  });
}

test('a guard refusal at the grouping or later outline stage stays paused after restart', async t => {
  for (const scenario of ['group', 'second-outline']) {
    const f = await fixture(t);
    const prior = f.status().applied;
    if (scenario === 'group') await f.saveNote('New scene', addedText);
    else await f.pad.update({ ...f.note, text: 'X'.repeat(25_000) });
    const getUpdate = raceAtClaim(f, 2);
    await f.tick();
    await getUpdate().complete();
    const reopened = f.reopened();
    assert.deepEqual(f.calls.map(call => call.stage), ['outline']);
    assert.equal(reopened.status().applied.id, prior.id);
    assert.equal(reopened.status().refreshStatus, 'paused');
    assert.ok(reopened.stored().scratchpad.organization.pausedSignature);
    assert.equal(await reopened.tick(), false);
    assert.equal(reopened.calls.length, 0);
  }
});

test('a refused manual request remains an explicit retry after reopen', async t => {
  const f = await fixture(t);
  await f.saveNote('New scene', addedText);
  const update = f.beginUpdate();
  // The desktop RPC passes a single input object. Its fields cannot mark a
  // manual call as scheduler-owned work.
  await f.organizer.refresh({ automatic: true });
  await f.organizer.pending;
  await update.complete();
  const reopened = f.reopened();
  assert.equal(f.calls.length, 0);
  assert.equal(reopened.status().refreshStatus, 'paused');
  assert.equal(await reopened.tick(), false);
  assert.equal(reopened.calls.length, 0);
  await reopened.organizer.refresh();
  await reopened.organizer.pending;
  assert.equal(reopened.status().appliedStale, false);
  assert.deepEqual(reopened.calls.map(call => call.stage), ['outline', 'group']);
});

for (const failure of ['provider result', 'uncoded message', 'started request', 'claim save']) {
  test('a ' + failure + ' failure remains a durable pause', async t => {
    const f = await fixture(t);
    await f.saveNote('New scene', addedText);
    if (failure === 'provider result') f.setResponse(() => ({ error: 'Synthetic provider failure' }));
    if (failure === 'uncoded message') f.setResponse(() => { throw Error(deniedMessage); });
    if (failure === 'started request') f.setResponse(() => { throw Object.assign(Error(deniedMessage), { code: UPDATE_HANDOVER }); });
    if (failure === 'claim save') f.atSave(() => {
      f.atSave(undefined);
      throw Object.assign(Error('Local claim write failed.'), { code: UPDATE_HANDOVER });
    });
    await f.tick();
    assert.equal(f.calls.length, failure === 'claim save' ? 0 : 1);
    assert.equal(f.status().refreshStatus, 'error');
    const reopened = f.reopened();
    assert.equal(reopened.status().refreshStatus, 'paused');
    assert.equal(await reopened.tick(), false);
    assert.equal(reopened.calls.length, 0);
  });
}

for (const action of ['stop', 'undo', 'disable']) {
  test('explicit ' + action + ' supersedes pending automatic refresh during handover', async t => {
    const f = await fixture(t);
    const prior = structuredClone(f.status().applied);
    await f.saveNote('New scene', addedText);
    const before = f.stored().scratchpad;
    const update = f.beginUpdate();
    await f.tick();
    if (action === 'stop') {
      f.organizer.stop();
      await f.organizer.pauseSave;
    }
    if (action === 'undo') await f.organizer.undo();
    if (action === 'disable') await f.organizer.configure({ autoRefresh: false });
    await update.complete();
    const reopened = f.reopened();
    assert.deepEqual(reopened.stored().scratchpad.notes, before.notes);
    assert.equal(reopened.status().refreshPending, false);
    assert.equal(await reopened.tick(), false);
    assert.equal(reopened.calls.length, 0);
    assert.deepEqual(reopened.stored().scratchpad.organization.applied, action === 'undo' ? null : prior);
    if (action === 'disable') assert.equal(reopened.status().autoRefresh, false);
  });
}

test('Stop during the first claim save wins even when handover also begins', async t => {
  const f = await fixture(t);
  await f.saveNote('New scene', addedText);
  const prior = f.stored().scratchpad.organization.applied;
  let entered, release;
  const saving = new Promise(resolve => { entered = resolve; });
  f.atSave(() => {
    f.atSave(undefined);
    return new Promise(resolve => { release = resolve; entered(); });
  });
  const tick = f.tick();
  await saving;
  const update = f.beginUpdate();
  f.organizer.stop();
  await f.organizer.pauseSave;
  release();
  await tick;
  await update.complete();
  const reopened = f.reopened();
  assert.equal(f.calls.length, 0);
  assert.equal(reopened.status().refreshStatus, 'paused');
  assert.deepEqual(reopened.stored().scratchpad.organization.applied, prior);
  assert.equal(await reopened.tick(), false);
  assert.equal(reopened.calls.length, 0);
});

test('pending work rechecks current eligibility and availability after the update aborts', async t => {
  const f = await fixture(t);
  const added = await f.saveNote('New scene', addedText);
  const update = f.beginUpdate();
  try {
    await f.tick();
    await f.pad.update({ ...f.note, allowAI: false });
    await f.pad.update({ ...added, text: 'The latest eligible revision.' });
    await f.tick();
    assert.equal(f.calls.length, 0);
  } finally {
    await update.abort();
  }
  f.setAvailable(false);
  assert.equal(await f.tick(), false);
  assert.equal(f.calls.length, 0);
  assert.match(f.status().refreshMessage, /available subscription/);
  f.setAvailable(true);
  const before = f.stored().scratchpad;
  assert.equal(await f.tick(), true);
  expectCurrent(f, before.notes, null, ['outline']);
  assert.equal(f.calls[0].parts[0].text, 'The latest eligible revision.');
  assert.ok(!JSON.stringify(f.calls).includes(appliedText));
});

test('a legacy saved pause, pending proposal and a current overview each retain their prior state', async t => {
  for (const scenario of ['pause', 'proposal', 'current']) {
    const f = await fixture(t);
    if (scenario !== 'current') {
      await f.saveNote('New scene', addedText);
      if (scenario === 'pause') {
        f.organizer.stop();
        await f.organizer.pauseSave;
      } else {
        await f.organizer.prepare({ provider: 'codex' });
        await f.organizer.pending;
        f.calls.length = 0;
      }
    }
    const reopened = f.reopened();
    const update = reopened.beginUpdate();
    const before = reopened.stored();
    try {
      assert.equal(await reopened.tick(), false);
      assert.equal(reopened.calls.length, 0);
      assert.deepEqual(reopened.stored(), before);
      assert.equal(reopened.status().refreshStatus, scenario === 'pause' ? 'paused' : scenario === 'proposal' ? 'waiting' : 'idle');
    } finally {
      await update.abort();
    }
    assert.equal(await reopened.tick(), false);
    assert.equal(reopened.calls.length, 0);
    if (scenario === 'proposal') assert.deepEqual(reopened.status().proposal, before.scratchpad.organization.proposal);
  }
});

const retry = f => f.stored().scratchpad.organization.pauseRetry;

async function failedRefresh(f) {
  await f.saveNote('Additional scene', addedText);
  f.setResponse(unreadable);
  await f.tick();
  assert.equal(f.calls.length, 1);
  assert.deepEqual(retry(f), { count: 0, at: START + HOUR });
}

for (const [outcome, spent] of [['abort', 0], ['complete', 2]]) {
  test('update ' + outcome + ' leaves the due Overview recovery available', async t => {
    const f = await fixture(t);
    await failedRefresh(f);
    for (let index = 0; index < spent; index++) {
      f.setTime(retry(f).at);
      await f.tick();
    }
    const due = retry(f);
    assert.equal(due.count, spent);
    const before = f.stored().scratchpad.organization;
    const calls = f.calls.length;
    f.setTime(due.at);
    const getUpdate = raceAtClaim(f);
    await f.tick();
    const update = getUpdate();
    const deferred = f.stored().scratchpad.organization;
    const waiting = f.status();
    const callsDuringHandover = f.calls.length - calls;
    await update[outcome]();

    const current = outcome === 'complete' ? f.reopened() : f;
    current.calls.length = 0;
    current.setResponse(answer);
    assert.equal(callsDuringHandover, 0);
    assert.equal(waiting.refreshStatus, 'waiting');
    assert.equal(waiting.refreshPending, true);
    const resumed = await current.tick();
    t.diagnostic(JSON.stringify({
      due, durableAfterRefusal: deferred.pauseRetry, callsDuringHandover, resumed,
    }));
    assert.deepEqual(deferred, before, 'handover spends no recovery slot');
    assert.equal(resumed, true, 'the due recovery runs on the first available tick');
    expectCurrent(current, current.stored().scratchpad.notes, before.applied);
    assert.equal(retry(current), null);
    assert.equal(await current.tick(), false);
  });
}

test('update refusal after a recovery request starts leaves its slot spent', async t => {
  const f = await fixture(t);
  await failedRefresh(f);
  const { at } = retry(f);
  f.setResponse(answer);
  const getUpdate = raceAtClaim(f, 2);
  f.setTime(at);
  await f.tick();
  await getUpdate().complete();
  assert.deepEqual(f.calls.map(call => call.stage), ['outline', 'outline']);
  const reopened = f.reopened();
  assert.deepEqual(retry(reopened), { count: 1, at: at + 6 * HOUR });
  assert.equal(await reopened.tick(), false);
  reopened.setTime(at + 6 * HOUR);
  assert.equal(await reopened.tick(), true);
  assert.deepEqual(reopened.calls.map(call => call.stage), ['outline', 'group']);
  assert.equal(reopened.status().appliedStale, false);
});

test('a failed recovery reservation is reported and can retry on a later tick', async t => {
  const f = await fixture(t);
  await failedRefresh(f);
  const due = retry(f);
  f.setTime(due.at);
  f.atSave(() => {
    if (f.pad.data().organization.pauseRetry?.count === 1) {
      f.atSave(undefined);
      throw Error('Synthetic reservation write failure.');
    }
  });
  const result = await Promise.allSettled([f.tick()]);
  assert.equal(f.calls.length, 1, 'a rejected reservation never reaches the provider');
  assert.deepEqual(retry(f), due);
  assert.equal(result[0].status, 'fulfilled', 'the scheduler surfaces the save error in Notes');
  assert.match(f.status().refreshMessage, /reservation write failure/);

  f.setResponse(answer);
  assert.equal(await f.tick(), true);
  assert.equal(f.status().appliedStale, false);
  assert.equal(retry(f), null);
});

for (const control of ['stop', 'disable', 'edit']) {
  test(control + ' wins while the recovery reservation is saving', async t => {
    const f = await fixture(t);
    await failedRefresh(f);
    const { at } = retry(f);
    const prior = f.stored().scratchpad.organization.applied;
    const saving = Promise.withResolvers();
    const held = Promise.withResolvers();
    f.atSave(() => {
      if (f.pad.data().organization.pauseRetry?.count === 1) {
        f.atSave(undefined);
        saving.resolve();
        return held.promise;
      }
    });
    f.setResponse(answer);
    f.setTime(at);
    const tick = f.tick();
    await saving.promise;
    try {
      if (control === 'stop') {
        f.organizer.stop();
        await f.organizer.pauseSave;
      } else if (control === 'disable') {
        await f.organizer.configure({ autoRefresh: false });
      } else {
        const note = f.pad.view().notes.find(item => item.id === f.note.id);
        await f.pad.update({ ...note, text: 'Use the newest sequence.' });
      }
    } finally {
      held.resolve();
      await tick;
    }
    assert.equal(f.calls.length, 1, 'no request starts from the superseded recovery');
    assert.deepEqual(f.stored().scratchpad.organization.applied, prior);
    assert.equal(retry(f), null);

    const current = control === 'edit' ? f : f.reopened();
    current.calls.length = 0;
    if (control === 'edit') {
      assert.equal(await current.tick(), true);
      assert.equal(current.status().appliedStale, false);
      const texts = current.calls.flatMap(call => (call.parts || []).map(part => part.text));
      assert.ok(texts.includes('Use the newest sequence.'));
      assert.ok(!texts.includes(appliedText));
    } else {
      assert.equal(await current.tick(), false);
      assert.equal(current.calls.length, 0);
    }
  });
}
