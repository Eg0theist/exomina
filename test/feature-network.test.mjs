import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {normalizeNetworkHosts, hostAllowed, isPublicAddress, guardedFetch} from '../desktop/feature-network.mjs';

test('normalizeNetworkHosts accepts and sorts', () => {
  assert.deepEqual(normalizeNetworkHosts([]), []);
  assert.deepEqual(normalizeNetworkHosts(['B.example.com', '*.api.example.org', 'b.example.com', 'a-1.example.io']), ['*.api.example.org', 'a-1.example.io', 'b.example.com']);
});

test('normalizeNetworkHosts rejects bad input', () => {
  const bad = ['http://example.com', 'example.com:443', 'example.com/x', 'u@example.com', 'localhost', 'example', 'a.localhost', 'a.local', 'a.internal', 'a.lan', 'a.home.arpa', 'a.onion',
    '127.0.0.1', '::1', '[::1]', '-a.example.com', 'a-.example.com', 'a_b.example.com', 'a..example.com', '', 'a.' + 'b'.repeat(250) + '.com', 5, '*example.com', '*.localhost'];
  for (const item of bad) assert.throws(() => normalizeNetworkHosts([item]), Error, String(item));
  assert.throws(() => normalizeNetworkHosts('example.com'));
  assert.throws(() => normalizeNetworkHosts(Array.from({length: 17}, (_, i) => `h${i}.example.com`)));
});

test('hostAllowed', () => {
  assert.equal(hostAllowed('API.Example.com.', ['api.example.com']), true);
  assert.equal(hostAllowed('x.example.com', ['*.example.com']), true);
  assert.equal(hostAllowed('example.com', ['*.example.com']), true);
  assert.equal(hostAllowed('badexample.com', ['*.example.com']), false);
  assert.equal(hostAllowed('x.example.com', ['example.com']), false);
  assert.equal(hostAllowed('example.com', []), false);
});

test('isPublicAddress', () => {
  const no = ['0.1.2.3', '10.0.0.1', '100.64.0.1', '100.127.255.255', '127.0.0.1', '169.254.1.1', '172.16.0.1', '172.31.255.255', '192.0.0.1', '192.0.2.5', '192.88.99.1', '192.168.1.1',
    '198.18.0.1', '198.19.255.255', '198.51.100.1', '203.0.113.1', '224.0.0.1', '239.1.1.1', '240.0.0.1', '255.255.255.255',
    '::', '::1', 'fc00::1', 'fd12::1', 'fe80::1', 'febf::1', 'fec0::1', 'ff02::1', '2001:db8::1', '100::1', '2001::1', '2001:1ff::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '::127.0.0.1', '::7f00:1', '64:ff9b::a00:1', '64:ff9b::10.0.0.1', '64:ff9b:1::a00:1', '2002:7f00:1::1', '2002:a00:1::', 'fe80::1%eth0', 'garbage', '', '1.2.3', '8.8.8.8.8', '::ffff:999.1.1.1'];
  for (const ip of no) assert.equal(isPublicAddress(ip), false, ip);
  const yes = ['8.8.8.8', '1.1.1.1', '172.15.0.1', '172.32.0.1', '100.63.0.1', '198.17.0.1', '2606:4700::1111', '::ffff:8.8.8.8', '64:ff9b::808:808', '2002:808:808::1', '2001:200::1', '2a00:1450::1'];
  for (const ip of yes) assert.equal(isPublicAddress(ip), true, ip);
  assert.equal(isPublicAddress(undefined), false);
});

// ---- guardedFetch with fakes ----
const okLookup = (addrs = [{address: '93.184.216.34', family: 4}]) => (host, opts, cb) => { assert.equal(opts.all, true); cb(null, addrs); };

function fakeNet(handler) {
  const calls = [];
  const request = (options, onResponse) => {
    const call = {options, written: [], destroyed: false};
    calls.push(call);
    const req = new EventEmitter();
    req.write = chunk => { call.written.push(chunk); };
    req.destroy = () => { call.destroyed = true; };
    req.end = () => {
      options.lookup(options.hostname, {all: false}, (err, address, family) => {
        if (err) return req.emit('error', err);
        call.resolved = {address, family};
        const spec = handler(call, calls.length - 1);
        if (!spec || spec === 'hang') return;
        const res = new EventEmitter();
        res.statusCode = spec.status ?? 200;
        res.statusMessage = spec.message ?? 'OK';
        res.headers = spec.headers ?? {'content-type': 'text/plain'};
        res.destroyed = false; res.resumed = false;
        res.destroy = () => { res.destroyed = true; };
        res.resume = () => { res.resumed = true; };
        call.res = res;
        onResponse(res);
        setImmediate(() => {
          for (const chunk of spec.chunks ?? [spec.body ?? '']) { if (res.destroyed) return; res.emit('data', Buffer.from(chunk)); }
          if (!res.destroyed) res.emit('end');
        });
      });
    };
    return req;
  };
  return {request, calls};
}

const redirect = (location, status = 302) => ({status, headers: {location}});

test('guardedFetch refuses bad URLs', async () => {
  const net = fakeNet(() => ({body: 'x'}));
  const opts = {allowed: ['example.com'], lookup: okLookup(), request: net.request};
  for (const url of ['http://example.com/', 'https://evil.com/', 'https://example.com:8443/', 'https://user:pw@example.com/', 'https://127.0.0.1/', 'https://[::1]/', 'not a url', 'ftp://example.com/']) {
    await assert.rejects(guardedFetch({url}, opts), Error, url);
  }
  await assert.rejects(guardedFetch({url: 'https://evil.com/'}, opts), /may only contact: example\.com/);
  await assert.rejects(guardedFetch({url: 'https://example.com/'}, {...opts, allowed: []}), /no internet access/);
  await assert.rejects(guardedFetch({url: 'https://127.0.0.1/'}, {...opts, allowed: ['127.0.0.1']}), Error);
  await assert.rejects(guardedFetch({url: 'https://example.com/', method: 'TRACE'}, opts));
  await assert.rejects(guardedFetch({url: 'https://example.com/', body: 'x'}, opts));
  await assert.rejects(guardedFetch({url: 'https://example.com/', method: 'POST', body: 'x'.repeat(1024 * 1024 + 1)}, opts));
  await assert.rejects(guardedFetch({url: 'https://example.com/', headers: {'X-A': 'a\r\nb: c'}}, opts));
  await assert.rejects(guardedFetch({url: 'https://example.com/', headers: {'bad name': 'a'}}, opts));
  assert.equal(net.calls.length, 0);
});

test('guardedFetch blocks private DNS answers', async () => {
  for (const addrs of [[{address: '127.0.0.1', family: 4}], [{address: '93.184.216.34', family: 4}, {address: '10.0.0.5', family: 4}], [{address: '::ffff:192.168.0.1', family: 6}], []]) {
    const net = fakeNet(() => ({body: 'x'}));
    await assert.rejects(guardedFetch({url: 'https://example.com/'}, {allowed: ['example.com'], lookup: okLookup(addrs), request: net.request}));
    assert.equal(net.calls[0].res, undefined);
  }
});

test('guardedFetch lookup supports all:true shape', async () => {
  let seen;
  const net = fakeNet(() => ({body: 'x'}));
  const request = (options, cb) => { seen = options; return net.request(options, cb); };
  await guardedFetch({url: 'https://example.com/'}, {allowed: ['example.com'], lookup: okLookup(), request});
  await new Promise((resolve, reject) => seen.lookup('example.com', {all: true}, (err, list) => { try { assert.equal(err, null); assert.deepEqual(list, [{address: '93.184.216.34', family: 4}]); resolve(); } catch (e) { reject(e); } }));
});

test('guardedFetch success path', async () => {
  const net = fakeNet(() => ({headers: {'content-type': 'application/json', 'set-cookie': ['a=b'], 'x-multi': ['1', '2']}, chunks: ['{"a":', '1}']}));
  const result = await guardedFetch({url: 'https://Example.com/p?q=1', method: 'post', body: 'héllo', headers: {Host: 'evil', Cookie: 'a', 'proxy-x': '1', 'Sec-Fetch': '1', 'X-Forwarded-For': '1', 'Accept-Encoding': 'gzip', 'Content-Length': '1', Origin: 'x', Referer: 'x', 'X-Keep': 'yes', Authorization: 'Bearer t'}},
    {allowed: ['example.com'], lookup: okLookup(), request: net.request});
  const o = net.calls[0].options;
  assert.equal(o.servername, 'example.com');
  assert.equal(o.agent, false);
  assert.equal(o.method, 'POST');
  assert.equal(o.path, '/p?q=1');
  assert.notEqual(o.rejectUnauthorized, false);
  assert.deepEqual(o.headers, {'User-Agent': 'Exomina-Feature/1', 'X-Keep': 'yes', Authorization: 'Bearer t', 'Accept-Encoding': 'identity', 'Content-Length': String(Buffer.byteLength('héllo'))});
  assert.deepEqual(net.calls[0].written, ['héllo']);
  assert.deepEqual(net.calls[0].resolved, {address: '93.184.216.34', family: 4});
  assert.equal(result.status, 200);
  assert.equal(result.statusText, 'OK');
  assert.equal(result.url, 'https://example.com/p?q=1');
  assert.equal(result.body, '{"a":1}');
  assert.deepEqual(result.headers, {'content-type': 'application/json', 'x-multi': '1, 2'});
});

test('guardedFetch keeps caller User-Agent', async () => {
  const net = fakeNet(() => ({body: 'x'}));
  await guardedFetch({url: 'https://example.com/', headers: {'user-agent': 'Mine'}}, {allowed: ['example.com'], lookup: okLookup(), request: net.request});
  assert.equal(net.calls[0].options.headers['user-agent'], 'Mine');
  assert.equal(net.calls[0].options.headers['User-Agent'], undefined);
});

test('guardedFetch follows redirects to allowed hosts', async () => {
  const net = fakeNet((call, i) => i === 0 ? redirect('/next?x=1') : i === 1 ? redirect('https://cdn.example.com/final') : {body: 'done'});
  const result = await guardedFetch({url: 'https://example.com/start'}, {allowed: ['example.com', '*.example.com'], lookup: okLookup(), request: net.request});
  assert.equal(result.url, 'https://cdn.example.com/final');
  assert.equal(result.body, 'done');
  assert.equal(net.calls[1].options.path, '/next?x=1');
  assert.equal(net.calls[0].res.destroyed, true);
  assert.equal(net.calls[0].res.resumed, true);
});

test('guardedFetch refuses bad redirects', async () => {
  for (const target of ['https://evil.com/', 'http://example.com/', 'https://127.0.0.1/', 'https://example.com:8443/']) {
    const net = fakeNet(() => redirect(target));
    await assert.rejects(guardedFetch({url: 'https://example.com/'}, {allowed: ['example.com'], lookup: okLookup(), request: net.request}), Error, target);
    assert.equal(net.calls.length, 1);
  }
});

test('guardedFetch Authorization handling on redirects', async () => {
  let net = fakeNet((c, i) => i === 0 ? redirect('https://b.example.org/') : {body: 'x'});
  await guardedFetch({url: 'https://a.example.com/', headers: {Authorization: 'Bearer t', 'X-Keep': '1'}}, {allowed: ['a.example.com', 'b.example.org'], lookup: okLookup(), request: net.request});
  assert.equal(net.calls[0].options.headers.Authorization, 'Bearer t');
  assert.equal(net.calls[1].options.headers.Authorization, undefined);
  assert.equal(net.calls[1].options.headers['X-Keep'], '1');
  net = fakeNet((c, i) => i === 0 ? redirect('/other') : {body: 'x'});
  await guardedFetch({url: 'https://a.example.com/', headers: {Authorization: 'Bearer t'}}, {allowed: ['a.example.com'], lookup: okLookup(), request: net.request});
  assert.equal(net.calls[1].options.headers.Authorization, 'Bearer t');
});

test('guardedFetch 303 and 302 turn POST into GET; 307 keeps it', async () => {
  for (const [status, method, hasBody] of [[303, 'GET', false], [302, 'GET', false], [307, 'POST', true]]) {
    const net = fakeNet((c, i) => i === 0 ? redirect('/r', status) : {body: 'x'});
    await guardedFetch({url: 'https://example.com/', method: 'POST', body: 'data', headers: {'Content-Type': 'text/plain'}}, {allowed: ['example.com'], lookup: okLookup(), request: net.request});
    const second = net.calls[1];
    assert.equal(second.options.method, method, String(status));
    assert.equal(second.written.length, hasBody ? 1 : 0);
    assert.equal(second.options.headers['Content-Length'], hasBody ? '4' : undefined);
    assert.equal(second.options.headers['Content-Type'], hasBody ? 'text/plain' : undefined);
  }
});

test('guardedFetch redirect limit', async () => {
  const net = fakeNet(() => redirect('/again'));
  await assert.rejects(guardedFetch({url: 'https://example.com/'}, {allowed: ['example.com'], lookup: okLookup(), request: net.request, maxRedirects: 2}), /Too many redirects\./);
  assert.equal(net.calls.length, 3);
});

test('guardedFetch size limit', async () => {
  const net = fakeNet(() => ({chunks: ['a'.repeat(600), 'b'.repeat(600)]}));
  await assert.rejects(guardedFetch({url: 'https://example.com/'}, {allowed: ['example.com'], lookup: okLookup(), request: net.request, maxBytes: 1024}), /The response exceeded 0\.0009765625 MiB\./);
  assert.equal(net.calls[0].res.destroyed, true);
  const net2 = fakeNet(() => ({chunks: ['a'.repeat(3 * 1048576)]}));
  await assert.rejects(guardedFetch({url: 'https://example.com/'}, {allowed: ['example.com'], lookup: okLookup(), request: net2.request}), /The response exceeded 2 MiB\./);
});

test('guardedFetch timeout and abort', async () => {
  const net = fakeNet(() => 'hang');
  await assert.rejects(guardedFetch({url: 'https://example.com/'}, {allowed: ['example.com'], lookup: okLookup(), request: net.request, timeoutMs: 30}), /The request timed out\./);
  assert.equal(net.calls[0].destroyed, true);
  const net2 = fakeNet(() => 'hang');
  const controller = new AbortController();
  const pending = guardedFetch({url: 'https://example.com/'}, {allowed: ['example.com'], lookup: okLookup(), request: net2.request, signal: controller.signal});
  setTimeout(() => controller.abort(), 10);
  await assert.rejects(pending, /The request was stopped\./);
  assert.equal(net2.calls[0].destroyed, true);
  const done = new AbortController(); done.abort();
  await assert.rejects(guardedFetch({url: 'https://example.com/'}, {allowed: ['example.com'], lookup: okLookup(), request: net2.request, signal: done.signal}), /stopped/);
});

test('guardedFetch returns bodyBase64 for binary', async () => {
  const bytes = Buffer.from([0, 255, 1, 2]);
  const net = fakeNet(() => ({headers: {'content-type': 'image/png'}, chunks: [bytes]}));
  const result = await guardedFetch({url: 'https://example.com/i.png'}, {allowed: ['example.com'], lookup: okLookup(), request: net.request});
  assert.equal(result.bodyBase64, bytes.toString('base64'));
  assert.equal('body' in result, false);
  const net2 = fakeNet(() => ({headers: {}, body: 'plain'}));
  assert.equal((await guardedFetch({url: 'https://example.com/'}, {allowed: ['example.com'], lookup: okLookup(), request: net2.request})).body, 'plain');
});
