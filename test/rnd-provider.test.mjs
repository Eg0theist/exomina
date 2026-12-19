import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { Rnd, rndSpec, rndUsageGate, shouldRefreshRndUsage } from '../desktop/rnd.mjs';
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

test('shouldRefreshRndUsage refreshes cached, errored, refreshing, stale, due, or expired-reset Antigravity usage and reuses fresh ready readings', () => {
  const fresh = {
    provider: 'antigravity',
    fetchStatus: 'ready',
    stale: false,
    staleAfterMs: 8 * 60_000,
    updatedAt: new Date(epoch - 60_000).toISOString(),
    windows: [
      { id: 'gemini-models:weekly', label: 'Gemini · Weekly', usedPercent: 53, resetsAt: new Date(epoch + 3 * hour).toISOString(), modelScope: ['gemini'], primary: true },
      { id: 'gemini-models:5h', label: 'Gemini · 5-hour session', usedPercent: 19, resetsAt: new Date(epoch + hour).toISOString(), modelScope: ['gemini'], primary: true },
    ],
  };
  assert.equal(shouldRefreshRndUsage('antigravity', fresh, { antigravityDue: false, now: epoch }), false);
  assert.equal(shouldRefreshRndUsage('antigravity', null, { antigravityDue: false, now: epoch }), true);
  assert.equal(shouldRefreshRndUsage('antigravity', { ...fresh, fetchStatus: 'cached' }, { antigravityDue: false, now: epoch }), true);
  assert.equal(shouldRefreshRndUsage('antigravity', { ...fresh, fetchStatus: 'error' }, { antigravityDue: false, now: epoch }), true);
  assert.equal(shouldRefreshRndUsage('antigravity', { ...fresh, fetchStatus: 'refreshing' }, { antigravityDue: false, now: epoch }), true);
  assert.equal(shouldRefreshRndUsage('antigravity', { ...fresh, stale: true }, { antigravityDue: false, now: epoch }), true);
  assert.equal(shouldRefreshRndUsage('antigravity', fresh, { antigravityDue: true, now: epoch }), true);
  assert.equal(shouldRefreshRndUsage('antigravity', { ...fresh, updatedAt: new Date(epoch - 9 * 60_000).toISOString() }, { antigravityDue: false, now: epoch }), true);
  assert.equal(shouldRefreshRndUsage('antigravity', {
    ...fresh,
    windows: [{ ...fresh.windows[0], resetsAt: new Date(epoch - 1000).toISOString() }],
  }, { antigravityDue: false, now: epoch }), true);
  assert.equal(shouldRefreshRndUsage('codex', fresh, { antigravityDue: false, now: epoch }), true);
});

test('rndUsageGate scopes Antigravity windows by model family and allows untouched 0% rolling windows with resetsAt:null', async () => {
  const liveAntigravity = {
    provider: 'antigravity',
    plan: null,
    status: 'allowed',
    fetchStatus: 'ready',
    staleAfterMs: 8 * 60_000,
    updatedAt: new Date(epoch - 60_000).toISOString(),
    windows: [
      { id: 'gemini-models:weekly', label: 'Gemini · Weekly', usedPercent: 53, resetsAt: new Date(epoch + 3 * hour).toISOString(), modelScope: ['gemini'], primary: true },
      { id: 'gemini-models:5h', label: 'Gemini · 5-hour session', usedPercent: 19, resetsAt: new Date(epoch + hour).toISOString(), modelScope: ['gemini'], primary: true },
      { id: 'claude-and-gpt-models:weekly', label: 'Claude & GPT · Weekly', usedPercent: 0, resetsAt: null, modelScope: ['claude', 'gpt'], primary: false },
      { id: 'claude-and-gpt-models:5h', label: 'Claude & GPT · 5-hour session', usedPercent: 0, resetsAt: null, modelScope: ['claude', 'gpt'], primary: false },
    ],
  };

  // Gemini Neon ignores untouched or exhausted Claude & GPT windows, while enforcing Gemini reserves.
  const neonSpec = rndSpec({ name: 'Scout', objective: 'Scout', sourceFolder: 'C:/src', provider: 'antigravity', model: 'gemini-4-neon', reservePercent: 10 });
  const neonGate = rndUsageGate(liveAntigravity, neonSpec, epoch);
  assert.equal(neonGate.allowed, true);
  assert.deepEqual(neonGate.windows.map(w => w.id), ['gemini-models:weekly', 'gemini-models:5h']);

  const claudeExhausted = {
    ...liveAntigravity,
    windows: liveAntigravity.windows.map(w => w.id.startsWith('claude-') ? { ...w, usedPercent: 100, resetsAt: new Date(epoch + hour).toISOString() } : w),
  };
  assert.equal(rndUsageGate(claudeExhausted, neonSpec, epoch).allowed, true);

  const geminiAtReserve = {
    ...liveAntigravity,
    windows: liveAntigravity.windows.map(w => w.id === 'gemini-models:weekly' ? { ...w, usedPercent: 90 } : w),
  };
  assert.equal(rndUsageGate(geminiAtReserve, neonSpec, epoch).allowed, false);

  // Auto checks primary Gemini windows only.
  const autoSpec = rndSpec({ name: 'Auto', objective: 'Auto', sourceFolder: 'C:/src', provider: 'antigravity', model: 'auto', reservePercent: 10 });
  assert.equal(rndUsageGate(liveAntigravity, autoSpec, epoch).allowed, true);

  // Claude on Antigravity checks only Claude & GPT windows, allowing untouched 0% resetsAt:null even if primary Gemini is rejected.
  const claudeSpec = rndSpec({ name: 'Claude AG', objective: 'Work', sourceFolder: 'C:/src', provider: 'antigravity', model: 'claude-opus-5-5', reservePercent: 10 });
  const geminiRejected = {
    ...liveAntigravity,
    status: 'rejected',
    windows: liveAntigravity.windows.map(w => w.id === 'gemini-models:5h' ? { ...w, usedPercent: 100 } : w),
  };
  const claudeGate = rndUsageGate(geminiRejected, claudeSpec, epoch);
  assert.equal(claudeGate.allowed, true);
  assert.deepEqual(claudeGate.windows.map(w => w.id), ['claude-and-gpt-models:weekly', 'claude-and-gpt-models:5h']);
  assert.equal(claudeGate.windows[0].resetsAt, null);

  // Non-zero usage with missing reset time or malformed reset string still fails closed.
  const missingResetWithUsage = {
    ...liveAntigravity,
    windows: liveAntigravity.windows.map(w => w.id === 'claude-and-gpt-models:5h' ? { ...w, usedPercent: 5, resetsAt: null } : w),
  };
  assert.equal(rndUsageGate(missingResetWithUsage, claudeSpec, epoch).allowed, false);
  const badResetString = {
    ...liveAntigravity,
    windows: liveAntigravity.windows.map(w => w.id === 'claude-and-gpt-models:5h' ? { ...w, usedPercent: 0, resetsAt: 'tomorrow' } : w),
  };
  assert.equal(rndUsageGate(badResetString, claudeSpec, epoch).allowed, false);

  // Unrecognized Antigravity model family fails closed when scoped windows are present.
  const unknownSpec = rndSpec({ name: 'Unknown', objective: 'Work', sourceFolder: 'C:/src', provider: 'antigravity', model: 'mystery-model', reservePercent: 10 });
  assert.equal(rndUsageGate(liveAntigravity, unknownSpec, epoch).allowed, false);

  // Overnight session with untouched Antigravity resetsAt:null succeeds without NaN/RangeError.
  const f = fixture('antigravity', { usage: () => liveAntigravity });
  const p = await f.save({ model: 'claude-opus-5-5', continuous: false });
  await f.rnd.overnight(p.id, 6);
  assert.equal(p.enabled, true);
  assert.equal(Date.parse(p.overnight.until), epoch + 6 * hour);
});

test('non-continuous R&D retries usage-unavailable waits in 1 minute and notifyUsage wakes waiting briefs when fresh eligible usage arrives', async () => {
  let entry = null;
  let woke = 0;
  const f = fixture('antigravity', { usage: () => entry });
  f.rnd.timers = {
    setTimeout(fn, ms) { if (ms === 0) woke++; return { fn, ms }; },
    setInterval: () => ({}),
    clearTimeout() {},
    clearInterval() {},
  };
  f.rnd.start();
  const program = await f.save({ continuous: false, intervalMinutes: 180, model: 'gemini-4-neon', reservePercent: 10 });
  await f.rnd.toggle(program.id, true);
  await f.tick();

  assert.equal(f.executions.length, 0);
  assert.equal(program.status, 'waiting');
  assert.match(program.reason, /Fresh subscription/);
  // Must retry in 1 minute, not 180 minutes!
  assert.equal(Date.parse(program.nextRunAt), epoch + 60_000);

  // Even a persisted multi-hour nextRunAt wakes as soon as fresh eligible usage arrives.
  program.nextRunAt = new Date(epoch + 150 * 60_000).toISOString();
  const blockedEntry = {
    provider: 'antigravity',
    fetchStatus: 'ready',
    staleAfterMs: 8 * 60_000,
    updatedAt: new Date(epoch).toISOString(),
    windows: [{ id: 'gemini-models:weekly', label: 'Gemini · Weekly', usedPercent: 95, resetsAt: new Date(epoch + 3 * hour).toISOString(), modelScope: ['gemini'], primary: true }],
  };
  assert.equal(f.rnd.notifyUsage({ antigravity: blockedEntry }), false);
  assert.equal(woke, 0);

  const readyEntry = {
    provider: 'antigravity',
    fetchStatus: 'ready',
    staleAfterMs: 8 * 60_000,
    updatedAt: new Date(epoch).toISOString(),
    windows: [{ id: 'gemini-models:weekly', label: 'Gemini · Weekly', usedPercent: 53, resetsAt: new Date(epoch + 3 * hour).toISOString(), modelScope: ['gemini'], primary: true }],
  };
  assert.equal(f.rnd.notifyUsage({ antigravity: readyEntry }), true);
  assert.equal(Date.parse(program.nextRunAt), epoch);
  assert.equal(woke, 1);

  // Normal between-steps rest for a completed non-continuous brief is never cut short by notifyUsage.
  entry = readyEntry;
  await f.tick();
  assert.equal(f.executions.length, 1);
  const normalNext = Date.parse(program.nextRunAt);
  assert.equal(normalNext, epoch + 180 * 60_000);
  assert.equal(f.rnd.notifyUsage({ antigravity: readyEntry }), false);
  assert.equal(Date.parse(program.nextRunAt), normalNext);

  // Failure backoff mentioning "allowance is checked again first" must not be cut short by notifyUsage.
  program.steps.push({ id: 'failed-1', status: 'failed', error: 'Transient' });
  program.reason = 'Step failed: Transient. Retrying other work in 5 minute(s); allowance is checked again first.';
  program.nextRunAt = new Date(epoch + 5 * 60_000).toISOString();
  assert.equal(f.rnd.notifyUsage({ antigravity: readyEntry }), false);
  assert.equal(Date.parse(program.nextRunAt), epoch + 5 * 60_000);

  const mainSource = readFileSync(new URL('../desktop/main.mjs', import.meta.url), 'utf8');
  assert.match(mainSource, /shouldRefreshRndUsage\(/);
  assert.match(mainSource, /rnd\?\.notifyUsage\(/);
});
