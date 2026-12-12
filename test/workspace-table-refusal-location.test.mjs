import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { selectWorkspaceTable, workspaceTableInput } from '../desktop/workspace-table.mjs';
import { WorkspaceTools } from '../desktop/workspace-tools.mjs';
import { ToolPipeline } from '../desktop/tool-pipeline.mjs';
import { toolErrorResult } from '../desktop/tool-errors.mjs';
import { temporaryDirectory } from './support/temporary-directory.mjs';

const fingerprint = bytes => createHash('sha256').update(bytes).digest('hex');
const locationLine = (row, column, offset, sha256) =>
  'Record ' + row + ', column ' + column + ', UTF-16 offset ' + offset + '. File SHA-256 ' + sha256 + '.\n';
const stray = 'A quote inside an unquoted field makes this table ambiguous.';
const suffix = 'Only a delimiter or record end may follow a closing quote.';
const open = 'An unclosed quoted field makes this table ambiguous.';
const width = 'Records have different column counts; choose the correct dialect or use an ordinary text read.';

const malformed = [
  ['stray quote in an unprojected field after a quoted newline', 'tag,note\r\n"🧪\n2",sp', '"are', 2, 2, stray],
  ['stray quote past a filled page and cursor',
    'a,b\r\na,y\r\nok,' + '世界'.repeat(256), '"spare', 3, 2, stray],
  ['non-BMP suffix after doubled quotes', 'a,b\rx,"one""two"', '🟣\r\n', 2, 2, suffix],
  ['unclosed field opening with a final escaped quote pair', 'x,y\nb,', '"a""', 2, 2, open],
  ['first missing field at CRLF', 'a,b,c\nx,y', '\r\nlater,row,width', 2, 3, width],
  ['first missing field without final newline', 'a,b,c\nx', '', 2, 2, width],
  ['first extra where a later extra field is nonempty', 'a,b\nx,y,', ',last\r', 2, 3, width],
  ['first extra empty at EOF', 'a,b\nx,y,', '', 2, 3, width],
  ['lexical refusal inside an extra field takes precedence after a quoted newline', 'a,b\r\n"m\nn",v\nx,y,e', '"xtra', 3, 3, stray],
  ['the same structurally valid field becomes the first extra', 'a,b\r\n"m\nn",v\nx,y,', 'extra', 3, 3, width],
];

for (const [name, before, after, row, column, reason] of malformed) {
  test('table refusal locates ' + name, () => {
    const text = before + after;
    const sha256 = fingerprint(Buffer.from(text));
    const options = workspaceTableInput({
      table: { delimiter: ',', maxRows: 1, columns: [1], equals: { column: 1, value: 'a' } },
    });
    assert.throws(() => selectWorkspaceTable(text, options, { path: 'input.csv', sha256 }), {
      code: 'WORKSPACE_TABLE_INVALID',
      message: locationLine(row, column, before.length, sha256) + reason,
    });
  });
}

test('a table scan limit keeps its existing refusal without a source location', () => {
  const options = workspaceTableInput({ table: { delimiter: ',', columns: [1] } });
  const text = 'header\n' + 'a,'.repeat(1024) + 'b';
  assert.throws(() => selectWorkspaceTable(text, options, { path: 'input.csv', sha256: fingerprint(Buffer.from(text)) }), {
    code: 'WORKSPACE_TABLE_INVALID',
    message: 'This table exceeds the 1024-column or 1000000-cell scan limit.',
  });
});

const beforeUtf16 = 'key,note\r\nok,"🧪\nword"';
const beforeUtf8 = '\uFEFFkey,note\r\nok,"🧪\n\uFFFDword"';
const tail = '🟣SUFFIX-ONLY-IN-FILE\r\n';
const snapshots = [
  {
    label: 'marked big-endian UTF-16',
    before: beforeUtf16,
    bytes: Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(beforeUtf16 + tail, 'utf16le').swap16()]),
  },
  {
    label: 'UTF-8 BOM and an invalid UTF-8 byte',
    before: beforeUtf8,
    bytes: Buffer.concat([Buffer.from('\uFEFFkey,note\r\nok,"🧪\n'), Buffer.from([0xff]), Buffer.from('word"' + tail)]),
  },
];

for (const { label, before, bytes } of snapshots) {
  test('table refusal pipeline and pinned read agree for ' + label, async t => {
    const fileName = 'unique-file-name-only-in-request.csv';
    const chatId = 'synthetic-table-location';
    const text = before + tail;
    const sha256 = fingerprint(bytes);
    const message = locationLine(2, 2, before.length, sha256) + suffix;
    const approvals = [];
    const run = {};
    let tools, pipeline;
    const root = await temporaryDirectory(t, 'exomina-table-location-', {
      dispose: () => {
        pipeline?.close();
        tools?.close();
      },
    });
    const workspace = path.join(root, 'workspace');
    const dataDir = path.join(root, 'data');
    const file = path.join(workspace, fileName);
    await mkdir(workspace);
    await mkdir(dataDir);
    await writeFile(file, bytes);
    let allow = true;
    tools = new WorkspaceTools({
      dataDir, getSettings: () => ({ workspace }),
      approve: async request => {
        approvals.push(request);
        return allow;
      },
    });
    const dispatch = (name, args, id = chatId) => tools.call(name, args, id);
    const read = args => dispatch('workspace_read', { path: fileName, ...args });
    pipeline = new ToolPipeline({ execute: dispatch, getRun: id => id === chatId ? run : null });
    const table = { delimiter: ',', maxRows: 1, columns: [1] };
    const pinned = { offset: before.length, limit: 2, expectedSha256: sha256 };
    await assert.rejects(read({ table }), error => {
      assert.equal(error.code, 'WORKSPACE_TABLE_INVALID');
      assert.deepEqual(toolErrorResult(error), { isError: true, content: [{ type: 'text', text: message }] });
      return true;
    });
    assert.equal(approvals.length, 1);
    const result = await pipeline.call({ action: 'run', steps: [
      { tool: 'workspace_read', arguments: { path: fileName, table } },
      { tool: 'workspace_read', arguments: { path: fileName, ...pinned } },
    ] }, chatId);
    assert.equal(result.status, 'failed');
    assert.equal(result.stoppedAt, 0);
    assert.equal(result.steps.length, 1);
    assert.equal(result.steps[0].text, message);
    assert.equal(approvals.length, 2);

    allow = false;
    await assert.rejects(read(pinned), { message: 'You declined this workspace action.' });
    assert.equal(approvals.length, 3);
    allow = true;
    const readback = JSON.parse((await read(pinned)).content[0].text);
    assert.deepEqual(readback, {
      path: fileName, text: '🟣', totalCharacters: text.length, nextOffset: before.length + 2, sha256,
    });
    assert.equal(approvals.length, 4);

    const changed = Buffer.from(bytes);
    changed[changed.length - 1] = 0x0d;
    const changedError = {
      code: 'WORKSPACE_TEXT_CHANGED',
      message: 'The file bytes changed. Start a new read or find after reviewing the file.',
    };
    await writeFile(file, changed);
    await assert.rejects(read(pinned), changedError);
    // The decoded text is unchanged from the original snapshot. The different raw encoding still invalidates it.
    await writeFile(file, Buffer.from(text));
    await assert.rejects(read(pinned), changedError);
    assert.equal(approvals.length, 6);
  });
}
