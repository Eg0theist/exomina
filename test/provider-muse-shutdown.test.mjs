import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {writeFile} from 'node:fs/promises';
import {ProviderManager} from '../desktop/providers.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

const PROVIDER = 'muse-code';

async function fixture(t, {holdClose = false} = {}) {
  let manager;
  const dataDir = await temporaryDirectory(t, 'msp-retirement-', {
    dispose: () => manager?.close(),
  });
  const executable = path.join(dataDir, 'test-msp');
  await writeFile(executable, '');
  manager = new ProviderManager({dataDir, workspace: dataDir, isProviderEnabled: () => true});
  manager.environment = () => ({});
  const muse = manager.adapters.get(PROVIDER);
  const profile = path.join(dataDir, 'home');
  muse.runtimePath = executable;
  muse.profile = async () => profile;
  muse.savedLogin = async () => true;
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  const endClose = Promise.withResolvers();
  if (!holdClose) {
    endClose.resolve();
  }
  t.after(endClose.resolve);
  const requests = [];
  let notificationHandlers = 0;
  let closed = 0;
  muse.spawnMsp = () => ({
    initialize() {
      started.resolve();
      return response.promise;
    },
    async close() {
      closed++;
      await endClose.promise;
    },
  });
  function respond(home = path.join(profile, 'msp')) {
    response.resolve({
      initializeResult: {museHome: home},
      connection: {
        onNotification() {
          notificationHandlers++;
        },
        async request(method) {
          requests.push(method);
          if (closed) {
            throw new Error('Fixture transport is retired');
          }
          assert.equal(method, 'model/list');
          return {models: [{modelId: 'fixture-model', providerId: 'meta'}]};
        },
      },
    });
  }
  return {
    manager, muse, requests, respond, started: started.promise, finishClose: endClose.resolve,
    get notificationHandlers() { return notificationHandlers; },
    get closeCount() { return closed; },
  };
}

for (const replyFirst of [true, false]) {
  const ordering = replyFirst ? 'same turn as the reply' : 'while the reply is held';
  test('closing Muse ' + ordering + ' retires the initializing host', {timeout: 5000},
    async t => {
      const f = await fixture(t);
      const result = f.manager.modelsFor(PROVIDER, true).catch(error => error);
      await f.started;
      if (replyFirst) {
        f.respond();
      }
      f.manager.close();
      if (!replyFirst) {
        f.respond();
      }
      const error = await result;

      assert.deepEqual(f.requests, [], 'requests to the retired transport');
      assert.equal(f.notificationHandlers, 0);
      assert.match(error.message, /Muse connection is closed/);
      assert.equal(f.closeCount, 1);
      assert.equal(f.muse.hosts.size, 0);
      assert.equal(f.muse.clients.size, 0);
      assert.equal(f.manager.modelCache.has(PROVIDER), false);
    });
}

test('a Muse Usage read waiting for sign-in state skips retired hosts', {timeout: 5000},
  async t => {
    const f = await fixture(t, {holdClose: true});
    const opening = f.muse.open();
    await f.started;
    f.respond();
    const client = await opening;
    const loginRead = Promise.withResolvers();
    const loginState = Promise.withResolvers();
    f.muse.savedLogin = () => {
      loginRead.resolve();
      return loginState.promise;
    };
    const cached = {observedAtMs: 1};
    f.muse.cachedUsage = async () => cached;
    const usage = f.manager.museUsage({publish: false});
    await loginRead.promise;
    f.manager.close();
    const clientsAtShutdown = f.muse.clients.size;
    let settled = false;
    const closed = client.close().then(() => {
      settled = true;
    });
    loginState.resolve(true);
    assert.deepEqual(await usage, {usage: cached, fromCache: true});
    assert.deepEqual(f.requests, [], 'Usage discovery after shutdown');

    assert.equal(await f.muse.readClientUsage(client), null);
    assert.equal(settled, false, 'client close waits for outstanding transport cleanup');
    assert.equal(f.closeCount, 1);
    f.finishClose();
    await closed;
    assert.deepEqual(f.requests, [], 'Usage from a caller that held the client');
    assert.equal(clientsAtShutdown, 0);
    assert.equal(f.muse.hosts.size, 0);
    assert.equal(f.closeCount, 1);
  });

test('Muse publishes models and retires the metadata host while open', {timeout: 5000},
  async t => {
    const f = await fixture(t);
    const catalog = f.manager.modelsFor(PROVIDER, true);
    await f.started;
    f.respond();
    assert.deepEqual((await catalog).map(model => model.id), ['fixture-model']);
    assert.deepEqual(f.requests, ['model/list']);
    assert.equal(f.notificationHandlers, 1);
    assert.equal(f.muse.clients.size, 0);
    assert.equal(f.muse.hosts.size, 0);
    f.manager.close();
    assert.equal(f.closeCount, 1);
  });

test('an invalid Muse profile in the reply still retires the host', {timeout: 5000},
  async t => {
    const f = await fixture(t);
    const refuses = assert.rejects(f.muse.open(), /did not use Exomina/);
    await f.started;
    f.respond(f.manager.dataDir);
    await refuses;
    assert.equal(f.notificationHandlers, 0);
    assert.equal(f.closeCount, 1);
    assert.equal(f.muse.clients.size, 0);
    assert.equal(f.muse.hosts.size, 0);
  });
