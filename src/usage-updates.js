const unchanged = previous => previous;
const isSnapshot = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Reconcile full usage snapshots within one renderer, without guessing provider timestamps. */
export function createUsageUpdates() {
  let epoch = Symbol(), nextRead = 0, acceptedRead = 0;
  const reads = new WeakMap();
  return {
    read() {
      const token = {};
      reads.set(token, {epoch, sequence: ++nextRead});
      return token;
    },
    event(usage) {
      if (!isSnapshot(usage)) return unchanged;
      epoch = Symbol();
      return () => usage;
    },
    snapshot(usage, token) {
      const read = reads.get(token);
      reads.delete(token);
      if (!isSnapshot(usage) || !read || read.epoch !== epoch || read.sequence <= acceptedRead) return unchanged;
      acceptedRead = read.sequence;
      // Decide before setState: React may replay these pure reducers later.
      // Merely starting a newer read does not discard an older successful one.
      return () => usage;
    },
  };
}
