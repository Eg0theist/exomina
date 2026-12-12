import {observation,contentHash,attribution} from './worker-observations.mjs';
import {matchesWorkerAttribution} from './chat-search.mjs';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Worker} from 'node:worker_threads';
import {DatabaseSync} from 'node:sqlite';
import {sqlitePath} from './sqlite-path.mjs';
import {chatTextReader} from './chat-memory-text.mjs';

// A derived, rebuildable keyword index over the immutable chat originals. It lives in its own
// database, so nothing here can alter or delay the source log. Writes happen only on a worker
// thread; the main thread runs short read-only queries.
//
// Conversation text is small and keeps a full trigram index with ranking. Tool output is nearly all
// of the text, so its index records only which trigrams each output contains: no positions and no
// second copy of the text. That is about a ninth of the size. A query narrows to the outputs that
// hold every trigram of every word, then confirms each candidate against the original, so any
// substring of any stored output stays findable.
// Version 5 rebuilds text previously shortened by the Node TEXT bridge at NUL.
const INDEX_VERSION = '5';
const SCHEMA = `PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
  CREATE VIRTUAL TABLE IF NOT EXISTS search_docs USING fts5(body, tool, chat_id UNINDEXED, id UNINDEXED, role UNINDEXED, kind UNINDEXED, created_at UNINDEXED, tokenize='trigram');
  CREATE TABLE IF NOT EXISTS tool_docs(rowid INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, id INTEGER NOT NULL, role TEXT, kind TEXT, created_at TEXT);
  CREATE UNIQUE INDEX IF NOT EXISTS tool_docs_source ON tool_docs(chat_id, id);
  CREATE VIRTUAL TABLE IF NOT EXISTS tool_index USING fts5(tool, tokenize='trigram', detail=none, content='', contentless_delete=1);
  CREATE TABLE IF NOT EXISTS search_marks(chat_id TEXT PRIMARY KEY, next_id INTEGER NOT NULL DEFAULT 0, repair_revision INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS search_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);`;

export const searchFile = dataDir => path.join(path.resolve(dataDir), 'chat-memory', 'search.sqlite');
export const treeFile = dataDir => path.join(path.resolve(dataDir), 'chat-memory', 'tree.sqlite');
function prepareIndex(db){
  db.exec(SCHEMA);
  if(!db.prepare('PRAGMA table_info(search_marks)').all().some(row=>row.name==='repair_revision'))db.exec('ALTER TABLE search_marks ADD COLUMN repair_revision INTEGER NOT NULL DEFAULT 0');
}

// Streamed tool output used to be stored once per growing snapshot: "<call>:output:<hash>:part:<n>".
const snapshot = key => { const match = /^(.*):output:([0-9a-f]+):part:\d+$/.exec(key); return match ? { call: match[1], hash: match[2] } : null; };

/** Indexes originals of one chat that are newer than its mark. Returns the number of documents added. */
export function indexChat(tree, search, chatId, { batch = 250 } = {}) {
  const last = tree.prepare('SELECT MAX(id) AS id FROM tree_originals WHERE chat_id=?').get(chatId)?.id;
  const revision=tree.prepare('SELECT repair_revision FROM tree_chats WHERE chat_id=?').get(chatId)?.repair_revision||0;
  const saved=search.prepare('SELECT next_id,repair_revision FROM search_marks WHERE chat_id=?').get(chatId);
  const repaired=!!saved&&saved.repair_revision!==revision;
  if(repaired)removeChat(search,chatId);
  const from=saved&&saved.repair_revision===revision?saved.next_id:0;
  if (last == null) { removeChat(search, chatId); return 0; }
  let start = from;
  if (start > last + 1) { removeChat(search, chatId); start = 0; }
  if (start > last) return 0;
  // The final snapshot of each call is the one that counts; earlier ones are superseded.
  const finalHash = new Map();
  for (const row of tree.prepare("SELECT event_key AS key FROM tree_originals WHERE chat_id=? AND id>=? AND kind='echo' AND event_key LIKE '%:output:%' ORDER BY id").iterate(chatId, start)) {
    const parsed = snapshot(row.key); if (parsed) finalHash.set(parsed.call, parsed.hash);
  }
  // A newer snapshot can arrive after a previous incremental pass. Retire its earlier indexed copies too.
  const eraseBody = search.prepare('DELETE FROM search_docs WHERE chat_id=? AND id=?'), toolRow = search.prepare('SELECT rowid FROM tool_docs WHERE chat_id=? AND id=?');
  const eraseGrams = search.prepare('DELETE FROM tool_index WHERE rowid=?'), eraseTool = search.prepare('DELETE FROM tool_docs WHERE rowid=?');
  const erase = { run(chat, id) { eraseBody.run(chat, id); const row = toolRow.get(chat, id); if (row) { eraseGrams.run(row.rowid); eraseTool.run(row.rowid); } } };
  const lineage = tree.prepare("SELECT id,event_key AS key FROM tree_originals WHERE chat_id=? AND kind='echo' AND event_key LIKE ? ESCAPE '!'");
  // A pass from the beginning has no earlier copies to retire; searching for them once per call
  // made a full rebuild of a long chat take many minutes.
  if(start>0)for(const [call, hash] of finalHash){
    const pattern=(call+':output:').replace(/[!%_]/g, character=>'!'+character)+'%';
    for(const row of lineage.iterate(chatId,pattern))if(snapshot(row.key)?.hash!==hash)erase.run(chatId,row.id);
  }
  const read = chatTextReader(tree).prepare('SELECT id, role, kind, created_at AS createdAt, event_key AS key, CAST(text AS BLOB) AS text FROM tree_originals WHERE chat_id=? AND id>=? AND id<? ORDER BY id');
  const insert = search.prepare("INSERT INTO search_docs(body, tool, chat_id, id, role, kind, created_at) VALUES(?,'',?,?,?,?,?)");
  const insertTool = search.prepare('INSERT INTO tool_docs(chat_id, id, role, kind, created_at) VALUES(?,?,?,?,?) ON CONFLICT(chat_id, id) DO NOTHING');
  const insertGrams = search.prepare('INSERT INTO tool_index(rowid, tool) VALUES(?,?)');
  const mark = search.prepare('INSERT INTO search_marks(chat_id, next_id, repair_revision) VALUES(?,?,?) ON CONFLICT(chat_id) DO UPDATE SET next_id=excluded.next_id,repair_revision=excluded.repair_revision');
  let added = 0;
  for (let id = start; id <= last; id += batch) {
    const end = Math.min(id + batch, last + 1);
    search.exec('BEGIN IMMEDIATE');
    try {
      for (const row of read.all(chatId, id, end)) {
        const parsed = row.kind === 'echo' ? snapshot(row.key) : null;
        if (parsed && finalHash.get(parsed.call) !== parsed.hash) continue;
        if (row.kind === 'duplicate' || !row.text || !row.text.trim()) continue;
        const isTool = row.kind === 'echo' || row.kind === 'tool';
        const text = row.text;
        if (isTool) {
          const saved = insertTool.run(chatId, row.id, row.role, row.kind, row.createdAt || '');
          if (!saved.changes) continue;
          insertGrams.run(saved.lastInsertRowid, text);
        } else insert.run(text, chatId, row.id, row.role, row.kind, row.createdAt || '');
        added++;
      }
      mark.run(chatId, end, revision);
      search.exec('COMMIT');
    } catch (error) { search.exec('ROLLBACK'); throw error; }
  }
  // FTS tombstones for a large retired backlog otherwise keep common-word
  // queries expensive even when only a few real documents remain.
  if(repaired)search.exec("INSERT INTO search_docs(search_docs) VALUES('optimize'); INSERT INTO tool_index(tool_index) VALUES('optimize');");
  return added;
}

export function removeChat(search, chatId) {
  search.exec('BEGIN IMMEDIATE');
  try {
    search.prepare('DELETE FROM search_docs WHERE chat_id=?').run(chatId);
    const eraseGrams = search.prepare('DELETE FROM tool_index WHERE rowid=?');
    for (const row of search.prepare('SELECT rowid FROM tool_docs WHERE chat_id=?').all(chatId)) eraseGrams.run(row.rowid);
    search.prepare('DELETE FROM tool_docs WHERE chat_id=?').run(chatId);
    search.prepare('DELETE FROM search_marks WHERE chat_id=?').run(chatId); search.exec('COMMIT');
  }
  catch (error) { search.exec('ROLLBACK'); throw error; }
}

// An index of another version is dropped, not emptied, and the file is then compacted: the earlier
// design held gigabytes that deleting rows alone would leave allocated on disk.
function resetIndex(search) {
  search.exec('BEGIN IMMEDIATE');
  try {
    search.exec('DROP TABLE IF EXISTS search_docs; DROP TABLE IF EXISTS tool_index; DROP TABLE IF EXISTS tool_docs; DELETE FROM search_marks;');
    search.exec(SCHEMA.slice(SCHEMA.indexOf('CREATE')));
    const set = search.prepare('INSERT OR REPLACE INTO search_meta VALUES(?,?)'); set.run('index-version', INDEX_VERSION); set.run('reclaim', '1');
    search.exec('COMMIT');
  } catch (error) { search.exec('ROLLBACK'); throw error; }
}
// Compaction needs a moment without readers. If it cannot get one it stays pending for the next request.
function reclaim(search) {
  if (search.prepare('SELECT value FROM search_meta WHERE key=?').get('reclaim')?.value !== '1') return;
  try { search.exec('PRAGMA wal_checkpoint(TRUNCATE); VACUUM;'); search.prepare('DELETE FROM search_meta WHERE key=?').run('reclaim'); search.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch {}
}

/** Runs one request against freshly opened databases; shared by the worker and by tests. */
export function runIndexRequest(dataDir, request) {
  const search = new DatabaseSync(sqlitePath(searchFile(dataDir)));
  prepareIndex(search);
  try {
    const rebuild=search.prepare('SELECT value FROM search_meta WHERE key=?').get('index-version')?.value!==INDEX_VERSION;
    if(rebuild)resetIndex(search);
    reclaim(search);
    if (request.type === 'remove') { removeChat(search, request.chatId); return { added: 0 }; }
    const tree = new DatabaseSync(sqlitePath(treeFile(dataDir)), { readOnly: true });
    try {
      tree.exec('PRAGMA busy_timeout=5000');
      const chats = request.type === 'backfill' || rebuild ? tree.prepare('SELECT chat_id AS id FROM tree_chats').all().map(row => row.id) : [request.chatId];
      let added = 0;
      for (const chatId of chats) added += indexChat(tree, search, chatId);
      if (request.type === 'backfill') {
        // Chats deleted while the index was not looking.
        const known = new Set(chats);
        for (const row of search.prepare('SELECT chat_id AS id FROM search_marks').all()) if (!known.has(row.id)) removeChat(search, row.id);
      }
      return { added };
    } finally { tree.close(); }
  } finally { search.close(); }
}

const MAX_TOKENS = 12;
/** Turns free text into literal trigram phrases; tokens shorter than three characters cannot match. */
export function searchTokens(text) {
  const tokens = String(text || '').split(/\s+/u).map(token => token.replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, '')).filter(token => [...token].length >= 3);
  return [...new Set(tokens.map(token => token.toLowerCase()))].slice(0, MAX_TOKENS);
}
const phrase = token => '"' + token.replaceAll('"', '""') + '"';
/** Every trigram of a word, required together: the outputs that could contain the word. */
function gramsOf(token) {
  const points = [...token], grams = new Set();
  for (let k = 0; k + 3 <= points.length; k++) grams.add(points.slice(k, k + 3).join(''));
  return '(' + [...grams].map(phrase).join(' AND ') + ')';
}
// One measure for both kinds of text, so they can be ranked together: how often the words occur,
// saturating, and discounted for long texts.
function relevance(lower, tokens) {
  let score = 0, matched = 0;
  for (const token of tokens) {
    let count = 0, at = -1;
    while (count < 8 && (at = lower.indexOf(token, at + 1)) >= 0) count++;
    if (count) { matched++; score += count / (count + 1.2 * (0.25 + 0.75 * lower.length / 1500)); }
  }
  return { score, matched };
}
const TOOL_WEIGHT = 0.25, MAX_EXAMINED = 4000, MAX_VERIFY_MS = 150;

function excerpt(text, tokens, width = 360) {
  const lower = text.toLowerCase();
  let at = -1;
  for (const token of tokens) { const found = lower.indexOf(token); if (found >= 0 && (at < 0 || found < at)) at = found; }
  const start = Math.max(0, (at < 0 ? 0 : at) - Math.floor(width / 3));
  return (start ? '…' : '') + text.slice(start, start + width) + (start + width < text.length ? '…' : '');
}

export class ChatMemorySearch {
  #db = null; #tree = null; #worker = null; #queue = Promise.resolve(); #timers = new Map(); #idle = null;
  #closing = null;
  constructor(dataDir, { workerUrl = new URL('./chat-memory-search-worker.mjs', import.meta.url), createWorker = null, delay = 3000, idleMs = 30000 } = {}) {
    Object.assign(this, { dataDir, workerUrl, createWorker, delay, idleMs, closed: false, lastError: null, pending: 0 });
  }
  async init() {
    if (this.#db) return this;
    await mkdir(path.dirname(searchFile(this.dataDir)), { recursive: true, mode: 0o700 });
    const writer = new DatabaseSync(sqlitePath(searchFile(this.dataDir))); prepareIndex(writer); writer.close();
    this.#db = new DatabaseSync(sqlitePath(searchFile(this.dataDir)), { readOnly: true });
    this.#db.exec('PRAGMA busy_timeout=2000');
    return this;
  }
  #spawn() {
    if (this.#worker) return this.#worker;
    const file = fileURLToPath(this.workerUrl).replace(/app\.asar(?=[\\/])/u, 'app.asar.unpacked');
    const worker = this.createWorker ? this.createWorker(this.dataDir) : new Worker(file, { workerData: { dataDir: this.dataDir } });
    worker.unref?.();
    this.#worker = worker;
    return worker;
  }
  #request(request) {
    this.pending++;
    const run = () => this.closed ? undefined : new Promise((resolve, reject) => {
      // A previous request's idle deadline must never terminate active indexing.
      clearTimeout(this.#idle);
      const worker = this.#spawn();
      const finish = (fn, value) => {
        worker.off('message', onMessage);
        worker.off('error', onError);
        worker.off('exit', onExit);
        if (!this.closed) {
          this.#idle = setTimeout(() => this.#release(), this.idleMs);
          this.#idle.unref?.();
        }
        fn(value);
      };
      const onMessage = message => message.error ? finish(reject, Error(message.error)) : finish(resolve, message);
      const onError = error => { this.#worker = null; finish(reject, error); };
      const onExit = () => { this.#worker = null; finish(reject, Error('The search indexer stopped.')); };
      worker.on('message', onMessage); worker.on('error', onError); worker.on('exit', onExit);
      worker.postMessage(request);
    });
    const next = this.#queue.then(run);
    this.#queue = next.then(() => { this.lastError = null; }, error => { this.lastError = String(error.message || error).slice(0, 300); }).finally(() => { this.pending--; });
    return next;
  }
  #release() {
    // Both the next request and close must wait for an idle worker to exit.
    const stopped = this.#queue.then(() => {
      const worker = this.#worker;
      this.#worker = null;
      return worker?.terminate?.();
    });
    this.#queue = stopped.catch(error => {
      this.lastError = String(error.message || error).slice(0, 300);
    });
    return stopped;
  }
  /** Debounced catch-up for a chat that just received records. */
  touch(chatId) {
    if (this.closed || this.paused || this.#timers.has(chatId)) return;
    const timer = setTimeout(() => { this.#timers.delete(chatId); this.sync(chatId).catch(() => {}); }, this.delay);
    timer.unref?.(); this.#timers.set(chatId, timer);
  }
  sync(chatId) { return this.paused ? Promise.resolve({deferred:true}) : this.#request({ type: 'sync', chatId }); }
  backfill() { return this.paused ? Promise.resolve({deferred:true}) : this.#request({ type: 'backfill' }); }
  remove(chatId) { clearTimeout(this.#timers.get(chatId)); this.#timers.delete(chatId); return this.#request({ type: 'remove', chatId }).catch(() => {}); }
  async flush(chatId) { clearTimeout(this.#timers.get(chatId)); this.#timers.delete(chatId); await this.sync(chatId).catch(() => {}); }
  status() {
    const counts = this.#db ? this.#db.prepare('SELECT (SELECT COUNT(*) FROM search_docs) + (SELECT COUNT(*) FROM tool_docs) AS documents').get() : { documents: 0 };
    return { documents: counts.documents, pending: this.pending, error: this.lastError };
  }
  // The originals are read to confirm tool-output candidates and to show their passages.
  #originals() {
    if (this.#tree) return this.#tree;
    try { const tree = new DatabaseSync(sqlitePath(treeFile(this.dataDir)), { readOnly: true }); tree.exec('PRAGMA busy_timeout=2000'); this.#tree = tree; } catch { return null; }
    return this.#tree;
  }
  #conversation(tokens, mode, chatIds, scope, count) {
    const match = 'body : (' + tokens.map(phrase).join(mode === 'all' ? ' AND ' : ' OR ') + ')';
    const rows = chatTextReader(this.#db).prepare(`SELECT chat_id AS chatId, id, role, kind, created_at AS createdAt, CAST(body AS BLOB) AS body FROM search_docs WHERE search_docs MATCH ?${scope} ORDER BY bm25(search_docs) LIMIT ?`).all(match, ...(chatIds || []), count);
    return rows.filter(row => row.body).map(row => ({ ...row, source: 'conversation', text: row.body, score: relevance(row.body.toLowerCase(), tokens).score }));
  }
  #tool(tokens, mode, chatIds, scope, count) {
    const tree = this.#originals(); if (!tree) return [];
    const match = tokens.map(gramsOf).join(mode === 'all' ? ' AND ' : ' OR ');
    const read = chatTextReader(tree).prepare('SELECT CAST(text AS BLOB) AS text FROM tree_originals WHERE chat_id=? AND id=?');
    const found = [], started = Date.now(); let examined = 0;
    // Newest first. Candidates hold the right trigrams; only the original says whether they form the words.
    for (const row of this.#db.prepare(`SELECT d.chat_id AS chatId, d.id AS id, d.role AS role, d.kind AS kind, d.created_at AS createdAt FROM tool_index JOIN tool_docs d ON d.rowid=tool_index.rowid WHERE tool_index MATCH ?${scope.replaceAll('chat_id', 'd.chat_id')} ORDER BY tool_index.rowid DESC`).iterate(match, ...(chatIds || []))) {
      const text = read.get(row.chatId, row.id)?.text; examined++;
      if (text) { const hit = relevance(text.toLowerCase(), tokens); if (mode === 'all' ? hit.matched === tokens.length : hit.matched) found.push({ ...row, source: 'tool', text, score: hit.score * TOOL_WEIGHT }); }
      if (found.length >= count || examined >= MAX_EXAMINED || (examined & 31) === 0 && Date.now() - started > MAX_VERIFY_MS) break;
    }
    return found;
  }
  #snapshotState(chatIds) {
    const tree=this.#originals();if(!tree)throw Error('Chat originals are unavailable for ranked search.');
    const scope=chatIds===null?tree.prepare('SELECT chat_id AS id FROM tree_chats ORDER BY chat_id').all().map(row=>row.id):[...new Set(chatIds)].sort();
    const chat=tree.prepare('SELECT next_id AS nextId,repair_revision AS repair FROM tree_chats WHERE chat_id=?');
    const anchor=tree.prepare('SELECT source_hash AS hash FROM tree_originals WHERE chat_id=? AND id=?');
    return scope.map(id=>{const row=chat.get(id);return {id,...(row?{...row,anchor:anchor.get(id,row.nextId-1)?.hash||null}:{missing:true})};});
  }
  /** Validate originals, not a changing derived index. Ordinary appends are outside the window. */
  snapshotValid(snapshot) {
    if(this.closed)return false;
    const tree=this.#originals();if(!tree)return false;
    tree.exec('BEGIN');
    try {
      const current=new Map(this.#snapshotState(snapshot.state.map(row=>row.id)).map(row=>[row.id,row]));
      const anchor=tree.prepare('SELECT source_hash AS hash FROM tree_originals WHERE chat_id=? AND id=?');
      for(const old of snapshot.state){
        const row=current.get(old.id);
        if(old.missing){if(!row.missing)return false;continue;}
        if(row.missing||row.repair!==old.repair||row.nextId<old.nextId||(anchor.get(old.id,old.nextId-1)?.hash||null)!==old.anchor)return false;
      }
      for(const row of snapshot.results)if(anchor.get(row.chatId,row.id)?.hash!==row.sourceHash)return false;
      return true;
    }finally{tree.exec('COMMIT');}
  }
  /** Page-independent bounded capture for explicit history traversal, separate from autorecall.
   * Coverage concerns indexed candidates; index lag and exhausted work windows stay visible.
   * The clock is cooperative, not a hard IO/SQLite deadline. Options permit deterministic probes.
   */
  snapshot(query,{chatIds=null,filters={}}={}, {conversationLimit=256,toolLimit=256,maxExamined=4000,maxBytes=16*1024*1024,maxMs=150,now=()=>performance.now()}={}) {
    filters=attribution(filters)||{};
    const tokens=searchTokens(query),tree=this.#originals();
    if(!tree||!this.#db||this.closed)throw Error('Chat search is unavailable.');
    for(const value of [conversationLimit,toolLimit,maxExamined,maxBytes])if(!Number.isSafeInteger(value)||value<1)throw Error('Invalid search capture budget.');
    if(!Number.isFinite(maxMs)||maxMs<0)throw Error('Invalid search capture time budget.');
    const reasons=new Set(),started=now();let bytes=0,examined=0;
    let indexRead=false,sourceRead=false;
    try {
      this.#db.exec('BEGIN');indexRead=true;tree.exec('BEGIN');sourceRead=true;
      const state=this.#snapshotState(chatIds);
      const indexed=this.#db.prepare('SELECT next_id AS nextId,repair_revision AS repair FROM search_marks WHERE chat_id=?');
      for(const row of state){const mark=indexed.get(row.id);if(!row.missing&&(!mark||mark.nextId<row.nextId||mark.repair!==row.repair))reasons.add('index-lag');}
      const scope=chatIds===null?'':` AND chat_id IN (${chatIds.map(()=>'?').join(',')})`;
      const original=chatTextReader(tree).prepare('SELECT CAST(text AS BLOB) AS text,metadata,source_hash AS sourceHash FROM tree_originals WHERE chat_id=? AND id=?');
      const size=tree.prepare('SELECT length(CAST(text AS BLOB)) AS bytes FROM tree_originals WHERE chat_id=? AND id=?');
      const capture=(row,mode,source)=>{
        const count=size.get(row.chatId,row.id);
        if(!count){reasons.add('changed-source');return null;}
        if(bytes+count.bytes>maxBytes){reasons.add('source-byte-budget');return false;}
        bytes+=count.bytes;
        const raw=original.get(row.chatId,row.id);
        if(!raw){reasons.add('changed-source');return null;}
        const identity=observation(row.chatId,row.id,raw.text,JSON.parse(raw.metadata));
        if(!matchesWorkerAttribution(identity.attribution,filters))return null;
        const hit=relevance(raw.text.toLowerCase(),tokens);
        if(mode==='all'?hit.matched!==tokens.length:!hit.matched)return null;
        return {...row,...identity,source,sourceHash:raw.sourceHash,score:hit.score*(source==='tool'?TOOL_WEIGHT:1),snippet:excerpt(raw.text,tokens)};
      };
      const pass=mode=>{
        const found=[];
        const match='body : ('+tokens.map(phrase).join(mode==='all'?' AND ':' OR ')+')';
        const rows=this.#db.prepare(`SELECT chat_id AS chatId,id,role,kind,created_at AS createdAt FROM search_docs WHERE search_docs MATCH ?${scope} ORDER BY bm25(search_docs),id DESC,chat_id ASC LIMIT ?`).all(match,...(chatIds||[]),conversationLimit+1);
        for(let i=0;i<rows.length;i++){
          if(i===conversationLimit){reasons.add('conversation-window');break;}
          if(now()-started>maxMs){reasons.add('verification-time-budget');break;}
          const row=capture(rows[i],mode,'conversation');if(row===false)break;if(row)found.push(row);
        }
        const toolMatch=tokens.map(gramsOf).join(mode==='all'?' AND ':' OR ');
        let tools=0;
        for(const row of this.#db.prepare(`SELECT d.chat_id AS chatId,d.id AS id,d.role AS role,d.kind AS kind,d.created_at AS createdAt FROM tool_index JOIN tool_docs d ON d.rowid=tool_index.rowid WHERE tool_index MATCH ?${scope.replaceAll('chat_id','d.chat_id')} ORDER BY tool_index.rowid DESC`).iterate(toolMatch,...(chatIds||[]))){
          if(tools>=toolLimit){reasons.add('tool-window');break;}
          if(examined>=maxExamined){reasons.add('tool-candidate-budget');break;}
          if(now()-started>maxMs){reasons.add('verification-time-budget');break;}
          examined++;
          const hit=capture(row,mode,'tool');if(hit===false)break;if(hit){found.push(hit);tools++;}
        }
        return found;
      };
      let mode=tokens.length?'all':'none',rows=[];
      if(tokens.length&&(!chatIds||chatIds.length)){
        rows=pass('all');
        // A budget-limited negative cannot prove there are no all-word hits.
        if(!rows.length&&tokens.length>1&&!reasons.size){mode='any';rows=pass('any');}
      }
      rows.sort((a,b)=>b.score-a.score||b.id-a.id||(a.chatId<b.chatId?-1:a.chatId>b.chatId?1:0));
      return {tokens,mode,results:rows,state,coverage:reasons.size?'partial':'complete',reasons:[...reasons]};
    }finally{try{if(sourceRead)tree.exec('ROLLBACK');}finally{if(indexRead)this.#db.exec('ROLLBACK');}}
  }

  /** Ranked keyword search. Conversation text outranks tool output; every hit names its original for conversation_zoom. */
  find(query, { chatIds = null, limit = 10, offset = 0 } = {}) {
    const tokens = searchTokens(query);
    if (!tokens.length) return { tokens, mode: 'none', results: [] };
    const scope = chatIds ? ` AND chat_id IN (${chatIds.map(() => '?').join(',')})` : '';
    if (chatIds && !chatIds.length) return { tokens, mode: 'none', results: [] };
    const need = offset + limit, pool = Math.max(40, need * 3);
    const pass = mode => [...this.#conversation(tokens, mode, chatIds, scope, pool), ...this.#tool(tokens, mode, chatIds, scope, pool)].sort((a, b) => b.score - a.score || b.id - a.id).slice(offset, need);
    let mode = 'all', rows = pass('all');
    if (!rows.length && tokens.length > 1 && !offset) { mode = 'any'; rows = pass('any'); }
    return { tokens, mode, results: rows.map(row => ({ chatId: row.chatId, id: row.id, role: row.role, kind: row.kind, createdAt: row.createdAt || null, source: row.source, snippet: excerpt(row.text, tokens) })) };
  }
  reopen(reference,{chatIds}={}, {offset=0,limit=16000}={}){
    if(!Array.isArray(chatIds)||!chatIds.includes(reference?.chatId))throw Error('Step is outside the accessible chat scope.');
    if(!Number.isSafeInteger(reference.id)||reference.id<0||!/^[a-f0-9]{64}$/.test(reference.sha256)||!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>32000)throw Error('Invalid exact-step reference or page.');
    const tree=this.#originals();
    const row=tree&&chatTextReader(tree).prepare('SELECT CAST(text AS BLOB) AS text,metadata FROM tree_originals WHERE chat_id=? AND id=?').get(reference.chatId,reference.id);
    if(!row)return {status:'missing',reference};
    if(contentHash(row.text)!==reference.sha256)return {status:'stale',reference};
    return {status:'current',...observation(reference.chatId,reference.id,row.text,JSON.parse(row.metadata)),text:row.text.slice(offset,offset+limit),offset,nextOffset:offset+limit<row.text.length?offset+limit:null,totalCharacters:row.text.length};
  }
  close() {
    if (this.#closing) {
      return this.#closing;
    }
    this.closed = true;
    for (const timer of this.#timers.values()) {
      clearTimeout(timer);
    }
    this.#timers.clear();
    clearTimeout(this.#idle);
    this.#closing = this.#release().finally(() => {
      this.#db?.close();
      this.#db = null;
      this.#tree?.close();
      this.#tree = null;
    });
    return this.#closing;
  }
}
