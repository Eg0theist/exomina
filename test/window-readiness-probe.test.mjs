import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {responsiveWorkspace} from '../desktop/window-startup.mjs';

function workspace(executeJavaScript) {
  return {
    isDestroyed: () => false,
    isCrashed: () => false,
    executeJavaScript,
  };
}

test('a stalled workspace keeps one readiness probe and discards its late result', async () => {
  const stalled = Promise.withResolvers();
  let calls = 0;
  let response = stalled.promise;
  const contents = workspace(() => {
    calls++;
    return response;
  });
  const options = {timeoutMs: 5};

  assert.equal(await responsiveWorkspace(contents, options), false);
  for (let i = 0; i < 5; i++) {
    assert.equal(await responsiveWorkspace(contents, options), false);
  }
  assert.equal(calls, 1);
  assert.equal(await responsiveWorkspace(workspace(async () => true)), true);

  stalled.resolve(true);
  await nextTurn();
  response = Promise.resolve(false);
  assert.equal(await responsiveWorkspace(contents), false);
  response = Promise.resolve(true);
  assert.equal(await responsiveWorkspace(contents), true);
  assert.equal(calls, 3);
});

test('a failed readiness probe releases its slot for a later observation', async () => {
  const stalled = Promise.withResolvers();
  let response = stalled.promise;
  const contents = workspace(() => response);
  assert.equal(await responsiveWorkspace(contents, {timeoutMs: 5}), false);
  stalled.reject(Error('Synthetic renderer stopped'));
  await nextTurn();
  response = Promise.resolve(true);
  assert.equal(await responsiveWorkspace(contents), true);

  let available = false;
  const other = workspace(() => {
    if (!available) {
      throw Error('Synthetic frame unavailable');
    }
    return Promise.resolve(true);
  });
  assert.equal(await responsiveWorkspace(other), false);
  available = true;
  assert.equal(await responsiveWorkspace(other), true);
});
