import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { UsageTracker, parseAntigravityUsage, antigravityUsage, usageStale, ANTIGRAVITY_USAGE_INTERVAL_MS } from '../desktop/usage.mjs';
import { UsagePoller } from '../desktop/usage-poller.mjs';
import { usageBlocksSelection } from '../desktop/model-preferences.mjs';
import { AntigravityProvider } from '../desktop/provider-antigravity.mjs';

// Exact rows from `agy --print /usage` (Antigravity CLI 1.5.12), Nov 19 2026.
const FRESH = [
  'Gemini Models\tWeekly Limit Remaining\t100%\t2026-11-26T17:07:08Z',
  'Gemini Models\tFive Hour Limit Remaining\t100%\t2026-11-19T22:07:08Z',
  'Claude and GPT models\tWeekly Limit Remaining\t100%\t2026-11-26T18:21:33Z',
  'Claude and GPT models\tFive Hour Limit Remaining\t100%\t2026-11-19T23:21:33Z',
  'Gemini 4 Argon\tGemini 4 Argon Weekly Limit\t100%\t2026-11-26T18:21:33Z',
  ''
].join('\n');
const NOW = Date.parse('2026-11-19T18:30:00Z');
const withRemaining = (text, group, limit, value) => text.split('\n').map(line => line.startsWith(`${group}\t`) && line.includes(limit) ? line.replace(/\t\d+%\t/, `\t${value}%\t`) : line).join('\n');

test('Gemini usage rows become labelled windows with used percent and reset time', () => {
  const windows = parseAntigravityUsage(withRemaining(FRESH, 'Gemini Models', 'Five Hour', 23));
  assert.deepEqual(windows.map(item => item.label), ['Gemini · Weekly', 'Gemini · 5-hour session', 'Claude & GPT · Weekly', 'Claude & GPT · 5-hour session', 'Gemini 4 Argon · Weekly']);
  // The CLI reports what remains; Exomina stores what is used.
  assert.equal(windows[1].usedPercent, 77);
  assert.equal(windows[0].usedPercent, 0);
  assert.equal(windows[1].resetsAt, '2026-11-19T22:07:08.000Z');
  assert.deepEqual(windows.map(item => item.primary), [true, true, false, false, false]);
  assert.equal(new Set(windows.map(item => item.id)).size, 5);
  assert.deepEqual(parseAntigravityUsage('Fetching usage...\nnot a table'), []);
  assert.equal(antigravityUsage({ text: 'Please sign in first.' }), null);
});

test('a spent allowance blocks only the models it covers', () => {
  const entry = text => ({ ...antigravityUsage({ text, observedAt: new Date(NOW).toISOString() }) });
  const claudeSpent = entry(withRemaining(FRESH, 'Claude and GPT models', 'Weekly', 0));
  assert.equal(usageBlocksSelection(claudeSpent, { provider: 'antigravity', model: 'gemini-4-neon' }, NOW), false);
  assert.equal(usageBlocksSelection(claudeSpent, { provider: 'antigravity', model: 'auto' }, NOW), false);
  assert.equal(usageBlocksSelection(claudeSpent, { provider: 'antigravity', model: 'claude-opus-5-5' }, NOW), true);
  assert.equal(usageBlocksSelection(claudeSpent, { provider: 'antigravity', model: 'gpt-oss-120b-medium' }, NOW), true);
  assert.equal(claudeSpent.status, 'allowed_warning');

  const geminiSpent = entry(withRemaining(FRESH, 'Gemini Models', 'Five Hour', 0));
  assert.equal(geminiSpent.status, 'rejected');
  assert.equal(usageBlocksSelection(geminiSpent, { provider: 'antigravity', model: 'gemini-4-neon' }, NOW), true);
  assert.equal(usageBlocksSelection(geminiSpent, { provider: 'antigravity', model: 'auto' }, NOW), true);
  assert.equal(usageBlocksSelection(geminiSpent, { provider: 'antigravity', model: 'claude-sonnet-5-5' }, NOW), false);
  // Argon has its own limit; only that one is known to cover it.
  assert.equal(usageBlocksSelection(geminiSpent, { provider: 'antigravity', model: 'gemini-4-argon' }, NOW), false);
  const argonSpent = entry(withRemaining(FRESH, 'Gemini 4 Argon', 'Argon Weekly', 0));
  assert.equal(usageBlocksSelection(argonSpent, { provider: 'antigravity', model: 'gemini-4-argon' }, NOW), true);
  assert.equal(usageBlocksSelection(argonSpent, { provider: 'antigravity', model: 'gemini-4-neon' }, NOW), false);
});

test('Gemini figures stay current between the slower background reads', () => {
  const entry = antigravityUsage({ text: FRESH, observedAt: new Date(NOW).toISOString() });
  assert.equal(usageStale(entry, NOW + 4 * 60_000), false);
  assert.equal(usageStale(entry, NOW + ANTIGRAVITY_USAGE_INTERVAL_MS + 4 * 60_000), true);
});

test('Gemini background polls respect the interval and manual refresh is immediate', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  t.mock.method(performance, 'now', () => Date.now() - NOW);
  const tracker = new UsageTracker();
  let reads = 0;
  const poller = new UsagePoller({
    connected: id => id === 'antigravity',
    tracker,
    providers: {
      antigravityUsage: async () => {
        reads++;
        return { text: FRESH, observedAt: new Date().toISOString() };
      }
    }
  });
  t.after(() => poller.stop());

  const { antigravity } = await poller.refresh();
  assert.equal(reads, 1);
  assert.equal(antigravity.windows.length, 5);

  const early = ANTIGRAVITY_USAGE_INTERVAL_MS - 60_000;
  t.mock.timers.tick(early);
  await poller.refresh();
  assert.equal(reads, 1);
  await poller.refresh({ details: true });
  assert.equal(reads, 2);

  t.mock.timers.tick(early);
  await poller.refresh();
  assert.equal(reads, 2, 'manual refresh starts a new polling interval');
  t.mock.timers.tick(60_000);
  await poller.refresh();
  assert.equal(reads, 3);
});

test('a failed Gemini read keeps the last figures and also waits before retrying', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  t.mock.method(performance, 'now', () => Date.now() - NOW);
  const tracker = new UsageTracker();
  let reads = 0;
  let fail = false;
  const text = withRemaining(FRESH, 'Gemini Models', 'Five Hour', 23);
  const poller = new UsagePoller({
    connected: id => id === 'antigravity',
    tracker,
    providers: {
      antigravityUsage: async () => {
        reads++;
        if (fail) {
          throw new Error('Antigravity did not report usage.');
        }
        return { text, observedAt: new Date().toISOString() };
      }
    }
  });
  t.after(() => poller.stop());

  const { antigravity: ready } = await poller.refresh();
  assert.equal(ready.windows.length, 5);
  t.mock.timers.tick(ANTIGRAVITY_USAGE_INTERVAL_MS);
  fail = true;
  const { antigravity: failed } = await poller.refresh({ details: true });
  assert.equal(reads, 2);
  assert.equal(failed.fetchStatus, 'error');
  assert.equal(failed.updatedAt, ready.updatedAt);
  assert.deepEqual(failed.windows, ready.windows);

  fail = false;
  await poller.refresh();
  assert.equal(reads, 2, 'the failed attempt sets the next background read time');
  t.mock.timers.tick(ANTIGRAVITY_USAGE_INTERVAL_MS);
  const { antigravity: recovered } = await poller.refresh();
  assert.equal(reads, 3);
  assert.equal(recovered.fetchStatus, 'ready');
});

test('the snapshot drops the Gemini session window at its reported reset', t => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const tracker = new UsageTracker();
  const { windows } = tracker.update('antigravity', {
    text: FRESH,
    observedAt: new Date().toISOString()
  });
  const session = windows.find(item => item.label === 'Gemini · 5-hour session');
  assert.ok(session);

  t.mock.timers.setTime(Date.parse(session.resetsAt) - 1);
  assert.deepEqual(tracker.snapshot().antigravity.windows, windows);
  t.mock.timers.tick(1);
  const remaining = windows.filter(item => item !== session);
  assert.deepEqual(tracker.snapshot().antigravity.windows, remaining);
});

test('the adapter reads usage with `--print /usage` and reports a failed read', async t => {
  const calls = [];
  let output = { code: 0, stdout: FRESH };
  const manager = { dataDir: 'unused', prepare: async () => {}, environment: () => ({}), stopChild() {}, emit() {} };
  const provider = new AntigravityProvider(manager, { executablePath: process.execPath, spawnImpl: (exe, args) => {
    calls.push(args);
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    setImmediate(() => { child.stdout.end(output.stdout || ''); child.stderr.end(output.stderr || ''); child.emit('close', output.code); });
    return child;
  } });
  provider.profile = async () => process.cwd();
  provider.environment = async () => ({});
  t.after(() => provider.close());
  const result = await provider.usage();
  assert.deepEqual(calls[0].slice(-2), ['--print', '/usage']);
  assert.equal(result.text, FRESH);
  assert.ok(Number.isFinite(Date.parse(result.observedAt)));
  output = { code: 1, stdout: '', stderr: 'You are not signed in.' };
  await assert.rejects(provider.usage(), /signed in|sign in/i);
});
