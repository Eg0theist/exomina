import test from 'node:test';
import assert from 'node:assert/strict';
import { durableReplace } from '../desktop/durable-state.mjs';
import { Store } from '../desktop/store.mjs';
import { readLibrary } from '../desktop/state-journal.mjs';
import { Workbench } from '../desktop/workbench.mjs';
import { temporaryDirectory } from './support/temporary-directory.mjs';

const due = Date.parse('2026-01-02T12:00:00Z');
const minute = 60_000;
const schedule = {
  name: 'Sample interval',
  prompt: 'Summarize the sample.',
  provider: 'codex',
  frequency: 'interval',
  intervalMinutes: 10,
  maxRuns: 1,
  delivery: 'desktop',
};
const sources = [{kind: 'project', id: 'sample', version: '1', available: true}];

function hold() {
  const arrived = Promise.withResolvers();
  const released = Promise.withResolvers();
  return {
    entered: arrived.promise,
    release: released.resolve,
    async wait() {
      arrived.resolve();
      await released.promise;
    },
  };
}

async function setup(t, journal, options) {
  const dir = await temporaryDirectory(t, 'exomina-schedule-close-');
  const open = async (overrides = {}) => {
    const store = new Store(dir, {journal, journalAgeMs: Infinity, ...overrides});
    await store.init();
    return store;
  };
  const store = await open(options);
  let time = due - 10 * minute;
  const now = () => new Date(time);
  let dispatches = 0;
  const execute = async () => {
    dispatches++;
    return {text: 'Example report.'};
  };
  return {
    dir, open, store, now, execute,
    advance(value = due) { time = value; },
    calls: () => dispatches,
  };
}

async function reached(gate, pending) {
  await Promise.race([
    gate.entered,
    pending.then(() => assert.fail('The scheduled run did not reach the held operation.')),
  ]);
}

function assertUnspent(state, original) {
  assert.deepEqual(state.schedules, [original]);
  assert.ok((state.workflowRuns || []).every(run => run.status === 'cancelled'));
}

for (const journal of [false, true]) {
  const mode = journal ? 'journal' : 'snapshot';
  for (const stage of ['initial source', 'claim acknowledgement', 'final source']) {
    test(mode + ' shutdown while holding ' + stage, {timeout: 10_000}, async t => {
      const f = await setup(t, journal);
      const gate = hold();
      let reads = 0;
      const save = f.store.save.bind(f.store);
      let claimHeld = false;
      f.store.save = async options => {
        await save(options);
        if (stage === 'claim acknowledgement' && !claimHeld
            && f.store.state.workflowRuns?.[0]?.status === 'generating') {
          claimHeld = true;
          await gate.wait();
        }
      };
      const work = new Workbench({
        store: f.store,
        now: f.now,
        execute: f.execute,
        sourceState: async () => {
          reads++;
          if ((reads === 2 && stage === 'initial source')
              || (reads === 3 && stage === 'final source')) {
            await gate.wait();
          }
          return sources;
        },
      });
      const task = await work.saveSchedule(schedule);
      const original = structuredClone(task);
      f.advance();
      const pending = work.run(task.id);
      let duringShutdown, readsAtStop;
      try {
        await reached(gate, pending);
        readsAtStop = reads;
        await work.stop();
        await f.store.checkpoint();
        duringShutdown = await readLibrary(f.dir);
      } finally {
        gate.release();
        await pending;
      }

      assert.equal(f.calls(), 0, 'No dispatch may enter after Stop.');
      assert.equal(reads, readsAtStop, 'The retired continuation must stop at its gate.');
      assert.equal(work.busy.size, 0);
      assertUnspent(duringShutdown, original);
      const reopened = await f.open();
      assertUnspent(reopened.state, original);
      const claims = reopened.state.workflowRuns || [];
      assert.equal(claims.length, stage === 'initial source' ? 0 : 1);
      if (claims.length) {
        assert.equal(claims[0].planned, original.nextRun);
        assert.equal(claims[0].conversationId, undefined);
        assert.equal(claims[0].events.at(-1).type, 'cancelled');
      }

      const fresh = new Workbench({store: reopened, now: f.now, execute: f.execute});
      await fresh.run(task.id);
      await fresh.tick();
      assert.equal(f.calls(), 1);
      assert.equal(reopened.state.schedules[0].runsStarted, 1);
      assert.equal(reopened.state.workflowRuns.at(-1).status, 'complete');
    });
  }


  test(mode + ' shutdown while an older Store write is in flight',
    {timeout: 10_000}, async t => {
      const gate = hold();
      const f = await setup(t, journal, {
        journalBytes: 0,
        async writeState(file, chunks, receipt) {
          const state = JSON.parse(chunks.join(''));
          if (state.workflowRuns?.[0]?.status === 'generating') {
            await gate.wait();
          }
          await durableReplace(file, chunks, receipt);
        },
      });
      const work = new Workbench({store: f.store, now: f.now, execute: f.execute});
      const task = await work.saveSchedule(schedule);
      const original = structuredClone(task);
      f.advance();
      const pending = work.run(task.id);
      let stop;
      try {
        await reached(gate, pending);
        stop = work.stop();
        assert.equal(work.stop(), stop, 'One shutdown owns the corrective save.');
      } finally {
        gate.release();
        await Promise.all([pending, stop]);
      }
      await f.store.checkpoint();
      assert.equal(f.calls(), 0);
      assertUnspent((await f.open()).state, original);
    });

  for (const change of ['pause', 'resume', 'update']) {
    test(mode + ' shutdown during usage preparation preserves ' + change,
      {timeout: 10_000}, async t => {
        const f = await setup(t, journal);
        const gate = hold();
        let updating = false;
        const work = new Workbench({
          store: f.store, now: f.now, execute: f.execute, updating: () => updating,
          prepare: async () => {
            await gate.wait();
            if (change === 'resume') {
              throw Error('A late usage read failed.');
            }
          },
        });
        const task = await work.saveSchedule({...schedule, maxRuns: 2});
        const original = structuredClone(task);
        f.advance();
        const pending = work.run(task.id);
        let duringShutdown, expected;
        try {
          await reached(gate, pending);
          if (change === 'update') {
            updating = true;
            expected = {...original, deferredByUpdate: true};
          } else {
            f.advance(due + minute);
            await work.toggle(task.id, false);
            if (change === 'resume') {
              await work.toggle(task.id, true);
            }
            expected = {...original, enabled: task.enabled, nextRun: task.nextRun};
          }
          await work.stop();
          await f.store.checkpoint();
          duringShutdown = await readLibrary(f.dir);
        } finally {
          gate.release();
          await pending;
        }
        assert.equal(f.calls(), 0);
        const reopened = await f.open();
        assert.deepEqual(reopened.state.schedules, duringShutdown.schedules);
        assert.deepEqual(reopened.state.workflowRuns, duringShutdown.workflowRuns);
        const [saved] = reopened.state.schedules;
        if (change === 'update') {
          assert.equal(saved.last.status, 'deferred');
          assert.equal(reopened.state.workflowRuns[0].events.at(-1).type, 'deferred_for_update');
          const {last, ...scheduleState} = saved;
          assert.deepEqual(scheduleState, expected);
        } else {
          assertUnspent(reopened.state, expected);
        }
      });
  }

  test(mode + ' keeps the claim after dispatch enters', {timeout: 10_000}, async t => {
    const f = await setup(t, journal);
    const gate = hold();
    const work = new Workbench({
      store: f.store,
      now: f.now,
      execute: async () => {
        await gate.wait();
        return f.execute();
      },
    });
    const task = await work.saveSchedule(schedule);
    f.advance();
    const pending = work.run(task.id);
    try {
      await reached(gate, pending);
      await work.stop();
      const checkpoint = await readLibrary(f.dir);
      assert.equal(checkpoint.workflowRuns[0].status, 'generating');
      assert.equal(checkpoint.schedules[0].runsStarted, 1);
    } finally {
      gate.release();
      await pending;
    }
    const reopened = await f.open();
    assert.equal(f.calls(), 1);
    assert.equal(reopened.state.schedules[0].runsStarted, 1);
    assert.equal(reopened.state.workflowRuns[0].status, 'complete');
  });
}

test('shutdown cannot arm the scheduler after its startup save settles',
  {timeout: 10_000}, async t => {
    const f = await setup(t, false);
    const gate = hold();
    const save = f.store.save.bind(f.store);
    const work = new Workbench({store: f.store, now: f.now, execute: f.execute});
    await work.saveSchedule(schedule);
    f.advance();
    f.store.save = async options => {
      await gate.wait();
      await save(options);
    };
    const pending = work.start();
    t.after(() => clearInterval(work.timer));
    try {
      await reached(gate, pending);
      await work.stop();
    } finally {
      gate.release();
      await pending;
    }
    assert.equal(work.timer, undefined);
    assert.equal(f.calls(), 0);
  });

test('shutdown prevents later bookkeeping in a suspended tick',
  {timeout: 10_000}, async t => {
    const f = await setup(t, false);
    const gate = hold();
    const save = f.store.save.bind(f.store);
    const work = new Workbench({store: f.store, now: f.now, execute: f.execute});
    const first = await work.saveSchedule(schedule);
    const second = await work.saveSchedule({...schedule, name: 'Later interval'});
    f.advance(due + 20 * minute);
    let saves = 0;
    f.store.save = async options => {
      saves++;
      if (saves === 1) {
        await gate.wait();
      }
      await save(options);
    };
    const pending = work.tick();
    try {
      await reached(gate, pending);
      await work.stop();
    } finally {
      gate.release();
      await pending;
    }
    assert.equal(first.last.status, 'missed');
    assert.equal(second.last, undefined);
    assert.equal(saves, 1);
    assert.equal(f.calls(), 0);
  });
