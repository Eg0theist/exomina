import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { quotePaste } from '../src/quote-paste.js';
import { createLargePasteAttachment, largePasteNotice } from '../src/large-paste.js';
import { parseBlocks } from '../desktop/markdown-blocks.mjs';

const pasted = 'first\nsecond';
const pasteAtEnd = value => quotePaste(value, value.length, value.length, pasted);

for (const marker of ['```', '~~~']) {
  test(`${marker} with trailing text does not end a code example during paste`, () => {
    for (const suffix of ['still-code', ' still-code', '\tstill-code']) {
      const value = `${marker}text\n${marker}${suffix}\n> `;
      assert.equal(parseBlocks(value)[0].text, `${marker}${suffix}\n> `);
      assert.equal(pasteAtEnd(value), null, `code content after ${JSON.stringify(suffix)} must use native paste`);
    }
  });

  test(`${marker} closing fences resume quote continuation only when standalone`, () => {
    for (const newline of ['\n', '\r\n']) {
      for (const close of [marker, marker + marker[0], '   ' + marker + ' \t']) {
        const value = `${marker}text${newline}> code${newline}${close}${newline}> `;
        const result = pasteAtEnd(value);
        assert.equal(result?.insert, 'first\n> second');
        assert.equal(result.value, value + 'first\n> second');
        assert.equal(result.caret, result.value.length);
      }
    }
  });
}

test('shorter and different fence markers keep the paste inside code', () => {
  for (const [open, inside] of [['````', '```'], ['~~~~', '~~~'], ['```', '~~~'], ['~~~', '```']]) {
    assert.equal(pasteAtEnd(`${open}\n${inside}\n> `), null);
  }
});

test('a valid close after a fence-like content line resumes quote continuation', () => {
  for (const marker of ['```', '~~~']) {
    const value = `${marker}text\n${marker}still-code\n${marker}\n> `;
    assert.equal(pasteAtEnd(value)?.insert, 'first\n> second');
  }
});

// Execute the actual text-paste handler, without React, OS clipboard access or a DOM.
// The fake event records whether App lets the browser perform its ordinary paste.
const app = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
const begin = app.indexOf('  function pasteAttachments(event) {');
const end = app.indexOf('  async function sendMessage(', begin);
assert.ok(begin >= 0 && end > begin, 'actual App paste handler can be located');
const handlerSource = app.slice(begin, end);
const makeHandler = new Function('quotePaste', 'createLargePasteAttachment', 'largePasteNotice', 'isDesktop', 'privateChat', 'settings', 'draftAttachments', 'setNotice', 'document', 'setDraft', 'requestAnimationFrame', 'addAttachments', `${handlerSource}\nreturn pasteAttachments;`);
function invokePaste(value, isDesktop) {
  const calls = [], element = { value, selectionStart: value.length, selectionEnd: value.length, setSelectionRange: (...args) => calls.push(['selection', ...args]) };
  const event = { currentTarget: element, clipboardData: { files: [], getData: () => pasted }, preventDefault: () => calls.push(['preventDefault']) };
  const handler = makeHandler(quotePaste, createLargePasteAttachment, largePasteNotice, isDesktop, false, { workspace: '/workspace' }, [], () => {}, { execCommand: (...args) => { calls.push(['execCommand', ...args]); return true; } }, value => calls.push(['setDraft', value]), fn => fn(), files => calls.push(['addAttachments', files]));
  handler(event);
  assert.equal(element.value, value);
  return calls;
}

for (const isDesktop of [true, false]) {
  test(`App leaves code-example text paste native in ${isDesktop ? 'desktop' : 'web'} mode`, () => {
    for (const marker of ['```', '~~~']) {
      const value = `${marker}text\n${marker}still-code\n> `;
      assert.deepEqual(invokePaste(value, isDesktop), []);
    }
  });

  test(`App continues a quote after valid fences in ${isDesktop ? 'desktop' : 'web'} mode`, () => {
    const value = '```text\n```still-code\n```\n> ';
    assert.deepEqual(invokePaste(value, isDesktop), [['preventDefault'], ['execCommand', 'insertText', false, 'first\n> second']]);
  });
}
