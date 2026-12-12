import {createHash} from 'node:crypto';

const hash = text => createHash('sha256').update(text, 'utf8').digest('hex');
const MAX_NODES = 64, MAX_EDGES = 128;
const NOTICE = 'Current retained, owner-recorded dependencies only, independent of asOf. Pins compare exact stored UTF-8 text (SHA-256), not truth, logical support, complete ancestry or edit history. Deleted relationships are not retained.';

/** Bounded prompt/recall projection; the full captured graph stays on the inspect route. */
export function dependencyReviewSummary(review) {
  if (!review) return null;
  const reasonCounts = {};
  for (const edge of review.edges) for (const reason of edge.reasons) reasonCounts[reason] = (reasonCounts[reason] || 0) + 1;
  const result = {version: 1, rootId: review.nodes[0].id, state: review.state, coverage: review.coverage,
    reasons: review.reasons, observedNodes: review.nodes.length, observedEdges: review.edges.length,
    reasonCounts, edges: [], omittedEdges: review.edges.length,
    details: 'memory_knowledge with noteId=rootId; counts cover the captured graph only',
    notice: 'Owner-recorded current-text comparison, independent of asOf; not truth, complete ancestry or edit history.'};
  for (const edge of review.edges.slice(0, 4)) {
    const candidate = {...result, edges: [...result.edges, edge], omittedEdges: result.omittedEdges - 1};
    if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') > 1800) break;
    result.edges = candidate.edges; result.omittedEdges = candidate.omittedEdges;
  }
  // Corrupt/imported IDs need not satisfy the normal 120-unit recording limit.
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') > 1800) {
    delete result.rootId; result.rootIdOmitted = true;
    result.details = 'memory_knowledge with the outer note ID; summary identity exceeded the byte limit';
  }
  return result;
}

/** Read-time review cues, never a truth engine or automatic dependency recorder. */
export class MemoryDependencies {
  constructor(db) { this.db = db; this.readDepth = 0; this.readCache = null; }

  install() {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS memory_dependency_pins(
          source_id TEXT NOT NULL,dependent_id TEXT NOT NULL,recorded_at TEXT NOT NULL,
          source_hash TEXT NOT NULL CHECK(length(source_hash)=64 AND source_hash NOT GLOB '*[^0-9a-f]*'),
          dependent_hash TEXT NOT NULL CHECK(length(dependent_hash)=64 AND dependent_hash NOT GLOB '*[^0-9a-f]*'),
          PRIMARY KEY(source_id,dependent_id));
        CREATE INDEX IF NOT EXISTS memory_premises ON memory_dependencies(dependent_id,source_id);
        CREATE TRIGGER IF NOT EXISTS memory_dependency_pin_delete AFTER DELETE ON memory_dependencies
        BEGIN DELETE FROM memory_dependency_pins WHERE source_id=OLD.source_id AND dependent_id=OLD.dependent_id; END;
        CREATE TRIGGER IF NOT EXISTS memory_dependency_pin_update AFTER UPDATE ON memory_dependencies
        WHEN OLD.source_id<>NEW.source_id OR OLD.dependent_id<>NEW.dependent_id OR OLD.recorded_at<>NEW.recorded_at
        BEGIN DELETE FROM memory_dependency_pins WHERE source_id=OLD.source_id AND dependent_id=OLD.dependent_id; END;
        CREATE TRIGGER IF NOT EXISTS memory_dependency_pin_insert AFTER INSERT ON memory_dependencies
        BEGIN DELETE FROM memory_dependency_pins WHERE source_id=NEW.source_id AND dependent_id=NEW.dependent_id; END;`);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  /** Synchronous readers share one SQLite snapshot, including nested review calls. */
  read(callback) {
    if (this.readDepth) return callback();
    this.db.exec('SAVEPOINT memory_premise_read');
    this.readDepth++;
    this.readCache = {roots: new Map(), incoming: new Map(), hashes: new Map(), rows: 0};
    try {
      const value = callback();
      this.db.exec('RELEASE memory_premise_read');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK TO memory_premise_read; RELEASE memory_premise_read');
      throw error;
    } finally { this.readDepth--; this.readCache = null; }
  }

  record(sourceId, dependentId, remove = false) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const live = this.db.prepare('SELECT id,text FROM notes WHERE id=? AND deleted=0');
      const source = live.get(sourceId), dependent = live.get(dependentId);
      if (sourceId === dependentId || !source || !dependent) throw Error('Choose two different existing shared notes.');
      if (remove) this.db.prepare('DELETE FROM memory_dependencies WHERE source_id=? AND dependent_id=?').run(sourceId, dependentId);
      else {
        const cycle = this.db.prepare('WITH RECURSIVE chain(id) AS (SELECT ? UNION SELECT d.dependent_id FROM memory_dependencies d JOIN chain c ON d.source_id=c.id) SELECT 1 FROM chain WHERE id=?').get(dependentId, sourceId);
        if (cycle) throw Error('This dependency would create a cycle.');
        const at = new Date().toISOString();
        // Preserve the legacy three-column edge table for older app writers.
        // Invalidation triggers run before the replacement pins are recorded.
        this.db.prepare(`INSERT INTO memory_dependencies(source_id,dependent_id,recorded_at)
          VALUES(?,?,?) ON CONFLICT(source_id,dependent_id) DO UPDATE SET recorded_at=excluded.recorded_at`)
          .run(sourceId, dependentId, at);
        this.db.prepare(`INSERT INTO memory_dependency_pins(source_id,dependent_id,recorded_at,source_hash,dependent_hash)
          VALUES(?,?,?,?,?) ON CONFLICT(source_id,dependent_id) DO UPDATE SET
          recorded_at=excluded.recorded_at,source_hash=excluded.source_hash,dependent_hash=excluded.dependent_hash`)
          .run(sourceId, dependentId, at, hash(source.text), hash(dependent.text));
      }
      this.db.exec('UPDATE memory_meta SET revision=revision+1 WHERE id=1; COMMIT');
      return remove ? {removed: true} : {linked: true, sourceId, dependentId};
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  review(noteId) {
    return this.read(() => {
      const cache = this.readCache;
      cache.rootQuery ??= this.db.prepare('SELECT id,seq FROM notes WHERE id=? AND deleted=0');
      const root = cache.roots.has(noteId) ? cache.roots.get(noteId) : cache.rootQuery.get(noteId);
      if (cache.roots.size < 4096) cache.roots.set(noteId, root);
      if (!root) return null;
      const incoming = cache.incomingQuery ??= this.db.prepare(`SELECT d.*,p.source_hash,p.dependent_hash,s.seq AS source_seq,s.text AS source_text,
        n.text AS dependent_text,
        EXISTS(SELECT 1 FROM note_relations r WHERE r.older_id=d.source_id AND r.kind='superseded') AS superseded
        FROM memory_dependencies d
        LEFT JOIN memory_dependency_pins p ON p.source_id=d.source_id AND p.dependent_id=d.dependent_id AND p.recorded_at=d.recorded_at
        LEFT JOIN notes s ON s.id=d.source_id AND s.deleted=0
        JOIN notes n ON n.id=d.dependent_id AND n.deleted=0
        WHERE d.dependent_id=? ORDER BY d.source_id LIMIT ?`);
      const currentHash = (id, text) => {
        if (cache.hashes.has(id)) return cache.hashes.get(id);
        const value = hash(text); if (cache.hashes.size < 4096) cache.hashes.set(id, value); return value;
      };
      const nodes = new Map([[root.id, {...root}]]), queue = [root.id], edges = [], reasons = new Set();
      outer: for (let index = 0; index < queue.length; index++) {
        const id = queue[index];
        let rows = cache.incoming.get(id);
        if (!rows) {
          rows = incoming.all(id, MAX_EDGES + 1);
          // Cache captured rows, not result graphs. Reuse lasts only for this
          // synchronous SQLite snapshot, bounded to 4096 rows/keys per map.
          if (cache.incoming.size < 4096 && cache.rows + rows.length <= 4096) {
            cache.incoming.set(id, rows); cache.rows += rows.length;
          }
        }
        for (const row of rows) {
          if (edges.length === MAX_EDGES) { reasons.add('edge-limit'); break outer; }
          if (row.source_seq == null) { reasons.add('unavailable-endpoint'); break outer; }
          if (!nodes.has(row.source_id)) {
            if (nodes.size === MAX_NODES) { reasons.add('node-limit'); break outer; }
            nodes.set(row.source_id, {id: row.source_id, seq: row.source_seq});
            queue.push(row.source_id);
          }
          const warnings = [];
          if (!row.source_hash || !row.dependent_hash) warnings.push('unpinned');
          else {
            if (currentHash(row.source_id, row.source_text) !== row.source_hash) warnings.push('source-changed');
            if (currentHash(row.dependent_id, row.dependent_text) !== row.dependent_hash) warnings.push('dependent-changed');
          }
          if (row.superseded) warnings.push('source-superseded');
          edges.push({sourceId: row.source_id, dependentId: row.dependent_id, recordedAt: row.recorded_at,
            pin: row.source_hash && row.dependent_hash ? 'sha256-utf8-v1' : 'unrecorded', reasons: warnings});
        }
      }
      if (!edges.length && !reasons.size) return null;
      // Kahn's algorithm distinguishes converging diamond paths from cycles.
      const degrees = new Map([...nodes.keys()].map(id => [id, 0])), outgoing = new Map();
      for (const edge of edges) {
        degrees.set(edge.dependentId, degrees.get(edge.dependentId) + 1);
        const list = outgoing.get(edge.sourceId) || []; list.push(edge.dependentId); outgoing.set(edge.sourceId, list);
      }
      const ready = [...degrees].filter(([, count]) => !count).map(([id]) => id);
      for (let i = 0; i < ready.length; i++) for (const id of outgoing.get(ready[i]) || []) {
        degrees.set(id, degrees.get(id) - 1); if (!degrees.get(id)) ready.push(id);
      }
      if (ready.length !== nodes.size) reasons.add('cycle');
      return {version: 1, state: reasons.size || edges.some(edge => edge.reasons.length) ? 'review-needed' : 'unchanged',
        coverage: [...reasons].some(reason => reason !== 'cycle') ? 'incomplete' : 'complete', reasons: [...reasons],
        nodes: [...nodes.values()], edges, limits: {nodes: MAX_NODES, edges: MAX_EDGES}, notice: NOTICE};
    });
  }
}
