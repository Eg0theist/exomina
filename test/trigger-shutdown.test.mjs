import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { AgentTriggers } from '../desktop/agent-triggers.mjs';
import { durableReplace } from '../desktop/durable-state.mjs';
import { Store } from '../desktop/store.mjs';
import { VerifiedFolderWatch } from '../desktop/verified-folder-watch.mjs';
import { Workbench } from '../desktop/workbench.mjs';
import { temporaryDirectory } from './support/temporary-directory.mjs';

const sources = [{kind: 'project', id: 'fixture', version: 'v1', available: true}];

function hold() {
  const arrived = Promise.withResolvers();
  const released = Promise.withResolvers();
  return {
    entered: arrived.promise,
    release: released.resolve,
    wait() {
      arrived.resolve();
      return released.promise;
    },
  };
}

function reached(gate, work) {
  return Promise.race([
    gate.entered,
    work.then(() => assert.fail('The operation returned before the held stage.')),
  ]);
}

async function fixture(t, journal, {writeState, ...options} = {}) {
  const agents = [];
  const dir = await temporaryDirectory(t, 'exomina-trigger-shutdown-', {
    dispose: async () => {
      for (const {agent, watches} of agents) {
        agent.stop();
        await Promise.all(watches.map(watch => watch.ready));
      }
    },
  });
  const open = async (extra = {}) => {
    const store = new Store(dir, {journal, journalAgeMs: Infinity, ...extra});
    await store.init();
    return store;
  };
  const store = await open(writeState ? {journalBytes: 0, writeState} : {});
  const folder = path.join(dir, 'watched');
  await mkdir(folder);
  store.state.settings.agent = {enabled: true, dailyBudget: 10};
  let day = 10;
  const now = () => new Date(2026, 2, day, 12);
  let dispatches = 0;
  let handoffs = 0;
  const workbench = new Workbench({
    store,
    now,
    execute: async () => {
      dispatches++;
      return options.execute ? options.execute() : {text: 'Example report.'};
    },
  });
  const task = await workbench.saveSchedule({
    name: 'Example task',
    prompt: 'Summarize the sample.',
    provider: 'codex',
    frequency: 'interval',
    intervalMinutes: 10,
    maxRuns: 2,
    delivery: 'desktop',
  });
  function makeAgent(profile) {
    const watches = [];
    const agent = new AgentTriggers({
      store: profile,
      clock: now,
      sourceState: options.sourceState,
      runTask(id, input) {
        handoffs++;
        return workbench.run(id, true, input);
      },
      watch(folder, options, callback) {
        const watcher = new VerifiedFolderWatch(folder, options, callback);
        watches.push(watcher);
        return watcher;
      },
    });
    agents.push({agent, watches});
    return {agent, watches};
  }
  const {agent, watches} = makeAgent(store);
  return {
    store, open, workbench, makeAgent, agent, watches,
    handoffs: () => handoffs,
    dispatches: () => dispatches,
    nextDay() { day++; },
    async saveTrigger(name) {
      return agent.saveTrigger({name, folder, taskId: task.id, filter: '*.txt'});
    },
    async shutdown() {
      const schedule = workbench.stop();
      const trigger = agent.close();
      await Promise.all([schedule, trigger]);
      await store.checkpoint();
    },
  };
}

function assertCancelledClaim(entry) {
  assert.equal(entry.status, 'cancelled');
  assert.equal(Boolean(entry.runStarted), false);
  assert.match(entry.reason, /closed before/i);
}

for (const journal of [false, true]) {
  const mode = journal ? 'journal' : 'snapshot';
  test(mode + ' quit keeps a delayed trigger save from registering a watcher',
    {timeout: 10_000}, async t => {
      const gate = hold();
      const f = await fixture(t, journal, {
        async writeState(file, chunks, receipt) {
          if (JSON.parse(chunks.join('')).agentTriggers?.length) {
            await gate.wait();
          }
          await durableReplace(file, chunks, receipt);
        },
      });
      const save = f.saveTrigger('Keep after restart');
      let saved;
      try {
        await reached(gate, save);
        await f.workbench.stop();
        await f.agent.close();
      } finally {
        gate.release();
        saved = await save;
      }
      assert.equal(f.watches.length, 0, 'Quit must prevent a new watcher registration.');
      f.agent.refresh();
      f.agent.start();
      assert.equal(f.watches.length, 0);
      assert.equal(await f.agent.handle(saved, ['stray.txt']), null);
      assert.equal(f.handoffs(), 0);

      await f.store.checkpoint();
      const reopened = await f.open();
      const fresh = f.makeAgent(reopened);
      fresh.agent.start();
      await fresh.watches[0].ready;
      assert.deepEqual(fresh.agent.view().watching, [saved.id]);
      assert.equal(reopened.state.agentInbox?.length ?? 0, 0);
      assert.equal(fresh.agent.runsToday(), 0);
    });

  test(mode + ' quit retires a claimed event before its held source check returns',
    {timeout: 10_000}, async t => {
      const gate = hold();
      let reads = 0;
      const f = await fixture(t, journal, {
        async sourceState() {
          if (++reads === 3) {
            await gate.wait();
            return [];
          }
          return sources;
        },
      });
      const trigger = await f.saveTrigger('Bound trigger');
      await f.watches[0].ready;
      const run = f.agent.handle(trigger, ['receipt.txt']);
      let checkpoint;
      try {
        await reached(gate, run);
        assert.equal(f.agent.runsToday(), 1);
        await f.shutdown();
        checkpoint = (await f.open()).state;
      } finally {
        gate.release();
        await run;
      }

      assertCancelledClaim(checkpoint.agentInbox[0]);
      const after = (await f.open()).state;
      assert.deepEqual(after.agentInbox, checkpoint.agentInbox);
      assert.deepEqual(after.agentUsage, checkpoint.agentUsage);
      assert.equal(checkpoint.agentUsage.started, 0);
      assert.deepEqual(after.agentTriggers, checkpoint.agentTriggers);
      assert.equal(after.agentTriggers[0].enabled, true);
      assert.equal(after.agentTriggers[0].needsSourceReview, undefined);
      assert.equal(f.watches[0].active, false);
      assert.equal(f.handoffs(), 0);
      assert.equal(f.dispatches(), 0);
    });

  test(mode + ' quit saves the cancellation after the in-flight claim write fails',
    {timeout: 10_000}, async t => {
      const gate = hold();
      const f = await fixture(t, journal, {
        async writeState(file, chunks, receipt) {
          if (JSON.parse(chunks.join('')).agentInbox?.[0]?.status === 'running') {
            await gate.wait();
            throw Object.assign(Error('Synthetic claim write interrupted.'), {code: 'EIO'});
          }
          await durableReplace(file, chunks, receipt);
        },
      });
      const trigger = await f.saveTrigger('Store write in flight');
      await f.watches[0].ready;
      const run = f.agent.handle(trigger, ['receipt.txt']);
      let close;
      try {
        await reached(gate, run);
        f.workbench.stop();
        close = f.agent.close();
        assert.equal(f.agent.close(), close, 'Quit owns one cancellation save.');
      } finally {
        gate.release();
        await Promise.allSettled([run, close]);
      }

      await close;
      await f.store.checkpoint();
      const saved = (await f.open()).state;
      assert.ok(saved.agentInbox?.[0], 'The failed claim write left no cancellation.');
      assertCancelledClaim(saved.agentInbox[0]);
      assert.equal(saved.agentUsage.started, 0);
      assert.deepEqual(await run, saved.agentInbox[0]);
      assert.equal(f.handoffs(), 0);
    });

  test(mode + ' quit returns only claims charged to the current usage bucket',
    {timeout: 10_000}, async t => {
      const yesterday = hold(), today = hold(), execution = hold();
      const holds = new Map();
      const f = await fixture(t, journal, {
        async sourceState(item) {
          const pending = holds.get(item.id);
          if (pending && ++pending.reads === 2) {
            await pending.gate.wait();
          }
          return sources;
        },
        async execute() {
          await execution.wait();
          return {text: 'Example report.'};
        },
      });
      const old = await f.saveTrigger('Previous day claim');
      const sent = await f.saveTrigger('Handed off');
      const recent = await f.saveTrigger('Current day claim');
      await Promise.all(f.watches.map(watcher => watcher.ready));
      holds.set(old.id, {gate: yesterday, reads: 0});
      holds.set(recent.id, {gate: today, reads: 0});
      const runs = [f.agent.handle(old, ['past.txt'])];
      let checkpoint;
      try {
        await reached(yesterday, runs[0]);
        f.nextDay();
        runs.push(f.agent.handle(sent, ['sent.txt']));
        await reached(execution, runs[1]);
        runs.push(f.agent.handle(recent, ['present.txt']));
        await reached(today, runs[2]);
        assert.equal(f.agent.runsToday(), 2);
        await f.shutdown();
        checkpoint = (await f.open()).state;
      } finally {
        yesterday.release();
        today.release();
        execution.release();
        await Promise.all(runs);
      }

      assert.equal(checkpoint.agentUsage.started, 1);
      const during = new Map(checkpoint.agentInbox.map(row => [row.triggerId, row]));
      assertCancelledClaim(during.get(old.id));
      assertCancelledClaim(during.get(recent.id));
      assert.equal(during.get(sent.id).status, 'running');
      const saved = (await f.open()).state;
      assert.equal(saved.agentUsage.started, 1);
      assert.deepEqual(saved.agentInbox.filter(row => row.triggerId !== sent.id),
        [during.get(recent.id), during.get(old.id)]);
      assert.equal(saved.agentInbox.find(row => row.triggerId === sent.id).status, 'ran');
      assert.equal(f.handoffs(), 1);
      assert.equal(f.dispatches(), 1);
    });
}
