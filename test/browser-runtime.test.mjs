import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { BrowserRuntime, browserDeadline } from '../desktop/browser-runtime.mjs';

const never = () => new Promise(() => {});
const image = { isEmpty: () => false, toPNG: () => Buffer.from('synthetic PNG') };
function fixture() {
  const wc = new EventEmitter();
  wc.url = 'https://example.com/'; wc.loading = false; wc.stops = 0; wc.nativeReads = 0; wc.frameReads = 0;
  wc.isDestroyed = () => false;
  wc.stop = () => { wc.stops++; wc.loading = false; };
  wc.executeJavaScript = () => { wc.nativeReads++; return never(); };
  wc.mainFrame = { executeJavaScript: async () => { wc.frameReads++; return JSON.stringify({ url: wc.url, title: 'Fixture', text: 'Readable text', elements: [{ selector: '[data-exomina-node="fixture"]' }], readyState: 'interactive' }); } };
  wc.capturePage = async () => image;
  wc.throttling = true;
  wc.getBackgroundThrottling = () => wc.throttling;
  wc.setBackgroundThrottling = value => { wc.throttling = value; };
  wc.loadURL = url => {
    wc.emit('did-start-navigation', {}, url, false, true);
    wc.url = url; wc.loading = true; wc.emit('did-navigate', {}, url);
    queueMicrotask(() => wc.emit('dom-ready'));
    return never();
  };
  const runtime = new BrowserRuntime({ wc, readState: () => ({ url: wc.url, title: 'Fixture', loading: wc.loading }), timeouts: { navigation: 50, read: 30, capture: 20, action: 30 } });
  return { wc, runtime };
}
const data = result => JSON.parse(result.content.find(item => item.type === 'text').text);

test('overlapping rendering leases restore idle throttling only after the last operation, including rejection', async () => {
  const { wc, runtime } = fixture();
  let finishFirst, failSecond;
  const first = runtime.withRendering(() => new Promise(resolve => { finishFirst = resolve; }));
  const second = runtime.withRendering(() => new Promise((_resolve, reject) => { failSecond = reject; }));
  const rejected = assert.rejects(second, /fixture failure/);
  assert.equal(wc.throttling, false);
  finishFirst('done');
  assert.equal(await first, 'done');
  assert.equal(wc.throttling, false);
  failSecond(new Error('fixture failure')); await rejected;
  assert.equal(wc.throttling, true);
  assert.equal(runtime.renderingUsers, 0);
  runtime.close();
});

test('cancelled render warmup prevents dispatch and restores the original throttle policy', async () => {
  const { wc, runtime } = fixture();
  wc.throttling = false;
  wc.mainFrame.executeJavaScript = never;
  const controller = new AbortController(); let dispatched = false;
  const operation = runtime.withRendering(() => { dispatched = true; }, { signal: controller.signal, warm: true });
  const rejected = assert.rejects(operation, /stopped/);
  controller.abort(); await rejected;
  assert.equal(dispatched, false);
  assert.equal(wc.throttling, false);
  assert.equal(runtime.renderingUsers, 0);
  runtime.close();
});

test('render wake failures do not leak a lease or prevent a later operation', async () => {
  const { wc, runtime } = fixture();
  const nativeSet = wc.setBackgroundThrottling;
  wc.setBackgroundThrottling = () => { throw new Error('destroyed during wake'); };
  await assert.rejects(runtime.withRendering(() => assert.fail('must not dispatch')), /destroyed during wake/);
  assert.equal(runtime.renderingUsers, 0);
  wc.setBackgroundThrottling = nativeSet;
  await runtime.withRendering(() => 'recovered');
  assert.equal(wc.throttling, true);
  runtime.close();
});

test('cancellation during trailing frame cleanup preserves the completed input receipt or original error', async () => {
  for (const fails of [false, true]) {
    const { wc, runtime } = fixture();
    const controller = new AbortController(); let started;
    const draining = new Promise(resolve => { started = resolve; });
    wc.mainFrame.executeJavaScript = () => { started(); return never(); };
    const receipt = { dispatched: true };
    const pending = runtime.withRendering(() => { if (fails) throw new Error('original input error'); return receipt; }, { signal: controller.signal });
    const result = fails ? assert.rejects(pending, /original input error/) : pending;
    await draining; controller.abort();
    if (fails) await result; else assert.equal(await result, receipt);
    assert.equal(wc.throttling, true);
    assert.equal(runtime.renderingUsers, 0);
    runtime.close();
  }
});

test('navigation returns at DOM readiness while resource loading remains pending', async () => {
  const { wc, runtime } = fixture();
  const result = await runtime.navigate('https://example.com/loading');
  assert.equal(result.pageReady, true);
  assert.equal(result.loading, true);
  assert.match(result.notice, /read it now/);
  assert.equal(wc.listenerCount('dom-ready'), 1, 'Only the persistent readiness observer remains.');
  assert.equal(wc.listenerCount('did-fail-load'), 0);
  runtime.close();
});

test('a navigation that never becomes readable has a deadline and stops its own load', async () => {
  const { wc, runtime } = fixture();
  wc.loadURL = () => never();
  await assert.rejects(runtime.navigate('https://example.com/stalled'), /did not become ready/);
  assert.equal(wc.stops, 1);
  assert.equal(wc.listenerCount('dom-ready'), 1);
  assert.equal(wc.listenerCount('destroyed'), 0);
  runtime.close();
});

test('a previous document becoming ready does not finish an uncommitted navigation', async () => {
  const { wc, runtime } = fixture();
  wc.loadURL = url => { wc.emit('did-start-navigation', {}, url, false, true); wc.emit('dom-ready'); return never(); };
  let finished = false;
  const pending = runtime.navigate('https://example.com/new').then(value => { finished = true; return value; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(finished, false);
  assert.equal(runtime.pageReady, false);
  wc.url = 'https://example.com/new'; wc.emit('did-navigate', {}, wc.url); wc.emit('dom-ready');
  assert.equal((await pending).url, wc.url);
  runtime.close();
});

test('canceling an older navigation does not stop a newer shared-browser navigation', async () => {
  const { wc, runtime } = fixture();
  wc.loadURL = url => { wc.url = url; wc.emit('did-start-navigation', {}, url, false, true); wc.emit('did-navigate', {}, url); return never(); };
  const controller = new AbortController();
  const older = runtime.navigate('https://example.com/older', controller.signal);
  const rejected = assert.rejects(older, /stopped/);
  await new Promise(resolve => setImmediate(resolve));
  const newer = runtime.navigate('https://example.com/newer');
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  wc.emit('dom-ready');
  await rejected;
  assert.equal((await newer).url, 'https://example.com/newer');
  assert.equal(wc.stops, 0);
  runtime.close();
});

test('snapshots read the current main frame instead of waiting for full page loading', async () => {
  const { wc, runtime } = fixture();
  wc.loading = true; wc.emit('dom-ready');
  const result = await runtime.snapshot();
  assert.equal(result.isError, undefined);
  assert.equal(data(result).text, 'Readable text');
  assert.equal(data(result).untrusted, true);
  assert.equal(data(result).loading, true);
  assert.equal(data(result).screenshot.available, true);
  assert.equal(wc.nativeReads, 0);
  assert.equal(wc.frameReads, 1);
  runtime.close();
});

test('text-only snapshot does not start native screenshot capture', async () => {
  const {wc,runtime}=fixture(); let captured=0;
  wc.capturePage=()=>{captured++;return never();};
  const result=await runtime.snapshot(undefined,{include_screenshot:false});
  assert.equal(captured,0);
  assert.equal(data(result).pageRead.available,true);
  assert.equal(data(result).screenshot.reason,'Screenshot omitted by request.');
  assert.equal(result.content.some(item=>item.type==='image'),false);
  runtime.close();
});

for (const payload of ['{broken', 'null', '"not a snapshot"']) {
  test('invalid serialized snapshot '+payload+' remains unavailable without invented selectors', async () => {
    const {wc,runtime}=fixture();
    wc.mainFrame.executeJavaScript=async()=>payload;
    const result=await runtime.snapshot();
    assert.equal(data(result).pageRead.available,false);
    assert.deepEqual(data(result).elements,[]);
    assert.equal(data(result).screenshot.available,true);
    runtime.close();
  });
}

test('a capture that never settles still returns successful text and selectors', async () => {
  const { wc, runtime } = fixture(); wc.capturePage = never;
  const result = await runtime.snapshot();
  assert.equal(result.isError, undefined);
  assert.equal(data(result).pageRead.available, true);
  assert.equal(data(result).elements.length, 1);
  assert.equal(data(result).screenshot.available, false);
  assert.match(data(result).screenshot.reason, /timed out/);
  runtime.close();
});

test('repeated reads do not accumulate native captures while one is still stalled', async () => {
  const { wc, runtime } = fixture(); let attempts = 0;
  wc.capturePage = () => { attempts++; return never(); };
  await runtime.snapshot();
  const again = await runtime.snapshot();
  assert.equal(attempts, 1);
  assert.equal(data(again).pageRead.available, true);
  assert.match(data(again).screenshot.reason, /previous screenshot capture/);
  runtime.close();
});

test('a stalled text read can still supply a current screenshot without invented text', async () => {
  const { wc, runtime } = fixture(); wc.mainFrame.executeJavaScript = never;
  const result = await runtime.snapshot();
  assert.equal(result.isError, undefined);
  assert.equal(data(result).text, '');
  assert.deepEqual(data(result).elements, []);
  assert.equal(data(result).pageRead.available, false);
  assert.equal(data(result).screenshot.available, true);
  assert.equal(result.content.filter(item => item.type === 'image').length, 1);
  runtime.close();
});

test('a stalled renderer and capture produce a bounded, explicit tool error', async () => {
  const { wc, runtime } = fixture(); wc.mainFrame.executeJavaScript = never; wc.capturePage = never;
  const result = await runtime.snapshot();
  assert.equal(result.isError, true);
  assert.equal(data(result).pageRead.available, false);
  assert.equal(data(result).screenshot.available, false);
  assert.match(data(result).notice, /stopped waiting/);
  runtime.close();
});

test('stopping a snapshot cancels both waits without publishing a late result', async () => {
  const { wc, runtime } = fixture(); wc.mainFrame.executeJavaScript = never; wc.capturePage = never;
  const controller = new AbortController();
  const result = runtime.snapshot(controller.signal);
  const rejected = assert.rejects(result, /stopped/);
  controller.abort();
  await rejected;
  runtime.close();
});

test('navigation during capture cannot mix a new screenshot with old page selectors', async () => {
  const { wc, runtime } = fixture();
  wc.capturePage = async () => { await new Promise(resolve => setImmediate(resolve)); wc.url = 'https://example.com/new'; wc.emit('did-start-navigation', {}, wc.url, false, true); return image; };
  const result = await runtime.snapshot();
  assert.equal(result.isError, true);
  assert.equal(data(result).pageChanged, true);
  assert.equal(data(result).currentUrl, 'https://example.com/new');
  assert.deepEqual(data(result).elements, []);
  assert.equal(result.content.some(item => item.type === 'image'), false);
  runtime.close();
});

test('browser deadlines handle late rejection and do not execute after prior cancellation', async () => {
  const controller = new AbortController(); controller.abort();
  let called = false;
  await assert.rejects(browserDeadline(() => { called = true; }, { milliseconds: 20, message: 'Deadline', signal: controller.signal }), /stopped/);
  assert.equal(called, false);
  let rejectLate;
  await assert.rejects(browserDeadline(() => new Promise((_resolve, reject) => { rejectLate = reject; }), { milliseconds: 10, message: 'Deadline' }), /Deadline/);
  rejectLate(new Error('Late native rejection'));
  await new Promise(resolve => setImmediate(resolve));
});

test('a stable Chromium error page reports its network failure rather than claiming repeated navigation', async () => {
  const {wc,runtime}=fixture();
  runtime.readState=()=>({url:wc.url,title:'Failed page',loading:false,error:'Network access was denied.',errorCode:'ERR_NETWORK_ACCESS_DENIED'});
  wc.mainFrame.executeJavaScript=async()=>JSON.stringify({url:'chrome-error://chromewebdata/',title:'',text:'',elements:[]});
  const result=await runtime.snapshot(undefined,{include_screenshot:false}),page=data(result);
  assert.equal(result.isError,true);assert.equal(page.pageChanged,undefined);assert.equal(page.pageReady,false);
  assert.equal(page.navigationError.code,'ERR_NETWORK_ACCESS_DENIED');assert.equal(page.url,wc.url);assert.deepEqual(page.elements,[]);
  runtime.close();
});

test('a QUIC navigation failure gives a recovery explanation and cleans up listeners', async()=>{
  const {wc,runtime}=fixture();
  wc.loadURL=url=>{wc.emit('did-start-navigation',{},url,false,true);queueMicrotask(()=>wc.emit('did-fail-load',{},-356,'ERR_QUIC_PROTOCOL_ERROR',url,true));return new Promise(()=>{});};
  await assert.rejects(runtime.navigate('https://example.com/'),/QUIC.*waiting browser update/);
  assert.equal(wc.listenerCount('did-fail-load'),0);runtime.close();
});

test('a script-blocked plain-text document is read from its response body', async () => {
  const { wc } = fixture();
  wc.mainFrame.executeJavaScript = async () => { throw undefined; };
  const body = 'line one\n'.repeat(10);
  const runtime = new BrowserRuntime({ wc, readState: () => ({ url: wc.url, title: 'raw', loading: false }), timeouts: { read: 30, capture: 20 },
    readDocument: async () => ({ url: wc.url, mimeType: 'text/plain', content: body }) });
  runtime.pageReady = true;
  const page = data(await runtime.snapshot(undefined, { include_screenshot: false, offset: 9, limit: 9 }));
  assert.equal(page.text, 'line one\n');
  assert.equal(page.textScope, 'document response body');
  assert.equal(page.nextOffset, 18);
  assert.equal(page.pageRead.available, true);
  assert.deepEqual(page.elements, []);
  const none = new BrowserRuntime({ wc, readState: () => ({ url: wc.url, title: 'x', loading: false }), timeouts: { read: 30 }, readDocument: async () => null });
  const failed = await none.snapshot(undefined, { include_screenshot: false });
  assert.equal(failed.isError, true);
  assert.equal(data(failed).pageRead.available, false);
  runtime.close(); none.close();
});

test('include_elements:false omits element collection and adjusts snapshot notice without capturing screenshot', async () => {
  const { wc, runtime } = fixture();
  let captured = false;
  wc.capturePage = async () => { captured = true; return image; };
  wc.mainFrame.executeJavaScript = async source => {
    assert.ok(!source.includes('getComputedStyle'), 'snapshotElements must not be embedded when include_elements is false');
    return JSON.stringify({ url: wc.url, title: 'Fixture', readyState: 'complete', text: 'Body', elements: [], elementsTruncated: false, namesTruncated: false, elementsOmitted: true });
  };
  const result = await runtime.snapshot(undefined, { include_screenshot: false, include_elements: false });
  const page = JSON.parse(result.content[0].text);
  assert.equal(captured, false);
  assert.equal(page.elementsOmitted, true);
  assert.deepEqual(page.elements, []);
  assert.match(page.notice, /omitted by request/);
});

test('Council and worker scopes get isolated temporary browser pages without disturbing the parent chat', async () => {
  const { ChatBrowser } = await import('../desktop/browser-pages.mjs');
  const { ConnectedBrowser, BrowserChoice } = await import('../desktop/browser-choice.mjs');
  const emitted = [], saved = [], pages = [];
  const createPage = (ownerId, emit) => {
    let url = '', closed = false, cancelled = 0;
    const page = {
      ownerId, get closed() { return closed; }, get cancelled() { return cancelled; },
      state: () => ({ url, title: url || 'Browser', loading: false }),
      show() {}, setBounds() {}, cancel() { cancelled++; }, close() { closed = true; },
      async navigate(next) { url = next; emit({ type: 'browser.state', ...page.state() }); return page.state(); },
      async call(name, input, cid) {
        assert.equal(cid, 'chat-1');
        if (name === 'browser_open') { url = input.url; emit({ type: 'browser.state', ...page.state() }); return { content: [{ type: 'text', text: JSON.stringify(page.state()) }] }; }
        if (name === 'browser_snapshot') return { content: [{ type: 'text', text: JSON.stringify({ url, elements: [] }) }] };
        throw Error('unexpected ' + name);
      },
      definitions: [],
    };
    pages.push(page);
    return page;
  };
  const embedded = new ChatBrowser({ createPage, emit: event => emitted.push(event), saveState: async (id, state) => saved.push({ id, state }) });
  await embedded.call('browser_open', { url: 'https://parent.test' }, 'chat-1');
  emitted.length = 0; saved.length = 0;

  await embedded.call('browser_open', { url: 'https://seat-a.test' }, 'chat-1', { scope: 'seat-a' });
  await embedded.call('browser_open', { url: 'https://seat-b.test' }, 'chat-1', { scope: 'seat-b' });
  const snapA = JSON.parse((await embedded.call('browser_snapshot', {}, 'chat-1', { scope: 'seat-a' })).content[0].text);
  const snapB = JSON.parse((await embedded.call('browser_snapshot', {}, 'chat-1', { scope: 'seat-b' })).content[0].text);
  assert.equal(snapA.url, 'https://seat-a.test');
  assert.equal(snapB.url, 'https://seat-b.test');
  assert.equal(embedded.state('chat-1').url, 'https://parent.test');
  assert.equal(embedded.state('chat-1').tabs.length, 1);
  assert.equal(emitted.filter(e => e.type === 'browser.state').length, 0);
  assert.equal(saved.length, 0);

  embedded.cancel('chat-1');
  assert.ok(pages.every(p => p.cancelled === 1));
  embedded.closeScope('seat-a');
  assert.equal(pages[1].closed, true);
  assert.equal(pages[2].closed, false);
  assert.equal(pages[0].closed, false);
  assert.equal(embedded.hasScope('seat-a'), false);
  assert.equal(embedded.hasScope('seat-b'), true);
  embedded.remove('chat-1');
  assert.equal(pages[2].closed, true);
  assert.equal(embedded.hasScope('seat-b'), false);

  // ConnectedBrowser isolates by scope while using parent chat for approvals and closes only used scopes.
  const bridgeCalls = [], approvals = [];
  const connected = new ConnectedBrowser({
    bridge: { status: () => ({ connected: true }), pages: new Map(), cancel() {}, request: async (...args) => { bridgeCalls.push(args); return { content: [{ type: 'text', text: JSON.stringify({ key: args[2] }) }] }; } },
    approve: async req => { approvals.push(req.conversationId); return true; },
    getSettings: () => ({ browserEnabled: true }), isActive: id => id === 'chat-1', emit: () => {},
  });
  const choice = new BrowserChoice({ embedded, connected, getSource: () => 'connected' });
  assert.equal(choice.hasScope('seat-a'), false);
  await choice.call('browser_open', { url: 'https://seat-a.test' }, 'chat-1', { scope: 'seat-a' });
  await choice.call('browser_open', { url: 'https://seat-b.test' }, 'chat-1', { scope: 'seat-b' });
  assert.equal(connected.hasScope('seat-a'), true);
  assert.equal(choice.hasScope('seat-a'), true);
  assert.deepEqual(approvals, ['chat-1', 'chat-1']);
  assert.deepEqual(bridgeCalls.map(c => c[2]), ['seat-a', 'seat-b']);
  choice.closeScope('unused-seat');
  assert.equal(bridgeCalls.filter(c => c[0] === 'remove').length, 0);
  choice.closeScope('seat-a');
  assert.equal(choice.hasScope('seat-a'), false);
  assert.equal(choice.hasScope('seat-b'), true);
  assert.deepEqual(bridgeCalls.filter(c => c[0] === 'remove').map(c => c[2]), ['seat-a']);
});
