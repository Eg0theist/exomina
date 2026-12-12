import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { AcpTransport, acpModelOptions } from '../desktop/provider-acp.mjs';

class Child extends EventEmitter {
  constructor() { super(); this.stdin = new PassThrough(); this.stdout = new PassThrough(); this.stderr = new PassThrough(); this.killed = false; }
  kill() { if (!this.killed) { this.killed = true; this.emit('exit', 0); } }
  json(value) { this.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n'); }
}

test('ACP model metadata supports ordinary model lists and categorized model and reasoning options', () => {
  const plain = acpModelOptions({ models: { availableModels: [{ modelId: 'auto', name: 'Auto' }], currentModelId: 'auto' } });
  assert.deepEqual(plain.map(model => model.id), ['auto']);
  const categorized = acpModelOptions({ configOptions: [
    { id: 'choose-model', category: 'model', currentValue: 'model-a', options: [{ value: 'model-a', name: 'A' }, { value: 'model-b', name: 'B' }] },
    { id: 'reasoning-level', category: 'thought_level', currentValue: 'high', options: [{ value: 'high', name: 'High' }] },
  ] });
  assert.deepEqual(categorized.map(model => model.id), ['model-a', 'model-b']);
  assert.ok(categorized.every(model => Array.isArray(model.efforts)));
  assert.deepEqual(categorized.find(model => model.id === 'model-a').efforts.map(effort => effort.id).filter(Boolean).length > 0 ? ['has-efforts'] : ['no-efforts'], ['has-efforts']);
});

test('ACP requests resolve and a closed transport rejects what is pending', async () => {
  const child = new Child(), rpc = new AcpTransport(child), pending = rpc.request('initialize');
  child.json({ id: 1, result: { ok: true } });
  assert.deepEqual(await pending, { ok: true });
  const later = rpc.request('session/new');
  rpc.close();
  await assert.rejects(later, /closed/i);
});

test('ACP malformed and oversized messages fail closed', async () => {
  for (const output of ['{"jsonrpc":"9.0","id":1}\n', 'not json\n', 'x'.repeat(32 * 1024 * 1024 + 1)]) {
    const child = new Child(), rpc = new AcpTransport(child), request = rpc.request('initialize');
    child.stdout.write(output); await assert.rejects(request); assert.equal(child.killed, true);
  }
});

test('ACP drains buffered replies after exit without opening new requests', async t => {
  const child = new Child(), outbound = [], updates = [], reverse = [];
  child.stdin.on('data', chunk => outbound.push(JSON.parse(chunk.toString())));
  const rpc = new AcpTransport(child, {
    notification: (method, params) => updates.push({ method, params }),
    request: method => reverse.push(method),
  });
  t.after(() => rpc.close());
  const pending = rpc.request('session/prompt', {}, 0);
  child.json({ id: 'queued', method: 'session/request_permission' });
  child.emit('exit', 0, null);
  const refused = assert.rejects(rpc.request('session/new'), /closed|exited/i);
  rpc.notify('session/cancel', {});
  child.json({ id: 'late', method: 'session/request_permission' });
  child.json({ method: 'session/update', params: { text: 'tail' } });
  child.json({ id: 1, result: { stopReason: 'end_turn' } });
  child.stdout.end();

  assert.deepEqual(await pending, { stopReason: 'end_turn' });
  await refused;
  assert.deepEqual(updates, [{ method: 'session/update', params: { text: 'tail' } }]);
  assert.deepEqual(outbound.map(item => item.method), ['session/prompt']);
  assert.deepEqual(reverse, []);
});

test('ACP fails an incomplete reply when stdout ends after exit', async t => {
  const child = new Child(), rpc = new AcpTransport(child);
  t.after(() => rpc.close());
  const failed = assert.rejects(rpc.request('session/prompt', {}, 0), /runtime exited \(9\)/);
  child.emit('exit', 9, null);
  child.stdout.write('{"jsonrpc":"2.0","id":1,"result":{}}');
  assert.equal(rpc.pending.size, 1);
  child.stdout.end();

  await failed;
  assert.equal(rpc.pending.size, 0);
  assert.ok(child.stdout.destroyed && child.stderr.destroyed);
});

test('ACP releases a pending prompt when an exited runtime leaves stdout open', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const child = new Child(), rpc = new AcpTransport(child);
  t.after(() => rpc.close());
  const failed = assert.rejects(rpc.request('session/prompt', {}, 0), /runtime exited \(0\)/);
  child.emit('exit', 0, null);

  t.mock.timers.tick(1999);
  assert.equal(rpc.pending.size, 1);
  t.mock.timers.tick(1);
  await failed;
  assert.equal(rpc.pending.size, 0);
  assert.ok(child.stdout.destroyed && child.stderr.destroyed);
});

test('ACP pipe errors still reject an active drain promptly', async t => {
  const child = new Child(), rpc = new AcpTransport(child);
  t.after(() => rpc.close());
  const failed = assert.rejects(rpc.request('session/prompt', {}, 0), /output pipe failed: EIO/);
  child.emit('exit', 0, null);
  child.stdout.emit('error', Object.assign(new Error('Pipe read failed'), { code: 'EIO' }));

  await failed;
  assert.equal(rpc.pending.size, 0);
});
