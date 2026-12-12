import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {createAppLifetimeJournal} from '../desktop/app-lifetime-journal.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

async function fixture(t) {
  const directory = await temporaryDirectory(t, 'app-lifetime-journal-test-');
  return {directory, file: path.join(directory, 'app-lifetime.json')};
}

test('the journal records process and shutdown categories without sensitive strings',async t=>{
  const {directory,file}=await fixture(t),journal=createAppLifetimeJournal({directory,pid:1234,ppid:1233,lifetimeStatus:'independent'});
  journal.record('uncaught-exception',{errorName:'TypeError',errorCode:'EPIPE',message:'secret message',stack:'secret stack',env:{secret:'token'},path:'secret path'});
  journal.record('child-process-gone',{reason:'killed',processType:'Utility',name:'secret provider command'});journal.record('exit',{code:0});
  const text=await readFile(file,'utf8'),data=JSON.parse(text);assert.ok(!text.includes('secret'));assert.equal(data.sessions[0].pid,1234);assert.equal(data.sessions[0].ppid,1233);assert.deepEqual(data.sessions[0].events.map(e=>e.event),['begin','uncaught-exception','child-process-gone','exit']);assert.equal(data.sessions[0].events[1].errorCode,'EPIPE');
  assert.equal(journal.record('untrusted label',{message:'secret'}),false);
});
test('multiple launches preserve at most twenty sessions and two hundred events',async t=>{
  const {directory,file}=await fixture(t);for(let i=0;i<25;i++){const journal=createAppLifetimeJournal({directory,pid:i+100,ppid:99});journal.record('before-quit');}
  let data=JSON.parse(await readFile(file,'utf8'));assert.equal(data.sessions.length,20);assert.equal(data.sessions.at(-1).pid,124);
  const journal=createAppLifetimeJournal({directory,pid:200,ppid:99});for(let i=0;i<230;i++)journal.record('main-window-close');
  data=JSON.parse(await readFile(file,'utf8'));assert.ok(data.sessions.length<=20);assert.equal(data.sessions.reduce((count,s)=>count+s.events.length,0),200);
});
test('malformed or injected earlier metadata is discarded and cannot add arbitrary strings',async t=>{
  const {directory,file}=await fixture(t);await writeFile(file,JSON.stringify({version:1,sessions:[{id:'11111111-2222-3333-4444-555555555555',pid:100,ppid:99,startedAt:'2026-10-09T00:00:00.000Z',secret:'secret value',events:[{event:'begin',at:'2026-10-09T00:00:00.000Z',lifetimeStatus:'secret string',message:'secret error'},{event:'secret event',at:'2026-10-09T00:00:00.000Z'}]}]}));
  createAppLifetimeJournal({directory,pid:200,ppid:99});const text=await readFile(file,'utf8');assert.ok(!text.includes('secret'));assert.equal(JSON.parse(text).sessions.length,2);
  await writeFile(file,'malformed');createAppLifetimeJournal({directory,pid:201,ppid:99});assert.equal(JSON.parse(await readFile(file,'utf8')).sessions.length,1);
});
test('a journal write failure remains nonfatal to the app',async t=>{
  const {directory,file}=await fixture(t);await writeFile(file,'synthetic blocking file');const journal=createAppLifetimeJournal({directory:file,pid:100,ppid:99});assert.equal(journal.record('exit',{code:1}),false);
});

test('two hours of memory samples preserve restart evidence and keep the newest samples', async t => {
  const {directory, file} = await fixture(t);
  const origin = Date.UTC(2026, 0, 1);
  let elapsed = 0;
  const now = () => new Date(origin + elapsed).toISOString();
  const launch = pid => createAppLifetimeJournal({directory, pid, ppid: 100, now});
  const read = async () => JSON.parse(await readFile(file, 'utf8'));

  const clean = launch(101);
  clean.record('before-quit');
  clean.record('will-quit');
  clean.record('quit');
  clean.record('exit', {code: 0});
  const interrupted = launch(102);
  interrupted.record('render-process-gone', {reason: 'crashed'});
  interrupted.record('exit', {code: 1});
  const running = launch(103);
  const started = (await read()).sessions;
  assert.deepEqual(started.map(session => session.events.map(item => item.event)), [
    ['begin', 'before-quit', 'will-quit', 'quit', 'exit'],
    ['begin', 'render-process-gone', 'exit'],
    ['begin']
  ]);

  const samples = [];
  for (let i = 1; i <= 240; i++) {
    elapsed += 30_000;
    const detail = {heapMiB: 100 + i, rssMiB: 250 + i};
    assert.equal(running.record('memory', detail), true);
    samples.push({event: 'memory', at: now(), ...detail});
  }

  const saved = await read();
  assert.equal(saved.version, 1);
  assert.deepEqual(saved.sessions.map(session => session.pid), [101, 102, 103]);
  assert.deepEqual(saved.sessions.slice(0, 2), started.slice(0, 2));
  assert.equal(saved.sessions[2].events.length, 101);
  assert.deepEqual(saved.sessions[2], {
    ...started[2],
    events: [...started[2].events, ...samples.slice(-100)]
  });

  const reopened = launch(104);
  assert.deepEqual((await read()).sessions.slice(0, 3), saved.sessions);
  elapsed += 30_000;
  assert.equal(reopened.record('memory', {heapMiB: 70}), true);
  const sessions = (await read()).sessions;
  assert.deepEqual(sessions.slice(0, 2), started.slice(0, 2));
  assert.deepEqual(sessions[2].events, [...started[2].events, ...samples.slice(-99)]);
  assert.deepEqual(sessions[3].events, [
    {event: 'begin', at: new Date(origin + 240 * 30_000).toISOString()},
    {event: 'memory', at: now(), heapMiB: 70}
  ]);
  assert.equal(sessions.flatMap(session => session.events).length, 110);
});

test('a valid older journal keeps its lifecycle events on first open', async t => {
  const {directory, file} = await fixture(t);
  const origin = Date.UTC(2026, 0, 1);
  const stamp = offset => new Date(origin + offset).toISOString();
  const prior = createAppLifetimeJournal({
    directory, pid: 101, ppid: 100, now: () => stamp(0)
  });
  prior.record('render-process-gone', {reason: 'crashed'});
  prior.record('exit', {code: 1});
  const legacy = JSON.parse(await readFile(file, 'utf8'));
  const startedAt = stamp(1000);
  const begin = {event: 'begin', at: startedAt};
  const samples = Array.from({length: 196}, (_, i) => ({
    event: 'memory', at: stamp(1000 + (i + 1) * 30_000), heapMiB: 100 + i
  }));
  const legacySession = {
    id: '11111111-2222-3333-4444-555555555555',
    pid: 102,
    ppid: 100,
    startedAt,
    events: [begin, ...samples]
  };
  legacy.sessions.push(legacySession);
  await writeFile(file, JSON.stringify(legacy));

  createAppLifetimeJournal({
    directory, pid: 103, ppid: 100, now: () => stamp(6_000_000)
  });
  const reopened = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(reopened.version, 1);
  assert.equal(reopened.sessions.length, 3);
  assert.deepEqual(reopened.sessions[0], legacy.sessions[0]);
  assert.deepEqual(reopened.sessions[1], {
    ...legacySession,
    events: [begin, ...samples.slice(-100)]
  });
  assert.deepEqual(reopened.sessions[2].events, [{event: 'begin', at: stamp(6_000_000)}]);
});
