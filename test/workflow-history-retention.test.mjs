import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../desktop/store.mjs';
import {Workbench} from '../desktop/workbench.mjs';

const limit = 200;
const now = () => new Date('2031-03-12T08:30:00Z');
const report = 'Synthetic result: Δ = 31.';

function ledger(count, unfinished = index => index === 0 || index === 198) {
  return Array.from({length: count}, (_, index) => {
    const unresolved = unfinished(index);
    const text = `Saved sample ${index}: π`;
    const at = new Date(+now() - (count - index) * 60_000).toISOString();
    return {
      id: `run-${index}`, taskId: `earlier-${index}`, name: `Sample ${index}`,
      status: unresolved ? 'ready' : 'complete',
      startedAt: at, events: [{at, type: 'artifact_recorded'}],
      delivery: unresolved
        ? {channel: 'discord', recipient: 'unconnected-fixture', status: 'unknown'}
        : {channel: 'desktop', recipient: '', status: 'not_required'},
      artifact: {
        text, bytes: Buffer.byteLength(text),
        sha256: createHash('sha256').update(text).digest('hex')
      }
    };
  });
}

async function fixture(t, journal, rows) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'workflow-history-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const reopen = async () => {
    const store = new Store(dir, {journal});
    await store.init();
    return store;
  };
  const store = await reopen();
  let executions = 0;
  const work = new Workbench({
    store, now,
    execute: async () => {
      executions++;
      return {text: report, conversationId: 'result-fixture'};
    },
    deliver: () => assert.fail('Retention must never dispatch a saved report')
  });
  const task = await work.saveSchedule({
    name: 'New sample', prompt: 'Produce the synthetic result.',
    provider: 'codex', frequency: 'daily', time: '09:00', enabled: false
  });
  store.state.workflowRuns = rows;
  await store.save();
  return {store, work, task, reopen, executions: () => executions};
}

for (const journal of [false, true]) {
  const mode = journal ? 'journal' : 'snapshot';

  for (const count of [limit, limit + 3]) {
    test(`${mode}: opening a slot in ${count} runs keeps recent and unfinished rows`, async t => {
      const rows = ledger(count);
      const retained = structuredClone([rows[0], ...rows.slice(count - limit + 2)]);
      const f = await fixture(t, journal, rows);
      const result = await f.work.run(f.task.id, true);
      const actual = f.work.view().workflowRuns;
      assert.equal(f.executions(), 1);
      assert.equal(result.status, 'complete');
      assert.equal(actual.length, limit);
      assert.deepEqual(actual.slice(0, -1), retained);
      assert.equal(actual.at(-1).id, result.workflowId);
      assert.equal(actual.at(-1).artifact.text, report);
      const reopened = await f.reopen();
      assert.ok(!reopened.recovery);
      assert.deepEqual(reopened.state.workflowRuns, actual);
    });
  }

  for (const count of [limit, limit + 1]) {
    test(`${mode}: ${count} rows with no space to evict refuse a start`, async t => {
      const rows = ledger(count, index => count === limit || index !== 1);
      const expected = structuredClone(rows);
      const f = await fixture(t, journal, rows);
      const {completedWrites} = f.store;
      await assert.rejects(f.work.run(f.task.id, true), /Resolve unfinished workflow runs/);
      assert.equal(f.executions(), 0);
      assert.equal(f.task.last, undefined);
      assert.equal(f.store.completedWrites, completedWrites);
      assert.deepEqual(f.work.view().workflowRuns, expected);
      assert.deepEqual((await f.reopen()).state.workflowRuns, expected);
    });
  }
}
