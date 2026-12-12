import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,cp,realpath} from 'node:fs/promises';
import {randomUUID,randomBytes} from 'node:crypto';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {startExecutionHost} from '../desktop/execution-host.mjs';
import {ExecutionClient} from '../desktop/execution-client.mjs';
import {TerminalPtySessions,terminalCwd,terminalShellArguments} from '../desktop/terminal-pty.mjs';
import {executionEndpoint} from '../desktop/execution-protocol.mjs';
import {stageExecutionRuntime,pruneExecutionRuntimes} from '../desktop/execution-runtime.mjs';
const waitFor=async(predicate,ms=5000)=>{const deadline=Date.now()+ms;while(!await predicate()){if(Date.now()>deadline)throw Error('Continuity QA timed out.');await new Promise(resolve=>setTimeout(resolve,20));}};
const RUNTIME='0123456789abcdef01234567';
function fakeNative(){const fakes=[];return {fakes,spawn(_shell,_args,options){let onData=()=>{},onExit=()=>{};const fake={pid:7000+fakes.length,options,onData:cb=>{onData=cb;},onExit:cb=>{onExit=cb;},write(){},resize(){},kill:()=>onExit({exitCode:0}),emit:text=>onData(text)};fakes.push(fake);return fake;}};}
async function hostFixture(options={}){
  const root=await mkdtemp(path.join(tmpdir(),'exomina-continuity-')),token=randomBytes(32).toString('hex'),nonce=randomUUID(),endpoint=executionEndpoint(root),native=fakeNative();
  const host=await startExecutionHost({root,endpoint,token,nonce,load:async()=>native,killTree:async pty=>pty.kill(),idleMs:100_000,transcriptMs:30,...options});
  await writeFile(path.join(root,'endpoint.json'),JSON.stringify({version:1,token,nonce,endpoint,pid:process.pid,runtime:RUNTIME}),'utf8');
  return {root,host,native,cleanup:async()=>{await host.close();await rm(root,{recursive:true,force:true});}};
}
const binding=root=>({id:'pty:'+randomUUID(),conversationId:'chat',owner:'user',workspace:root,startDirectory:root,title:'Shell',cols:80,rows:24,createdAt:new Date().toISOString()});

test('an update hold keeps sessions through the restart, and reattaching ends the hold',async()=>{
  const {root,host,cleanup}=await hostFixture();const before=new ExecutionClient({root}),after=new ExecutionClient({root}),later=new ExecutionClient({root});
  try{
    await before.init();assert.equal(before.survivesUpdates,true);const shell=binding(root);await before.native.spawn(null,null,{exomina:shell});
    assert.deepEqual(await before.holdForUpdate(60_000),{held:1,ms:60_000});before.close();
    await new Promise(resolve=>setTimeout(resolve,100));assert.equal(host.sessions.get(shell.id).status,'running','held session survives the old desktop closing');
    await after.init();assert.deepEqual(after.identity.released,[shell.id]);await after.detach();
    await waitFor(()=>host.sessions.get(shell.id).status==='stopped');
    await later.init();assert.deepEqual(later.identity.released,[],'the hold was a single restart, not a lasting keep-alive');
  }finally{before.close();after.close();later.close();await cleanup();}
});

test('unexpected disconnect preserves ordinary shells until authenticated recovery, then input needs fresh approval',async()=>{
  const {root,host,cleanup}=await hostFixture({crashGraceMs:400}),before=new ExecutionClient({root}),after=new ExecutionClient({root});let terminals;
  try{
    await before.init();const shell=binding(root);await before.native.spawn(null,null,{exomina:shell});before.close();
    await waitFor(()=>host.sessions.get(shell.id).crashHold===true);assert.equal(host.sessions.get(shell.id).status,'running');
    const intruder=new ExecutionClient({root});try{await assert.rejects(intruder.connect({...await after.descriptor(),token:'0'.repeat(64)}),/auth|ended/);}finally{intruder.close();}
    assert.equal(host.sessions.get(shell.id).crashHold,true,'failed authentication cannot clear the recovery hold');
    await after.init();assert.deepEqual(after.identity.recovered,[shell.id]);assert.equal(host.sessions.get(shell.id).crashHold,false);
    await new Promise(resolve=>setTimeout(resolve,450));assert.equal(host.sessions.get(shell.id).status,'running','the old grace timer cannot stop a recovered terminal');
    let approvals=0;terminals=new TerminalPtySessions({getContext:async()=>({workspace:root,permissionMode:'ask'}),approve:async()=>{approvals++;return false;},check:()=>{}});
    await terminals.adopt(await after.existing(),record=>after.proxy(record));
    await assert.rejects(terminals.input({conversationId:'chat',id:shell.id,text:'denied'}),/declined/);assert.equal(approvals,1);
    await after.detach();await waitFor(()=>host.sessions.get(shell.id).status==='stopped');
  }finally{terminals?.close();before.close();after.close();await cleanup();}
});

test('crash grace expires, respects keep-alive, and is never serialized as lasting permission',async()=>{
  const {root,host,cleanup}=await hostFixture({crashGraceMs:100}),client=new ExecutionClient({root});
  try{
    await client.init();const plain=binding(root),kept=binding(root);await client.native.spawn(null,null,{exomina:plain});const keptPty=await client.native.spawn(null,null,{exomina:kept});await keptPty.setKeepAlive(true);client.close();
    await waitFor(()=>host.sessions.get(plain.id).status==='stopped');assert.equal(host.sessions.get(kept.id).status,'running');
    // Runtime status changes before the queued durable index write completes.
    // Observe the expected persisted state rather than racing file creation.
    await waitFor(async()=>{try{return JSON.parse(await readFile(path.join(root,'session-index.json'),'utf8')).some(row=>row.id===plain.id&&row.status==='stopped');}catch(error){if(error.code==='ENOENT')return false;throw error;}});
    const metadata=await readFile(path.join(root,'session-index.json'),'utf8');assert.doesNotMatch(metadata,/crashHold|updateHold/);
  }finally{client.close();await cleanup();}
});

test('clean detach preserves explicit keep-alive and update holds without adding crash grace',async t=>{
  const {root,host,cleanup}=await hostFixture({crashGraceMs:20}),client=new ExecutionClient({root});
  const until=async predicate=>{const end=Date.now()+5000;while(!await predicate()){if(Date.now()>end)throw Error('Clean detach did not settle.');await new Promise(resolve=>setImmediate(resolve));}};
  try{
    await client.init();const plain=binding(root),kept=binding(root);await client.native.spawn(null,null,{exomina:plain});const keptPty=await client.native.spawn(null,null,{exomina:kept});await keptPty.setKeepAlive(true);
    // Advance only the deadline under test. A loaded CI worker must not turn a
    // 50ms assertion into a wall-clock race with a 120ms update hold.
    t.mock.timers.enable({apis:['setTimeout']});
    await client.holdForUpdate(60_000);await client.detach();
    await until(()=>new Promise((resolve,reject)=>host.server.getConnections((error,count)=>error?reject(error):resolve(count===0))));
    assert.equal(host.sessions.get(plain.id).updateHold,true);assert.equal(host.sessions.get(plain.id).status,'running');assert.equal(host.sessions.get(plain.id).crashHold,undefined);
    t.mock.timers.tick(59_999);assert.equal(host.sessions.get(plain.id).status,'running');
    t.mock.timers.tick(1);await until(()=>host.sessions.get(plain.id).status==='stopped');assert.equal(host.sessions.get(kept.id).status,'running');
  }finally{t.mock.timers.reset();client.close();await cleanup();}
});

test('a hold expires when no desktop reattaches; a session kept by choice survives the expiry',async t=>{
  const {root,host,cleanup}=await hostFixture();const client=new ExecutionClient({root});
  const disconnected=new Promise(resolve=>host.server.once('connection',socket=>socket.once('close',resolve)));
  try{
    await client.init();const plain=binding(root),kept=binding(root);await client.native.spawn(null,null,{exomina:plain});const keptPty=await client.native.spawn(null,null,{exomina:kept});await keptPty.setKeepAlive(true);
    // Hold the deadline still until the host observes the disconnect. A short
    // real timer could expire first under suite load, legitimately starting
    // crash grace instead of exercising update-hold expiry.
    t.mock.timers.enable({apis:['setTimeout']});
    await client.holdForUpdate(60_000);client.close();await disconnected;
    assert.equal(host.sessions.get(plain.id).status,'running');
    t.mock.timers.tick(60_000);
    const deadline=Date.now()+5000;while(host.sessions.get(plain.id).status!=='stopped'){if(Date.now()>deadline)throw Error('Hold expiry did not settle.');await new Promise(resolve=>setImmediate(resolve));}
    assert.equal(host.sessions.get(kept.id).status,'running');
  }finally{t.mock.timers.reset();client.close();await cleanup();}
});

test('update hold rejects unsafe wire durations without clearing a valid deadline and preserves the ten-minute boundary',async t=>{
  const {root,host,cleanup}=await hostFixture(),client=new ExecutionClient({root});
  const until=async predicate=>{const end=Date.now()+5000;while(!await predicate()){if(Date.now()>end)throw Error('Validated hold expiry did not settle.');await new Promise(resolve=>setImmediate(resolve));}};
  try{
    await client.init();const plain=binding(root),kept=binding(root);await client.native.spawn(null,null,{exomina:plain});const keptPty=await client.native.spawn(null,null,{exomina:kept});await keptPty.setKeepAlive(true);
    t.mock.timers.enable({apis:['setTimeout']});
    assert.deepEqual(await client.holdForUpdate(1),{held:2,ms:1},'one millisecond is an integer timer boundary, not a fractional coercion');
    assert.deepEqual(await client.holdForUpdate(30*60_000),{held:2,ms:30*60_000},'the maximum update hold remains thirty minutes');
    for(const ms of ['600000',null,true,{},[],0.1,1.5,-1,30*60_000+1,Number.MAX_SAFE_INTEGER,Infinity,NaN]){
      await assert.rejects(client.request('hold',{ms}),/Invalid execution update hold/);
      assert.equal(host.sessions.get(plain.id).updateHold,true,'invalid input cannot release an earlier valid hold');
    }
    assert.deepEqual(await client.releaseHold(),{held:0});assert.equal(host.sessions.get(plain.id).updateHold,false,'zero remains the explicit release operation');
    assert.deepEqual(await client.holdForUpdate(),{held:2,ms:10*60_000});
    await client.detach();await until(()=>new Promise((resolve,reject)=>host.server.getConnections((error,count)=>error?reject(error):resolve(count===0))));
    t.mock.timers.tick(10*60_000-1);assert.equal(host.sessions.get(plain.id).status,'running');
    t.mock.timers.tick(1);await until(()=>host.sessions.get(plain.id).status==='stopped');assert.equal(host.sessions.get(kept.id).status,'running','explicit keep-alive survives update-hold expiry');
  }finally{t.mock.timers.reset();client.close();await cleanup();}
});

test('a host without the runtime copy cannot hold; updates keep the old close-first rule',async()=>{
  const {root,cleanup}=await hostFixture();const descriptor=JSON.parse(await readFile(path.join(root,'endpoint.json'),'utf8'));delete descriptor.runtime;await writeFile(path.join(root,'endpoint.json'),JSON.stringify(descriptor));
  const client=new ExecutionClient({root});
  try{await client.init();assert.equal(client.survivesUpdates,false);await assert.rejects(client.holdForUpdate(),/cannot keep terminals/);}finally{client.close();await cleanup();}
});

test('after a crash, output and the last folder survive, and Reopen here starts a new shell there',async()=>{
  const {root,host,native,cleanup}=await hostFixture(),client=new ExecutionClient({root}),crashed=await mkdtemp(path.join(tmpdir(),'exomina-crashed-')),folder=await realpath(await mkdtemp(path.join(tmpdir(),'exomina-last-folder-')));let terminals;
  try{
    await client.init();const shell=binding(root);await client.native.spawn(null,null,{exomina:shell});
    native.fakes[0].emit('PS> npm run build\r\nbuild ok\r\n\x1b]9;9;"'+folder+'"\x07PS '+folder+'> ');
    await waitFor(async()=>{try{return JSON.parse(await readFile(path.join(root,'transcripts',shell.id.slice(4)+'.json'),'utf8')).cwd===folder;}catch{return false;}});
    // Power loss: the files stay as they were while the session was running.
    await cp(path.join(root,'session-index.json'),path.join(crashed,'session-index.json'));await cp(path.join(root,'transcripts'),path.join(crashed,'transcripts'),{recursive:true});
    const records=await new ExecutionClient({root:crashed}).existing();
    assert.equal(records[0].status,'unavailable');assert.equal(records[0].cwd,folder);assert.match(records[0].text,/build ok/);
    const spawned=fakeNative();
    terminals=new TerminalPtySessions({getContext:async()=>({workspace:root,permissionMode:'ask'}),approve:async()=>true,check:()=>{},load:async()=>spawned});
    await terminals.adopt(records,()=>{throw Error('No live proxy for a crashed host.');});
    const view=await terminals.read({conversationId:'chat',id:shell.id});assert.match(view.text,/build ok/);assert.equal(view.cwd,folder);
    // A double click sends two reopen requests before either finishes: only one shell starts.
    const clicks=await Promise.allSettled([terminals.open({conversationId:'chat',restore:shell.id}),terminals.open({conversationId:'chat',restore:shell.id})]);
    assert.equal(clicks.filter(item=>item.status==='fulfilled').length,1);assert.match(clicks.find(item=>item.status==='rejected').reason.message,/already reopened/);
    const reopened=clicks.find(item=>item.status==='fulfilled').value;await terminals.sessions.get(reopened.id).ready;assert.equal(reopened.restoredFrom,shell.id);
    await assert.rejects(terminals.open({conversationId:'chat',restore:shell.id}),/already reopened/);
    assert.equal(terminals.sessions.get(reopened.id).status,'running');assert.equal(spawned.fakes[0].options.cwd,folder);assert.equal(reopened.title,'Shell');
    await assert.rejects(terminals.open({conversationId:'chat',restore:reopened.id}),/still running/);
    await assert.rejects(terminals.open({conversationId:'chat',restore:shell.id},{owner:'agent'}),/user action/);
    await rm(folder,{recursive:true});await assert.rejects(terminals.open({conversationId:'chat',restore:shell.id}),/no longer exists/);
    // A host restarted on the crashed files also serves the saved output.
    const second=await startExecutionHost({root:crashed,endpoint:executionEndpoint(crashed),token:randomBytes(32).toString('hex'),nonce:randomUUID(),load:async()=>fakeNative(),idleMs:100_000});
    try{const saved=second.sessions.get(shell.id);assert.equal(saved.status,'unavailable');assert.match(saved.buffer,/build ok/);assert.equal(saved.cwd,folder);}finally{await second.close();}
  }finally{terminals?.close();client.close();await cleanup();await rm(crashed,{recursive:true,force:true});await rm(folder,{recursive:true,force:true});}
});

test('a failed transcript save leaves other sessions durable and retries without new output', async () => {
  const {root, native, cleanup} = await hostFixture({transcriptMs: 60_000});
  const client = new ExecutionClient({root});
  try {
    const first = binding(root), peer = binding(root);
    await client.native.spawn(null, null, {exomina: first});
    const peerPty = await client.native.spawn(null, null, {exomina: peer});
    const firstFile = path.join(root, 'transcripts', first.id.slice(4) + '.json');
    const initial = 'Previously saved output\r\n';
    const extra = 'Latest output, including Unicode 雪\r\n';
    const peerOutput = 'The other terminal completed\r\n';

    native.fakes[0].emit(initial);
    await client.holdForUpdate(60_000);
    const before = await readFile(firstFile, 'utf8');

    // A directory at the staging path makes the actual file open fail.
    await mkdir(firstFile + '.tmp');
    native.fakes[0].emit(extra);
    native.fakes[1].emit(peerOutput);
    await client.holdForUpdate(60_000);
    const during = await readFile(firstFile, 'utf8');
    const peerSaved = await client.savedTranscript(peer.id);
    const failed = await client.request('list');

    await peerPty.setKeepAlive(true);
    await waitFor(async () => {
      const index = JSON.parse(await readFile(path.join(root, 'session-index.json'), 'utf8'));
      return index.find(row => row.id === peer.id)?.keepAlive;
    });
    const afterIndex = await client.request('list');

    await rm(firstFile + '.tmp', {recursive: true});
    await client.holdForUpdate(60_000);
    const recovered = await client.savedTranscript(first.id);
    const afterRetry = await client.request('list');
    assert.deepEqual({
      oldSnapshotIntact: during === before,
      peerOutput: peerSaved?.text ?? null,
      warningDuringFailure: Boolean(failed.find(row => row.id === first.id).storageWarning),
      warningOnPeer: failed.find(row => row.id === peer.id).storageWarning,
      warningAfterIndexSave: Boolean(afterIndex.find(row => row.id === first.id).storageWarning),
      recoveredOutput: recovered?.text ?? null,
      recoveredCursor: recovered?.nextCursor ?? null,
      warningAfterRetry: afterRetry.find(row => row.id === first.id).storageWarning,
    }, {
      oldSnapshotIntact: true,
      peerOutput,
      warningDuringFailure: true,
      warningOnPeer: null,
      warningAfterIndexSave: true,
      recoveredOutput: initial + extra,
      recoveredCursor: initial.length + extra.length,
      warningAfterRetry: null,
    });
  } finally {
    client.close();
    await cleanup();
  }
});

test('the periodic flush retries an exited transcript with no further terminal output', async t => {
  const interval = 1_000;
  t.mock.timers.enable({apis: ['setInterval']});
  const {root, host, native, cleanup} = await hostFixture({transcriptMs: interval});
  const client = new ExecutionClient({root});
  try {
    const shell = binding(root);
    const pty = await client.native.spawn(null, null, {exomina: shell});
    const stage = path.join(root, 'transcripts', shell.id.slice(4) + '.json.tmp');
    await mkdir(stage);
    const output = 'The final command result\r\n';
    native.fakes[0].emit(output);
    await pty.kill();
    await client.holdForUpdate(60_000);
    assert.equal(await client.savedTranscript(shell.id), null);

    await rm(stage, {recursive: true});
    t.mock.timers.tick(interval);
    await waitFor(() => client.savedTranscript(shell.id)).catch(error => {
      throw Error('Periodic flush did not save the exited transcript.', {cause: error});
    });
    client.close();
    await host.close();

    const cold = new ExecutionClient({root});
    try {
      const [record] = await cold.existing();
      assert.equal(record.id, shell.id);
      assert.equal(record.status, 'stopped');
      assert.equal(record.text, output);
      assert.equal(record.nextCursor, output.length);
    } finally {
      cold.close();
    }
  } finally {
    t.mock.timers.reset();
    client.close();
    await cleanup();
  }
});

function pausedStage() {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  return {
    entered: entered.promise,
    release: release.resolve,
    wait() {
      entered.resolve();
      return release.promise;
    },
  };
}

test('desktop retirement during root validation leaves the update hold for the next desktop', {
  timeout: 12_000,
}, async () => {
  const {root, host, cleanup} = await hostFixture();
  const stage = pausedStage();
  const original = new ExecutionClient({root});
  const closing = new ExecutionClient({root, validateRoot: stage.wait});
  const replacement = new ExecutionClient({root});
  let listing;
  try {
    const shell = binding(root);
    await original.native.spawn(null, null, {exomina: shell});
    await original.holdForUpdate();
    await original.detach({clean: false});

    listing = closing.existing().then(() => 'listed', error => error.code);
    await stage.entered;
    await closing.detach();
    stage.release();
    const result = await listing;
    const stillHeld = host.sessions.get(shell.id).updateHold;
    const reopened = await replacement.existing();
    assert.deepEqual({
      result,
      stillHeld,
      releasedByReplacement: replacement.identity.released,
      reopened: reopened.map(record => [record.id, record.status]),
    }, {
      result: 'EXECUTION_RETIRED',
      stillHeld: true,
      releasedByReplacement: [shell.id],
      reopened: [[shell.id, 'running']],
    });
    await assert.rejects(closing.init({existingOnly: true}), {code: 'EXECUTION_RETIRED'});
  } finally {
    stage.release();
    await listing;
    original.close();
    closing.close();
    replacement.close();
    await cleanup();
  }
});

test('desktop retirement during close lets a later init start a fresh attachment', {
  timeout: 12_000,
}, async () => {
  const {root, cleanup} = await hostFixture();
  const stage = pausedStage();
  let validations = 0;
  const client = new ExecutionClient({root, async validateRoot() {
    if (++validations === 1) {
      await stage.wait();
    }
  }});
  let old, current;
  try {
    old = client.init({existingOnly: true}).then(() => 'attached', error => error.code);
    await stage.entered;
    client.close();
    current = client.init({existingOnly: true});
    stage.release();
    assert.equal(await current, client);
    assert.deepEqual({old: await old, validations}, {
      old: 'EXECUTION_RETIRED',
      validations: 2,
    });
    assert.deepEqual(await client.request('list'), []);
  } finally {
    stage.release();
    await Promise.allSettled([old, current]);
    client.close();
    await cleanup();
  }
});

test('desktop retirement before handshake publication discards the accepted reply', {
  timeout: 12_000,
}, async () => {
  const {root, cleanup} = await hostFixture();
  const client = new ExecutionClient({root});
  try {
    const attachment = client.connect(await client.descriptor());
    let detach;
    let buffer = '';
    // The client's data handler resolves its hello promise in this same event.
    // Detach before that promise can resume and publish the attachment.
    client.connectingSocket.on('data', chunk => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const reply = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (reply.value?.features) {
          detach = client.detach();
        }
      }
    });
    const result = await attachment.then(() => 'attached', error => error.code);
    await detach;
    assert.ok(detach, 'detach was triggered by the accepted hello');
    assert.equal(result, 'EXECUTION_RETIRED');
    assert.equal(client.socket, null);
    assert.equal(client.identity, null);
  } finally {
    client.close();
    await cleanup();
  }
});

for (const prepareFails of [false, true]) {
  const outcome = prepareFails ? 'failing' : 'successful';
  test('desktop retirement during ' + outcome + ' runtime preparation skips launch', {
    timeout: 12_000,
  }, async t => {
    const root = await mkdtemp(path.join(tmpdir(), 'exomina-execution-prepare-'));
    const stage = pausedStage();
    const spawn = t.mock.method(childProcess, 'spawn', () => {
      throw Error('Fixture reached the execution host launch boundary.');
    });
    syncBuiltinESMExports();
    const client = new ExecutionClient({root, async prepare() {
      await stage.wait();
      if (prepareFails) {
        throw Error('Fixture failed to prepare the runtime.');
      }
      return {command: 'fixture-command', daemon: 'fixture-daemon'};
    }});
    let starting;
    try {
      starting = client.init().then(() => 'attached', error => error.code);
      await stage.entered;
      await client.detach();
      stage.release();
      const result = await starting;
      assert.deepEqual({
        result,
        launches: spawn.mock.callCount(),
        files: await readdir(root),
      }, {result: 'EXECUTION_RETIRED', launches: 0, files: []});
    } finally {
      stage.release();
      await starting;
      client.close();
      spawn.mock.restore();
      syncBuiltinESMExports();
      await rm(root, {recursive: true, force: true});
    }
  });
}

test('desktop retirement prevents an old terminal start from using a fresh attachment', {
  timeout: 12_000,
}, async () => {
  const {root, native, cleanup} = await hostFixture();
  const client = new ExecutionClient({root});
  const stage = pausedStage();
  let start;
  try {
    start = client.native.spawn(null, null, {
      exomina: binding(root), exominaCheck: stage.wait,
    }).then(() => 'launched', error => error.code);
    await stage.entered;
    client.close();
    await client.init({existingOnly: true});
    stage.release();
    assert.deepEqual({old: await start, launches: native.fakes.length}, {
      old: 'EXECUTION_RETIRED',
      launches: 0,
    });
    await client.native.spawn(null, null, {exomina: binding(root)});
    assert.equal(native.fakes.length, 1);
  } finally {
    stage.release();
    await start;
    client.close();
    await cleanup();
  }
});

test('desktop retirement preserves recovery of a terminal already started by the host', {
  timeout: 12_000,
}, async () => {
  const {root, host, native, cleanup} = await hostFixture();
  const client = new ExecutionClient({root});
  const stage = pausedStage();
  const request = client.request.bind(client);
  const shell = binding(root);
  const calls = [];
  client.request = async (method, ...args) => {
    calls.push(method);
    const value = await request(method, ...args);
    if (method === 'spawn') {
      await stage.wait();
    }
    return value;
  };
  let start;
  try {
    start = client.native.spawn(null, null, {exomina: shell}).then(
      () => null, error => error,
    );
    await stage.entered;
    client.close();
    await client.init({existingOnly: true});
    stage.release();
    const error = await start;
    assert.equal(error?.code, 'EXECUTION_RETIRED');
    assert.match(error.message, /not confirmed.*Reopen Exomina/);
    assert.ok(error.message.includes(shell.id));
    assert.deepEqual(calls, ['spawn']);
    assert.equal(native.fakes.length, 1);
    assert.equal(host.sessions.get(shell.id)?.status, 'running');
    await client.request('close', {id: shell.id, conversationId: shell.conversationId,
      owner: shell.owner});
    assert.equal(host.sessions.get(shell.id)?.status, 'stopped');
  } finally {
    stage.release();
    await start;
    client.close();
    await cleanup();
  }
});

test('only running host sessions skip the update blocker; starting ones still block',async()=>{
  const terminals=new TerminalPtySessions({getContext:async()=>({workspace:tmpdir()}),approve:()=>new Promise(()=>{})});
  try{
    terminals.sessions.set('pty:a',{id:'pty:a',status:'running',pty:{remote:true}});
    terminals.sessions.set('pty:b',{id:'pty:b',status:'authorizing'});
    terminals.sessions.set('pty:c',{id:'pty:c',status:'running',pty:{remote:false}});
    assert.deepEqual(terminals.blockingIds(),['pty:a','pty:b','pty:c']);
    assert.deepEqual(terminals.blockingIds({survive:true}),['pty:b','pty:c']);
    let disposed=0,killed=0;terminals.sessions.clear();terminals.killTree=async()=>{killed++;};
    terminals.sessions.set('pty:d',{id:'pty:d',status:'running',controller:new AbortController(),disposables:[],pty:{remote:true,dispose:()=>disposed++}});
    terminals.holdForUpdate(true);terminals.close({detach:true});assert.equal(disposed,1);assert.equal(killed,0,'an update restart detaches instead of stopping');
  }finally{terminals.close();}
});

test('the prompt reports its folder and the parser reads the last report',()=>{
  assert.match(terminalShellArguments({}).at(-1),/function global:prompt/);
  assert.equal(terminalCwd('a\x1b]9;9;"C:\\one"\x07b\x1b]9;9;"D:\\two words"\x1b\\c'),'D:\\two words');
  assert.equal(terminalCwd('no report'),null);
});

test('runtime staging copies verified files once, replaces a changed copy and prunes unused ones',async()=>{
  const base=await mkdtemp(path.join(tmpdir(),'exomina-runtime-')),source=path.join(base,'source'),root=path.join(base,'host');
  try{
    await mkdir(path.join(source,'pkg'),{recursive:true});await writeFile(path.join(source,'node.exe'),'binary');await writeFile(path.join(source,'daemon.mjs'),'daemon');await writeFile(path.join(source,'pkg','index.js'),'pkg');
    const entries = [
      {source: path.join(source, 'node.exe'), target: 'node.exe'},
      {source: path.join(source, 'daemon.mjs'), target: path.join('desktop', 'execution-daemon.mjs')},
      {
        source: path.join(source, 'pkg', 'index.js'),
        target: path.join('node_modules', '@lydell', 'node-pty', 'index.js'),
      },
    ];
    const first=await stageExecutionRuntime({root,entries});assert.match(first.runtime,/^[a-f0-9]{24}$/);assert.equal(await readFile(first.daemon,'utf8'),'daemon');
    await writeFile(first.command,'tampered');const again=await stageExecutionRuntime({root,entries});assert.equal(again.runtime,first.runtime);assert.equal(await readFile(again.command,'utf8'),'binary');
    await writeFile(path.join(source,'daemon.mjs'),'daemon v2');const next=await stageExecutionRuntime({root,entries,keep:[first.runtime]});assert.notEqual(next.runtime,first.runtime);
    assert.deepEqual((await readdir(path.join(root,'runtime'))).sort(),[first.runtime,next.runtime].sort(),'a copy the attached host uses is kept');
    await pruneExecutionRuntimes(path.join(root,'runtime'),[next.runtime]);assert.deepEqual(await readdir(path.join(root,'runtime')),[next.runtime]);
  }finally{await rm(base,{recursive:true,force:true});}
});
