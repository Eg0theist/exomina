import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { ChatMemoryTree } from '../desktop/chat-memory-tree.mjs';
import { ChatMemoryService } from '../desktop/chat-memory-service.mjs';
import { ChatMemorySearch, runIndexRequest, searchTokens } from '../desktop/chat-memory-search.mjs';
import { ConversationTools } from '../desktop/conversation-tools.mjs';
import {fingerprint} from '../desktop/chat-memory-records.mjs';
import { temporaryDirectory } from './support/temporary-directory.mjs';

const unpack = response => JSON.parse(response.content[0].text);
// Runs index requests inline, standing in for the worker thread.
const inlineWorker = dataDir => {
  const listeners = new Map();
  return { unref() {}, terminate() {}, on(event, fn) { listeners.set(event, fn); }, off(event) { listeners.delete(event); },
    postMessage(request) { setImmediate(() => { try { listeners.get('message')?.({ ok: true, ...runIndexRequest(dataDir, request) }); } catch (error) { listeners.get('message')?.({ error: error.message }); } }); } };
};
async function fixture(t) {
  let service;
  const directory = await temporaryDirectory(t, 'exomina-chat-memory-search-', {
    dispose: () => service?.close(),
  });
  const tree = new ChatMemoryTree(directory);
  const search = new ChatMemorySearch(directory, { createWorker: inlineWorker, delay: 5 });
  service = new ChatMemoryService({
    tree, search, settings: () => ({ chatMemoryEnabled: true }),
  });
  await tree.init();
  await search.init();
  return { tree, search, service, directory };
}
const event = (key, kind, text, extra = {}) => ({ key, kind, text, createdAt: '2026-10-13T10:00:00Z', ...extra });

test('tokens ignore short words and surrounding punctuation', () => {
  assert.deepEqual(searchTokens('  "Crash" of 14b5bbb, in the  M9?'), ['crash', '14b5bbb', 'the']);
  assert.deepEqual(searchTokens('a b'), []);
});

test('repair revision rebuilds an already indexed chat after cleanup without a service notification',async t=>{
  const f=await fixture(t),answer='Traceable canonical answer.',date='2026-10-28T10:00:00Z';
  for(const text of ['Traceable','Traceable canonical',answer])await f.tree.append('chat',{key:'followup:repair:answer:'+fingerprint(text)+':part:0',kind:'assistant',role:'assistant',text,createdAt:text===answer?date:null,metadata:{followupId:'repair'}});
  await f.search.sync('chat');assert.equal(f.search.status().documents,3);
  await f.service.recordFollowup('chat',{id:'repair',answer,status:'answered',finishedAt:date},{repair:false});
  const repaired=await f.tree.repairFollowupBatch('chat',[{followupId:'repair',parts:[answer],createdAt:date}]);
  assert.equal(repaired.removed,2);
  // The process could stop here. No remove/touch call is needed for recovery.
  await f.search.sync('chat');assert.equal(f.search.status().documents,1);
  assert.deepEqual(f.search.find('canonical',{chatIds:['chat']}).results.map(row=>row.id),[2]);
  assert.equal((await f.tree.zoom('chat',0)).retainedId,2);
});

test('a prior idle deadline cannot stop a long active indexing request',async t=>{
  const f=await fixture(t);let calls=0,terminated=0;
  const search=await new ChatMemorySearch(f.directory,{idleMs:40,createWorker:dataDir=>{
    const listeners=new Map();
    return {unref(){},on(event,fn){listeners.set(event,fn);},off(event){listeners.delete(event);},terminate(){terminated++;listeners.get('exit')?.(0);},postMessage(request){const delay=++calls===1?0:80;setTimeout(()=>{try{listeners.get('message')?.({ok:true,...runIndexRequest(dataDir,request)});}catch(error){listeners.get('message')?.({error:error.message});}},delay);}};
  }}).init();
  try{
    await f.tree.append('chat',event('first','user','First indexed passage.'));
    await search.sync('chat');
    await new Promise(resolve=>setTimeout(resolve,10));
    await f.tree.append('chat',event('second','user','Second indexed passage.'));
    await search.sync('chat');
    assert.equal(terminated,0);assert.equal(search.status().documents,2);assert.equal(search.status().error,null);
  }finally{await search.close();}
});

test('ranked search puts conversation text before tool output and keeps hits traceable', async t => {
  const f = await fixture(t);
  await f.tree.append('chat', event('u1', 'user', 'The suppressor build failed with address 14b5bbb at level load.'));
  await f.tree.append('chat', event('t1', 'echo', 'dump 14b5bbb 14b5bbb 14b5bbb 14b5bbb module lookup'));
  await f.tree.append('chat', event('a1', 'assistant', 'Unrelated reply about food.'));
  await f.search.sync('chat');
  const found = f.search.find('crash address 14B5BBB', { chatIds: ['chat'] });
  assert.equal(found.results[0].source, 'conversation', 'conversation text outranks a repetitive tool dump');
  assert.equal(found.results[0].id, 0);
  assert.equal(found.mode, 'any', 'falls back to any word when not every word matches');
  assert.ok(found.results.some(hit => hit.source === 'tool'));
  assert.equal(f.search.find('zzzzqqq', { chatIds: ['chat'] }).results.length, 0);
  assert.deepEqual(f.search.find('address', { chatIds: [] }).results, []);
  assert.match(JSON.stringify(await f.tree.zoom('chat', found.results[0].id)), /suppressor/);
});

test('superseded streamed snapshots are not indexed and later records are caught up incrementally', async t => {
  const f = await fixture(t);
  for (const [index, hash] of ['aaa1', 'bbb2', 'ccc3'].entries()) await f.tree.append('chat', event(`call:output:${hash}:part:0`, 'echo', 'growing snapshot ' + 'x'.repeat(index) + ' marker-' + hash));
  await f.tree.append('chat', event('u1', 'user', 'plain question about snapshots'));
  await f.search.sync('chat');
  assert.deepEqual(f.search.find('marker-', { chatIds: ['chat'] }).results.map(hit => hit.id), [2]);
  await f.tree.append('chat', event('u2', 'user', 'a later question about wibblewobble'));
  await f.search.sync('chat'); await f.search.sync('chat');
  assert.equal(f.search.status().documents, 3);
  assert.equal(f.search.find('wibblewobble', { chatIds: ['chat'] }).results[0].id, 4);
});

test('removing a chat or a deleted chat clears its documents', async t => {
  const f = await fixture(t);
  await f.tree.append('one', event('u', 'user', 'findable text alpha'));
  await f.tree.append('two', event('u', 'user', 'findable text beta'));
  await f.search.backfill();
  assert.equal(f.search.find('findable').results.length, 2);
  await f.service.remove('one');
  assert.deepEqual(f.search.find('findable').results.map(hit => hit.chatId), ['two']);
  await f.tree.removeChat('two'); await f.search.backfill();
  assert.equal(f.search.status().documents, 0);
});

test('search covers the middle of bulky output and retires a snapshot indexed in an earlier pass',async t=>{
  const f=await fixture(t);
  await f.tree.append('chat',event('call:output:abc1:part:0','echo','obsolete-first-snapshot'));
  await f.search.sync('chat');
  const dump='head '.repeat(1600)+'middle-needle-7733'+' tail'.repeat(1800);
  await f.tree.append('chat',event('call:output:abc2:part:0','echo',dump));
  await f.search.sync('chat');
  assert.equal(f.search.find('obsolete-first-snapshot').results.length,0);
  assert.deepEqual(f.search.find('middle-needle-7733').results.map(hit=>hit.id),[1]);
  assert.equal(f.search.status().documents,1);
});

test('conversation_find respects shared-memory scope and returns ids for conversation_zoom', async t => {
  const f = await fixture(t);
  const chats = [{ id: 'current', title: 'Now', messages: [] }, { id: 'other', title: 'Private', messages: [] }];
  let shared = false;
  const tools = new ConversationTools({ getConversations: () => chats, getMemoryEnabled: () => shared, getChatMemory: async () => f.tree, getSearch: async chat => { await f.search.flush(chat.id); return f.search; } });
  await f.tree.append('current', event('u', 'user', 'remember the nightglass codename'));
  await f.tree.append('other', event('u', 'user', 'nightglass in the other chat'));
  await f.search.backfill();
  assert.ok(tools.definitions.some(tool => tool.name === 'conversation_find'));
  let found = unpack(await tools.call('conversation_find', { query: 'nightglass' }, 'current'));
  assert.deepEqual(found.results.map(hit => hit.conversation.id), ['current']);
  shared = true;
  found = unpack(await tools.call('conversation_find', { query: 'nightglass' }, 'current'));
  assert.equal(found.results.length, 2);
  const zoomed = unpack(await tools.call('conversation_zoom', { conversationId: 'other', id: found.results.find(hit => hit.conversation.id === 'other').id, count: 1 }, 'current'));
  assert.match(JSON.stringify(zoomed), /other chat/);
  assert.equal(unpack(await tools.call('conversation_find', { query: 'ab' }, 'current')).ignoredShortWords, true);
  await assert.rejects(tools.call('conversation_find', { query: ' ' }, 'current'), /Search for/);
});

test('any fragment of tool output is found, and outputs that only share its letters are not', async t => {
  const f = await fixture(t);
  await f.tree.append('chat', event('t1', 'echo', 'Reading desktop/chat-memory-compactor.mjs now'));
  await f.tree.append('chat', event('t2', 'echo', 'compact disc; actor.mjs; omp'));
  await f.tree.append('chat', event('t3', 'tool', 'workspace_shell\n{"command":"sha256 9f3ac41d77be0012"}'));
  await f.search.sync('chat');
  assert.deepEqual(f.search.find('ompactor.mj', { chatIds: ['chat'] }).results.map(hit => hit.id), [0], 'the second output holds every trigram but not the fragment');
  const hash = f.search.find('c41d77be', { chatIds: ['chat'] }).results;
  assert.deepEqual(hash.map(hit => [hit.id, hit.source]), [[2, 'tool']]);
  assert.match(hash[0].snippet, /9f3ac41d77be0012/);
  assert.deepEqual(f.search.find('COMPACTOR actor.mjs', { chatIds: ['chat'] }).results.map(hit => hit.id), [0], 'every word must occur');
  assert.deepEqual(f.search.find('ompactor.mj', { chatIds: ['elsewhere'] }).results, []);
});

test('an index of the earlier design is rebuilt from the originals and its space is returned', async t => {
  const f = await fixture(t);
  const { DatabaseSync } = await import('node:sqlite'), { stat } = await import('node:fs/promises');
  const file = path.join(f.directory, 'chat-memory', 'search.sqlite');
  await f.tree.append('chat', event('u1', 'user', 'a question about the heliograph'));
  await f.tree.append('chat', event('t1', 'echo', 'tool output naming the heliograph-dial once'));
  await f.search.sync('chat');
  await f.search.close();
  // Stand in for the earlier design: tool text inside the conversation table, version 3, and bulk.
  const old = new DatabaseSync(file);
  old.exec("DELETE FROM tool_docs; DROP TABLE tool_index; UPDATE search_meta SET value='3' WHERE key='index-version';");
  const fill = old.prepare("INSERT INTO search_docs(body, tool, chat_id, id, role, kind, created_at) VALUES('',?,'gone',?,'tool','echo','')");
  old.exec('BEGIN'); for (let k = 0; k < 400; k++) fill.run(('bulk ' + k + ' ').repeat(2000), k); old.exec('COMMIT'); old.exec('PRAGMA wal_checkpoint(TRUNCATE)'); old.close();
  const before = (await stat(file)).size;
  const search = await new ChatMemorySearch(f.directory, { createWorker: inlineWorker, delay: 5 }).init();
  try {
    await search.sync('chat');
    assert.equal(search.status().documents, 2);
    assert.deepEqual(search.find('heliograph-dial').results.map(hit => [hit.id, hit.source]), [[1, 'tool']]);
    assert.deepEqual(search.find('heliograph').results.map(hit => hit.source), ['conversation', 'tool']);
    assert.equal(search.find('bulk').results.length, 0);
    await search.sync('chat');
  } finally { await search.close(); }
  const after = (await stat(file)).size;
  assert.ok(after < before / 10, `file shrank from ${before} to ${after}`);
});

test('deleting a chat removes its tool output from the fragment index', async t => {
  const f = await fixture(t);
  await f.tree.append('one', event('t', 'echo', 'findable needle-aaa output'));
  await f.tree.append('two', event('t', 'echo', 'findable needle-bbb output'));
  await f.search.backfill();
  assert.equal(f.search.find('needle').results.length, 2);
  await f.service.remove('one');
  assert.deepEqual(f.search.find('needle').results.map(hit => hit.chatId), ['two']);
  assert.equal(f.search.status().documents, 1);
});
