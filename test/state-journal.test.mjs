import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,readdir,rm,stat,rename,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Store} from '../desktop/store.mjs';
import {durableReplace} from '../desktop/durable-state.mjs';
import {createHash} from 'node:crypto';
import {
  appendJournal, readJournal, readLibrary, readDigests, scanState, diffState,
  applyJournal, emptyCache, JOURNAL, JOURNAL_PREVIOUS, DIGESTS,
} from '../desktop/state-journal.mjs';

const folder=()=>mkdtemp(path.join(tmpdir(),'exomina-journal-'));
const open=async(dir,options={})=>{const store=new Store(dir,{journal:true,...options});await store.init();return store;};
const saved=state=>JSON.parse(JSON.stringify({...state,conversations:state.conversations.filter(chat=>chat.private!==true)}));
const snapshot=async dir=>JSON.parse(await readFile(path.join(dir,'state.json'),'utf8'));
const journalText=dir=>readFile(path.join(dir,JOURNAL),'utf8').catch(()=>'');
const message=(role,content,extra={})=>({role,content,createdAt:'2026-11-10T00:00:00.000Z',...extra});
async function seeded(dir,count=40){
  const store=await open(dir),chat=store.create('codex');
  for(let i=0;i<count;i++)chat.messages.push(message(i%2?'assistant':'user','Message '+i,i%2?{activity:[{id:'step-'+i,kind:'tool',output:'Output '+i}]}:{}));
  await store.save();await store.checkpoint();return {store,chat};
}

test('changes are appended to the journal while the snapshot stays as it was',async()=>{
  const dir=await folder();
  try{
    const {store,chat}=await seeded(dir),before=await stat(path.join(dir,'state.json')),writes=store.completedWrites;
    chat.messages.push(message('user','A new question'));chat.title='Renamed';store.state.settings.model='changed';await store.save();
    assert.equal(store.completedWrites,writes,'no full rewrite for a small change');
    assert.equal((await stat(path.join(dir,'state.json'))).mtimeMs,before.mtimeMs);
    assert.equal((await snapshot(dir)).conversations[0].messages.length,40);
    const journal=await readJournal(path.join(dir,JOURNAL));assert.equal(journal.batches.length,1);assert.equal(journal.damaged,false);
    assert.ok((await stat(path.join(dir,JOURNAL))).size<4096,'only the changed items are written');
    assert.deepEqual(journal.batches[0].map(op=>op[0]).sort(),['ids+','meta','msg','top']);
    const reopened=await open(dir);assert.deepEqual(saved(reopened.state),saved(store.state));
    assert.deepEqual(await readLibrary(dir),saved(store.state));
    await store.save();assert.equal((await readJournal(path.join(dir,JOURNAL))).batches.length,1,'an unchanged library appends nothing');
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('random edits reopen exactly as a library saved in full',async()=>{
  const dir=await folder();let seed=20261110;const random=n=>{seed=(seed*1103515245+12345)&0x7fffffff;return seed%n;};
  try{
    let store=await open(dir,{journalBytes:6000});
    for(let round=0;round<140;round++){
      const chats=store.state.conversations,action=random(11),chat=chats.length?chats[random(chats.length)]:null;
      if(action===0||!chat){const created=store.create('codex',{isPrivate:random(6)===0});created.messages.push(message('user','First '+round));}
      else if(action<=3)chat.messages.push(message('user','Q '+round),message('assistant','A '+round,{activity:[{id:'s'+round,kind:'tool',output:'x'.repeat(random(400))}]}));
      else if(action===4&&chat.messages.length)chat.messages[random(chat.messages.length)].content='Edited '+round;
      else if(action===5&&chat.messages.length){const target=chat.messages[random(chat.messages.length)];target.followups=[...(target.followups||[]),{id:'f'+round,status:'handled'}];}
      else if(action===6){chat.title='Title '+round;chat.pinned=!chat.pinned;}
      else if(action===7)chats.unshift(...chats.splice(random(chats.length),1));
      else if(action===8){store.state.usage={round};if(random(2))store.state['extra'+random(3)]={round};else delete store.state['extra'+random(3)];}
      else if(action===9&&chat.messages.length>2&&random(3)===0)chat.messages.splice(random(chat.messages.length),1);
      else if(action===10&&chats.length>2&&random(3)===0)chats.splice(random(chats.length),1);
      else if(chat.messages.length>1)chat.messages.splice(random(chat.messages.length),0,message('assistant','Inserted '+round));
      await store.save(random(4)===0?{recent:true}:{});
      if(round%9===8){
        await store.queue;const expected=saved(store.state);
        assert.deepEqual(await readLibrary(dir),expected,'files after round '+round);
        if(random(2)){if(random(2))await store.checkpoint();const kept=store.state.conversations.filter(item=>item.private===true);store=await open(dir,{journalBytes:6000});assert.deepEqual(saved(store.state),expected,'reopened after round '+round);store.state.conversations.push(...kept);}
      }
    }
    await store.checkpoint();assert.deepEqual(await snapshot(dir),saved(store.state));assert.equal((await readJournal(path.join(dir,JOURNAL))).batches.length,0);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('a recent save makes new messages durable first and older edits follow',async()=>{
  const dir=await folder();
  try{
    const {store,chat}=await seeded(dir,60);
    chat.messages[3].content='An old message edited';chat.messages.push(message('user','Sent now'));
    await store.save({recent:true});
    const early=await readLibrary(dir);assert.equal(early.conversations[0].messages.at(-1).content,'Sent now');
    await store.queue;assert.equal(store.saving,false);
    const late=await readLibrary(dir);assert.equal(late.conversations[0].messages[3].content,'An old message edited');assert.deepEqual(late,saved(store.state));
    chat.messages[5].content='Edited without a recent save';await store.save();
    assert.equal((await readLibrary(dir)).conversations[0].messages[5].content,'Edited without a recent save','a plain save waits for the full comparison');
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('a recent save does not wait behind a long full comparison',async()=>{
  const dir=await folder();
  try{
    const store=await open(dir),chat=store.create('codex');
    for(let i=0;i<4000;i++)chat.messages.push(message('assistant','Body '+i,{activity:[{id:'s'+i,kind:'tool',output:'y'.repeat(3000)}]}));
    await store.save();await store.checkpoint();
    chat.messages[10].content='Old edit';const full=store.save();await new Promise(resolve=>setImmediate(resolve));
    chat.messages.push(message('user','Typed during the comparison'));const recent=store.save({recent:true});
    let fullDone=false;full.then(()=>{fullDone=true;});await recent;
    assert.equal(fullDone,false,'the recent save finished first');
    await full;assert.deepEqual(await readLibrary(dir),saved(store.state));
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('deleting a chat or message rewrites the snapshot and leaves no journal copy',async()=>{
  const dir=await folder();
  try{
    const {store,chat}=await seeded(dir,6),other=store.create('codex');
    other.messages.push(message('user','SECRET-CHAT-TEXT'));chat.messages.push(message('user','SECRET-MESSAGE-TEXT'));await store.save();
    assert.match(await journalText(dir),/SECRET-CHAT-TEXT/);
    chat.title='Another change';await store.save();await store.checkpoint();
    other.messages.push(message('user','SECRET-LATER-TEXT'));await store.save();
    store.state.conversations=store.state.conversations.filter(item=>item.id!==other.id);await store.save();
    for(const name of [JOURNAL,JOURNAL_PREVIOUS,'state.json'])assert.doesNotMatch(await readFile(path.join(dir,name),'utf8').catch(()=>''),/SECRET-CHAT-TEXT|SECRET-LATER-TEXT/,name);
    assert.equal((await snapshot(dir)).conversations.length,1);
    chat.messages.push(message('user','Kept'));await store.save();chat.messages.splice(chat.messages.findIndex(item=>item.content==='SECRET-MESSAGE-TEXT'),1);await store.save();
    for(const name of [JOURNAL,JOURNAL_PREVIOUS,'state.json'])assert.doesNotMatch(await readFile(path.join(dir,name),'utf8').catch(()=>''),/SECRET-MESSAGE-TEXT/,name);
    assert.deepEqual(saved((await open(dir)).state),saved(store.state));
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('temporary chats never reach the journal or the snapshot',async()=>{
  const dir=await folder();
  try{
    const {store}=await seeded(dir,4),temporary=store.create('codex',{isPrivate:true});
    temporary.messages.push(message('user','TEMPORARY-TEXT'));await store.save();temporary.messages.push(message('assistant','TEMPORARY-REPLY'));await store.save({recent:true});await store.checkpoint();
    for(const name of await readdir(dir))if((await stat(path.join(dir,name))).isFile())assert.doesNotMatch(await readFile(path.join(dir,name),'utf8'),/TEMPORARY-/,name);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('a save cut short by power loss is ignored and later saves stay readable',async()=>{
  const dir=await folder();
  try{
    const {store,chat}=await seeded(dir,6);
    chat.messages.push(message('user','Fully written'));await store.save();
    const file=path.join(dir,JOURNAL),complete=await readFile(file,'utf8'),lines=complete.trimEnd().split('\n');
    const original=await readFile(path.join(dir,'state.json'),'utf8');
    for(const tail of [lines.at(-1).slice(0,70),lines.at(-1).slice(0,-9)+'tampered!\n','\0'.repeat(300)]){
      await writeFile(file,complete+tail);
      const reopened=await open(dir);assert.equal(reopened.conversation(chat.id).messages.at(-1).content,'Fully written');assert.equal(reopened.journalNotice,null);
      assert.equal(await readFile(file,'utf8'),complete,'the unfinished line is removed');
      reopened.conversation(chat.id).messages.push(message('user','After the interruption'));await reopened.save();
      assert.equal((await open(dir)).conversation(chat.id).messages.at(-1).content,'After the interruption');
      // Reopening folds an interrupted journal into a new snapshot on its first save; each case starts from the same files.
      await writeFile(path.join(dir,'state.json'),original);await rm(path.join(dir,JOURNAL_PREVIOUS),{force:true});await writeFile(file,complete);
    }
    await writeFile(file,lines[0].slice(0,20));const bare=await open(dir);assert.equal(bare.conversation(chat.id).messages.length,6,'an unreadable header leaves the snapshot');
    bare.conversation(chat.id).title='Still saves';await bare.save();assert.equal((await open(dir)).conversation(chat.id).title,'Still saves');
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('a journal for a snapshot that an older build replaced is kept aside, not applied',async()=>{
  const dir=await folder();
  try{
    const {store,chat}=await seeded(dir,4);
    chat.messages.push(message('user','Only in the journal'));await store.save();
    // An older build knows nothing about the journal: it loads state.json and saves it whole.
    const older=new Store(dir);await older.init();older.conversation(chat.id).messages.push(message('user','Written by the older build'));await older.save();
    const reopened=await open(dir),contents=reopened.conversation(chat.id).messages.map(item=>item.content);
    assert.equal(contents.at(-1),'Written by the older build');assert.ok(!contents.includes('Only in the journal'));
    assert.equal(reopened.journalNotice.reason,'other-snapshot');
    assert.match(await readFile(path.join(dir,reopened.journalNotice.file),'utf8'),/Only in the journal/,'the unapplied changes are preserved');
    reopened.conversation(chat.id).title='Continues normally';await reopened.save();assert.equal((await open(dir)).conversation(chat.id).title,'Continues normally');
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('a crash between writing a snapshot and starting its journal loses nothing and raises no alarm',async()=>{
  const dir=await folder();
  try{
    const {store,chat}=await seeded(dir,4);
    chat.messages.push(message('user','In the journal and the next snapshot'));await store.save();
    // The journal has been moved aside and the snapshot written; the new journal was never started.
    await store.checkpoint();await rm(path.join(dir,JOURNAL));
    const reopened=await open(dir);assert.equal(reopened.journalNotice,null);
    assert.equal(reopened.conversation(chat.id).messages.filter(item=>item.content==='In the journal and the next snapshot').length,1);
    reopened.conversation(chat.id).title='Next change';await reopened.save();assert.deepEqual(saved((await open(dir)).state),saved(reopened.state));
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('a damaged snapshot is rebuilt from its backup and both journals',async()=>{
  const dir=await folder();
  try{
    const {store,chat}=await seeded(dir,4);
    chat.messages.push(message('user','Before the last snapshot'));await store.save();await store.checkpoint();
    chat.messages.push(message('user','After the last snapshot'));await store.save();const expected=saved(store.state);
    await writeFile(path.join(dir,'state.json'),'\0'.repeat(4096));
    const reopened=await open(dir);assert.ok(reopened.recovery,'the backup was used');
    assert.deepEqual(saved(reopened.state),expected);
    await reopened.save();assert.deepEqual(await snapshot(dir),expected);assert.deepEqual(saved((await open(dir)).state),expected);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('backup recovery replays the earlier order after a later invalid append', async () => {
  const dir = await folder();
  try {
    const {store, chat} = await seeded(dir, 4);
    chat.messages.reverse();
    await store.save();
    chat.messages.push(message('user', 'After the reorder'));
    await store.save();
    const expected = saved(store.state);
    const file = path.join(dir, JOURNAL);
    const {batches} = await readJournal(file);
    assert.ok(batches[0].some(([kind]) => kind === 'ids'));
    assert.ok(batches[1].some(([kind]) => kind === 'ids+'));
    await store.checkpoint();

    await appendJournal(file, [
      JSON.stringify(['ids+', chat.id, chat.messages.length, []]),
      JSON.stringify(['ids+', chat.id, 0, []]),
    ]);
    await writeFile(path.join(dir, 'state.json'), '{broken');
    const recovered = await open(dir);
    assert.ok(recovered.recovery);
    assert.deepEqual(saved(recovered.state), expected);
    await recovered.save();
    assert.deepEqual(await readLibrary(dir), expected);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('journal append replay does not copy each accumulated order', () => {
  const previous = Array.from({length: 512}, (_, index) => ({
    id: 'prior-' + index, content: 'Existing message ' + index,
  }));
  const additions = Array.from({length: 64}, (_, index) => ({
    id: 'added-' + index, content: 'New message ' + index,
  }));
  const state = {conversations: [{id: 'chat', messages: previous}]};
  const batches = additions.map((entry, index) => [
    ['msg', 'chat', entry.id, entry],
    ['ids+', 'chat', previous.length + index, [entry.id]],
  ]);

  // Count copies of the accumulated IDs independently of machine speed.
  let copied = 0;
  const methods = ['concat', 'slice'].map(name => [name, Array.prototype[name]]);
  try {
    for (const [name, original] of methods) {
      Array.prototype[name] = function (...args) {
        if (this[0] === previous[0].id) {
          copied += this.length;
        }
        return Reflect.apply(original, this, args);
      };
    }
    applyJournal(state, batches);
  } finally {
    for (const [name, original] of methods) {
      Array.prototype[name] = original;
    }
  }

  assert.deepEqual(state.conversations[0].messages, [...previous, ...additions]);
  assert.equal(copied, 0, 'Append records should reuse the existing order array.');
});

test('a clean exit and a full journal both fold the changes into state.json',async t=>{
  const dir=await folder();
  try{
    const store=await open(dir,{journalBytes:20000}),chat=store.create('codex');await store.save();const writes=store.completedWrites;
    chat.messages.push(message('user','Small'));await store.save();assert.equal(store.completedWrites,writes);
    await store.checkpoint();assert.equal(store.completedWrites,writes+1);assert.deepEqual(await snapshot(dir),saved(store.state));
    await store.checkpoint();assert.equal(store.completedWrites,writes+1,'nothing to fold in twice');
    for(let i=0;i<12;i++){chat.messages.push(message('assistant','z'.repeat(3000)));await store.save();}
    assert.ok(store.completedWrites>writes+1,'the journal was folded in when it grew past its limit');
    assert.ok((await stat(path.join(dir,JOURNAL))).size<24000);assert.deepEqual(await readLibrary(dir),saved(store.state));
    // Start with an empty journal and advance the clock explicitly. Two saves
    // can finish in the same Windows clock tick.
    await store.checkpoint();
    t.mock.timers.enable({apis:['Date'],now:Date.now()});
    const aged=await open(dir,{journalAgeMs:1000});
    const before=aged.completedWrites;
    aged.conversation(chat.id).title='Fresh journal';
    await aged.save();
    assert.equal(aged.completedWrites,before);
    t.mock.timers.tick(1001);
    aged.conversation(chat.id).title='Old journal';
    await aged.save();
    assert.equal(aged.completedWrites,before+1);
    assert.deepEqual(await snapshot(dir),saved(aged.state));
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('a failed journal write rejects the save and the next save recovers with a snapshot',async()=>{
  const dir=await folder();
  try{
    const {store,chat}=await seeded(dir,4),file=path.join(dir,JOURNAL);
    await rm(file);await mkdir(file);
    chat.messages.push(message('user','Could not be appended'));await assert.rejects(store.save());assert.equal(store.saving,false);
    await rm(file,{recursive:true});await store.save();
    assert.equal((await snapshot(dir)).conversations[0].messages.at(-1).content,'Could not be appended');assert.deepEqual(saved((await open(dir)).state),saved(store.state));
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('a library from before the journal opens unchanged and starts one',async()=>{
  const dir=await folder();
  try{
    const plain=new Store(dir);await plain.init();const chat=plain.create('codex');chat.messages.push(message('user','Existing library'));await plain.save();
    const text=await readFile(path.join(dir,'state.json'),'utf8');
    const store=await open(dir);assert.equal(await readFile(path.join(dir,'state.json'),'utf8'),text);assert.equal((await readJournal(path.join(dir,JOURNAL))).batches.length,0);
    store.conversation(chat.id).messages.push(message('assistant','Journaled'));await store.save();assert.equal(await readFile(path.join(dir,'state.json'),'utf8'),text);
    const withoutIds=await folder();
    try{
      await durableReplace(path.join(withoutIds,'state.json'),JSON.stringify({settings:{},conversations:[{id:'old',messages:[{role:'user',content:'No id yet'}]}]}));
      const migrated=await open(withoutIds);migrated.conversation('old').title='Changed';await migrated.save();
      assert.equal(typeof (await snapshot(withoutIds)).conversations[0].messages[0].id,'string','messages without ids are settled by a snapshot first');
      assert.deepEqual(saved((await open(withoutIds)).state),saved(migrated.state));
    }finally{await rm(withoutIds,{recursive:true,force:true});}
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('a crash after the journal was moved aside but before the snapshot was written keeps its changes',async()=>{
  const dir=await folder();
  try{
    const {store,chat}=await seeded(dir,4);
    chat.messages.push(message('user','Journaled, then interrupted'));await store.save();const expected=saved(store.state);
    await rename(path.join(dir,JOURNAL),path.join(dir,JOURNAL_PREVIOUS));
    const reopened=await open(dir);assert.equal(reopened.journalNotice,null);assert.deepEqual(saved(reopened.state),expected);
    await reopened.save();assert.deepEqual(await snapshot(dir),expected,'the interrupted snapshot is completed');
    assert.deepEqual(saved((await open(dir)).state),expected);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('checkpoint folds state after the first journal append fails', async () => {
  const dir = await folder();
  try {
    const {store, chat} = await seeded(dir, 1);
    const journal = path.join(dir, JOURNAL);
    const original = journal + '.fixture';
    await rename(journal, original);
    await mkdir(journal);
    try {
      chat.messages.push(message('user', 'Pending after an append failure'));
      await assert.rejects(store.save());
    } finally {
      await rm(journal, {recursive: true});
      await rename(original, journal);
    }
    assert.equal((await snapshot(dir)).conversations[0].messages.length, 1);
    assert.equal(store.journalBatches, 0);

    const expected = saved(store.state);
    await store.checkpoint();
    assert.deepEqual(await snapshot(dir), expected);
    assert.deepEqual(saved((await open(dir)).state), expected);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('checkpoint folds the recovered previous journal even without new saves', async () => {
  const dir = await folder();
  try {
    const {store, chat} = await seeded(dir, 1);
    chat.messages.push(message('user', 'Recover across a stopped snapshot write'));
    await store.save();
    const expected = saved(store.state);
    await rename(path.join(dir, JOURNAL), path.join(dir, JOURNAL_PREVIOUS));

    const reopened = await open(dir);
    assert.deepEqual(saved(reopened.state), expected);
    assert.equal(reopened.journalBatches, 0);
    assert.equal((await snapshot(dir)).conversations[0].messages.length, 1);

    await reopened.checkpoint();
    const snapshotOnly = new Store(dir);
    await snapshotOnly.init();
    assert.deepEqual(saved(snapshotOnly.state), expected);
    assert.deepEqual(saved((await open(dir)).state), expected);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('checkpoint leaves a fresh unused journal store without a snapshot', async () => {
  const dir = await folder();
  try {
    const store = await open(dir);
    await store.checkpoint();
    assert.equal(store.completedWrites, 0);
    await assert.rejects(snapshot(dir), {code: 'ENOENT'});
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('checkpoint handles an unfinished first snapshot and exposes failure', async () => {
  const dir = await folder();
  const failure = Error('Synthetic snapshot write failure');
  let fail = true;
  try {
    const store = await open(dir, {
      writeState: async (file, chunks) => {
        if (fail) {
          throw failure;
        }
        await durableReplace(file, chunks);
      },
    });
    const chat = store.create('codex');
    chat.messages.push(message('user', 'Pending first snapshot'));
    await assert.rejects(store.save(), error => error === failure);
    await assert.rejects(store.checkpoint(), error => error === failure);
    await assert.rejects(snapshot(dir), {code: 'ENOENT'});

    fail = false;
    await store.checkpoint();
    assert.deepEqual(await snapshot(dir), saved(store.state));
    assert.deepEqual(saved((await open(dir)).state), saved(store.state));
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('a snapshot that fails to write keeps every change recoverable and later succeeds',async()=>{
  const dir=await folder();let fail=false;
  try{
    const store=await open(dir,{writeState:async(file,text)=>{if(fail)throw Object.assign(Error('Synthetic disk failure'),{code:'EIO'});await durableReplace(file,text);}}),chat=store.create('codex');
    chat.messages.push(message('user','First'));await store.save();chat.messages.push(message('user','Second'));await store.save();const expected=saved(store.state);
    fail=true;await assert.rejects(store.checkpoint(),/disk failure/);
    assert.deepEqual(saved((await open(dir)).state),expected,'a restart after the failure still has the journaled change');
    chat.messages.push(message('user','Third'));await assert.rejects(store.save(),/disk failure/);
    fail=false;await store.save();assert.deepEqual(await snapshot(dir),saved(store.state));assert.deepEqual(saved((await open(dir)).state),saved(store.state));
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('saved digests are used only for the snapshot they describe',async()=>{
  const dir=await folder();
  try{
    const {store,chat}=await seeded(dir,30),file=path.join(dir,DIGESTS),digests=JSON.parse(await readFile(file,'utf8'));
    assert.equal(digests.conversations[0][2].length,30);
    const base=createHash('sha256').update(await readFile(path.join(dir,'state.json'))).digest('hex');assert.equal(digests.base,base);
    assert.ok(await readDigests(dir,base,await snapshot(dir)),'digests match the snapshot');
    // A start that uses them still notices every later change.
    const reopened=await open(dir);reopened.conversation(chat.id).messages[4].content='Changed after a start from saved digests';reopened.conversation(chat.id).title='Renamed';await reopened.save();
    assert.deepEqual(await readLibrary(dir),saved(reopened.state));assert.deepEqual(saved((await open(dir)).state),saved(reopened.state));
    // Digests for another snapshot, a different shape or damaged text are ignored.
    const state=await snapshot(dir);
    assert.equal(await readDigests(dir,'0'.repeat(64),state),null);
    assert.equal(await readDigests(dir,base,{...state,extra:1}),null);
    assert.equal(await readDigests(dir,base,{...state,conversations:[{...state.conversations[0],messages:state.conversations[0].messages.slice(1)}]}),null);
    assert.equal(await readDigests(dir,base,{...state,conversations:[{...state.conversations[0],messages:[...state.conversations[0].messages].reverse()}]}),null);
    await writeFile(file,'{"exominaDigests":1,"base":"'+base+'"');assert.equal(await readDigests(dir,base,state),null);
    const careful=await open(dir);careful.conversation(chat.id).messages[7].content='Found without saved digests';await careful.save();assert.deepEqual(await readLibrary(dir),saved(careful.state));
    // A digest file that claims this snapshot but describes older content would hide changes; replacing the snapshot always invalidates it.
    await careful.checkpoint();const fresh=JSON.parse(await readFile(file,'utf8'));assert.notEqual(fresh.base,base);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('comparison and replay agree on every kind of change',async()=>{
  const state={settings:{a:1},usage:{n:1},conversations:[{id:'a',title:'A',messages:[{id:'1',content:'x'},{id:'2',content:'y'}]},{id:'b',title:'B',messages:[]}]};
  const durable=JSON.parse(JSON.stringify(state)),{cache}=await scanState(state);
  state.settings.a=2;delete state.usage;state.added=[1];state.conversations[0].messages[0].content='changed';state.conversations[0].messages.push({id:'3',content:'z'});
  state.conversations[1].title='B2';state.conversations.reverse();state.conversations.push({id:'c',title:'C',messages:[{id:'9',content:'new chat'}]});
  const result=await diffState(state,cache);applyJournal(durable,[result.ops.map(op=>JSON.parse(op))]);assert.deepEqual(durable,JSON.parse(JSON.stringify(state)));
  result.commit();assert.deepEqual((await diffState(state,cache)).ops,[]);
  state.conversations.find(chat=>chat.id==='a').messages.reverse();const reordered=await diffState(state,cache);assert.deepEqual(reordered.ops.map(op=>JSON.parse(op)[0]),['ids']);
  state.conversations.pop();assert.deepEqual(await diffState(state,cache),{snapshot:true,purge:true});
  assert.deepEqual(await diffState({conversations:[]},{...emptyCache(),incomplete:true}),{snapshot:true});
  assert.throws(()=>applyJournal({conversations:[]},[[['ids','a',['missing']]]]),/does not contain/);
  assert.throws(()=>applyJournal({conversations:[]},[[['top','conversations',[]]]]),/Unreadable/);
});
