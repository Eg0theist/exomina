import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { browserAddressUrl } from '../desktop/browser-address.mjs';

const search = 'https://www.google.com/search?q=';
const replacement = '%EF%BF%BD';

test('searches replace isolated and reversed surrogate units without losing surrounding words', () => {
  const cases = [
    ['find \uD800 text', 'find%20' + replacement + '%20text'],
    ['find \uDBFF text', 'find%20' + replacement + '%20text'],
    ['find \uDC00 text', 'find%20' + replacement + '%20text'],
    ['find \uDFFF text', 'find%20' + replacement + '%20text'],
    ['\uDC00\uD800', replacement.repeat(2)],
    ['a\uD800\uD800b', 'a' + replacement.repeat(2) + 'b'],
    ['\uDC00x\uD800', replacement + 'x' + replacement],
  ];
  for (const [input, query] of cases) assert.equal(browserAddressUrl(input), search + query);
});

test('valid supplementary characters survive beside malformed units and a sliced emoji stays searchable', () => {
  assert.equal(browserAddressUrl('find \uD83D\uDD0E text'), search + 'find%20%F0%9F%94%8E%20text');
  assert.equal(browserAddressUrl('\uD800\uDC00 \uDBFF\uDFFF'), search + '%F0%90%80%80%20%F4%8F%BF%BF');
  assert.equal(browserAddressUrl('\uD800\uD83D\uDD0E\uDC00'), search + replacement + '%F0%9F%94%8E' + replacement);
  assert.equal(browserAddressUrl('find ' + '\uD83D\uDD0E'.slice(0, 1)), search + 'find%20' + replacement);
});

test('repair preserves component encoding for punctuation, whitespace and query delimiters', () => {
  const input = '  \uD800 a&b=c+d?#% /\u0000 \'!*()  ';
  const url = browserAddressUrl(input);
  assert.equal(url, search + replacement + "%20a%26b%3Dc%2Bd%3F%23%25%20%2F%00%20'!*()");
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.size, 1);
  assert.equal(parsed.searchParams.get('q'), '\uFFFD a&b=c+d?#% /\u0000 \'!*()');
  assert.equal(parsed.hash, '');
});

test('the existing 8000 UTF-16-unit limit applies before encoding and is unchanged by repair', () => {
  const input = 'x'.repeat(7999) + '\uD800';
  assert.equal(browserAddressUrl(input), search + 'x'.repeat(7999) + replacement);
  assert.throws(() => browserAddressUrl(input + 'x'), /at most 8,000 characters/);
  assert.equal(browserAddressUrl('x'.repeat(7998) + '\uD83D\uDD0E'), search + 'x'.repeat(7998) + '%F0%9F%94%8E');
  assert.throws(() => browserAddressUrl('x'.repeat(7999) + '\uD83D\uDD0E'), /at most 8,000 characters/);
});

test('explicit and bare website paths keep URL handling and malformed hosts still fail validation', () => {
  for (const input of ['https://example.test/find?q=\uD800', 'example.test/find?q=\uDC00']) {
    assert.equal(browserAddressUrl(input), 'https://example.test/find?q=' + replacement);
  }
  assert.equal(browserAddressUrl('localhost:3000/\uD800'), 'http://localhost:3000/' + replacement);
  for (const input of ['https://\uD800.example', '\uDC00.example', 'https://user:pass@example.test/\uD800', 'javascript:find \uD800', 'file:///\uD800']) {
    assert.throws(() => browserAddressUrl(input));
  }
});

// Execute the unmodified App handler body with controlled DOM/API boundaries.
// This does not render React or open a browser; marker changes fail explicitly.
const appSource = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8');
const marker = '  function navigateBrowserAddress(event) {';
const start = appSource.indexOf(marker), end = appSource.indexOf('\n  const openUsagePage', start);
assert.ok(start >= 0 && end > start, 'App address-submit handler markers must exist');
const handlerSource = appSource.slice(start, end).trim();
function submitFixture(browserAddress) {
  const calls = [], errors = [], steps = [], focused = { current: true };
  const input = { blur() { steps.push('blur'); } };
  const state = {
    browserAddress, browserConversationId: 'synthetic-chat', browserAddressFocused: focused,
    browserAddressUrl, setBrowserAddress(value) { steps.push(['setAddress', value]); },
    api: { async invoke(method, args) { calls.push({method, ...args}); } },
    async act(key, work) { steps.push(['act', key]); try { return await work(); } catch (error) { errors.push(error); } },
  };
  const handler = vm.runInNewContext('(' + handlerSource + ')', state);
  const event = { preventDefault() { steps.push('preventDefault'); }, currentTarget: { querySelector(selector) { assert.equal(selector, 'input'); return input; } } };
  return { calls, errors, steps, focused, run: () => handler(event) };
}

test('actual App submission dispatches one repaired search to the same chat without an encoding error', async () => {
  const fixture = submitFixture('find \uD800 text');
  await fixture.run();
  const url = search + 'find%20' + replacement + '%20text';
  assert.deepEqual(fixture.errors, []);
  assert.deepEqual(fixture.calls, [{method: 'browser.navigate', url, conversationId: 'synthetic-chat'}]);
  assert.deepEqual(fixture.steps, ['preventDefault', ['act', 'browser-navigate'], 'blur', ['setAddress', url]]);
  assert.equal(fixture.focused.current, false);
});

test('actual App submission refuses invalid addresses and oversize searches before blur or dispatch', async () => {
  for (const input of ['javascript:find \uD800', 'https://user:pass@example.test/\uD800', 'https://\uD800.example', 'x'.repeat(8000) + '\uD800']) {
    const fixture = submitFixture(input);
    await fixture.run();
    assert.equal(fixture.errors.length, 1);
    assert.equal(fixture.calls.length, 0);
    assert.deepEqual(fixture.steps, ['preventDefault', ['act', 'browser-navigate']]);
    assert.equal(fixture.focused.current, true);
  }
});

test('actual App submission leaves blank input alone and still navigates a valid emoji search', async () => {
  const blank = submitFixture(' \t ');
  await blank.run();
  assert.deepEqual(blank.calls, []); assert.deepEqual(blank.errors, []);
  assert.deepEqual(blank.steps, ['preventDefault']);
  assert.equal(blank.focused.current, true);
  const emoji = submitFixture('find \uD83D\uDD0E text');
  await emoji.run();
  assert.deepEqual(emoji.errors, []);
  assert.deepEqual(emoji.calls, [{method: 'browser.navigate', url: search + 'find%20%F0%9F%94%8E%20text', conversationId: 'synthetic-chat'}]);
});
