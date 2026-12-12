import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store } from '../desktop/store.mjs';
import { deleteSavedConversation } from '../desktop/delete-conversation.mjs';
import { durableReplace } from '../desktop/durable-state.mjs';
import { JOURNAL, JOURNAL_PREVIOUS, readJournal } from '../desktop/state-journal.mjs';
import { CoordinatedWorkPlans } from '../desktop/work-plan-coordinator.mjs';

const projectId = 'synthetic-project';
const sourceId = 'synthetic-finished-chat';
const sourceTitle = 'Synthetic source';
const sourceText = 'Saved evidence. ' + 'x'.repeat(24100);
const sentinel = 'Unrelated saved setting';
const oldPlan = index => ({
  id: 'legacy-' + index, name: 'Older plan ' + index, goal: 'Keep exactly as saved', projectId,
  createdAt: '2026-01-01T00:00:00.000Z', steps: [
    { id: 'first-' + index, name: 'First', prompt: 'Old request', provider: 'codex', dependsOn: [] },
    { id: 'second-' + index, name: 'Second', prompt: 'Old follow-up', provider: 'claude', dependsOn: ['first-' + index] },
  ],
});
const input = (overrides = {}) => ({
  name: 'Synthetic review plan', goal: 'Review fixed evidence', projectId,
  coordinatorProvider: 'claude', maxRequests: 8,
  steps: [
    { name: 'Evidence', prompt: 'Read the fixed notes', provider: 'codex', after: 'independent' },
    { name: 'Review', prompt: 'Review the evidence', provider: 'claude', after: 'previous' },
  ],
  ...overrides,
});
const rows = store => structuredClone(store.state.workPlans || []);
const ioError = label => Object.assign(Error('Synthetic ' + label), { code: 'EIO' });
const outcome = promise => promise.then(value => ({ value }), error => ({ error }));
const unknownOutcome = /could not confirm.*restart.*check/i;

function deferred() {
  let resolve;
  const promise = new Promise(yes => { resolve = yes; });
  return { promise, resolve };
}

async function fixture(t, { journal = true, seed = true, legacy = 0 } = {}) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'exomina-plan-publication-'));
  const snapshot = path.join(dir, 'state.json');
  const journalFile = path.join(dir, JOURNAL);
  const notices = [], requests = [], snapshots = [], gates = [];
  const faults = {};
  let writingSnapshot = false, snapshotAttempts = 0, appendAttempts = 0;
  const store = new Store(dir, {
    journal, journalAgeMs: Number.POSITIVE_INFINITY,
    writeState: async (file, chunks, ...options) => {
      snapshotAttempts++;
      const text = typeof chunks === 'string' ? chunks : chunks.join('');
      await faults.beforeSnapshot?.(JSON.parse(text));
      writingSnapshot = true;
      try {
        // In the acknowledgement-loss case the invoking writer sees neither a
        // successful return nor any receipt from the replacement helper.
        await durableReplace(file, chunks, ...(faults.loseSnapshotReply ? [] : options));
      } finally {
        writingSnapshot = false;
      }
      const saved = JSON.parse(await fs.readFile(file, 'utf8'));
      snapshots.push(saved.workPlans || []);
      if (faults.loseSnapshotReply) throw ioError('lost snapshot acknowledgement');
      await faults.afterSnapshot?.(saved);
    },
  });
  const services = current => {
    const active = new Set();
    return new CoordinatedWorkPlans({
      store: current,
      isActive: id => active.has(id),
      providerReady: id => ['codex', 'claude'].includes(id),
      cancel: id => active.delete(id),
      send: async request => {
        requests.push({ provider: request.provider, text: request.text, projectId: request.projectId });
        const chat = current.create(request.provider);
        active.add(chat.id);
        return { conversationId: chat.id };
      },
      emit: event => {
        assert.deepEqual(event, { type: 'state.changed' });
        notices.push(rows(current));
        faults.observer?.();
      },
    });
  };
  const plans = services(store);
  const realOpen = fs.open;
  const open = t.mock.method(fs, 'open', async (file, flags, ...args) => {
    if (writingSnapshot && flags === 'wx' && path.dirname(String(file)) === dir) faults.openSnapshot?.();
    if (file !== journalFile || flags !== 'a') return realOpen(file, flags, ...args);
    appendAttempts++;
    faults.openJournal?.();
    const handle = await realOpen(file, flags, ...args);
    if (faults.writeJournal) {
      const write = handle.write.bind(handle);
      handle.write = (buffer, offset, length, position) =>
        faults.writeJournal(write, buffer, offset, length, position);
    }
    return handle;
  });
  const realRename = fs.rename;
  const rename = t.mock.method(fs, 'rename', async (from, to) => {
    if (to === journalFile) faults.startJournal?.();
    return realRename(from, to);
  });
  syncBuiltinESMExports();
  t.after(async () => {
    for (const gate of gates) gate.release();
    await store.queue.catch(() => {});
    plans.close();
    open.mock.restore();
    rename.mock.restore();
    syncBuiltinESMExports();
    await fs.rm(dir, { recursive: true, force: true });
  });

  await store.init();
  store.state.settings.publicationFixture = sentinel;
  if (seed) {
    store.state.projects = [{ id: projectId, name: 'Unrelated project' }];
    store.state.conversations = [{
      id: sourceId, title: sourceTitle, messages: [{ id: 'answer', role: 'assistant', content: sourceText }],
    }];
    if (legacy) store.state.workPlans = Array.from({ length: legacy }, (_, index) => oldPlan(index));
    await store.save();
    await store.queue;
  }
  snapshots.length = 0;
  snapshotAttempts = appendAttempts = 0;

  let reopenCount = 0;
  async function reopen() {
    const copy = path.join(dir, 'read-' + ++reopenCount);
    await fs.mkdir(copy);
    for (const name of ['state.json', 'state.backup.1.json', 'state.backup.2.json', JOURNAL, JOURNAL_PREVIOUS]) {
      try { await fs.copyFile(path.join(dir, name), path.join(copy, name)); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    const fresh = new Store(copy, { journal });
    await fresh.init();
    const restoredPlans = services(fresh);
    await restoredPlans.restore();
    return { store: fresh, plans: restoredPlans };
  }

  function hold() {
    const arrived = deferred(), released = deferred();
    const gate = {
      pause: record => { arrived.resolve(record); return released.promise; },
      release: released.resolve,
      reached: pending => Promise.race([
        arrived.promise,
        pending.then(() => assert.fail('Save settled before the intended write boundary')),
      ]),
    };
    gates.push(gate);
    return gate;
  }

  function holdAppend() {
    const gate = hold();
    faults.writeJournal = async (write, buffer, offset, length, position) => {
      delete faults.writeJournal;
      const payload = JSON.parse(buffer.subarray(offset, offset + length).toString('utf8').slice(65));
      const record = payload.find(([kind, key]) => kind === 'top' && key === 'workPlans')[2][0];
      await gate.pause(record);
      return write(buffer, offset, length, position);
    };
    return gate;
  }

  return {
    store, plans, dir, snapshot, journalFile, notices, requests, snapshots, faults, reopen, hold, holdAppend,
    attempts: () => ({ snapshot: snapshotAttempts, append: appendAttempts }),
  };
}

function complete(plan, submitted, id = plan?.id) {
  assert.ok(id, 'expected an exact plan id');
  assert.ok(plan, 'expected a saved plan');
  assert.deepEqual({
    id: plan.id, name: plan.name, goal: plan.goal, projectId: plan.projectId,
    reviewMode: plan.reviewMode, maxRequests: plan.maxRequests, coordinatorProvider: plan.coordinatorProvider,
    phase: plan.phase, requestCount: plan.requestCount, events: plan.events,
  }, {
    id, name: submitted.name, goal: submitted.goal, projectId: submitted.projectId,
    reviewMode: submitted.reviewMode ?? 'automatic', maxRequests: submitted.maxRequests,
    coordinatorProvider: submitted.coordinatorProvider, phase: 'idle', requestCount: 0, events: [],
  });
  assert.ok(Number.isFinite(Date.parse(plan.createdAt)));
  assert.equal(new Set(plan.steps.map(step => step.id)).size, submitted.steps.length);
  assert.deepEqual(plan.steps.map(({ name, prompt, provider, dependsOn }) => ({ name, prompt, provider, dependsOn })),
    submitted.steps.map(({ name, prompt, provider, after }, index) => ({
      name, prompt, provider,
      dependsOn: after === 'all' ? plan.steps.slice(0, index).map(step => step.id)
        : after === 'previous' && index ? [plan.steps[index - 1].id] : [],
    })));
}

async function ordinary(f, plan, submitted, attempts) {
  const reopened = await f.reopen();
  assert.equal(f.requests.length, 0, 'Save and reopen do not dispatch');
  assert.deepEqual(f.attempts(), attempts);
  assert.equal(f.notices.length, 1, 'one change notification per create');
  for (const observed of [f.notices[0][0], f.plans.view()[0], rows(reopened.store)[0]]) {
    complete(observed, submitted, plan.id);
  }
  assert.deepEqual(rows(reopened.store), rows(f.store));
  assert.equal(reopened.store.state.settings.publicationFixture, sentinel);
  return reopened;
}

async function observe(f) {
  await f.store.queue.catch(() => {});
  return { live: rows(f.store), disk: await f.reopen(), notices: f.notices.length, requests: f.requests.length };
}

function aborted(result, observation, expected = []) {
  assert.match(result.error?.message || '', /Synthetic/);
  assert.deepEqual(observation.live, expected, 'nothing provisional survives in live state');
  assert.deepEqual(rows(observation.disk.store), expected, 'nothing provisional reopens');
  assert.equal(observation.notices, 0);
  assert.equal(observation.requests, 0);
}

function retried(f, plan, submitted, state, expected = []) {
  assert.deepEqual(rows(state.store), [plan, ...expected]);
  assert.deepEqual(rows(f.store), [plan, ...expected]);
  assert.equal(f.notices.length, 1, 'only the explicit retry emits');
  complete(f.notices[0][0], submitted, plan.id);
  assert.equal(f.requests.length, 0);
}

test('A1 automatic default via one journal publication', async t => {
  const f = await fixture(t), submitted = input();
  const plan = await f.plans.create(submitted);
  const journal = await readJournal(f.journalFile);
  await ordinary(f, plan, submitted, { snapshot: 0, append: 1 });
  const first = journal.batches[0].find(([kind, key]) => kind === 'top' && key === 'workPlans')[2];
  assert.equal(journal.batches.length, 1);
  assert.equal(first.length, 1);
  complete(first[0], submitted, plan.id);
});

test('A2 automatic via one snapshot with all-prior dependencies', async t => {
  const f = await fixture(t, { journal: false }), submitted = input({ maxRequests: 64 });
  submitted.steps[1].after = 'all';
  const plan = await f.plans.create(submitted);
  await ordinary(f, plan, submitted, { snapshot: 1, append: 0 });
  complete(f.snapshots[0][0], submitted, plan.id);
});

test('A3 manual override persists and sends only on explicit Start', async t => {
  const f = await fixture(t), submitted = input({ reviewMode: 'human', maxRequests: 40 });
  const plan = await f.plans.create(submitted);
  const reopened = await f.reopen();
  const notices = structuredClone(f.notices);
  const quiet = f.requests.length;
  await reopened.plans.start({ id: plan.id, stepId: plan.steps[0].id });
  assert.equal(quiet, 0);
  assert.deepEqual(f.requests.map(request => request.provider), ['codex']);
  assert.equal(f.requests[0].projectId, projectId);
  assert.equal(notices.length, 1);
  complete(notices[0][0], submitted, plan.id);
  complete(rows(f.store)[0], submitted, plan.id);
});

test('A4 preserves the frozen source and sends only on explicit Run', async t => {
  const f = await fixture(t), submitted = input({ sourceChatId: sourceId });
  const savedSource = { title: sourceTitle, conversationId: sourceId, text: sourceText.slice(0, 24000), truncated: true };
  const plan = await f.plans.create(submitted);
  const reopened = await f.reopen();
  const stored = rows(reopened.store)[0], notices = structuredClone(f.notices);
  const quiet = f.requests.length;
  await reopened.plans.run({ id: plan.id });
  assert.equal(quiet, 0);
  assert.deepEqual(f.requests.map(request => request.provider), ['codex']);
  assert.equal(f.requests[0].projectId, projectId);
  assert.ok(f.requests[0].text.includes(JSON.stringify(savedSource.text)));
  assert.deepEqual(stored.source, savedSource);
  assert.equal(notices.length, 1);
  complete(notices[0][0], submitted, plan.id);
  complete(stored, submitted, plan.id);
});

test('B1 validates budget, dependencies and name before admission', async t => {
  const f = await fixture(t);
  const invalidSteps = input().steps;
  invalidSteps[1].after = 'later';
  await assert.rejects(f.plans.create(input({ maxRequests: 9 })), /coordination and budget/);
  await assert.rejects(f.plans.create(input({ steps: invalidSteps })), /Choose when/);
  await assert.rejects(f.plans.create(input({ name: 'x'.repeat(81) })), /plan name/);
  assert.deepEqual(f.attempts(), { snapshot: 0, append: 0 });
  assert.deepEqual([rows(f.store), f.notices, f.requests], [[], [], []]);
});

test('B2 coordinator, source and project rules preserve allowed human Save', async t => {
  const f = await fixture(t);
  await assert.rejects(f.plans.create(input({ coordinatorProvider: 'offline' })), /connected coordinator/);
  await assert.rejects(f.plans.create(input({ sourceChatId: 'missing' })), /finished, saved chat/);
  await assert.rejects(f.plans.create(input({ projectId: 'missing' })), /Project not found/);
  assert.deepEqual(f.attempts(), { snapshot: 0, append: 0 });
  assert.deepEqual([rows(f.store), f.notices], [[], []]);
  const submitted = input({ reviewMode: 'human', coordinatorProvider: 'offline', maxRequests: 40 });
  await ordinary(f, await f.plans.create(submitted), submitted, { snapshot: 0, append: 1 });
});

test('B3 legacy plan and complete new plan reopen together', async t => {
  const f = await fixture(t, { legacy: 1 }), submitted = input();
  const original = JSON.stringify(rows(f.store)[0]);
  const created = await f.plans.create(submitted);
  const reopened = await f.reopen();
  const legacy = reopened.plans.view().find(plan => plan.id === 'legacy-0');
  assert.equal(legacy.reviewMode, 'human');
  assert.equal(legacy.maxRequests, 20);
  assert.equal(JSON.stringify(rows(reopened.store)[1]), original);
  assert.notEqual(created.id, legacy.id);
  complete(rows(reopened.store)[0], submitted, created.id);
  assert.equal(f.notices.length, 1);
  assert.equal(f.requests.length, 0);
});

test('B4 validation and the last available slot preserve all earlier rows', async t => {
  const f = await fixture(t, { legacy: 99 }), earlier = rows(f.store), submitted = input();
  await assert.rejects(f.plans.create(input({ name: '' })), /plan name/);
  const plan = await f.plans.create(submitted);
  await assert.rejects(f.plans.create(input()), /Remove an older plan/);
  const state = await f.reopen();
  assert.deepEqual(rows(state.store), [plan, ...earlier]);
  assert.deepEqual(rows(f.store), [plan, ...earlier]);
  assert.deepEqual(f.attempts(), { snapshot: 0, append: 1 });
  assert.equal(f.notices.length, 1);
  assert.equal(f.requests.length, 0);
  complete(f.notices[0][0], submitted, plan.id);
});

test('C1 held journal admission leaves view and lookup unchanged', { timeout: 15000 }, async t => {
  const f = await fixture(t), submitted = input(), gate = f.holdAppend();
  const pending = outcome(f.plans.create(submitted));
  const staged = await gate.reached(pending);
  const held = f.plans.view(), lookup = await outcome(Promise.resolve().then(() => f.plans.plan(staged.id)));
  const disk = await f.reopen();
  gate.release();
  const { value: plan, error } = await pending;
  assert.ifError(error);
  assert.deepEqual(held, []);
  assert.match(lookup.error?.message || '', /not found/);
  assert.deepEqual(rows(disk.store), []);
  await ordinary(f, plan, submitted, { snapshot: 0, append: 1 });
});

test('C2 overlapping different creates keep both submissions intact', { timeout: 15000 }, async t => {
  const f = await fixture(t), first = input(), second = input({
    name: 'Second submitted plan', reviewMode: 'human', maxRequests: 64, coordinatorProvider: 'codex',
  });
  const gate = f.holdAppend(), one = outcome(f.plans.create(first));
  await gate.reached(one);
  const two = outcome(f.plans.create(second));
  const held = rows(f.store);
  gate.release();
  const [a, b] = await Promise.all([one, two]);
  assert.ifError(a.error);
  assert.ifError(b.error);
  const disk = rows((await f.reopen()).store);
  assert.deepEqual(held, []);
  assert.deepEqual(disk.map(plan => plan.id), [b.value.id, a.value.id]);
  assert.deepEqual(f.attempts(), { snapshot: 0, append: 2 });
  assert.deepEqual(f.notices.map(view => view[0].id), [a.value.id, b.value.id]);
  for (const [record, submitted, id] of [[disk[1], first, a.value.id], [disk[0], second, b.value.id],
    [f.notices[0][0], first, a.value.id], [f.notices[1][0], second, b.value.id]]) complete(record, submitted, id);
  assert.equal(f.requests.length, 0);
});

test('C3 intentional equal text creates two distinct complete plans', async t => {
  const f = await fixture(t), submitted = input();
  const [first, second] = await Promise.all([f.plans.create(submitted), f.plans.create(submitted)]);
  const disk = rows((await f.reopen()).store);
  assert.notEqual(first.id, second.id);
  assert.deepEqual(disk.map(plan => plan.id).sort(), [first.id, second.id].sort());
  assert.equal(f.notices.length, 2);
  for (const plan of disk) complete(plan, submitted);
  for (const view of f.notices) for (const plan of view) complete(plan, submitted);
  assert.equal(f.requests.length, 0);
});

test('C4 an overlapping ordinary save keeps independent edits', { timeout: 15000 }, async t => {
  const f = await fixture(t, { journal: false, legacy: 1 }), submitted = input(), gate = f.hold();
  f.faults.beforeSnapshot = async saved => {
    delete f.faults.beforeSnapshot;
    await gate.pause(saved);
  };
  const creating = outcome(f.plans.create(submitted));
  await gate.reached(creating);
  const held = rows(f.store);
  f.store.state.settings.publicationFixture = 'Queued settings edit';
  f.store.conversation(sourceId).messages[0].content = 'Queued chat edit';
  const saving = outcome(f.store.save());
  gate.release();
  const [created, saved] = await Promise.all([creating, saving]);
  assert.ifError(created.error);
  assert.ifError(saved.error);
  const reopened = await f.reopen();
  assert.deepEqual(held, [oldPlan(0)]);
  assert.deepEqual(rows(reopened.store), [created.value, oldPlan(0)]);
  assert.equal(reopened.store.state.settings.publicationFixture, 'Queued settings edit');
  assert.equal(reopened.store.conversation(sourceId).messages[0].content, 'Queued chat edit');
  assert.deepEqual(f.attempts(), { snapshot: 2, append: 0 });
  assert.equal(f.notices.length, 1);
  for (const snapshotRows of f.snapshots) complete(snapshotRows[0], submitted, created.value.id);
  assert.equal(f.requests.length, 0);
});

test('D1 proven abort before a journal-mode snapshot replacement', async t => {
  const f = await fixture(t), submitted = input();
  f.store.needsSnapshot = true;
  f.faults.openSnapshot = () => { throw ioError('before snapshot replacement'); };
  const first = await outcome(f.plans.create(submitted)), before = await observe(f);
  delete f.faults.openSnapshot;
  const plan = await f.plans.create(submitted), after = await f.reopen();
  aborted(first, before);
  retried(f, plan, submitted, after);
});

test('D2 proven abort before journal append leaves no plan', async t => {
  const f = await fixture(t), submitted = input();
  f.faults.openJournal = () => { throw ioError('before journal open'); };
  const first = await outcome(f.plans.create(submitted)), before = await observe(f);
  delete f.faults.openJournal;
  const plan = await f.plans.create(submitted), after = await f.reopen();
  aborted(first, before);
  retried(f, plan, submitted, after);
});

test('D3 proven rejection and queued ordinary save settle independently', { timeout: 15000 }, async t => {
  const f = await fixture(t), submitted = input(), held = f.hold();
  f.store.needsSnapshot = true;
  f.faults.beforeSnapshot = async saved => {
    delete f.faults.beforeSnapshot;
    await held.pause(saved);
    f.faults.openSnapshot = () => {
      delete f.faults.openSnapshot;
      throw ioError('before replacement with queued save');
    };
  };
  const creating = outcome(f.plans.create(submitted));
  await held.reached(creating);
  f.store.state.settings.publicationFixture = 'Independent queued edit';
  const saving = outcome(f.store.save());
  held.release();
  const [rejected, saved] = await Promise.all([creating, saving]);
  const after = await observe(f);
  assert.ifError(saved.error);
  aborted(rejected, after);
  assert.equal(after.disk.store.state.settings.publicationFixture, 'Independent queued edit');
});

test('D4 proven rejection at 99 rows consumes no slot', async t => {
  const f = await fixture(t, { legacy: 99 }), previous = rows(f.store), submitted = input();
  f.faults.openJournal = () => { throw ioError('before journal open at capacity'); };
  const first = await outcome(f.plans.create(submitted)), before = await observe(f);
  delete f.faults.openJournal;
  const second = await outcome(f.plans.create(submitted)), after = await f.reopen();
  const limit = await outcome(f.plans.create(submitted));
  aborted(first, before, previous);
  assert.ifError(second.error);
  assert.match(limit.error?.message || '', /Remove an older plan/);
  retried(f, second.value, submitted, after, previous);
});

test('E1 confirmed append succeeds even when compaction cannot replace', async t => {
  const f = await fixture(t), submitted = input();
  f.store.journalLimit = 0;
  f.faults.openSnapshot = () => { throw ioError('compaction before replacement'); };
  const created = await outcome(f.plans.create(submitted)), after = await observe(f);
  const previous = await readJournal(path.join(f.dir, JOURNAL_PREVIOUS));
  assert.deepEqual(f.attempts(), { snapshot: 1, append: 1 });
  assert.equal(previous.batches.length, 1);
  assert.ifError(created.error);
  assert.deepEqual(after.live, [created.value]);
  assert.deepEqual(rows(after.disk.store), after.live);
  assert.equal(after.notices, 1);
  assert.equal(after.requests, 0);
  complete(after.live[0], submitted, created.value.id);
});

test('E2 confirmed replacement survives failure to start the next journal', async t => {
  const f = await fixture(t), submitted = input();
  f.store.needsSnapshot = true;
  f.faults.startJournal = () => { throw ioError('next journal header'); };
  const created = await outcome(f.plans.create(submitted)), after = await observe(f);
  assert.deepEqual(f.attempts(), { snapshot: 1, append: 0 });
  assert.equal(f.snapshots.length, 1);
  assert.equal(await readJournal(f.journalFile), null);
  assert.ifError(created.error);
  assert.deepEqual(rows(after.disk.store), [created.value]);
  assert.equal(after.notices, 1);
  assert.equal(after.requests, 0);
  complete(after.live[0], submitted, created.value.id);
});

test('E3 a failed observer cannot turn confirmed publication into a failed Save', async t => {
  const f = await fixture(t), submitted = input();
  f.faults.observer = () => { throw ioError('state observer'); };
  const created = await outcome(f.plans.create(submitted)), after = await observe(f);
  assert.deepEqual(f.attempts(), { snapshot: 0, append: 1 });
  assert.equal(after.notices, 1);
  assert.equal(after.requests, 0);
  assert.ifError(created.error);
  assert.deepEqual(rows(after.disk.store), [created.value]);
  complete(f.notices[0][0], submitted, created.value.id);
});

test('E4 a failed independent save preserves the earlier accepted plan', async t => {
  const f = await fixture(t), submitted = input();
  const plan = await f.plans.create(submitted);
  f.store.needsSnapshot = true;
  f.store.state.settings.publicationFixture = 'Failed unrelated edit';
  f.faults.openSnapshot = () => { throw ioError('unrelated settings write'); };
  await assert.rejects(f.store.save(), /unrelated settings write/);
  const reopened = await f.reopen();
  assert.deepEqual(rows(reopened.store), [plan]);
  assert.equal(reopened.store.state.settings.publicationFixture, sentinel);
  assert.equal(f.notices.length, 1);
  assert.equal(f.requests.length, 0);
  complete(rows(reopened.store)[0], submitted, plan.id);
});

test('F1 lost replacement acknowledgement keeps complete persisted bytes for inspection', async t => {
  const f = await fixture(t, { journal: false }), submitted = input();
  f.faults.loseSnapshotReply = true;
  const created = await outcome(f.plans.create(submitted));
  delete f.faults.loseSnapshotReply;
  const before = await fs.readFile(f.snapshot, 'utf8');
  f.store.state.settings.publicationFixture = 'Change after unconfirmed publication';
  const ordinarySave = await outcome(f.store.save());
  const after = await observe(f);
  assert.match(created.error?.message || '', unknownOutcome);
  assert.ok(ordinarySave.error, 'a stale in-memory save must not overwrite uncertain bytes');
  assert.deepEqual(f.attempts(), { snapshot: 1, append: 0 });
  assert.equal(await fs.readFile(f.snapshot, 'utf8'), before);
  assert.deepEqual(after.live, []);
  assert.equal(after.notices, 0);
  assert.equal(after.requests, 0);
  const persisted = rows(after.disk.store);
  assert.equal(persisted.length, 1);
  complete(persisted[0], submitted);
});

test('F2 a truncated journal append reopens only earlier complete records', async t => {
  const f = await fixture(t), submitted = input({ name: 'Earlier exact plan' });
  const earlier = await f.plans.create(submitted);
  f.notices.length = 0;
  f.faults.writeJournal = async (write, buffer, offset, length, position) => {
    await write(buffer, offset, Math.min(length - 1, 100), position);
    throw ioError('lost append reply after partial write');
  };
  const created = await outcome(f.plans.create(input()));
  delete f.faults.writeJournal;
  const journal = await readJournal(f.journalFile), after = await observe(f);
  assert.equal(journal.damaged, true);
  assert.match(created.error?.message || '', unknownOutcome);
  assert.deepEqual(after.live, [earlier]);
  assert.deepEqual(rows(after.disk.store), [earlier]);
  assert.equal(after.notices, 0);
  assert.equal(after.requests, 0);
  complete(rows(after.disk.store)[0], submitted, earlier.id);
});

test('F3 restart sees a complete plan before the Save reply arrives', { timeout: 15000 }, async t => {
  const f = await fixture(t, { journal: false }), submitted = input(), hold = f.hold();
  f.faults.afterSnapshot = async saved => {
    delete f.faults.afterSnapshot;
    await hold.pause(saved);
  };
  const pending = outcome(f.plans.create(submitted));
  await hold.reached(pending);
  const reopened = await f.reopen(), notices = f.notices.length, requests = f.requests.length;
  hold.release();
  const created = await pending;
  assert.ifError(created.error);
  assert.deepEqual(rows(reopened.store), [created.value]);
  assert.equal(notices, 0);
  assert.equal(requests, 0);
  complete(rows(reopened.store)[0], submitted, created.value.id);
  await ordinary(f, created.value, submitted, { snapshot: 1, append: 0 });
});

test('F4 fallback from the failed first publication contains only the base', async t => {
  const f = await fixture(t, { seed: false }), submitted = input({ projectId: '' });
  f.faults.openSnapshot = () => { throw ioError('before first replacement'); };
  const rejected = await outcome(f.plans.create(submitted)), after = await observe(f);
  await assert.rejects(fs.stat(f.snapshot), { code: 'ENOENT' });
  assert.equal(after.disk.store.recovery?.backup, 'state.backup.1.json');
  assert.equal(after.disk.store.state.settings.publicationFixture, sentinel);
  aborted(rejected, after);
});

for (const journal of [true, false]) {
  const mode = journal ? 'journal' : 'snapshot';

  test('control: ' + mode + ' writer rechecks a queued plan after its source is deleted', { timeout: 15000 }, async t => {
    const f = await fixture(t, { journal }), held = f.hold();
    f.store.needsSnapshot = true;
    f.store.state.settings.publicationFixture = 'Held ordinary change';
    f.faults.beforeSnapshot = async saved => {
      delete f.faults.beforeSnapshot;
      await held.pause(saved);
    };
    const ordinarySave = outcome(f.store.save());
    await held.reached(ordinarySave);
    const creating = outcome(f.plans.create(input({ sourceChatId: sourceId })));
    const deleting = outcome(deleteSavedConversation({
      store: f.store, id: sourceId, afterCommit: id => f.plans.forgetChat(id),
    }));
    await Promise.resolve();
    const sourceWasRemoved = !f.plans.chat(sourceId);
    held.release();
    const [saved, created, deleted] = await Promise.all([ordinarySave, creating, deleting]);
    const opened = await f.reopen();
    assert.ok(sourceWasRemoved, 'deletion changed live state before publication');
    assert.ifError(saved.error);
    assert.ifError(deleted.error);
    assert.equal(deleted.value.deleted, true);
    assert.match(created.error?.message || '', /finished, saved chat/);
    assert.equal(opened.plans.chat(sourceId), undefined);
    assert.deepEqual(rows(opened.store), []);
    assert.deepEqual(f.notices, []);
    assert.deepEqual(f.requests, []);
  });

  test('control: ' + mode + ' writer gives a staged plan a turn before late ordinary saves', { timeout: 15000 }, async t => {
    const f = await fixture(t, { journal }), first = f.hold(), next = f.hold();
    f.store.state.settings.publicationFixture = 'Ordinary write already in flight';
    if (journal) {
      f.faults.writeJournal = async (write, buffer, offset, length, position) => {
        f.faults.writeJournal = async (nextWrite, nextBuffer, nextOffset, nextLength, nextPosition) => {
          delete f.faults.writeJournal;
          const payload = JSON.parse(nextBuffer.subarray(nextOffset, nextOffset + nextLength).toString('utf8').slice(65));
          await next.pause(payload.find(([kind, key]) => kind === 'top' && key === 'workPlans')?.[2]);
          return nextWrite(nextBuffer, nextOffset, nextLength, nextPosition);
        };
        await first.pause();
        return write(buffer, offset, length, position);
      };
    } else {
      f.faults.beforeSnapshot = async () => {
        f.faults.beforeSnapshot = async saved => {
          delete f.faults.beforeSnapshot;
          await next.pause(saved.workPlans);
        };
        await first.pause();
      };
    }
    const savingFirst = outcome(f.store.save());
    await first.reached(savingFirst);
    const submitted = input(), creating = outcome(f.plans.create(submitted));
    f.store.state.settings.publicationFixture = 'Later ordinary edit';
    const savingLater = outcome(f.store.save());
    first.release();
    const nextRecords = await next.reached(creating);
    next.release();
    const [saved, created, later] = await Promise.all([savingFirst, creating, savingLater]);
    const reopened = await f.reopen();
    assert.ifError(saved.error);
    assert.ifError(created.error);
    assert.ifError(later.error);
    assert.equal(nextRecords?.length, 1, 'a later save did not take the next turn');
    complete(nextRecords[0], submitted, created.value.id);
    assert.deepEqual(rows(reopened.store), [created.value]);
    assert.equal(reopened.store.state.settings.publicationFixture, 'Later ordinary edit');
    assert.equal(f.notices.length, 1);
    assert.deepEqual(f.requests, []);
  });
}

for (const stage of ['compaction', 'next journal header']) {
  test('control: committed plan survives ' + stage + ' failure and a failed continuation', async t => {
    const f = await fixture(t), submitted = input({ name: 'Confirmed earlier create' });
    if (stage === 'compaction') {
      f.store.journalLimit = 0;
      f.faults.openSnapshot = () => { throw ioError('compaction before replacement'); };
    } else {
      f.store.needsSnapshot = true;
      f.faults.startJournal = () => { throw ioError('next journal header'); };
    }
    const accepted = await f.plans.create(submitted);
    delete f.faults.openSnapshot;
    delete f.faults.startJournal;
    f.store.journalLimit = Number.POSITIVE_INFINITY;

    f.store.state.settings.publicationFixture = 'Ordinary continuation';
    f.faults.openSnapshot = () => { throw ioError('before continuation replacement'); };
    await assert.rejects(f.store.save(), /before continuation replacement/);
    const afterAbort = await f.reopen();
    assert.deepEqual(rows(afterAbort.store), [accepted]);
    assert.equal(afterAbort.store.state.settings.publicationFixture, sentinel);
    complete(rows(afterAbort.store)[0], submitted, accepted.id);

    delete f.faults.openSnapshot;
    await f.store.save();
    const another = input({ name: 'Later create', reviewMode: 'human', maxRequests: 64 });
    const next = await f.plans.create(another), reopened = await f.reopen();
    const journal = await readJournal(f.journalFile);
    assert.equal(journal.damaged, false);
    assert.equal(journal.batches.length, 1);
    assert.deepEqual(rows(reopened.store), [next, accepted]);
    assert.equal(reopened.store.state.settings.publicationFixture, 'Ordinary continuation');
    complete(rows(reopened.store)[0], another, next.id);
    assert.equal(f.notices.length, 2);
    assert.deepEqual(f.requests, []);
  });
}

function holdRunWrite(f, journal, failure) {
  const gate = f.hold();
  if (journal) {
    f.faults.writeJournal = async (write, ...args) => {
      delete f.faults.writeJournal;
      await gate.pause();
      if (failure) {
        throw failure;
      }
      return write(...args);
    };
  } else {
    f.faults.beforeSnapshot = async () => {
      delete f.faults.beforeSnapshot;
      await gate.pause();
      if (failure) {
        throw failure;
      }
    };
  }
  return gate;
}

function settleDuringWrite(t, plans) {
  let pending;
  const pump = plans.pump.bind(plans);
  const spy = t.mock.method(plans, 'pump', id => {
    pending = pump(id);
    return pending;
  });
  plans.settled();
  t.mock.timers.tick(1);
  spy.mock.restore();
  return pending;
}

for (const journal of [false, true]) {
  const mode = journal ? 'journal' : 'snapshot';

  test('a rejected Run write cannot start a plan via ' + mode, async t => {
    const f = await fixture(t, { journal });
    const plan = await f.plans.create(input());
    if (journal) {
      const step = plan.steps[0];
      step.attempted = true;
      step.conversationId = sourceId;
      step.review = { resolved: true, sourceHash: 'older-result' };
      plan.phase = 'paused';
      plan.issue = 'Review the updated result';
      plan.issueStep = step.id;
      await f.store.save();
    }
    const previous = structuredClone(plan);
    t.mock.timers.enable({ apis: ['setTimeout'] });

    const error = ioError('Run write failure');
    const gate = holdRunWrite(f, journal, error);
    const starting = outcome(f.plans.run({ id: plan.id }));
    await gate.reached(starting);
    const duplicate = outcome(f.plans.run({ id: plan.id }));
    const background = settleDuringWrite(t, f.plans);
    const heldCount = plan.requestCount;
    const heldSends = f.requests.length;
    gate.release();
    const [first, second] = await Promise.all([starting, duplicate, background]);
    assert.equal(first.error, error);
    assert.equal(heldCount, previous.requestCount, 'no request reserved before the save');
    assert.equal(heldSends, 0);
    assert.equal(f.requests.length, 0, 'no dispatch after rejection');
    assert.equal(second.error, error, 'duplicate receives the same save failure');
    assert.deepEqual(plan, previous);

    await settleDuringWrite(t, f.plans);
    f.store.state.settings.publicationFixture = 'Later independent save';
    await f.store.save();
    const reopened = await f.reopen();
    await settleDuringWrite(t, reopened.plans);
    assert.deepEqual(rows(reopened.store), [previous]);
    assert.equal(f.requests.length, 0);

    await f.plans.run({ id: plan.id });
    await settleDuringWrite(t, f.plans);
    assert.equal(f.requests.length, 1, 'only the explicit retry sends');
    assert.equal(plan.requestCount, previous.requestCount + 1);
    assert.equal(plan.issue, undefined);
  });

  test('an acknowledged Run dispatches once after its ' + mode + ' write', async t => {
    const f = await fixture(t, { journal });
    const plan = await f.plans.create(input());
    t.mock.timers.enable({ apis: ['setTimeout'] });

    const gate = holdRunWrite(f, journal);
    const starting = outcome(f.plans.run({ id: plan.id }));
    await gate.reached(starting);
    const duplicate = outcome(f.plans.run({ id: plan.id }));
    const background = settleDuringWrite(t, f.plans);
    const heldCount = plan.requestCount;
    const heldSends = f.requests.length;
    gate.release();
    const [first, second] = await Promise.all([starting, duplicate, background]);

    assert.equal(first.error, undefined);
    assert.equal(second.error, undefined);
    assert.equal(heldCount, 0, 'no request reserved before the save');
    assert.equal(heldSends, 0);
    assert.equal(f.requests.length, 1);
    assert.equal(plan.requestCount, 1);
  });

  test('Pause during a Run ' + mode + ' write prevents dispatch', async t => {
    const f = await fixture(t, { journal });
    const plan = await f.plans.create(input());
    t.mock.timers.enable({ apis: ['setTimeout'] });

    const gate = holdRunWrite(f, journal);
    const starting = outcome(f.plans.run({ id: plan.id }));
    await gate.reached(starting);
    const background = settleDuringWrite(t, f.plans);
    const pausing = f.plans.pause({ id: plan.id });
    gate.release();
    const [first] = await Promise.all([starting, pausing, background]);

    assert.equal(first.error, undefined);
    assert.equal(plan.phase, 'paused');
    assert.equal(plan.requestCount, 0);
    assert.equal(f.requests.length, 0);
    const reopened = await f.reopen();
    assert.deepEqual(rows(reopened.store), [plan]);
  });
}
