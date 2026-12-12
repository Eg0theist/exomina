import test from 'node:test';
import assert from 'node:assert/strict';

let fixtureId = 0;

/** Real transport module, synthetic fetch/EventSource only; no network or accounts. */
async function browserFixture(t) {
  const responses = [], requests = [], streams = [], events = [], unsubscribers = [];
  const originals = Object.fromEntries(['window', 'fetch', 'EventSource'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const globals = {
    window: {},
    fetch: async (url, options) => {
      requests.push({ url, options });
      assert.ok(responses.length, `Unexpected request to ${url}; no network is permitted`);
      return responses.shift();
    },
    EventSource: class {
      constructor(url, options) {
        assert.equal(url, '/api/events');
        assert.deepEqual(options, { withCredentials: true });
        this.closeCalls = 0;
        streams.push(this);
      }
      close() { this.closeCalls++; }
    },
  };
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  t.after(() => {
    for (const stop of unsubscribers) stop();
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
  });
  const url = new URL('../src/transport.js', import.meta.url);
  url.searchParams.set('test', String(++fixtureId));
  const transport = await import(url.href);
  assert.equal(transport.isDesktop, false);
  const fixture = {
    ...transport, responses, requests, streams, events,
    async authenticate(csrf = 'synthetic-csrf') {
      responses.push(Response.json({ authenticated: true, csrf }));
      assert.deepEqual(await transport.getAuth(), { authenticated: true, csrf });
    },
    subscribe() {
      const stop = transport.api.onEvent(event => events.push(event));
      unsubscribers.push(stop);
      return stop;
    },
  };
  return fixture;
}

const unauthorized = [
  ['JSON', () => Response.json({ error: 'Session expired.' }, { status: 401 }), 'Session expired.'],
  ['HTML', () => new Response('<h1>Synthetic login required</h1>', { status: 401, headers: { 'Content-Type': 'text/html' } }), 'The server could not complete this request (401).'],
  ['empty', () => new Response(null, { status: 401 }), 'The server could not complete this request (401).'],
  ['malformed JSON', () => new Response('{"error":', { status: 401, headers: { 'Content-Type': 'application/json' } }), 'The server could not complete this request (401).'],
];

for (const [format, response, message] of unauthorized) {
  test(`${format} 401 ends the web session and requires a fresh auth check before another invocation`, async t => {
    const f = await browserFixture(t);
    await f.authenticate();
    f.subscribe();
    f.responses.push(response());
    await assert.rejects(f.api.invoke('bootstrap'), { message });
    assert.deepEqual(f.events, [{ type: 'auth.required' }]);
    assert.equal(f.streams[0].closeCalls, 1);

    f.responses.push(Response.json({ authenticated: false }));
    await assert.rejects(f.api.invoke('bootstrap'), { message: 'Sign in to continue.' });
    assert.deepEqual(f.requests.map(request => request.url), ['/api/auth/status', '/api/invoke', '/api/auth/status']);
    assert.equal(f.responses.length, 0);
    assert.equal(f.streams.length, 1, 'unauthenticated requests cannot reopen live events');
  });
}

test('401 closes live events before awaiting an unreadable response body', async t => {
  const f = await browserFixture(t);
  await f.authenticate();
  f.subscribe();
  let rejectBody;
  f.responses.push({ ok: false, status: 401, json: () => new Promise((resolve, reject) => { rejectBody = reject; }) });
  const pending = f.api.invoke('bootstrap');
  const rejected = assert.rejects(pending, { message: 'The server could not complete this request (401).' });
  // The synthetic fetch has resolved, but body decoding is still pending.
  await Promise.resolve();
  const beforeBody = { events: [...f.events], closeCalls: f.streams[0].closeCalls };
  rejectBody(new SyntaxError('Synthetic unreadable response'));
  await rejected;
  assert.deepEqual(beforeBody, { events: [{ type: 'auth.required' }], closeCalls: 1 });
});

test('an auth-status 401 also invalidates a previously cached session', async t => {
  const f = await browserFixture(t);
  await f.authenticate();
  f.subscribe();
  f.responses.push(new Response('Synthetic unauthorized', { status: 401 }));
  await assert.rejects(f.getAuth(), { message: 'The server could not complete this request (401).' });
  assert.deepEqual(f.events, [{ type: 'auth.required' }]);
  assert.equal(f.streams[0].closeCalls, 1);
  f.responses.push(Response.json({ authenticated: false }));
  await assert.rejects(f.api.invoke('bootstrap'), /Sign in to continue/);
  assert.equal(f.requests.at(-1).url, '/api/auth/status');
});

for (const [name, response, message] of [
  ['JSON permission error', () => Response.json({ error: { message: 'Approval is required.' } }, { status: 403 }), 'Approval is required.'],
  ['HTML server error', () => new Response('<h1>Synthetic unavailable</h1>', { status: 503 }), 'The server could not complete this request (503).'],
  ['unreadable success', () => new Response('not JSON', { status: 200 }), 'The server returned an unreadable response.'],
]) {
  test(`${name} preserves the authenticated session and existing error message`, async t => {
    const f = await browserFixture(t);
    await f.authenticate();
    f.subscribe();
    f.responses.push(response());
    await assert.rejects(f.api.invoke('bootstrap'), { message });
    assert.deepEqual(f.events, []);
    assert.equal(f.streams[0].closeCalls, 0);
    f.responses.push(Response.json({ ok: true }));
    assert.deepEqual(await f.api.invoke('bootstrap'), { ok: true });
    assert.deepEqual(f.requests.map(request => request.url), ['/api/auth/status', '/api/invoke', '/api/invoke']);
  });
}

test('successful responses preserve results and CSRF until a newly authenticated session replaces them', async t => {
  const f = await browserFixture(t);
  await f.authenticate('synthetic-old-csrf');
  const stop = f.subscribe();
  f.responses.push(Response.json({ conversations: [{ id: 'synthetic-chat' }] }));
  assert.deepEqual(await f.api.invoke('bootstrap'), { conversations: [{ id: 'synthetic-chat' }] });
  const first = f.requests.at(-1).options;
  assert.equal(first.credentials, 'include');
  assert.equal(first.headers['X-CSRF-Token'], 'synthetic-old-csrf');
  assert.equal(JSON.parse(first.body).method, 'bootstrap');
  assert.equal(f.streams[0].closeCalls, 0);

  f.responses.push(new Response('', { status: 401 }));
  await assert.rejects(f.api.invoke('bootstrap'), /401/);
  stop(); // The sign-in gate unmounts authenticated subscribers.
  await f.authenticate('synthetic-new-csrf');
  f.subscribe();
  assert.equal(f.streams.length, 2);
  f.streams[1].onopen();
  assert.equal(f.events.at(-1).type, 'transport.connected');
  f.responses.push(Response.json({ restored: true }));
  assert.deepEqual(await f.api.invoke('bootstrap'), { restored: true });
  assert.equal(f.requests.at(-1).options.headers['X-CSRF-Token'], 'synthetic-new-csrf');
  assert.equal(f.streams[0].closeCalls, 1);
  assert.equal(f.streams[1].closeCalls, 0);
});
