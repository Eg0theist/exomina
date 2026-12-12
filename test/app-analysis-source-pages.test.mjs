import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {AppAnalysis} from '../desktop/app-analysis.mjs';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

const wireLimit = 64 * 1024;
const fileName = 'fixture.txt';

async function fixture(t, source) {
  const root = await temporaryDirectory(t, 'exomina-analysis-source-');
  const workspace = path.join(root, 'sample');
  const dataDir = path.join(root, 'state');
  await Promise.all([mkdir(workspace), mkdir(dataDir)]);
  const file = path.join(workspace, fileName);
  await writeFile(file, source);
  const chat = {id: 'analysis-source'};
  const approve = async () => true;
  const workspaceTools = new WorkspaceTools({
    dataDir, approve, getSettings: () => ({workspace}),
  });
  const tools = new AppAnalysis({
    dataDir, workspaceTools, approve, getChat: id => id === chat.id ? chat : null,
  });
  chat.analysisTarget = await tools.validateSelection(workspace);
  const read = async (args = {}) => {
    const reply = await tools.call('analysis_read', {path: fileName, ...args}, chat.id);
    return {
      value: JSON.parse(reply.content[0].text),
      wire: Buffer.byteLength(JSON.stringify(reply)),
    };
  };
  return {file, read};
}

test('analysis source pages fit the wire budget and recover the original text', async t => {
  const source = "🧩例\\\t\"\r\n".repeat(11_000) + 'Fixture close';
  const {read} = await fixture(t, source);
  const expectedSha256 = createHash('sha256').update(source).digest('hex');
  const chunks = [];
  let largestPage = 0;
  let offset = 0;
  do {
    const {value, wire} = await read({offset, limit: 64_000, expectedSha256});
    assert.ok(wire <= wireLimit, 'Serialized page used ' + wire + ' bytes');
    assert.equal(value.path, fileName);
    assert.equal(value.sha256, expectedSha256);
    assert.equal(value.totalCharacters, source.length);
    assert.equal(value.text.isWellFormed(), true);
    assert.ok(value.text.length > 0 && value.text.length <= 64_000);
    assert.equal(value.text, source.slice(offset, offset + value.text.length));
    const end = offset + value.text.length;
    assert.equal(value.nextOffset, end < source.length ? end : null);
    chunks.push(value.text);
    largestPage = Math.max(largestPage, wire);
    offset = value.nextOffset;
    assert.ok(chunks.length <= 6, 'The fixture should fit in at most six pages');
  } while (offset !== null);

  assert.ok(chunks.length > 1);
  assert.equal(chunks.join(''), source);
  t.diagnostic(chunks.length + ' pages, largest ' + largestPage + ' bytes');
});

test('analysis source pages keep Unicode characters intact at small limits', async t => {
  const {read} = await fixture(t, 'a\u{1F9E9}z');
  const first = (await read({limit: 2})).value;
  assert.equal(first.text, 'a');
  assert.equal(first.nextOffset, 1);
  await assert.rejects(read({offset: 1, limit: 1}), /limit of at least 2/i);
  await assert.rejects(read({offset: 2}), /offset splits a Unicode character/i);
  const middle = (await read({offset: first.nextOffset, limit: 2})).value;
  assert.equal(middle.text, '\u{1F9E9}');
  assert.equal(middle.nextOffset, 3);
  assert.equal((await read({offset: middle.nextOffset})).value.text, 'z');
  const eof = (await read({offset: 70})).value;
  assert.equal(eof.text, '');
  assert.equal(eof.nextOffset, null);
});

test('a pinned analysis source read refuses changed raw bytes', async t => {
  const source = 'First line\nLast line';
  const {file, read} = await fixture(t, source);
  const first = (await read({limit: 11})).value;
  const continuation = {offset: first.nextOffset, expectedSha256: first.sha256};
  assert.equal(first.text + (await read(continuation)).value.text, source);

  await writeFile(file, '\uFEFF' + source);
  await assert.rejects(read(continuation), /source file changed/i);
  const reopened = (await read()).value;
  assert.equal(reopened.text, source);
  assert.notEqual(reopened.sha256, first.sha256);
  await assert.rejects(read({expectedSha256: 'unusable'}), /64 lowercase hexadecimal/i);
});
