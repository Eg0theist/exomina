import test from 'node:test';
import assert from 'node:assert/strict';
import {ChatMemoryPages} from '../desktop/chat-memory-pages.mjs';
import {ConversationTools} from '../desktop/conversation-tools.mjs';
import {fingerprint} from '../desktop/chat-memory-records.mjs';
import {historyFixture,traverse,unpack} from './support/ranked-history-fixture.mjs';

const desc=(count,start=count-1)=>Array.from({length:count},(_,i)=>start-i);
const identities=rows=>rows.map(row=>[row.conversation.id,row.id]);

for(const sizes of [[1],[10],[20],[3,20,1,7]]){
  test('ranked continuation preserves declared identities at page sizes '+sizes,async t=>{
    const f=await historyFixture(t);
    for(let i=0;i<35;i++)await f.add('fallback','user','amber passage '+String(i).padStart(3,'0'));
    for(let i=0;i<80;i++)await f.add('ties','user','heliograph identical body');
    for(let i=0;i<40;i++)await f.add('tools','echo','saffron '.repeat(8)+String(i).padStart(3,'0'));
    for(let i=40;i<120;i++)await f.add('tools','echo','saffron '+'padding '.repeat(80)+String(i).padStart(3,'0'));
    f.sync();
    for(const [id,query,expected,matchedAll] of [['fallback','amber nonexistent',desc(35),false],['ties','heliograph',desc(80),true],['tools','saffron',[...desc(40),...desc(80,119)],true]]){
      const found=await traverse(f,id,query,sizes);
      assert.deepEqual(found.results.map(row=>row.id),expected,id);
      assert.equal(new Set(found.results.map(row=>row.id)).size,expected.length);
      assert.ok(found.pages.every(page=>page.coverage==='complete'&&page.matchedAll===matchedAll));
      assert.ok(found.pages.every(page=>page.cursor===found.pages[0].cursor));
      const last=found.results.at(-1),original=unpack(await f.api.call('conversation_zoom',{conversationId:id,id:last.id,count:1},id));
      assert.ok(JSON.stringify(original).includes(query.split(' ')[0]));
    }
  });
}

test('cross-chat score and id ties have a total order and cursor replay is idempotent',async t=>{
  const f=await historyFixture(t);
  for(const id of ['zeta','alpha'])for(let i=0;i<4;i++)await f.add(id,'user','crosschat same body');
  f.sync();
  const page=unpack(await f.api.call('conversation_find',{query:'crosschat',limit:3},'alpha'));
  assert.deepEqual(identities(page.results),[['alpha',3],['zeta',3],['alpha',2]]);
  const args={query:'crosschat',limit:3,offset:3,cursor:page.cursor};
  assert.deepEqual(unpack(await f.api.call('conversation_find',args,'alpha')),unpack(await f.api.call('conversation_find',args,'alpha')));
  await assert.rejects(f.api.call('conversation_find',{...args,cursor:'unknown'},'alpha'),/cursor expired or changed/);
  await assert.rejects(f.api.call('conversation_find',{query:'crosschat',offset:3},'alpha'),/returned cursor/);
  assert.ok(f.api.definitions.find(row=>row.name==='conversation_find').inputSchema.properties.cursor);
});

test('cursors remain bound to owner, exact query, and currently authorized canonical scope',async t=>{
  const f=await historyFixture(t);for(const id of ['one','two'])for(let i=0;i<3;i++)await f.add(id,'user','scope witness');f.sync();
  const first=unpack(await f.api.call('conversation_find',{query:'scope',limit:1},'one'));
  const args={query:'scope',cursor:first.cursor,offset:1,limit:1};
  await assert.rejects(f.api.call('conversation_find',args,'two'),/cursor expired or changed/);
  await assert.rejects(f.api.call('conversation_find',{...args,query:'witness'},'one'),/cursor expired or changed/);
  await assert.rejects(f.api.call('conversation_find',{...args,conversationId:'one'},'one'),/cursor expired or changed/);
  f.setShared(false);await assert.rejects(f.api.call('conversation_find',args,'one'),/cursor expired or changed/);
  await assert.rejects(f.api.call('conversation_find',{...args,conversationId:'two'},'one'),/Shared memory is off/);
  const privatePage=await f.find('one','scope',{limit:1});assert.ok(privatePage.results.every(row=>row.conversation.id==='one'));
  f.setShared(true);f.chats.find(row=>row.id==='two').private=true;
  await assert.rejects(f.api.call('conversation_find',args,'one'),/cursor expired or changed/);
});

test('appends do not promote new hits into an existing snapshot and explicit restart sees them',async t=>{
  const f=await historyFixture(t);for(let i=0;i<4;i++)await f.add('one','user','append witness');f.sync();
  const first=await f.find('one','append',{limit:2});
  await f.add('one','user','append witness');f.sync();
  const next=await f.find('one','append',{cursor:first.cursor,offset:first.nextOffset,limit:2});
  assert.deepEqual(next.results.map(row=>row.id),[1,0]);assert.equal(next.nextOffset,null);
  assert.deepEqual((await f.find('one','append',{limit:2})).results.map(row=>row.id),[4,3]);
});

test('source removal and recreated identities invalidate cached excerpts',async t=>{
  const f=await historyFixture(t);for(let i=0;i<3;i++)await f.add('one','user','removal witness');f.sync();
  const first=await f.find('one','removal',{limit:1});await f.tree.removeChat('one');
  await assert.rejects(f.find('one','removal',{cursor:first.cursor,offset:1}),/cursor expired or changed/);
  await f.add('one','user','different replacement');f.sync();
  await assert.rejects(f.find('one','removal',{cursor:first.cursor,offset:1}),/cursor expired or changed/);
});

test('actual source repair invalidates snapshot even before index catches up',async t=>{
  const f=await historyFixture(t),parts=['repair needle','repair needle final'];
  f.chats.push({id:'one',title:'one',messages:[]});
  for(const text of parts)await f.tree.append('one',{key:'followup:case:answer:'+fingerprint(text)+':part:0',kind:'assistant',role:'assistant',text,createdAt:text===parts[1]?'2026-11-01T00:00:00Z':null,metadata:{followupId:'case'}});
  await f.tree.append('one',{key:'followup:case:answer:part:0',kind:'assistant',role:'assistant',text:parts[1],createdAt:'2026-11-01T00:00:00Z',metadata:{followupId:'case'}});
  f.sync();const first=await f.find('one','repair',{limit:1});
  assert.equal((await f.tree.repairFollowupBatch('one',[{followupId:'case',parts:[parts[1]],createdAt:'2026-11-01T00:00:00Z'}])).removed,1);
  await assert.rejects(f.find('one','repair',{cursor:first.cursor,offset:1}),/cursor expired or changed/);
  const lagged=await f.find('one','repair',{limit:1});assert.equal(lagged.coverage,'partial');assert.ok(lagged.coverageReasons.includes('index-lag'));
});

test('cursor expiry, LRU eviction, byte limits and process-local restart are explicit',async t=>{
  let now=100;const cache=new ChatMemoryPages({now:()=>now,ttlMs:20,maxEntries:2,maxBytes:100000});
  const f=await historyFixture(t,{searchPages:cache});for(let i=0;i<3;i++)await f.add('one','user','lifecycle witness');f.sync();
  const a=await f.find('one','lifecycle',{limit:1}),b=await f.find('one','witness',{limit:1});
  await f.find('one','lifecycle',{cursor:a.cursor,limit:1});
  await f.find('one','lifecycle witness',{limit:1});
  await assert.rejects(f.find('one','witness',{cursor:b.cursor,offset:1}),/cursor expired or changed/);
  assert.equal(cache.status().snapshots,2);assert.ok(cache.status().bytes<=100000);
  now=120;await assert.rejects(f.find('one','lifecycle',{cursor:a.cursor,offset:1}),/cursor expired or changed/);assert.equal(cache.status().snapshots,0);
  const next=await f.find('one','lifecycle',{limit:1});
  const restarted=new ConversationTools({getConversations:()=>f.chats,getMemoryEnabled:()=>true,getSearch:async()=>f.search});
  await assert.rejects(restarted.call('conversation_find',{conversationId:'one',query:'lifecycle',cursor:next.cursor,offset:1},'one'),/cursor expired or changed/);
  const tiny=new ChatMemoryPages({maxBytes:1});assert.throws(()=>tiny.page(f.search,{owner:'one',query:'lifecycle',chatIds:['one']}),/too large/);
});

test('fixed candidate windows disclose partial coverage instead of claiming complete history',async t=>{
  const f=await historyFixture(t);for(let i=0;i<270;i++)await f.add('one','user','window identical');f.sync();
  const found=await traverse(f,'one','window',[20]);
  assert.deepEqual(found.results.map(row=>row.id),desc(256,269));
  assert.ok(found.pages.every(page=>page.coverage==='partial'&&page.coverageReasons.includes('conversation-window')&&page.windowResults===256));
  assert.equal(found.pages.at(-1).nextOffset,null);
  assert.ok(f.api.definitions.find(row=>row.name==='conversation_find').description.includes('nextOffset:null only ends that window'));
});

test('verification, candidate, byte and index limits do not manufacture an any-word absence',async t=>{
  const f=await historyFixture(t);
  await f.add('one','echo','abc bcd cde abs bse sen ent missing fragment');await f.add('one','echo','abc bcd cde abs bse sen ent another fragment');f.sync();
  const exhausted=f.search.snapshot('abcde absent',{chatIds:['one']},{maxExamined:1});
  assert.equal(exhausted.coverage,'partial');assert.ok(exhausted.reasons.includes('tool-candidate-budget'));assert.equal(exhausted.mode,'all');assert.deepEqual(exhausted.results,[]);
  const timed=f.search.snapshot('abcde absent',{chatIds:['one']},{maxMs:0,now:(()=>{let n=0;return()=>n++;})()});
  assert.ok(timed.reasons.includes('verification-time-budget'));assert.equal(timed.mode,'all');
  const small=f.search.snapshot('abcde absent',{chatIds:['one']},{maxBytes:1});
  assert.ok(small.reasons.includes('source-byte-budget'));assert.equal(small.mode,'all');
  await f.add('one','user','unindexed extra');
  const lagged=f.search.snapshot('unknown absent',{chatIds:['one']});assert.ok(lagged.reasons.includes('index-lag'));assert.equal(lagged.mode,'all');
});


test('exact tool-result and UTF-8 byte boundaries distinguish complete and partial captures',async t=>{
  const f=await historyFixture(t),text='métrique boundary 😀';
  for(let i=0;i<3;i++)await f.add('one','echo',text);f.sync();
  const complete=f.search.snapshot('boundary',{chatIds:['one']},{toolLimit:3,maxBytes:Buffer.byteLength(text)*3});
  assert.equal(complete.coverage,'complete');assert.equal(complete.results.length,3);
  const limited=f.search.snapshot('boundary',{chatIds:['one']},{toolLimit:2});
  assert.equal(limited.coverage,'partial');assert.deepEqual(limited.reasons,['tool-window']);assert.equal(limited.results.length,2);
  const bytes=f.search.snapshot('boundary',{chatIds:['one']},{maxBytes:Buffer.byteLength(text)*3-1});
  assert.equal(bytes.coverage,'partial');assert.deepEqual(bytes.reasons,['source-byte-budget']);assert.equal(bytes.results.length,2);
  assert.ok(complete.results.every(row=>row.snippet===text));
});

test('false-positive trigram candidates never become exact tool hits',async t=>{
  const f=await historyFixture(t);await f.add('one','echo','abc bcd cde separated');await f.add('one','echo','literal abcde');f.sync();
  const page=await f.find('one','abcde');assert.equal(page.coverage,'complete');assert.deepEqual(page.results.map(row=>row.id),[1]);
  for(const row of page.results){assert.equal(row.sourceHash,undefined);assert.equal(row.score,undefined);assert.equal(row.text,undefined);}
});

test('an authorized chat with no indexed original does not invalidate another chat’s replay',async t=>{
  const f=await historyFixture(t);for(let i=0;i<3;i++)await f.add('one','user','replay empty scope');f.chats.push({id:'empty',title:'empty',messages:[]});f.sync();
  const first=unpack(await f.api.call('conversation_find',{query:'replay',limit:1},'one'));
  const next=unpack(await f.api.call('conversation_find',{query:'replay',limit:1,cursor:first.cursor,offset:1},'one'));
  assert.deepEqual(next.results.map(row=>row.id),[1]);
  f.chats.reverse();
  assert.deepEqual(unpack(await f.api.call('conversation_find',{query:'replay',limit:1,cursor:first.cursor,offset:1},'one')).results,next.results);
});
