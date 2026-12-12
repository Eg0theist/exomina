import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Store} from '../desktop/store.mjs';
import {
  scanState, diffState, applyJournal, readLibrary, writeDigests, readDigests,
  appendJournal, startJournal, readJournal, DIGESTS, JOURNAL,
} from '../desktop/state-journal.mjs';

const clone=value=>JSON.parse(JSON.stringify(value));
const fixture=(count=2000)=>({settings:{},conversations:[{id:'chat',title:'Before',messages:Array.from({length:count},(_,i)=>({id:'m'+i,content:'Body '+i}))}]});
const next=()=>new Promise(resolve=>setImmediate(resolve));
const replay=(before,result)=>applyJournal(clone(before),[result.ops.map(text=>JSON.parse(text))]);

// Advance only a synthetic processing clock. Real setImmediate callbacks prove
// that the production traversal returns control, without machine-speed limits.
async function clocked(run){
  const original=globalThis.performance;let time=0;
  globalThis.performance={now:()=>time};
  try{return await run(()=>{time++;});}finally{globalThis.performance=original;}
}
function observeGets(entry,advance,onGet=()=>{}){
  const original=entry.messages;let gets=0;
  entry.messages=new Proxy(original,{get(target,key){if(key==='get')return id=>{gets++;advance();onGet(gets);return target.get(id);};const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}});
  return ()=>gets;
}

test('journal reads yield between verified frames and keep the exact readable prefix', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'exomina-journal-read-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const state = fixture(2), snapshot = JSON.stringify(state);
  const base = createHash('sha256').update(snapshot).digest('hex');
  const journal = path.join(dir, JOURNAL);
  await writeFile(path.join(dir, 'state.json'), snapshot);
  let validBytes = await startJournal(dir, {base});
  const batches = [];
  for (let index = 0; index < 16; index++) {
    const message = {id: 'm0', content: 'Replayed 日本語 🌙 ' + index};
    const ops = [['msg', 'chat', message.id, message]];
    batches.push(ops);
    validBytes += await appendJournal(journal, ops.map(op => JSON.stringify(op)));
  }
  const torn = Buffer.from('unfinished 🌙').subarray(0, -1);
  await writeFile(journal, torn, {flag: 'a'});

  await clocked(async advance => {
    const parse = JSON.parse;
    let frames = 0, callbackAt;
    const mock = t.mock.method(JSON, 'parse', (...args) => {
      const result = parse(...args);
      if (Array.isArray(result) && result[0]?.[0] === 'msg') {
        frames++;
        advance();
        if (frames === 1) {
          setImmediate(() => { callbackAt = frames; });
        }
      }
      return result;
    });
    try {
      const result = await readJournal(journal);
      await next();
      assert.deepEqual(result.batches, batches);
      assert.equal(result.validBytes, validBytes);
      assert.equal(result.damaged, true);
      assert.ok(callbackAt > 0 && callbackAt < batches.length,
        `Callback ran after ${callbackAt} of ${batches.length} frames`);
    } finally {
      mock.mock.restore();
    }
  });

  state.conversations[0].messages[0] = batches.at(-1)[0][3];
  assert.deepEqual(await readLibrary(dir), state);
});

test('recent comparison serves event callbacks before scanning every skipped body',async()=>{
  const state=fixture(),{cache}=await scanState(state),entry=cache.conversations.get('chat');
  await clocked(async advance=>{
    const gets=observeGets(entry,advance);let observed;
    setImmediate(()=>{observed=gets();});
    const result=await diffState(state,cache,{recent:true});
    await next();assert.ok(observed<state.conversations[0].messages.length-16,'event callback preceded the end of old-body lookups');
    assert.deepEqual(result.ops,[]);
  });
});

test('deletion checks yield while traversing durable membership',async()=>{
  const state=fixture(),{cache}=await scanState(state),entry=cache.conversations.get('chat');
  await clocked(async advance=>{
    const ids=entry.ids;let reads=0,observed;
    entry.ids=new Proxy(ids,{get(target,key,receiver){if(/^\d+$/.test(String(key))){reads++;advance();}return Reflect.get(target,key,receiver);}});
    setImmediate(()=>{observed=reads;});
    const result=await diffState(state,cache,{recent:true});
    await next();assert.ok(observed<ids.length,'event callback preceded the end of membership checks');
    assert.deepEqual(result.ops,[]);
  });
});

test('interruption during skipped bodies discards tentative work before all lookups',async()=>{
  const state=fixture(),{cache}=await scanState(state),entry=cache.conversations.get('chat');
  state.settings.changed=true;
  await clocked(async advance=>{
    const gets=observeGets(entry,advance);let stop=false;
    setImmediate(()=>{stop=true;});
    const result=await diffState(state,cache,{recent:true,shouldAbort:()=>stop});
    assert.deepEqual(result,{aborted:true});assert.ok(gets()<state.conversations[0].messages.length-16);
  });
  assert.ok((await diffState(state,cache)).ops.some(text=>JSON.parse(text)[0]==='top'),'aborted work did not advance the durable baseline');
});

for(const duplicate of [false,true])test('identity changes across a yield request a snapshot'+(duplicate?' including duplicates':''),async()=>{
  const state=fixture(),{cache}=await scanState(state),entry=cache.conversations.get('chat');
  await clocked(async advance=>{
    observeGets(entry,advance);setImmediate(()=>{state.conversations[0].messages.at(-1).id=duplicate?'m0':'changed-id';});
    const result=await diffState(state,cache,{recent:true});
    assert.deepEqual(result,{snapshot:true},'a journal must not mix captured order with changed payload identity');
  });
});

test('a captured pass keeps membership and serialized digests through concurrent raw edits',async()=>{
  const state=fixture(),before=clone(state),{cache}=await scanState(state),chat=state.conversations[0];
  chat.messages[0].content='Captured body';const captured=clone(state);
  await clocked(async advance=>{
    observeGets(cache.conversations.get('chat'),advance);
    setImmediate(()=>{
      chat.messages[0].content='Later body';
      chat.messages.splice(3,1,{id:'replacement',content:'Replacement'});
      chat.messages.reverse();chat.messages.push({id:'appended',content:'New'});
    });
    const result=await diffState(state,cache);
    assert.ok(result.ops,'captured array still produces a coherent batch');
    // Bodies may be read at different times, but replay order cannot include
    // an uncaptured append or the replacement object.
    const written=replay(before,result);
    assert.deepEqual(written.conversations[0].messages.map(m=>m.id),captured.conversations[0].messages.map(m=>m.id));
    result.commit();
    assert.deepEqual(await diffState(state,cache),{snapshot:true,purge:true});
  });
});

test('prefix/order comparison yields and replays the captured order exactly',async()=>{
  const state=fixture(),before=clone(state),{cache}=await scanState(state),entry=cache.conversations.get('chat');
  state.conversations[0].messages.push({id:'new',content:'New'});
  await clocked(async advance=>{
    const original=entry.ids;let reads=0,observed;
    // Schedule only when prefix comparison starts, after deletion checks.
    // A prior yield cannot satisfy this phase-specific assertion.
    entry.ids=new Proxy(original,{get(target,key,receiver){if(/^\d+$/.test(String(key))){reads++;advance();if(reads===original.length+1)setImmediate(()=>{observed=reads-original.length;});}return Reflect.get(target,key,receiver);}});
    const result=await diffState(state,cache,{recent:true});await next();
    assert.ok(observed>0&&observed<original.length);
    assert.deepEqual(replay(before,result),state);result.commit();
    assert.deepEqual((await diffState(state,cache)).ops,[]);
  });
});

test('production Store converges after edits, replacement visits and overlapping recent/full saves',async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),'exomina-save-cooperation-test-'));
  let store;
  try{
    store=new Store(dir,{journal:true});await store.init();
    const chat=store.create('codex');chat.messages=fixture().conversations[0].messages;
    const privateChat=store.create('codex',{isPrivate:true});privateChat.messages.push({content:'PRIVATE_COOPERATION'});
    await store.save();
    const {cache}=await scanState(store.state,{omit:c=>c.private===true});store.cache=cache;
    let nested;
    await clocked(async advance=>{
      observeGets(store.cache.conversations.get(chat.id),advance);
      setImmediate(()=>{
        chat.messages[0].content='Old body edit';chat.messages.splice(4,1,{id:'new-id',content:'Replacement'});chat.messages.reverse();
        chat.messages.push({content:'Added while saving'});
        nested=store.save({recent:true});assert.equal(typeof chat.messages.at(-1).id,'string','IDs remain synchronous');
      });
      const full=store.save();await full;await nested;await store.queue;
    });
    await store.save();await store.queue;
    const expected=clone({...store.state,conversations:store.state.conversations.filter(c=>c.private!==true)});
    assert.deepEqual(await readLibrary(dir),expected);
    const reopened=new Store(dir,{journal:true});await reopened.init();
    assert.deepEqual(clone(reopened.state),expected);
  }finally{await store?.queue.catch(()=>{});await rm(dir,{recursive:true,force:true});}
});


test('metadata and order work yields across many empty chats',async()=>{
  const state={settings:{},conversations:Array.from({length:2000},(_,i)=>({id:'c'+i,title:'Chat '+i,messages:[]}))};
  const {cache}=await scanState(state);state.conversations.reverse();
  await clocked(async advance=>{
    let reads=0,observed;
    for(const chat of state.conversations){const title=chat.title;Object.defineProperty(chat,'title',{enumerable:true,get(){reads++;advance();return title;}});}
    setImmediate(()=>{observed=reads;});
    const result=await diffState(state,cache,{recent:true});await next();
    assert.ok(observed<state.conversations.length,'event callback ran before all metadata was processed');
    assert.deepEqual(replay({...state,conversations:[...state.conversations].reverse()},result),clone(state));
  });
});

test('a missing late member still requests purge after yielding',async()=>{
  const state=fixture(),{cache}=await scanState(state),entry=cache.conversations.get('chat');
  state.conversations[0].messages.pop();
  await clocked(async advance=>{
    const ids=entry.ids;let read=0,observed;
    entry.ids=new Proxy(ids,{get(target,key,receiver){if(/^\d+$/.test(String(key))){read++;advance();}return Reflect.get(target,key,receiver);}});
    setImmediate(()=>{observed=read;});
    assert.deepEqual(await diffState(state,cache),{snapshot:true,purge:true});
    await next();assert.ok(observed<ids.length);
  });
});

test('captured chat objects survive replacement while a later pass persists the replacement',async()=>{
  const state=fixture(),before=clone(state),{cache}=await scanState(state);
  await clocked(async advance=>{
    observeGets(cache.conversations.get('chat'),advance);
    setImmediate(()=>{state.conversations=[{id:'chat',title:'Replacement chat',messages:[{id:'m0',content:'Replacement body'}]}];});
    const result=await diffState(state,cache,{recent:true});
    assert.deepEqual(replay(before,result),before);result.commit();
    assert.deepEqual(await diffState(state,cache),{snapshot:true,purge:true});
  });
});

test('small and oversized item hashes stay compatible with legacy SHA-256 digests',async()=>{
  const special='\0\ufeff\ud800\udfff e\u0301 日本語 😀';
  const state={settings:{text:special},conversations:[{id:'unicode',title:special,messages:[
    {id:'small',content:special},{id:'large',content:special+'x'.repeat(600000)}
  ]}]};
  const legacy=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,32);
  const {cache,chunks}=await scanState(state,{collect:true}),entry=cache.conversations.get('unicode');
  assert.deepEqual(JSON.parse(chunks.join('')),state);
  assert.equal(cache.top.get('settings'),legacy(state.settings));
  assert.equal(entry.meta,legacy({id:'unicode',title:special}));
  for(const message of state.conversations[0].messages)assert.equal(entry.messages.get(message.id),legacy(message));
  const dir=await mkdtemp(path.join(tmpdir(),'exomina-save-digests-test-'));
  try{
    // Existing sidecar format can be read and compared without any migration.
    await writeDigests(dir,'synthetic-base',cache);
    const disk=JSON.parse(await readFile(path.join(dir,DIGESTS),'utf8'));
    disk.conversations[0][3]=state.conversations[0].messages.map(legacy);
    await writeFile(path.join(dir,DIGESTS),JSON.stringify(disk));
    const recovered=await readDigests(dir,'synthetic-base',state);
    assert.ok(recovered);assert.deepEqual((await diffState(state,recovered)).ops,[]);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('legacy snapshot and checksummed journal reopen before a new comparison',async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),'exomina-save-legacy-test-'));
  try{
    const state=fixture(2),text=JSON.stringify(state);
    const sha=text=>createHash('sha256').update(text).digest('hex');
    const ops=[['msg','chat','m0',{id:'m0',content:'Legacy journal body \0 suffix'}]],payload=JSON.stringify(ops);
    await writeFile(path.join(dir,'state.json'),text);
    await writeFile(path.join(dir,JOURNAL),JSON.stringify({exominaJournal:1,base:sha(text),previous:null})+'\n'+sha(payload)+' '+payload+'\n');
    const store=new Store(dir,{journal:true});await store.init();
    assert.equal(store.conversation('chat').messages[0].content,'Legacy journal body \0 suffix');
    store.conversation('chat').messages[1].content='Saved by the candidate';await store.save();await store.queue;
    const reopened=new Store(dir,{journal:true});await reopened.init();assert.deepEqual(clone(reopened.state),clone(store.state));
  }finally{await rm(dir,{recursive:true,force:true});}
});


for(const changeIdentity of [false,true])test('edits after serialization remain discoverable on the next save'+(changeIdentity?' with an identity change':''),async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),'exomina-save-later-edit-test-'));let store;
  try{
    store=new Store(dir,{journal:true});await store.init();
    const chat=store.create('codex');chat.messages=fixture().conversations[0].messages;await store.save();
    const first=chat.messages[0],oldId=first.id;let content='Serialized revision',armed=true,edited=false;
    Object.defineProperty(first,'content',{enumerable:true,configurable:true,get(){
      if(armed){armed=false;setImmediate(()=>{content='Later revision';if(changeIdentity)first.id='later-identity';edited=true;});}
      return content;
    },set(value){content=value;}});
    const result=await clocked(async advance=>{
      observeGets(store.cache.conversations.get(chat.id),advance);
      return diffState(store.state,store.cache);
    });
    assert.equal(edited,true);assert.ok(result.ops,'a completed serialized item can retain its earlier identity');
    await appendJournal(path.join(dir,JOURNAL),result.ops);result.commit();
    const durable=(await readLibrary(dir)).conversations[0].messages[0];
    assert.equal(durable.id,oldId);assert.equal(durable.content,'Serialized revision');
    await store.save();await store.queue;
    const reopened=new Store(dir,{journal:true});await reopened.init();
    assert.equal(reopened.conversation(chat.id).messages[0].id,changeIdentity?'later-identity':oldId);
    assert.equal(reopened.conversation(chat.id).messages[0].content,'Later revision');
  }finally{await store?.queue.catch(()=>{});await rm(dir,{recursive:true,force:true});}
});
