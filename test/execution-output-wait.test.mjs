import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {ExecutionClient} from '../desktop/execution-client.mjs';
import {startExecutionHost} from '../desktop/execution-host.mjs';
import {executionEndpoint} from '../desktop/execution-protocol.mjs';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'exomina-terminal-read-'));
  const endpoint = executionEndpoint(root);
  const token = randomBytes(32).toString('hex');
  const nonce = randomUUID();
  const client = new ExecutionClient({root});
  const replacement = new ExecutionClient({root});
  let host;
  t.after(async () => {
    client.close();
    replacement.close();
    await host?.close();
    await fs.rm(root, {recursive: true, force: true});
  });

  let output, exit;
  const fake = {
    onData(callback) { output = callback; },
    onExit(callback) { exit = callback; },
    write(text) { output(text); },
    resize() {},
    kill() { exit({exitCode: 0}); },
  };
  host = await startExecutionHost({
    root, endpoint, token, nonce,
    load: async () => ({spawn: () => fake}),
    killTree: async pty => pty.kill(),
    transcriptMs: 60_000,
  });
  await fs.writeFile(path.join(root, 'endpoint.json'), JSON.stringify({
    version: 1, endpoint, token, nonce, pid: process.pid, runtime: '0123456789abcdef01234567',
  }));
  await client.init({existingOnly: true});
  const binding = {id: 'pty:' + randomUUID(), conversationId: 'chat', owner: 'agent'};
  const pty = await client.native.spawn(null, null, {exomina: {
    ...binding, workspace: root, startDirectory: root, cols: 80, rows: 24,
  }});
  return {
    root, binding, client, replacement, pty,
    emit: text => fake.write(text),
    exit: exitCode => exit({exitCode}),
  };
}

function pendingRead(client, binding, cursor = 0, storageWarning = null) {
  const read = {settled: false};
  read.result = client.request('read', {...binding, cursor, wait: true, storageWarning})
    .finally(() => { read.settled = true; });
  // A replacement may disconnect before its handshake completes.
  read.result.catch(() => {});
  return read;
}

test('an idle read waits for terminal output without blocking controls', {
  timeout: 10_000,
}, async t => {
  const {client, binding} = await fixture(t);
  t.mock.timers.enable({apis: ['setTimeout']});
  const waiting = pendingRead(client, binding);
  const [session] = await client.request('list');
  assert.equal(session.id, binding.id);
  assert.equal(waiting.settled, false);
  await assert.rejects(
    client.request('read', {...binding, conversationId: 'other', wait: true}),
    /not owned/,
  );
  await client.request('resize', {...binding, cols: 102, rows: 32});
  assert.equal(waiting.settled, false);
  await client.request('input', {...binding, text: 'output\r\n'});
  const result = await waiting.result;
  assert.equal(result.text, 'output\r\n');
  assert.equal(result.cols, 102);
  assert.equal(result.rows, 32);
  assert.equal(result.cursor, 0);
  assert.equal(result.nextCursor, 8);
  assert.equal(result.hasMore, false);
});

test('idle waits expire, with one parked request and immediate legacy reads', {
  timeout: 10_000,
}, async t => {
  const {client, binding} = await fixture(t);
  t.mock.timers.enable({apis: ['setTimeout']});
  const waiting = pendingRead(client, binding);
  const args = {...binding, cursor: 0};
  const legacy = await client.request('read', args);
  assert.equal(legacy.text, '');
  assert.equal(waiting.settled, false);

  const duplicate = await client.request('read', {...args, wait: true, storageWarning: null});
  assert.deepEqual(duplicate, legacy);
  assert.equal(waiting.settled, false);
  await assert.rejects(
    client.request('read', {...args, cursor: -1, wait: true, storageWarning: null}),
    /Invalid waiting terminal read/,
  );

  t.mock.timers.tick(1999);
  await client.request('list');
  assert.equal(waiting.settled, false);
  t.mock.timers.tick(1);
  assert.deepEqual(await waiting.result, legacy);
});

test('replacing the attachment drops its wait and preserves the new reader', {
  timeout: 10_000,
}, async t => {
  const {client, replacement, pty, binding, emit, exit} = await fixture(t);
  await pty.setKeepAlive(true);
  t.mock.timers.enable({apis: ['setTimeout']});
  const old = pendingRead(client, binding);
  await client.request('list');
  assert.equal(old.settled, false);
  t.mock.timers.tick(500);

  await replacement.init({existingOnly: true});
  await assert.rejects(old.result, /connection ended/);
  const current = pendingRead(replacement, binding);
  await replacement.request('list');
  t.mock.timers.tick(1500);
  await replacement.request('list');
  assert.equal(current.settled, false);
  emit('new owner');
  const page = await current.result;
  assert.equal(page.text, 'new owner');

  const final = pendingRead(replacement, binding, page.nextCursor);
  await replacement.request('list');
  assert.equal(final.settled, false);
  exit(17);
  const ended = await final.result;
  assert.equal(ended.live, false);
  assert.equal(ended.exitCode, 17);
  assert.equal(ended.text, '');
});

test('a waiting reader receives a transcript warning and its clearance', {
  timeout: 10_000,
}, async t => {
  const {root, client, binding, emit} = await fixture(t);
  const staging = path.join(root, 'transcripts', binding.id.slice(4) + '.json.tmp');
  const originalWrite = fs.writeFile;
  const mock = t.mock.method(fs, 'writeFile', async (file, ...args) => {
    if (file === staging) {
      throw Error('Synthetic transcript write failure.');
    }
    return originalWrite(file, ...args);
  });
  syncBuiltinESMExports();
  t.mock.timers.enable({apis: ['setTimeout']});
  try {
    emit('persist this');
    const output = await client.request('read', {...binding, cursor: 0});
    assert.equal(output.text, 'persist this');
    const watching = pendingRead(client, binding, output.nextCursor);
    await client.request('list');
    assert.equal(watching.settled, false);
    await client.holdForUpdate(60_000);
    const failed = await watching.result;
    assert.match(failed.storageWarning, /Synthetic transcript write failure/);
    assert.equal(failed.text, '');

    const clearing = pendingRead(client, binding, output.nextCursor, failed.storageWarning);
    await client.request('list');
    assert.equal(clearing.settled, false);
    mock.mock.restore();
    syncBuiltinESMExports();
    await client.holdForUpdate(60_000);
    const healthy = await clearing.result;
    assert.equal(healthy.storageWarning, null);
    assert.equal(healthy.text, '');
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

for (const capable of [true, false]) {
  const label = capable ? 'with read waits' : 'against a legacy handshake';
  test('the desktop proxy drains bounded pages before exit ' + label, {timeout: 8000},
    async t => {
      const {client, pty, emit, exit} = await fixture(t);
      if (!capable) {
        client.identity.features = client.identity.features.filter(name => name !== 'read-wait');
      }
      const request = client.request.bind(client);
      const reads = [];
      client.request = async (method, args, timeout) => {
        const result = await request(method, args, timeout);
        if (method === 'read') {
          reads.push({args, units: result.text.length});
        }
        return result;
      };

      const chunks = [];
      const first = Promise.withResolvers();
      const ended = Promise.withResolvers();
      pty.onData(text => {
        chunks.push(text);
        first.resolve();
      });
      pty.onExit(result => ended.resolve(result));
      emit('first\n');
      await first.promise;
      const retained = '0123456789abcdef'.repeat(32768);
      emit('lost' + retained);
      exit(4);

      assert.deepEqual(await ended.promise, {exitCode: 4, signal: null});
      assert.equal(chunks.join(''),
        'first\n\r\n[Earlier output is no longer retained]\r\n' + retained);
      assert.ok(reads.length > 2);
      assert.ok(reads.every(read => read.units <= 64000));
      assert.equal(reads.some(read => read.args.wait === true), capable);
      assert.equal(client.ptys.size, 0);
    });
}
