import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import vm from 'node:vm';
import {BrowserRuntime} from '../desktop/browser-runtime.mjs';
import {ConnectedBrowser} from '../desktop/browser-choice.mjs';
import {snapshotSource} from '../desktop/browser-extension/page-source.js';
import {inspectPage} from '../desktop/browser-extension/inspect-source.js';

const url = 'https://fixture.invalid/page';
const resource = {url: url + '/sample.js', type: 'Script', mimeType: 'text/javascript'};
const original = 'ab\u{1f9ea}\u96ea\r\n\u{1f680}z';

function readSnapshotPage(response) {
  assert.equal(response.isError, undefined);
  const page = JSON.parse(response.content[0].text);
  assert.equal(page.textTruncated, page.nextOffset !== null);
  return {
    ...page,
    offset: page.textOffset,
    totalCharacters: page.totalTextLength,
    responseBytes: Buffer.byteLength(JSON.stringify(response)),
  };
}

function snapshotReader(t, {plain = false, text = original, title = 'Fixture'} = {}) {
  const document = {
    title,
    readyState: 'complete',
    querySelector: () => ({innerText: text}),
  };
  const wc = Object.assign(new EventEmitter(), {
    mainFrame: {
      executeJavaScript: async source => {
        if (plain) {
          throw Error('Fixture disables page scripts');
        }
        return vm.runInNewContext(source, {document, location: {href: url}});
      },
    },
  });
  const runtime = new BrowserRuntime({
    wc,
    readState: () => ({url, title, loading: false}),
    readDocument: plain ? async () => ({url, mimeType: 'text/plain', content: text}) : null,
  });
  t.after(() => runtime.close());
  return async (offset, limit) => {
    const response = await runtime.snapshot(undefined, {
      offset, limit, include_elements: false, include_screenshot: false,
    });
    const page = readSnapshotPage(response);
    assert.equal(page.textScope, plain ? 'document response body' : 'main content');
    return page;
  };
}

function connectedSnapshotReader({text = original, title = 'Fixture'} = {}) {
  const document = {
    title,
    readyState: 'complete',
    querySelector: () => ({innerText: text}),
  };
  const state = {url, title, loading: false, canGoBack: false, canGoForward: false};
  const browser = new ConnectedBrowser({
    bridge: {
      request: async (method, options) => {
        assert.equal(method, 'snapshot');
        const page = vm.runInNewContext(snapshotSource('fixture', options), {
          document, location: {href: url},
        });
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({...page, untrusted: true, external: true}),
          }],
          state,
        };
      },
    },
    approve: async () => true,
    getSettings: () => ({browserEnabled: true}),
    isActive: () => true,
  });
  return async (offset, limit) => {
    const response = await browser.call('browser_snapshot', {
      offset, limit, include_elements: false, include_screenshot: false,
    }, 'fixture');
    assert.deepEqual(response.state, state);
    return readSnapshotPage(response);
  };
}

function inspectionReader(operation, {plain = false, text = original} = {}) {
  const frame = {
    id: 'page', loaderId: 'document', url, mimeType: plain ? 'text/plain' : 'text/html',
  };
  const adapter = {
    async send(method) {
      switch (method) {
        case 'Page.enable':
          return {};
        case 'Page.getResourceTree':
          return {frameTree: {frame, resources: [resource]}};
        case 'Page.getResourceContent':
          return {content: text};
        default:
          assert.fail('Unexpected CDP method ' + method);
      }
    },
    evaluate: async () => {
      assert.equal(plain, false, 'The plain document must use the response body');
      return text;
    },
  };
  return async (offset, limit) => {
    const response = await inspectPage(adapter, {
      operation, offset, limit, ...(operation === 'resource' ? {url: resource.url} : {}),
    });
    const page = JSON.parse(response.content[0].text);
    assert.equal(page.source, plain ? 'document response body' : undefined);
    return page;
  };
}

async function assertReassembles(read, text, limit, responseBudget = Infinity) {
  let offset = 0;
  const pages = [];
  do {
    const page = await read(offset, limit);
    assert.ok(page.text.isWellFormed(), 'A page split a surrogate pair');
    if (page.responseBytes !== undefined) {
      assert.ok(page.responseBytes <= responseBudget,
        `Serialized reply is ${page.responseBytes} bytes (limit ${responseBudget})`);
    }
    assert.equal(page.offset, offset);
    assert.equal(page.totalCharacters, text.length);
    assert.ok(page.text.length > 0 && page.text.length <= Math.max(limit, 2));
    const end = offset + page.text.length;
    assert.equal(page.nextOffset, end < text.length ? end : null);
    pages.push(Buffer.from(page.text, 'utf8'));
    offset = page.nextOffset;
  } while (offset !== null);
  assert.deepEqual(Buffer.concat(pages), Buffer.from(text, 'utf8'));
}

const snapshotReaders = [
  ['DOM snapshot', snapshotReader],
  ['plain snapshot', (t, options) => snapshotReader(t, {...options, plain: true})],
  ['connected snapshot', (_t, options) => connectedSnapshotReader(options)],
];
const readers = [
  ...snapshotReaders.map(([name, reader]) => [name, (t, text) => reader(t, {text})]),
  ['HTML inspection', (_t, text) => inspectionReader('html', {text})],
  ['plain inspection', (_t, text) => inspectionReader('html', {plain: true, text})],
  ['loaded resource inspection', (_t, text) => inspectionReader('resource', {text})],
];

for (const [name, reader] of readers) {
  test(name + ' returns whole Unicode characters and advances its UTF-16 cursor', async t => {
    const read = reader(t, original);
    await assertReassembles(read, original, 3);
    await assertReassembles(read, original, 1);

    const atLowSurrogate = await read(3, 1);
    assert.equal(atLowSurrogate.offset, 2);
    assert.equal(atLowSurrogate.text, '\u{1f9ea}');
    assert.equal(atLowSurrogate.nextOffset, 4);

    const atEnd = await read(original.length, 1);
    assert.equal(atEnd.text, '');
    assert.equal(atEnd.nextOffset, null);
  });

  test(name + ' keeps the maximum page size at a split boundary', async t => {
    const text = 'x'.repeat(23999) + '\u{1f9ea}z';
    const read = reader(t, text);
    const first = await read(0, 24000);
    assert.equal(first.text, text.slice(0, 23999));
    assert.equal(first.nextOffset, 23999);
    assert.equal((await read(first.nextOffset, 24000)).text, '\u{1f9ea}z');
  });
}

const SNAPSHOT_BUDGET = 64 * 1024;
for (const [name, reader] of snapshotReaders) {
  test(name + ' paginates text-only replies within 64 KiB', async t => {
    for (const text of [
      ('\u754c\u8a9e\u5b57'.repeat(10) + '\u{1f680}').repeat(1120),
      ('\\"\\' + '\u{1f9ed}').repeat(7000),
    ]) {
      const read = reader(t, {text});
      await assertReassembles(read, text, 24000, SNAPSHOT_BUDGET);
    }
  });

  test(name + ' keeps a complete reply exactly at the byte limit', async t => {
    const ascii = 'a'.repeat(24000);
    const control = await reader(t, {text: ascii})(0, 24000);
    const extra = SNAPSHOT_BUDGET - control.responseBytes;
    const prefix = '\u754c'.repeat(Math.floor(extra / 2)) + '\u00e9'.repeat(extra % 2);
    const text = prefix + ascii.slice(prefix.length);

    const exact = await reader(t, {text})(0, 24000);
    assert.equal(exact.responseBytes, SNAPSHOT_BUDGET);
    assert.equal(exact.text, text);
    assert.equal(exact.nextOffset, null);

    const overflow = text.slice(0, -1) + '\u00e9';
    await assertReassembles(reader(t, {text: overflow}), overflow, 24000, SNAPSHOT_BUDGET);
  });

  test(name + ' reports when metadata leaves no room for a text page', async t => {
    const read = reader(t, {title: 'T'.repeat(SNAPSHOT_BUDGET), text: 'body'});
    await assert.rejects(read(0, 24000), /snapshot.*64 KiB/i);
  });
}
