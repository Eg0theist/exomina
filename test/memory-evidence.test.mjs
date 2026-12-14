import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {MemoryStore} from '../desktop/note-store.mjs';
import {memoryConflicts} from '../desktop/memory-evidence.mjs';

test('conflict ranking reads each bounded note once and keeps late stronger pairs', () => {
  let reads = 0;
  const rows = Array.from({length: 301}, (_, i) => ({
    id: 'n' + i,
    evidence: {supersededBy: i === 1 ? {id: 'n2'} : null},
    get text() {
      assert.ok(i < 300, 'outside the review window');
      reads++;
      const topic = i === 298 ? 'Orbital Atlas storage'
        : i === 299 ? 'Atlas storage orbital disabled' : 'Atlas storage';
      return topic + ' ' + (i + 1) + ' GB.';
    },
  }));
  const pairs = memoryConflicts(rows, {limit: 4, ignored: new Set(['n0:n2'])});
  assert.deepEqual(pairs.map(pair => pair.id), ['n298:n299', 'n0:n3', 'n0:n4', 'n0:n5']);
  assert.deepEqual(pairs[0].shared, ['orbital', 'atlas', 'storage']);
  assert.equal(pairs[0].reason, 'Different quantities for a related topic');
  assert.equal(pairs[0].a, rows[298]);
  assert.equal(pairs[0].b, rows[299]);
  assert.ok(reads <= 300, 'text reads: ' + reads);
});

test('equal quantities in a different order still allow a wording cue', () => {
  const rows = [
    {id: 'z', text: 'Falcon archive permits 24 hours and 20 GB.'},
    {id: 'a', text: 'Falcon archive permits 20GB and 24 hours.'},
    {id: 'b', text: 'Falcon archive cannot use 24 hours and 20 GB.'},
  ];
  const pairs = memoryConflicts(rows);
  assert.deepEqual(pairs.map(pair => pair.id), ['b:z', 'a:b']);
  for (const pair of pairs) {
    assert.equal(pair.reason, 'Different affirmative and negative wording');
  }
});

async function reviewStore(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'exomina-evidence-review-'));
  const store = new MemoryStore(dir);
  const peer = new MemoryStore(dir);
  t.after(async () => {
    store.close();
    peer.close();
    await rm(dir, {recursive: true, force: true});
  });
  await store.init();
  return {store, peer};
}

test('dependency lookup visits reached notes and keeps the newest 500', async t => {
  const {store} = await reviewStore(t);
  const {db, knowledge} = store;
  db.exec(`
    WITH RECURSIVE series(i) AS (
      VALUES(0) UNION ALL SELECT i+1 FROM series WHERE i<600
    )
    INSERT INTO notes(id,text,created_at)
      SELECT 'n'||i, 'Row '||i, '2026-03-10' FROM series ORDER BY i;
    INSERT INTO memory_dependencies
      SELECT 'n0',id,'2026-03-10' FROM notes WHERE seq>1;
    INSERT INTO memory_dependencies VALUES
      ('n1','n2','2026-03-10'), ('n2','n3','2026-03-10');
  `);

  // Count visits on this connection without depending on SQLite's plan wording.
  let visits = 0;
  db.function('visit', () => {
    visits++;
    return 1;
  });
  db.exec('CREATE TEMP VIEW notes AS SELECT * FROM main.notes WHERE visit()');
  assert.deepEqual(knowledge.impact('n600'), []);
  assert.equal(visits, 0);
  assert.deepEqual(knowledge.impact('n1').map(row => row.id), ['n3', 'n2']);
  assert.equal(visits, 2);
  const broad = knowledge.impact('n0');
  assert.equal(broad.length, 500);
  assert.equal(broad[0].id, 'n600');
  assert.equal(broad.at(-1).id, 'n101');
});

test('review reuses SQL preparation while showing current facts and dependents', async t => {
  const {store, peer} = await reviewStore(t);
  for (let i = 0; i < 12; i++) {
    await store.note('Falcon archive quota ' + i + ' GB.', {id: 'n' + i});
  }
  const {id: entityId} = await store.knowledgeOperation({
    action: 'define', type: 'project', name: 'Atlas',
  });
  const fact = {noteId: 'n0', entityId, predicate: 'quota'};
  await store.knowledgeOperation({action: 'link', ...fact});
  const edge = {action: 'depends', sourceId: 'n0', dependentId: 'n1'};
  await store.knowledgeOperation(edge);
  await store.knowledgeOperation({action: 'depends', sourceId: 'n1', dependentId: 'n2'});
  await peer.init();

  const prepare = t.mock.method(store.db, 'prepare');
  const review = async query => {
    prepare.mock.resetCalls();
    const {notes} = await store.quality(query);
    const counts = new Map();
    for (const {arguments: [sql]} of prepare.mock.calls) {
      if (/\b(memory_fact_links|memory_dependencies)\b/i.test(sql)) {
        counts.set(sql, (counts.get(sql) || 0) + 1);
      }
    }
    const repeats = [...counts.values()].filter(count => count > 1);
    assert.deepEqual(repeats, [], 'each knowledge statement prepares at most once');
    assert.equal(notes.length, 12);
    return notes.find(note => note.id === 'n0');
  };
  const initial = await review('');
  assert.equal(initial.knowledge[0].entity.id, entityId);
  assert.deepEqual(initial.dependents.map(row => row.id), ['n2', 'n1']);

  await peer.knowledgeOperation({action: 'unlink', ...fact});
  await peer.knowledgeOperation({...edge, remove: true});
  const changed = await review('Falcon');
  assert.deepEqual(changed.knowledge, []);
  assert.deepEqual(changed.dependents, []);

  prepare.mock.restore();
  store.close();
  await peer.knowledgeOperation(edge);
  const reopened = (await store.quality()).notes.find(note => note.id === 'n0');
  assert.deepEqual(reopened.knowledge, []);
  assert.deepEqual(reopened.dependents.map(row => row.id), ['n2', 'n1']);
});

test('confirmation and correction links preserve source notes, demote stale recall and survive reopening',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-evidence-test-'));assert.equal(path.dirname(dir),os.tmpdir());t.after(()=>rm(dir,{recursive:true,force:true}));let store=new MemoryStore(dir);
 const first=await store.note('Catchup allowance reserve is 50%.',{conversationId:'earlier'}),second=await store.note('Catchup allowance reserve is 30%.',{conversationId:'correction'});const before=await store.list();
 assert.equal((await store.quality('catchup allowance')).conflicts.length,1);
 await store.recordEvidence({id:first.id,otherId:second.id,action:'superseded'});await store.recordEvidence({id:second.id,action:'confirm'});
 assert.equal((await store.recall('catchup allowance reserve'))[0].id,second.id);assert.equal((await store.recall('50%'))[0].evidence.supersededBy.text,before[0].text);assert.deepEqual(await store.list(),before);assert.equal(store.wake().corrections[0].newerId,second.id);
 await assert.rejects(store.recordEvidence({id:second.id,otherId:first.id,action:'superseded'}),/cycle/);store.close();store=new MemoryStore(dir);await store.init();assert.ok((await store.recall('30%'))[0].evidence.confirmedAt);await store.recordEvidence({id:first.id,otherId:second.id,action:'clear'});assert.equal(store.wake().corrections,undefined);store.close();
});
test('different topic quantities do not become proven contradictions or erase source material',()=>{const a={id:'a',text:'Phoenix export preview size is 256 MB.'},b={id:'b',text:'Phoenix export preview size is 512 MB.'},c={id:'c',text:'Bird illustration uses 12 GB.'};const pairs=memoryConflicts([a,b,c]);assert.equal(pairs.length,1);assert.match(pairs[0].notice,/Possible/);assert.equal(memoryConflicts([a,b],{ignored:new Set(['a:b'])}).length,0);});
test('historical project facts rank above distractors in representative recall queries',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-evidence-queries-'));assert.equal(path.dirname(dir),os.tmpdir());const store=new MemoryStore(dir);t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true});});
 const facts=[['reserve','Alex intended 30% allowance left; catchup protects that reserve.'],['phone','Phone relay uses Tailscale Serve: tailnet-only HTTPS. PC must stay awake.'],['backup','Context import has a 256 MB JSON limit; attachment contents require a separate transfer.'],['orchestration','Automatic orchestration reviews evidence, requests revisions and advances dependencies. Human review optional.'],['model','Luna produced 706 bytes against a 512-byte summary limit. Sol saved 12 summaries.']];const ids=new Map();for(const[k,text]of facts)ids.set(k,(await store.note(text)).id);
 for(const text of ['A phone illustration in purple.','A model railway planned for next month.','Book review notes about automatic writing.','A data transfer cable was misplaced.'])await store.note(text);
 const queries=[['allowance reserve','reserve'],['Tailscale relay','phone'],['JSON import 256','backup'],['orchestration evidence revisions','orchestration'],['Luna summary bytes','model']];for(const[q,k]of queries)assert.equal((await store.recall(q))[0].id,ids.get(k),q);
});
