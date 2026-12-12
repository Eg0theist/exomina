import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RequestGuard } from '../desktop/request-guard.mjs';
import { failureSequences, crashInjector } from './helpers/failure-sequences.mjs';
const now=()=>1000000000000;
async function fixture(t) {
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'counter-sequences-')); t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const file=path.join(dir,'counts.json');
 const make=async overrides=>{const g=await new RequestGuard({file,now,writeDelay:100000,...overrides}).init();t.after(()=>{clearTimeout(g.timer);clearTimeout(g.recoverTimer);});return g;};
 return {file,make};
}
for(const schedule of failureSequences().filter(s=>!s.secondWriter)) test('counter crash '+schedule.transition+':'+schedule.edge,async t=>{
 const f=await fixture(t), first=await f.make(); await first.checkAndPersist({provider:'p'});
 const hit=crashInjector(schedule);
 const wrapped=async(name,phase,...args)=>{await hit(phase,'before');await fs[name](...args);await hit(phase,'after');};
 const g=await f.make({fs:{mkdir:(...a)=>wrapped('mkdir','prepared',...a),writeFile:(...a)=>wrapped('writeFile','published',...a),rename:(...a)=>wrapped('rename','acknowledged',...a)}});
 g.check({provider:'p'});
 if(schedule.transition==='cleaned') {await g.flush();await assert.rejects(hit('cleaned',schedule.edge),/Injected crash/);}
 else await assert.rejects(g.flush(),/Injected crash/);
 const restarted=await f.make();assert.ok(restarted.view().used.p.reply.hour>=1);
});
test('REGRESSION: acknowledged counters survive .prev fallback',async t=>{
 const f=await fixture(t),g=await f.make();
 await g.checkAndPersist({provider:'p'}); await g.checkAndPersist({provider:'p'});
 await fs.writeFile(f.file,'broken');
 assert.equal((await f.make()).view().used.p.reply.hour,2);
});
test('REGRESSION: two instances retain both acknowledged requests',async t=>{
 const f=await fixture(t),a=await f.make(),b=await f.make();
 await Promise.all([a.checkAndPersist({provider:'p'}),b.checkAndPersist({provider:'p'})]);
 assert.equal((await f.make()).view().used.p.reply.hour,2);
});

test('two instances keep both token reservations', async t => {
 const f=await fixture(t),a=await f.make(),b=await f.make();
 await Promise.all([a.reserveTokens('p',100),b.reserveTokens('p',250)]);
 assert.equal((await f.make()).view().tokens.p.hour,350);
});
test('a later save from one instance keeps what the other saved in between', async t => {
 const f=await fixture(t),a=await f.make(),b=await f.make();
 await a.checkAndPersist({provider:'p'}); await b.checkAndPersist({provider:'p'}); await a.checkAndPersist({provider:'p'}); await b.checkAndPersist({provider:'q'});
 const view=(await f.make()).view().used;
 assert.equal(view.p.reply.hour,3); assert.equal(view.q.reply.hour,1);
});
test('re-reading its own file never counts a request twice', async t => {
 const f=await fixture(t),g=await f.make();
 for(let i=0;i<5;i++) await g.checkAndPersist({provider:'p'});
 assert.equal(g.view().used.p.reply.hour,5); assert.equal((await f.make()).view().used.p.reply.hour,5);
});
test('a lock left behind by a crashed instance delays a save but never blocks or loses it', async t => {
 const f=await fixture(t),g=await f.make();
 await fs.writeFile(f.file+'.lock','999999');
 await g.checkAndPersist({provider:'p'});
 assert.equal((await f.make()).view().used.p.reply.hour,1);
 const old=new Date(Date.now()-60000); await fs.utimes(f.file+'.lock',old,old);
 await g.checkAndPersist({provider:'p'});
 await assert.rejects(fs.stat(f.file+'.lock'),{code:'ENOENT'});
 assert.equal((await f.make()).view().used.p.reply.hour,2);
});
test('a lock that cannot be created does not stop counting', async t => {
 const f=await fixture(t),g=await f.make({fs:{acquire:async()=>{throw Object.assign(Error('denied'),{code:'EPERM'});}}});
 await g.checkAndPersist({provider:'p'});
 assert.equal((await f.make()).view().used.p.reply.hour,1);
});
test('the fallback copy is never built from a file this session could not read', async t => {
 const f=await fixture(t),g=await f.make();
 await g.checkAndPersist({provider:'p'}); await fs.writeFile(f.file,'broken');
 const recovered=await f.make(); assert.equal(recovered.recoveredFromBackup,true);
 await recovered.checkAndPersist({provider:'p'});
 const names=await fs.readdir(path.dirname(f.file));
 assert.ok(names.some(name=>name.includes('.unreadable-')));
 assert.equal(JSON.parse(await fs.readFile(f.file+'.prev','utf8')).events['p:reply'].length,2);
});

const limits = () => ({reply: {hour: 2, day: 8}, tokens: {hour: 100, day: 300}});

async function seedFallback(f) {
  const guard = await f.make();
  await guard.checkAndPersist({provider: 'p'});
  await guard.checkAndPersist({provider: 'p'});
  await guard.reserveTokens('p', 100);
  await fs.rename(f.file, f.file + '.fixture-original');
}

function assertAtLimit(guard) {
  assert.deepEqual(guard.view().used.p?.reply, {hour: 2, day: 2});
  assert.deepEqual(guard.view().tokens.p, {hour: 100, day: 100});
  assert.throws(() => guard.check({provider: 'p'}), {
    code: 'requestLimit', window: 'hour',
  });
  assert.throws(() => guard.checkTokens('p', 1), {
    code: 'requestLimit', window: 'hour',
  });
}

test('a missing primary restores both rolling limits from the saved backup', async t => {
  const f = await fixture(t);
  await seedFallback(f);

  const reopened = await f.make({getLimits: limits});
  assertAtLimit(reopened);
  await reopened.flush();
  assert.deepEqual(
    await fs.readFile(f.file, 'utf8'),
    await fs.readFile(f.file + '.prev', 'utf8'),
  );
  assertAtLimit(await f.make({getLimits: limits}));
});

test('fresh counters start empty when both files are absent', async t => {
  const f = await fixture(t);
  const guard = await f.make({getLimits: limits});
  assert.deepEqual(guard.availability({provider: 'p'}), {blocked: false});
  assert.deepEqual(guard.view().used, {});
  assert.deepEqual(guard.view().tokens, {});
  await guard.checkAndPersist({provider: 'p'});
  assert.equal((await f.make()).view().used.p.reply.hour, 1);
});

test('a missing primary and a damaged backup keep the storage pause', async t => {
  const f = await fixture(t);
  await fs.writeFile(f.file + '.prev', 'invalid fixture');
  const guard = await f.make({getLimits: limits});
  assert.equal(guard.availability({provider: 'p'}).reason, 'storage');
  await assert.rejects(guard.reserveTokens('p', 1), {code: 'requestLimit'});
  await guard.close();
  await assert.rejects(fs.readFile(f.file), {code: 'ENOENT'});
  assert.equal(await fs.readFile(f.file + '.prev', 'utf8'), 'invalid fixture');
});

for (const lockedFile of ['primary', 'backup']) {
  test('background recovery checks the saved backup after a locked ' + lockedFile, async t => {
    const f = await fixture(t);
    t.mock.timers.enable({apis: ['setTimeout']});
    const notices = [];
    const saved = JSON.stringify({
      version: 1, events: {'p:reply': [now() - 1, now()]},
      spent: {p: [[Math.floor(now() / 60000) * 60000, 100]]},
    });
    let locked = true;
    const read = async file => {
      const primary = file === f.file;
      if (locked && (primary === (lockedFile === 'primary'))) {
        throw Object.assign(Error('Fixture lock'), {code: 'EBUSY'});
      }
      if (primary) {
        throw Object.assign(Error('Fixture primary missing'), {code: 'ENOENT'});
      }
      return saved;
    };
    const guard = await f.make({
      getLimits: limits, read, readAttempts: 1, recoverDelay: 10,
      emit: event => notices.push(event.type),
    });

    assert.equal(guard.availability({provider: 'p'}).reason, 'storage');
    locked = false;
    t.mock.timers.tick(10);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(notices, ['guard.recovered']);
    assertAtLimit(guard);
  });
}

test('backup readers merge a newer primary before writing their counters', async t => {
  const f = await fixture(t);
  await seedFallback(f);
  const first = await f.make();
  const second = await f.make();

  first.check({provider: 'p'});
  first.addTokens('p', 50);
  second.check({provider: 'p'});
  second.addTokens('p', 70);
  await first.flush();
  await second.flush();

  const {used, tokens} = (await f.make()).view();
  assert.deepEqual(used.p.reply, {hour: 4, day: 4});
  assert.deepEqual(tokens.p, {hour: 220, day: 220});
});
