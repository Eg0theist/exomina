import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createReplyExport, replyExportInfo, REPLY_EXPORT_LIMITS } from '../desktop/reply-export.mjs';
import { saveReplyExport } from '../desktop/reply-export-files.mjs';
import { SPREADSHEET_TEXT_CASES, spreadsheetTextSource } from './support/spreadsheet-text-cases.mjs';
import { decodeSpreadsheetString, descendants, readPackage, readSpreadsheet, xmlTree } from './support/read-spreadsheet-package.mjs';

const workbook = text => readSpreadsheet(createReplyExport({ text, format: 'xlsx' }).bytes);
const table = values => '| Value | Kind |\n| --- | --- |\n' + values.map(value => `| \`${value}\` | literal |`).join('\n');

test('independent package/semantic oracle has declared escape meanings and rejects corruption', () => {
  for (const [encoded, expected] of [
    ['_x0000_', '\0'], ['_x001B_', '\x1b'], ['_xFFFE_', '\ufffe'], ['_x000D_', '\r'],
    ['_x005F_x0041_', '_x0041_'], ['_x005F_x005F_x005F_x0041_', '_x005F_x0041_'],
    ['_x0041__x0042_', 'AB'], ['_X0041_', '_X0041_'], ['_xD83E__xDD8A_', '🦊'],
  ]) assert.equal(decodeSpreadsheetString(encoded), expected);
  assert.throws(() => xmlTree('<t>a\0b</t>'), /XML-invalid/);
  const bytes = createReplyExport({ text: table(['ordinary']), format: 'xlsx' }).bytes;
  const broken = Buffer.from(bytes); broken[60] ^= 1;
  assert.throws(() => readPackage(broken));
});

for (const item of SPREADSHEET_TEXT_CASES) test(`spreadsheet cell preserves ${item.id}`, () => {
  const source = table([item.value]), before = source;
  const book = workbook(source), cell = book.worksheets[0].cells.get('A2');
  assert.equal(cell.type, 's'); assert.equal(cell.value, item.value);
  assert.equal(source, before);
});

test('full frozen corpus preserves cell identities and literal escape overlaps together', () => {
  const book = workbook(spreadsheetTextSource());
  SPREADSHEET_TEXT_CASES.forEach((item, index) => {
    assert.equal(book.worksheets[0].cells.get(`A${index + 2}`).value, item.id);
    assert.equal(book.worksheets[0].cells.get(`B${index + 2}`).value, item.value);
  });
  const raw = book.entries.get('xl/sharedStrings.xml');
  assert.ok(raw.includes('<t xml:space="preserve">_x005F_x005F_x005F_x0041_</t>'));
  assert.ok(raw.includes('<t xml:space="preserve">left_x0000_right</t>'));
  for (const [, tree] of book.trees) {
    for (const relationship of descendants(tree, 'Relationship')) assert.notEqual(relationship.attributes.TargetMode, 'External');
  }
  assert.ok([...book.entries.keys()].every(name => !/vba|external/i.test(name)));
  assert.ok(book.worksheets.every(sheet => descendants(sheet.root, 'f').length === 0));
});

test('long overlapping literal chains, near-matches, Unicode and XML markup keep exact values', () => {
  const values = [
    '_x005F_x005F_x0041_', '_x005f_x005F_x004a_', '_x0000_x0001_', '_x0041__x0042_',
    '_x000D_', '_x', '_x123_', '_x12345_', '_xG001_', '_X0000_',
    'A & B <tag> "quote" and apostrophe\'', '  leading and trailing  ',
    'Grüße 日本語 🦊 e\u0301', '\ufffd', '\u007f\u0085\ufdd0\u{1fffe}',
  ];
  const book = workbook(table(values));
  values.forEach((value, index) => assert.equal(book.worksheets[0].cells.get(`A${index + 2}`).value, value));
});

test('numeric, identifier, formula-looking and duplicate cell semantics remain distinct', () => {
  const values = ['42', '-3.5', '0', '1.0', '00123', '9007199254740993', '=1+1', '+2', '@A1', '-cmd', 'A', '_x0041_', '\x01', '_x0001_', 'A', '_x0041_', '\x01', '_x0001_'];
  const book = workbook(table(values));
  values.forEach((value, index) => {
    const cell = book.worksheets[0].cells.get(`A${index + 2}`);
    assert.equal(cell.value, value); assert.equal(cell.type, index < 3 ? 'n' : 's'); assert.equal(cell.formulas.length, 0);
  });
  assert.equal(book.strings.filter(value => value === 'A').length, 1);
  assert.equal(book.strings.filter(value => value === '_x0041_').length, 1);
  assert.equal(book.strings.filter(value => value === '\x01').length, 1);
  assert.equal(book.strings.filter(value => value === '_x0001_').length, 1);
});

test('spreadsheet cell and table limits apply to original values, before escape expansion', () => {
  const value = '\x01'.repeat(32767), book = workbook(table([value]));
  assert.equal(book.worksheets[0].cells.get('A2').value, value);
  assert.throws(() => workbook(table([value + '\x01'])), /32,767/);
  const many = Array.from({ length: REPLY_EXPORT_LIMITS.maxTables + 1 }, (_, index) => `# Table ${index}\n\n| A | B |\n| --- | --- |\n| value | 1 |`).join('\n\n');
  assert.throws(() => workbook(many), /spreadsheet export limits/);
  assert.equal(replyExportInfo(spreadsheetTextSource()).tables, 1);
});

test('native-save module preserves the complete corpus and cancelled saves leave the file unchanged', async t => {
  const parent = path.resolve(tmpdir()), root = await mkdtemp(path.join(parent, 'exomina-spreadsheet-text-'));
  t.after(async () => { assert.equal(path.dirname(root), parent); await rm(root, { recursive: true, force: true }); });
  const destination = path.join(root, 'reply.xlsx'), source = spreadsheetTextSource(), approvals = [];
  await writeFile(destination, 'old file');
  const result = await saveReplyExport({ text: source, format: 'xlsx' }, {
    chooseFile: async options => { assert.equal(options.filters[0].extensions[0], 'xlsx'); assert.ok(options.properties.includes('showOverwriteConfirmation')); return { canceled: false, filePath: destination }; },
    excludePrivate: async target => approvals.push(target),
  });
  assert.equal(result.path, destination); assert.deepEqual(approvals, [await (await import('node:fs/promises')).realpath(root), destination]);
  const saved = await readFile(destination), book = readSpreadsheet(saved);
  SPREADSHEET_TEXT_CASES.forEach((item, index) => assert.equal(book.worksheets[0].cells.get(`B${index + 2}`).value, item.value));
  assert.deepEqual(await saveReplyExport({ text: source, format: 'xlsx' }, { chooseFile: async () => ({ canceled: true }), excludePrivate: () => { throw Error('Must not authorize cancelled save'); } }), { path: null });
  assert.deepEqual(await readFile(destination), saved); assert.deepEqual(await readdir(root), ['reply.xlsx']);
});

test('spreadsheet escaping does not alter other output formats or source newline policy', () => {
  const source = '# Title\r\n\r\nSome **bold** words and `literal_x0041_`.', normalized = source.replace(/\r\n?/g, '\n');
  assert.equal(new TextDecoder().decode(createReplyExport({ text: source, format: 'md' }).bytes), normalized);
  assert.equal(new TextDecoder().decode(createReplyExport({ text: source, format: 'txt' }).bytes), 'Title\n\nSome bold words and literal_x0041_.\n');
  const word = readPackage(createReplyExport({ text: source, format: 'docx' }).bytes).get('word/document.xml');
  assert.match(word, /<w:b\/>/); assert.match(word, /literal_x0041_/); assert.doesNotMatch(word, /_x005F_/);
  const replacement = workbook(table(['left\ud800right', 'left\udc00right']));
  assert.equal(replacement.worksheets[0].cells.get('A2').value, 'left\ufffdright');
  assert.equal(replacement.worksheets[0].cells.get('A3').value, 'left\ufffdright');
});
