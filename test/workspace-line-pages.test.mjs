import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

const CAP = 64 * 1024;
const wireBytes = result => Buffer.byteLength(JSON.stringify(result));
const wire = page => ({content: [{type: 'text', text: JSON.stringify(page)}]});

async function fixture(t) {
  let tools;
  const root = await temporaryDirectory(t, 'exomina-line-page-', {
    dispose: () => tools?.close(),
  });
  const workspace = path.join(root, 'workspace');
  const dataDir = path.join(root, 'data');
  await mkdir(workspace);
  await mkdir(dataDir);
  tools = new WorkspaceTools({
    dataDir, getSettings: () => ({workspace}), approve: async () => true,
  });
  return {
    write: (file, data) => writeFile(path.join(workspace, file), data),
    read: (file, range) => tools.call('workspace_read', {
      path: file, ...range,
    }, 'synthetic'),
  };
}

test('line paging does bounded serialization work on short dense lines', async t => {
  const f = await fixture(t);
  const body = 'x\n'.repeat(48_000);
  await f.write('dense.txt', body);

  const stringify = JSON.stringify;
  let serializedUnits = 0;
  const counter = t.mock.method(JSON, 'stringify', (value, ...args) => {
    if (value?.path === 'dense.txt' && Number.isInteger(value.startLine)) {
      serializedUnits += value.text.length;
    }
    return stringify(value, ...args);
  });
  let response;
  try {
    response = await f.read('dense.txt', {startLine: 1});
  } finally {
    counter.mock.restore();
  }

  const page = JSON.parse(response.content[0].text);
  assert.equal(page.sha256, createHash('sha256').update(body).digest('hex'));
  assert.equal(page.totalLines, 48_001);
  assert.equal(page.nextStartLine, page.endLine + 1);
  assert.equal(page.text, 'x\n'.repeat(page.endLine - 1) + 'x');
  assert.ok(wireBytes(response) <= CAP);
  assert.ok(wireBytes(wire({
    ...page, endLine: page.endLine + 1, nextStartLine: page.nextStartLine + 1,
    text: page.text + '\nx',
  })) > CAP);
  assert.ok(serializedUnits <= 24 * CAP, 'Serialized text units: ' + serializedUnits);
});

test('pinned pages reconstruct mixed line endings and escaped Unicode', async t => {
  const f = await fixture(t);
  const lines = [
    'prefix',
    ...Array.from({length: 280}, (_, i) =>
      i + ': ' + '"\\\t\u0001\u65e5\u{1f642}'.repeat(35)),
    '',
  ];
  const breaks = ['\r\n', '\r', '\n'];
  const body = lines.map((line, i) =>
    i < lines.length - 1 ? line + breaks[i % breaks.length] : line).join('');
  await f.write('mixed.txt', body);

  const reconstructed = [];
  let startLine = 2, expectedSha256, pages = 0;
  while (startLine !== null) {
    const response = await f.read('mixed.txt', {startLine, expectedSha256});
    const page = JSON.parse(response.content[0].text);
    expectedSha256 ??= page.sha256;
    assert.ok(wireBytes(response) <= CAP);
    assert.equal(page.startLine, startLine);
    assert.equal(page.totalLines, lines.length);
    assert.equal(page.sha256, expectedSha256);
    assert.ok(page.endLine >= startLine);
    assert.equal(page.nextStartLine, page.endLine < lines.length ? page.endLine + 1 : null);
    reconstructed.push(page.text);
    startLine = page.nextStartLine;
    pages++;
  }
  assert.ok(pages > 1);
  assert.equal(reconstructed.join('\n'), lines.slice(1).join('\n'));
  await f.write('mixed.txt', body + 'changed');
  await assert.rejects(f.read('mixed.txt', {startLine: 2, expectedSha256}), {
    code: 'WORKSPACE_TEXT_CHANGED',
  });
});

test('a range finds late lines, blank lines, and the empty EOF page', async t => {
  const f = await fixture(t);
  await f.write('late.txt', '\n'.repeat(150_000) + 'left\r\n\r\nright\r');
  const read = async range => JSON.parse((await f.read('late.txt', range)).content[0].text);
  const first = await read({startLine: 150_001, endLine: 150_002});
  assert.equal(first.text, 'left\n');
  assert.equal(first.endLine, 150_002);
  assert.equal(first.totalLines, 150_004);
  assert.equal(first.nextStartLine, 150_003);
  const last = await read({startLine: first.nextStartLine, endLine: Number.MAX_SAFE_INTEGER});
  assert.equal(last.text, 'right\n');
  assert.equal(last.endLine, 150_004);
  assert.equal(last.nextStartLine, null);
  const beyond = await read({startLine: 150_010});
  assert.equal(beyond.text, '');
  assert.equal(beyond.endLine, 150_009);
  assert.equal(beyond.totalLines, 150_004);
  assert.equal(beyond.nextStartLine, null);

  await f.write('late.txt', '');
  const empty = await read({startLine: 1});
  assert.equal(empty.text, '');
  assert.equal(empty.endLine, 1);
  assert.equal(empty.totalLines, 1);
  assert.equal(empty.nextStartLine, null);
});

test('line pages can fill the wire cap exactly', async t => {
  const f = await fixture(t);
  const metadata = {
    path: 'exact.txt', sha256: '0'.repeat(64), startLine: 1, endLine: 1,
    totalLines: 2, text: '', nextStartLine: 2,
  };
  const line = 'a'.repeat(CAP - wireBytes(wire(metadata)));
  await f.write('exact.txt', line + '\r\nlast');
  const response = await f.read('exact.txt', {startLine: 1});
  assert.equal(wireBytes(response), CAP);
  const page = JSON.parse(response.content[0].text);
  assert.equal(page.text, line);
  assert.equal(page.nextStartLine, 2);
});

test('oversized individual lines still direct the reader to offsets', async t => {
  const f = await fixture(t);
  for (const line of ['a'.repeat(70_000), '\u{1f642}'.repeat(20_000)]) {
    await f.write('oversized.txt', 'first\r\n' + line + '\r\nlast');
    const page = JSON.parse((await f.read('oversized.txt', {startLine: 1})).content[0].text);
    assert.equal(page.text, 'first');
    assert.equal(page.nextStartLine, 2);
    assert.equal(page.totalLines, 3);
    await assert.rejects(f.read('oversized.txt', {startLine: 2}),
      /Line 2 exceeds the 64 KiB response limit\. Read it with offset and limit instead\./);
  }
});
