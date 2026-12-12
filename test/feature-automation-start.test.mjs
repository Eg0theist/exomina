import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { FeatureSandbox } from '../desktop/feature-sandbox.mjs';
import { temporaryDirectory } from './support/temporary-directory.mjs';

const id = 'synthetic-automation';
const automation = 'poll';
const startTime = new Date(2030, 5, 10, 9).getTime();
const pending = new Promise(() => {});

async function fixture(t) {
  const root = await temporaryDirectory(t, 'exomina-automation-start-');
  const record = {
    enabled: true, generation: 'fixture',
    manifest: { id, app: { automations: [{ id: automation, every: 60 }] } },
  };
  const packages = {
    record: key => key === id ? record : undefined,
    dataDirectory: () => root,
    enabledApps: () => record.enabled ? [record] : [],
  };
  let now = startTime;
  function open(logic) {
    const runtime = new FeatureSandbox({ packages, now: () => now });
    if (logic) {
      runtime.logic = logic;
    }
    return runtime;
  }
  return {
    open,
    async saved(runtime) {
      return JSON.parse(await readFile(runtime.hostFile(id), 'utf8'));
    },
    advance(ms) {
      now += ms;
    },
  };
}

test('a scheduled automation saves its claim before dispatch and suppresses cold replay',
  { timeout: 5000 }, async t => {
    const f = await fixture(t);
    let claimAtDispatch;
    const first = f.open({
      invoke() {
        claimAtDispatch = f.saved(first);
        return pending;
      },
    });
    await first.setAutomation(id, automation, 'on');
    await first.tick();
    const saved = await claimAtDispatch;

    // A fresh runtime sees only the acknowledged file. The first one makes no
    // further writes, which models losing it before the logic reply arrives.
    const times = [];
    const reopened = f.open({
      invoke(_id, _kind, _name, args) {
        times.push(args.at);
        return pending;
      },
    });
    const cold = await reopened.hostView(id);
    await reopened.tick();
    assert.deepEqual({
      claimedAt: saved?.automations.poll.lastRun,
      charged: saved?.usage.runs,
      coldStatus: cold.automations.poll.lastStatus,
      running: cold.automations.poll.running,
      starts: times,
    }, {
      claimedAt: startTime, charged: 1, coldStatus: 'interrupted',
      running: false, starts: [],
    });
    assert.match(cold.automations.poll.lastError, /result could not be confirmed/i);

    f.advance(60 * 60_000);
    await Promise.all([reopened.tick(), reopened.tick()]);
    assert.deepEqual(times, [new Date(startTime + 60 * 60_000).toISOString()]);
    assert.equal((await f.saved(reopened)).usage.runs, 2);
  });

test('Run Now rejects unavailable or busy logic without charging a second start',
  { timeout: 5000 }, async t => {
    const f = await fixture(t);
    const runtime = f.open();
    await assert.rejects(runtime.setAutomation(id, automation, 'run'), /unavailable/);
    let invocations = 0;
    runtime.logic = { invoke() { invocations++; return pending; } };
    const start = await runtime.setAutomation(id, automation, 'run');
    assert.equal(start.automations.poll.running, true);
    await assert.rejects(runtime.setAutomation(id, automation, 'run'), /already running/);
    assert.equal(invocations, 1);
    assert.equal((await f.saved(runtime)).usage.runs, 1);
  });

test('a rejected Run Now claim leaves its invocation and quota available for retry',
  { timeout: 5000 }, async t => {
    const f = await fixture(t);
    let invocations = 0;
    const runtime = f.open({ invoke() { invocations++; return pending; } });
    await runtime.setAutomation(id, automation, 'on');
    const before = await f.saved(runtime);
    const staging = t.mock.method(runtime, 'atomic', async () => {
      throw Error('Synthetic claim write failed');
    });
    try {
      await assert.rejects(runtime.setAutomation(id, automation, 'run'), /claim write failed/);
      assert.equal(invocations, 0);
      assert.deepEqual(await f.saved(runtime), before);
      assert.equal((await runtime.hostView(id)).usage.runs, 0);
    } finally {
      staging.mock.restore();
    }
    const start = await runtime.setAutomation(id, automation, 'run');
    assert.equal(start.automations.poll.running, true);
    assert.equal(invocations, 1);
    assert.equal((await f.saved(runtime)).usage.runs, 1);
  });

test('Stop before a start claim is committed prevents invocation and preserves Off',
  { timeout: 5000 }, async t => {
    const f = await fixture(t);
    let invocations = 0, restarts = 0;
    const runtime = f.open({
      invoke() {
        invocations++;
        return pending;
      },
      restart() {
        restarts++;
      },
    });
    await runtime.setAutomation(id, automation, 'on');
    const staged = Promise.withResolvers();
    const release = Promise.withResolvers();
    const atomic = runtime.atomic.bind(runtime);
    let firstWrite = true;
    t.mock.method(runtime, 'atomic', async (...args) => {
      if (firstWrite) {
        firstWrite = false;
        staged.resolve();
        await release.promise;
      }
      return atomic(...args);
    });
    const starting = runtime.setAutomation(id, automation, 'run').then(
      () => ({ started: true }), error => ({ error: error.message }),
    );
    await staged.promise;
    const stopping = runtime.setAutomation(id, automation, 'stop');
    release.resolve();
    const stopped = await stopping;
    assert.match((await starting).error || '', /stopped before it could start/i);
    assert.equal(stopped.automations.poll.enabled, false);
    assert.equal(stopped.automations.poll.running, false);
    assert.equal(invocations, 0);
    assert.equal(restarts, 0);
    assert.equal((await f.saved(runtime)).usage.runs, 0);
  });
