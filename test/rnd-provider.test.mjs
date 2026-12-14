import assert from 'node:assert/strict';
import test from 'node:test';
import { Rnd, rndSpec, rndUsageGate } from '../desktop/rnd.mjs';
import { rndProviderMode } from '../desktop/rnd-provider.mjs';

const hour = 60 * 60 * 1000;
const epoch = Date.parse('2026-11-09T12:00:00Z');
const pin = 'a'.repeat(64);
const reserveProviders = ['codex', 'claude', 'antigravity', 'muse-code'];
const apiProviders = ['openai-api', 'anthropic-api', 'gemini', 'xai', 'custom-api'];

function reading(now, usedPercent = 10) {
  return {
    fetchStatus: 'ready',
    updatedAt: new Date(now).toISOString(),
    windows: [{
      id: 'session',
      label: 'Session',
      usedPercent,
      resetsAt: new Date(now + 4 * hour).toISOString(),
    }],
  };
}

function fixture(provider, { usage = () => null, prepare = () => {} } = {}) {
  let now = epoch;
  let saves = 0;
  let connection = {
    id: provider,
    connected: true,
    available: true,
    supportsTools: true,
    model: 'test-ai',
    baseUrl: 'http://localhost:5000/v1',
    local: true,
    rndConnectionId: pin,
  };
  const refreshes = [];
  const executions = [];
  const preparations = [];
  const store = { state: {}, save: async () => { saves++; } };
  const rnd = new Rnd({
    store,
    now: () => now,
    timers: {
      setTimeout: () => ({}),
      setInterval: () => ({}),
      clearTimeout() {},
      clearInterval() {},
    },
    connection: id => id === provider ? connection : null,
    refreshUsage: async id => {
      refreshes.push(id);
      return usage(now);
    },
    prepare: async brief => {
      preparations.push(brief);
      await prepare();
      return { workspace: 'C:/synthetic/candidate' };
    },
    execute: async brief => {
      executions.push(brief);
      return { text: 'Synthetic checkpoint retained.', savePoint: true };
    },
  });
  const input = {
    name: 'Synthetic project',
    objective: 'Check the synthetic project.',
    sourceFolder: 'C:/synthetic/source',
    provider,
    continuous: true,
    maxCyclesPerDay: 1,
    reservePercent: 30,
    ...(provider === 'custom-api' && { model: 'test-ai', connectionId: pin }),
  };
  return {
    rnd, input, executions, refreshes, preparations,
    saveCount: () => saves,
    advance: ms => { now += ms; },
    changeConnection: patch => { connection = { ...connection, ...patch }; },
    async save(patch) {
      await rnd.save({ ...input, ...patch });
      return rnd.programs()[0];
    },
    async tick() {
      await rnd.tick();
      await rnd.pending;
    },
    async manual(id) {
      await rnd.run(id, true);
      await rnd.pending;
    },
  };
}

function assertNoQuota(f, program) {
  assert.deepEqual(f.refreshes, []);
  assert.ok(program.steps.every(step =>
    !step.usageBefore?.windows?.length && !step.usageAfter?.windows?.length));
}

test('R&D classifies subscriptions, Grok CLI, and API providers', () => {
  for (const id of reserveProviders) assert.equal(rndProviderMode(id), 'reserve', id);
  assert.equal(rndProviderMode('grok'), 'steps');
  for (const id of apiProviders) assert.equal(rndProviderMode(id), 'api', id);
});

for (const provider of reserveProviders) {
  test(`${provider} requires reported subscription usage above its reserve`, async () => {
    let entry = null;
    const f = fixture(provider, { usage: () => entry });
    const spec = rndSpec(f.input);
    const program = await f.save();

    for (const blocked of [
      null,
      { ...reading(epoch), fetchStatus: 'disabled' },
      { ...reading(epoch), ordinaryUsageAllowed: false },
      reading(epoch, 70),
    ]) {
      entry = blocked;
      assert.equal(rndUsageGate(entry, spec, epoch).allowed, false);
      await f.manual(program.id);
      assert.equal(f.executions.length, 0);
      assert.equal(f.preparations.length, 0);
    }
    assert.deepEqual(f.refreshes, Array(4).fill(provider));

    entry = reading(epoch);
    assert.equal(rndUsageGate(entry, spec, epoch).allowed, true);
    await f.rnd.toggle(program.id, true);
    await f.tick();
    await f.tick();
    assert.equal(f.executions.length, 2);
    assert.equal(program.dailyCount, 2);
    assert.deepEqual(program.steps.at(-1).usageBefore.windows.map(w => w.remainingPercent), [90]);
  });
}

for (const provider of ['grok', 'custom-api']) {
  test(`${provider} shares the hard daily limit across continuous and manual work`, async () => {
    const f = fixture(provider);
    const program = await f.save({ maxCyclesPerDay: 2 });
    await f.rnd.toggle(program.id, true);

    await f.tick();
    assert.equal(f.executions.length, 1);
    await f.manual(program.id);
    assert.equal(f.executions.length, 2);
    await f.tick();
    await f.manual(program.id);
    assert.equal(f.executions.length, 2);
    assert.equal(program.dailyCount, 2);

    f.advance(24 * hour);
    await f.tick();
    assert.equal(f.executions.length, 3);
    assert.equal(program.dailyCount, 1);
    assertNoQuota(f, program);
  });

  test(`${provider} uses an eight-hour overnight window and keeps the daily cap`, async () => {
    const f = fixture(provider);
    const program = await f.save();
    await f.rnd.overnight(program.id, 8);
    assert.equal(Date.parse(program.overnight.until), epoch + 8 * hour);

    await f.tick();
    assert.equal(f.executions.length, 1);
    f.advance(4 * hour);
    await f.tick();
    await f.manual(program.id);
    assert.equal(f.executions.length, 1);
    assert.equal(program.dailyCount, 1);

    f.advance(4 * hour);
    await f.tick();
    assert.equal(program.overnight, undefined);
    assert.equal(program.enabled, false);
    assert.equal(f.executions.length, 1);
    assertNoQuota(f, program);
  });
}

for (const [label, connection, brief] of [
  ['local without paid consent', {}, { allowPaidApi: false }],
  ['remote with explicit paid consent', {
    local: false,
    baseUrl: 'https://provider.invalid/v1',
  }, { allowPaidApi: true }],
]) {
  test(`custom API runs the pinned model ${label}`, async () => {
    const f = fixture('custom-api');
    f.changeConnection(connection);
    const program = await f.save(brief);
    await f.manual(program.id);
    assert.equal(f.executions.length, 1);
    assert.equal(f.executions[0].model, 'test-ai');
    assert.equal(f.executions[0].connectionId, pin);
    assertNoQuota(f, program);
  });
}

const invalidApiCases = [
  ['missing pin', {}, { connectionId: undefined }],
  ['disabled tools', { supportsTools: false }, {}],
  ['changed endpoint identity', {
    baseUrl: 'http://localhost:5001/v1',
    rndConnectionId: 'b'.repeat(64),
  }, {}],
  ['wrong model', {}, { model: 'another-ai' }],
  ['missing remote consent', {
    local: false,
    baseUrl: 'https://provider.invalid/v1',
  }, { allowPaidApi: undefined }],
];

for (const [label, connection, brief] of invalidApiCases) {
  test(`custom API rejects a brief update for ${label} without changing saved state`, async () => {
    const f = fixture('custom-api');
    const program = await f.save();
    const before = structuredClone(f.rnd.programs());
    const saves = f.saveCount();
    f.changeConnection(connection);

    await assert.rejects(() => f.save({ id: program.id, name: 'Invalid edit', ...brief }));
    assert.deepEqual(f.rnd.programs(), before);
    assert.equal(f.saveCount(), saves);
    assert.equal(f.executions.length, 0);
  });

  test(`custom API scheduler fails closed for a saved brief with ${label}`, async () => {
    const f = fixture('custom-api');
    const program = await f.save();
    await f.rnd.toggle(program.id, true);
    // Simulate older saved data or a live connection change after enabling.
    Object.assign(program, brief);
    f.changeConnection(connection);

    await f.tick();
    assert.equal(f.executions.length, 0);
    assertNoQuota(f, program);
  });
}

test('custom API rechecks the endpoint identity after candidate preparation', async () => {
  const f = fixture('custom-api', {
    prepare: () => f.changeConnection({
      baseUrl: 'http://localhost:5001/v1',
      rndConnectionId: 'b'.repeat(64),
    }),
  });
  const program = await f.save();

  await f.manual(program.id);
  assert.equal(f.preparations.length, 1);
  assert.equal(f.executions.length, 0);
  assertNoQuota(f, program);
});
