import {DatabaseSync} from 'node:sqlite';
import {sqlitePath} from '../../desktop/sqlite-path.mjs';

export function archiveContextFixture(encoding = 'UTF-8', file = ':memory:') {
  const db = new DatabaseSync(sqlitePath(file));
  if (!['UTF-8', 'UTF-16le', 'UTF-16be'].includes(encoding)) throw Error('Unknown fixture encoding.');
  db.exec(`PRAGMA encoding='${encoding}';
    CREATE TABLE documents (id TEXT PRIMARY KEY, provider TEXT NOT NULL, kind TEXT NOT NULL,
      title TEXT NOT NULL, text TEXT NOT NULL, imported_at TEXT NOT NULL,
      source_url TEXT NOT NULL DEFAULT '', source_file TEXT NOT NULL DEFAULT '',
      source_id TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '');
    CREATE INDEX documents_kind ON documents(kind);
    CREATE INDEX documents_imported ON documents(imported_at DESC);`);
  const insert = db.prepare('INSERT INTO documents (id,provider,kind,title,text,imported_at) VALUES (?,?,?,?,?,?)');
  let sequence = 0;
  return {
    db,
    add({id = `record-${++sequence}`, provider = 'synthetic', kind = 'memory', title = 'Synthetic record', text = '', importedAt = '2026-01-01T00:00:00.000Z'} = {}) {
      insert.run(id, provider, kind, title, text, importedAt);
      return id;
    },
  };
}

/** Observe data actually returned by SQLite, without changing any query/result.
 * This counts text values and BLOB payloads crossing into JavaScript, not disk
 * reads, allocations internal to SQLite, or peak process memory. */
export function observeArchiveReads(db) {
  const stats = {rows: 0, textBytes: 0, blobBytes: 0, maxValueBytes: 0, calls: 0, bodyBytes: 0, maxBodyBytes: 0, bodyReads: 0};
  const observe = row => {
    if (row === undefined) return row;
    stats.rows++;
    for (const [key, value] of Object.entries(row)) {
      const size = typeof value === 'string' ? Buffer.byteLength(value) : value instanceof Uint8Array ? value.byteLength : 0;
      if (typeof value === 'string') stats.textBytes += size;
      else if (value instanceof Uint8Array) stats.blobBytes += size;
      stats.maxValueBytes = Math.max(stats.maxValueBytes, size);
      if (key === 'body' || key === 'text') {
        stats.bodyBytes += size; stats.maxBodyBytes = Math.max(stats.maxBodyBytes, size); stats.bodyReads++;
      }
    }
    return row;
  };
  return {stats, db: {get isTransaction() { return db.isTransaction; },
    exec(sql) { return db.exec(sql); }, prepare(sql) {
    const statement = db.prepare(sql);
    return {
      all(...args) { stats.calls++; return statement.all(...args).map(observe); },
      get(...args) { stats.calls++; return observe(statement.get(...args)); },
      *iterate(...args) { stats.calls++; for (const row of statement.iterate(...args)) yield observe(row); },
      run(...args) { return statement.run(...args); },
    };
  }}};
}
