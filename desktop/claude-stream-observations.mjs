/** Metadata from this host invocation's top-level Claude stream only.
 * Message IDs stay in memory for deduplication; no IDs or content are saved.
 * These observations cannot establish API-call coverage, billing or allowance.
 */
export const CLAUDE_STREAM_LIMITS = Object.freeze({ rows: 32, identities: 4096, idLength: 200 });
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const counters = ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'output_tokens'];
const combinedInput = raw => {
  const values = counters.slice(0, 3).map(key => count(raw[key]));
  return values.every(value => value !== null) ? count(values.reduce((sum, value) => sum + value, 0)) : null;
};

/** Bounded whitelisted projection for both saved activity and the renderer.
 * Unknown formats or inconsistent ordering are not displayed as observations.
 */
export function claudeStreamObservationsView(value) {
  if (!object(value) || value.format !== 1 || count(value.observed) === null || value.observed > CLAUDE_STREAM_LIMITS.identities
      || !Array.isArray(value.rows) || typeof value.limitReached !== 'boolean' || typeof value.unidentifiedStartObserved !== 'boolean'
      || value.limitReached && value.observed !== CLAUDE_STREAM_LIMITS.identities) return null;
  const rows = [];
  let previous = 0;
  for (const row of value.rows.slice(-CLAUDE_STREAM_LIMITS.rows)) {
    if (!object(row) || count(row.sequence) === null || row.sequence < 1 || row.sequence <= previous || row.sequence > value.observed
        || typeof row.stopObserved !== 'boolean' || typeof row.deltaObserved !== 'boolean') return null;
    previous = row.sequence;
    rows.push({ sequence: row.sequence, inputTokens: count(row.inputTokens), cachedInputTokens: count(row.cachedInputTokens),
      cacheWriteInputTokens: count(row.cacheWriteInputTokens), outputTokens: count(row.outputTokens),
      stopObserved: row.stopObserved, deltaObserved: row.deltaObserved });
  }
  if (!value.observed && !value.unidentifiedStartObserved) return null;
  return { format: 1, observed: value.observed, omitted: value.observed - rows.length,
    limitReached: value.limitReached, unidentifiedStartObserved: value.unidentifiedStartObserved, rows };
}

export class ClaudeStreamObservations {
  constructor() { this.seen = new Set(); this.rows = []; this.current = null; this.limitReached = false; this.unidentifiedStartObserved = false; }

  observe(event) {
    if (event?.type === 'message_start') {
      const id = event.message?.id;
      if (typeof id !== 'string' || !id || id.length > CLAUDE_STREAM_LIMITS.idLength || /\s|[\x00-\x1f\x7f]/.test(id)) {
        this.unidentifiedStartObserved = true; this.current = null; return;
      }
      if (this.seen.has(id)) {
        // Repeating the current start must not reset cumulative counters. A
        // replay of an older ID cannot attribute subsequent id-less deltas.
        if (this.current?.id !== id) this.current = null;
        return;
      }
      if (this.seen.size >= CLAUDE_STREAM_LIMITS.identities) { this.limitReached = true; this.current = null; return; }
      this.seen.add(id);
      const row = { sequence: this.seen.size, raw: {}, stopObserved: false, deltaObserved: false };
      this.rows.push(row);
      if (this.rows.length > CLAUDE_STREAM_LIMITS.rows) this.rows.shift();
      this.current = { id, row };
      this.merge(event.message?.usage);
    } else if (event?.type === 'message_delta' && this.current) {
      this.current.row.deltaObserved = true;
      this.merge(event.usage);
    } else if (event?.type === 'message_stop' && this.current) {
      this.current.row.stopObserved = true;
      this.current = null;
    }
  }

  merge(usage) {
    if (!this.current || !object(usage)) return;
    for (const key of counters) if (Object.hasOwn(usage, key)) this.current.row.raw[key] = count(usage[key]);
  }

  end() { this.current = null; } // A result does not prove message_stop.

  view() {
    return claudeStreamObservationsView({ format: 1, observed: this.seen.size, limitReached: this.limitReached,
      unidentifiedStartObserved: this.unidentifiedStartObserved, rows: this.rows.map(row => ({ sequence: row.sequence,
        inputTokens: combinedInput(row.raw), cachedInputTokens: count(row.raw.cache_read_input_tokens),
        cacheWriteInputTokens: count(row.raw.cache_creation_input_tokens), outputTokens: count(row.raw.output_tokens),
        stopObserved: row.stopObserved, deltaObserved: row.deltaObserved })) });
  }
}
