import { ANTIGRAVITY_USAGE_INTERVAL_MS } from './usage.mjs';

export const USAGE_REFRESH_MS = 60_000;

/** Metadata only. Each account refreshes independently; concurrent triggers share a request. */
export class UsagePoller {
  constructor({ providers, tracker, connected, interval = USAGE_REFRESH_MS, timers = globalThis }) {
    Object.assign(this, { providers, tracker, connected, interval, timers });
    this.pending = new Map();
    this.stopped = false;
  }
  start() {
    if (this.timer || this.stopped) return;
    this.refresh();
    this.timer = this.timers.setInterval(() => this.refresh(), this.interval);
    this.timer?.unref?.();
  }
  /** details also reads per-credit reset details (expiry); background polls skip that lookup. */
  async refresh({ details = false, focus = false } = {}) {
    if (this.stopped) return this.tracker.snapshot();
    const reads = { 'muse-code': 'museUsage', antigravity: 'antigravityUsage' };
    const now = Date.now();
    const ids = ['claude', 'codex', 'muse-code', 'antigravity'].filter(id => {
      if (!this.connected(id) || (reads[id] && typeof this.providers[reads[id]] !== 'function')) {
        return false;
      }
      if (id === 'antigravity') {
        return details || this.antigravityDue();
      }
      if (!focus || details) {
        return true;
      }
      // A focus event only fills gaps between regular readings.
      const entry = this.tracker.entries[id];
      if (entry?.fetchStatus !== 'ready' || entry.stale === true || !entry.windows.length) {
        return true;
      }
      const updatedAt = Date.parse(entry.updatedAt);
      const age = now - updatedAt;
      return !(age >= 0 && age < this.interval) || entry.windows.some(window => {
        const reset = Date.parse(window.resetsAt);
        return updatedAt < reset && reset <= now;
      });
    });
    await Promise.allSettled(ids.map(id => this.refreshProvider(id, { details: details && id === 'codex' })));
    return this.tracker.snapshot();
  }
  /** Leave five seconds of slack for the minute-based background timer. */
  antigravityDue() {
    return this.tracker.antigravityReadAge() >= ANTIGRAVITY_USAGE_INTERVAL_MS - 5_000;
  }
  refreshProvider(id, { details = false, live = false } = {}) {
    if (!['codex','claude','antigravity','muse-code'].includes(id)) return Promise.resolve();
    live = live && id === 'muse-code';
    if (this.stopped) return Promise.resolve();
    details = details && id === 'codex';
    const pending = this.pending.get(id);
    // A detailed read satisfies a background trigger too. A live observation or
    // sign-out retires the old read even if its provider promise has not settled.
    if (pending && pending.token === this.tracker.observation(id)
        && (!live || pending.live) && (!details || pending.details)) {
      return pending.task;
    }
    const record = { details, live, token: null, task: null };
    const current = () => !this.stopped && this.connected(id)
      && this.pending.get(id) === record && this.tracker.observation(id) === record.token;
    record.task = Promise.resolve()
      .then(() => {
        if (this.stopped) {
          return;
        }
        if (id === 'antigravity') {
          return this.providers.antigravityUsage();
        }
        const options = { publish: false, ...(details ? { details: true } : {}) };
        if (id === 'claude') {
          return this.providers.claudeUsage(options);
        }
        if (id === 'muse-code') {
          return this.providers.museUsage(live ? {...options,live:true} : options);
        }
        return this.providers.codexUsage(options);
      })
      .then(raw => {
        if (current()) {
          this.tracker.update(id, raw);
        }
      })
      .catch(error => {
        if (current()) {
          this.tracker.failed(id, error);
        }
      })
      .finally(() => {
        if (this.pending.get(id) !== record) {
          return;
        }
        this.pending.delete(id);
        // A partial observation can update metadata while retaining old figures.
        // Once the last read finishes, those figures can no longer be refreshing.
        const refreshing = this.tracker.entries[id]?.fetchStatus === 'refreshing';
        if (refreshing && !this.stopped && this.connected(id)) {
          this.tracker.failed(id, new Error('The provider did not return usage percentages.'));
        }
      });
    this.pending.set(id, record);
    // refreshing returns its own token, not one installed by a synchronous
    // observer during publication. Such an observation supersedes this read.
    record.token = this.tracker.refreshing(id);
    return record.task;
  }
  stop() {
    this.stopped = true;
    if (this.timer) this.timers.clearInterval(this.timer);
    this.timer = null;
  }
}
