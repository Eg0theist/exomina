import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Workbench} from '../desktop/workbench.mjs';
import {Store} from '../desktop/store.mjs';
import {JOURNAL, readJournal} from '../desktop/state-journal.mjs';
import {deleteSavedConversation} from '../desktop/delete-conversation.mjs';
import {WATCH_QUIET} from '../desktop/schedule-watch.mjs';

const schedule = {
  name: 'Fixture report', prompt: 'Summarise the example.', provider: 'codex',
  frequency: 'daily', time: '09:00', enabled: false,
};
const report = 'Example report — €42\n';
const atLimit = '€'.repeat(87_381) + '!';
const cases = [
  {name: 'blank', text: ' \n ', status: 'failed', reason: /empty/i},
  {name: 'oversize', text: atLimit + '!', status: 'failed', reason: /256 KiB/},
  {name: 'provider failure', error: 'Synthetic provider failure', status: 'failed'},
  {name: 'exception after chat start', error: 'Synthetic provider exception',
    status: 'failed', throws: true},
  {name: 'review', text: report, status: 'complete', review: true},
  {name: 'desktop at the byte limit', text: atLimit, status: 'complete'},
  {name: 'quiet in a selected chat', text: WATCH_QUIET, status: 'quiet', watch: true},
];

async function openFixture(t, journal) {
  const dir = await mkdtemp(join(tmpdir(), 'exomina-result-checkpoint-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const open = async () => {
    const store = new Store(dir, {journal});
    await store.init();
    assert.equal(store.recovery, undefined);
    return store;
  };
  return {dir, open, store: await open()};
}

function assertOutcome(store, task, fixture, chat) {
  const last = store.state.schedules.find(item => item.id === task.id).last;
  const run = store.state.workflowRuns.find(item => item.id === last.workflowId);
  assert.equal(run.taskId, task.id);
  assert.equal(last.status, fixture.status);
  assert.equal(last.conversationId, chat);
  assert.equal(run.conversationId, chat);
  assert.equal(last.delivery, fixture.review ? 'pending_review' : undefined);
  const workflowStatus = fixture.status === 'quiet' ? 'complete' : fixture.status;
  assert.equal(run.status, fixture.review ? 'ready' : workflowStatus);
  assert.equal(run.delivery.status, fixture.review ? 'pending' : 'not_required');
  assert.equal(last.error, run.error);
  if (fixture.reason) {
    assert.match(run.error, fixture.reason);
  } else {
    assert.equal(run.error, fixture.error);
  }
  if (fixture.status === 'complete') {
    assert.equal(run.artifact.text, fixture.text);
    assert.equal(run.artifact.bytes, Buffer.byteLength(fixture.text));
    assert.equal(run.artifact.sha256, createHash('sha256').update(fixture.text).digest('hex'));
  } else {
    assert.equal(run.artifact, undefined);
  }
  assert.ok(last.finishedAt);
  assert.equal(run.finishedAt, fixture.review ? undefined : last.finishedAt);
}

async function openQuietFixture(t, journal, {beforeDelete, afterCommit} = {}) {
  const f = await openFixture(t, journal);
  const {store} = f;
  const notes = 'Fixture page 42 checked.';
  const text = `${WATCH_QUIET}\n<watch-notes>${notes}</watch-notes>`;
  const scan = store.create('codex');
  const effects = {discard: 0, found: 0, deliver: 0};
  const work = new Workbench({
    store,
    async execute({onStarted}) {
      scan.messages.push({role: 'user', content: 'Check the fixture page.'});
      await onStarted(scan.id);
      scan.messages.push({role: 'assistant', content: text});
      await store.save();
      return {text, conversationId: scan.id};
    },
    async discard(id) {
      effects.discard++;
      assert.equal(id, scan.id);
      return (await deleteSavedConversation({store, id, beforeDelete, afterCommit})).deleted;
    },
    found() { effects.found++; },
    async deliver() { effects.deliver++; },
  });
  const task = await work.saveSchedule({...schedule, watch: true});
  const priorNotes = 'Fixture page 41 checked.';
  task.watchNotes = priorNotes;
  scan.watchScanTaskId = task.id;
  await store.save();
  return {...f, work, task, scan, notes, priorNotes, text, effects};
}

for (const journal of [false, true]) {
  const mode = journal ? 'journal' : 'snapshot';
  for (const committed of [false, true]) {
    const boundary = committed ? 'after saving' : 'before saving';
    test(`${mode} quiet scan survives an interruption ${boundary} its outcome`, async t => {
      const f = await openQuietFixture(t, journal);
      const save = f.store.save.bind(f.store);
      const cut = Error('Quiet outcome write was interrupted');
      f.store.save = async () => {
        if (f.store.state.workflowRuns.at(-1)?.events.at(-1)?.type !== 'nothing_to_report') {
          return save();
        }
        if (committed) {
          await save();
        }
        throw cut;
      };

      await assert.rejects(f.work.run(f.task.id, true), error => error === cut);
      const reopened = await f.open();
      const recovered = new Workbench({store: reopened});
      try {
        await recovered.start();
      } finally {
        recovered.stop();
      }

      const saved = await f.open();
      const {schedules: [task], workflowRuns: [run], conversations} = saved.state;
      assert.deepEqual({
        discard: f.effects.discard,
        notes: task.watchNotes,
        status: task.last.status,
        run: run.status,
        scanContents: conversations.map(chat => chat.messages.at(-1)?.content),
      }, {
        discard: 0,
        notes: committed ? f.notes : f.priorNotes,
        status: committed ? 'quiet' : 'interrupted',
        run: committed ? 'complete' : 'interrupted',
        scanContents: [f.text],
      });
      assert.equal(run.conversationId, committed ? undefined : f.scan.id);
      assert.equal(task.last.conversationId, run.conversationId);
      assert.equal(run.artifact, undefined);
      assert.equal(f.effects.found + f.effects.deliver, 0);
    });
  }

  for (const cleanup of ['succeeds', 'refused', 'error after deletion']) {
    test(`${mode} quiet watch saves notes before scan cleanup (${cleanup})`, async t => {
      let atCleanup;
      const f = await openQuietFixture(t, journal, {
        async beforeDelete() {
          atCleanup = await f.open();
          if (cleanup === 'refused') {
            throw Error('Fixture scan could not be removed');
          }
        },
        async afterCommit() {
          if (cleanup === 'error after deletion') {
            throw Error('Fixture cleanup failed after the chat was removed');
          }
        },
      });
      const result = await f.work.run(f.task.id, true);
      assert.ok(atCleanup, 'The cleanup boundary was observed');
      const quiet = {status: 'quiet'};
      assert.equal(atCleanup.state.schedules[0].watchNotes, f.notes);
      assertOutcome(atCleanup, f.task, quiet, undefined);
      assert.equal(atCleanup.conversation(f.scan.id).messages.at(-1).content, f.text);

      const saved = await f.open();
      const remainingScan = cleanup === 'refused' ? f.scan.id : undefined;
      assert.deepEqual(saved.state.conversations.map(chat => chat.id),
        remainingScan ? [remainingScan] : []);
      assertOutcome(saved, f.task, quiet, remainingScan);
      assert.equal(result.conversationId, remainingScan);
      assert.deepEqual(f.effects, {discard: 1, found: 0, deliver: 0});

      let nextPrompt;
      const next = new Workbench({
        store: saved,
        async execute({prompt}) {
          nextPrompt = prompt;
          return {text: WATCH_QUIET};
        },
      });
      assert.equal((await next.run(f.task.id, true)).status, 'quiet');
      assert.ok(nextPrompt.includes(f.notes));
    });
  }
}

for (const journal of [false, true]) {
  const mode = journal ? 'journal' : 'snapshot';
  for (const fixture of cases) {
    const title = mode + ' first report checkpoint includes the task summary for ' + fixture.name;
    test(title, async t => {
      for (const interrupted of [true, false]) {
        const {dir, store, open} = await openFixture(t, journal);
        const chat = store.create('codex').id;
        let deliveries = 0;
        const work = new Workbench({
          store,
          execute: async request => {
            if (fixture.throws) {
              await request.onStarted(chat);
              throw Error(fixture.error);
            }
            return {text: fixture.text, error: fixture.error, conversationId: chat};
          },
          deliver: async () => { deliveries++; },
          now: () => new Date('2026-11-01T12:00:00.000Z'),
        });
        const task = await work.saveSchedule({
          ...schedule,
          ...(fixture.watch ? {watch: true, conversationId: chat} : {}),
          ...(fixture.review ? {delivery: 'telegram', recipient: 'fixture-recipient'} : {}),
        });
        const save = store.save.bind(store);
        const interruption = Error('Fixture interrupted after saving the first outcome');
        let saves = 0;
        store.save = async () => {
          saves++;
          await save();
          if (interrupted && store.state.workflowRuns.at(-1).status !== 'generating') {
            throw interruption;
          }
        };

        if (interrupted) {
          await assert.rejects(work.run(task.id, true), error => error === interruption);
        } else {
          const result = await work.run(task.id, true);
          assert.equal(result.status, fixture.status);
          assert.equal(result.conversationId, chat);
        }
        const expectedSaves = fixture.throws ? 3 : 2;
        assert.equal(saves, expectedSaves);
        assert.equal(work.busy.has(task.id), false);
        assert.equal(deliveries, 0);
        assertOutcome(await open(), task, fixture, chat);
        if (journal) {
          assert.equal((await readJournal(join(dir, JOURNAL))).batches.length, expectedSaves);
        }
      }
    });
  }

  test(mode + ' an unsuccessful outcome save leaves an interrupted run after restart', async t => {
    const {store, open} = await openFixture(t, journal);
    let executions = 0;
    const execute = async () => {
      executions++;
      return {text: report};
    };
    const writer = new Workbench({store, execute});
    const task = await writer.saveSchedule(schedule);
    const save = store.save.bind(store);
    const writeError = Error('Fixture stopped before writing the first outcome');
    store.save = async () => {
      if (store.state.workflowRuns.at(-1).status !== 'generating') {
        throw writeError;
      }
      await save();
    };
    await assert.rejects(writer.run(task.id, true), error => error === writeError);
    const reopened = await open();
    const work = new Workbench({store: reopened, execute});
    t.after(() => work.stop());
    await work.start();
    const {schedules, workflowRuns} = (await open()).state;
    assert.equal(schedules[0].last.status, 'interrupted');
    assert.equal(schedules[0].last.workflowId, workflowRuns[0].id);
    assert.equal(workflowRuns[0].status, 'interrupted');
    assert.equal(workflowRuns[0].artifact, undefined);
    await assert.rejects(work.run(task.id, true), /unfinished/);
    assert.equal(executions, 1);
  });

  test(mode + ' startup repairs only older summaries that match their workflow', async t => {
    const {store, open} = await openFixture(t, journal);
    const chat = store.create('codex').id;
    let text = ' ';
    const writer = new Workbench({store, execute: async () => ({text, conversationId: chat})});
    const failed = await writer.saveSchedule(schedule);
    await writer.run(failed.id, true);
    const failedRun = store.state.workflowRuns.at(-1);
    failed.last.status = 'complete';
    delete failed.last.error;

    text = report;
    const ready = await writer.saveSchedule({
      ...schedule, delivery: 'discord', recipient: 'fixture-peer',
    });
    await writer.run(ready.id, true);
    delete ready.last.delivery;

    const unrelated = await writer.saveSchedule(schedule);
    unrelated.last = structuredClone(ready.last);
    await store.save();

    const reopened = await open();
    const before = structuredClone(reopened.state);
    const work = new Workbench({
      store: reopened,
      execute: async () => assert.fail('Startup must not replay generation'),
      deliver: async () => assert.fail('Startup must not dispatch a report'),
    });
    try {
      await work.start();
    } finally {
      work.stop();
    }
    const {schedules, workflowRuns} = (await open()).state;
    const savedLast = id => before.schedules.find(item => item.id === id).last;
    assert.deepEqual(schedules.find(item => item.id === failed.id).last, {
      ...savedLast(failed.id), status: 'failed', error: failedRun.error,
    });
    assert.deepEqual(schedules.find(item => item.id === ready.id).last, {
      ...savedLast(ready.id), delivery: 'pending_review',
    });
    assert.deepEqual(schedules.find(item => item.id === unrelated.id).last, savedLast(unrelated.id));
    assert.deepEqual(workflowRuns, before.workflowRuns);
  });
}
