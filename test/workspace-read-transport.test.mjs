import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {
  ANTIGRAVITY_RESULT_BUDGET, ANTIGRAVITY_TOOL_DEF_BUDGET,
} from '../desktop/antigravity-results.mjs';
import {antigravityToolLease} from '../desktop/antigravity-tools.mjs';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';
import {makeZip} from './support/zip-inspection-cases.mjs';

const CAP = ANTIGRAVITY_RESULT_BUDGET;
const CHAT = 'workspace-text-transport';
const SCRIPT = fileURLToPath(new URL('../desktop/mcp-stdio.mjs', import.meta.url));
const sha256 = value => createHash('sha256').update(value).digest('hex');
const escaped = '\u65e5\u{1f642}\t\u0001"\\';
const parse = result => JSON.parse(result.content[0].text);

async function fixture(t, deferred) {
  let tools, lease;
  const root = await temporaryDirectory(t, 'ex-read-transport-', {
    dispose: async () => {
      lease?.close();
      await tools?.close();
    },
  });
  const workspace = path.join(root, 'workspace');
  const dataDir = path.join(root, 'data');
  await Promise.all([mkdir(workspace), mkdir(dataDir)]);
  const approvals = [];
  let allowed = true;
  tools = new WorkspaceTools({
    dataDir, getSettings: () => ({workspace}),
    approve: request => {
      approvals.push(request);
      return allowed;
    },
  });
  const callTool = tools.call.bind(tools);
  lease = await antigravityToolLease({gateway: {script: SCRIPT}, callTool}, {
    conversationId: CHAT,
    toolDefinitions: tools.definitions.filter(tool => tool.name === 'workspace_read'),
  }, {acpFallback: true});
  const env = lease.config.mcpServers.exomina.env;

  async function rpc(method, params) {
    const response = await fetch(env.EXOMINA_TOOL_GATEWAY, {
      method: 'POST',
      headers: {authorization: 'Bearer ' + env.EXOMINA_TOOL_TOKEN},
      body: JSON.stringify({method, params, conversationId: CHAT}),
      signal: AbortSignal.timeout(5_000),
    });
    const result = await response.json();
    if (!response.ok) {
      throw Error(result.error);
    }
    return result;
  }

  return {
    approvals,
    list: () => rpc('tools/list'),
    bridge: args => rpc('tools/call', deferred
      ? {name: 'exomina_call', arguments: {name: 'workspace_read', arguments: args}}
      : {name: 'workspace_read', arguments: args}),
    read: args => callTool('workspace_read', args, CHAT),
    write: (file, value) => writeFile(path.join(workspace, file), value),
    database: (file, seed) => {
      const db = new DatabaseSync(path.join(workspace, file));
      try {
        seed(db);
      } finally {
        db.close();
      }
    },
    deny: () => { allowed = false; },
  };
}

function readPage(result, samples) {
  assert.equal(result.content.length, 1);
  const bytes = Buffer.byteLength(result.content[0].text);
  assert.ok(bytes <= CAP, 'Inline page bytes: ' + bytes);
  samples.push(bytes);
  assert.ok(!result.content[0].text.startsWith('[Exomina: this result was'),
    'The Gemini transport clipped the workspace response');
  return parse(result);
}

async function recoverOffsets(f, args, start, end, samples) {
  let recovered = '';
  for (let offset = start; offset < end;) {
    const limit = Math.min(args.limit, end - offset);
    const page = readPage(await f.bridge({...args, offset, limit}), samples);
    assert.ok(page.text.length > 0 && page.text.isWellFormed());
    assert.equal(page.sha256, args.expectedSha256);
    const next = offset + page.text.length;
    assert.ok(next <= end);
    assert.equal(page.nextOffset, next < page.totalCharacters ? next : null);
    recovered += page.text;
    offset = next;
  }
  return recovered;
}

for (const route of ['direct', 'deferred']) {
  const deferred = route === 'deferred';
  test(route + ' Gemini offsets fit escaped text and preserve Unicode and byte pins', async t => {
    const f = await fixture(t, deferred), samples = [];
    const text = ('row: ' + escaped.repeat(30) + '\n').repeat(120);
    const file = 'source.txt';
    const expectedSha256 = sha256(text);
    await f.write(file, text);
    const first = await f.bridge({path: file});
    const page = readPage(first, samples);
    assert.equal(page.text, text.slice(0, page.nextOffset));
    assert.equal(page.sha256, expectedSha256);
    assert.ok(page.nextOffset > 0 && page.nextOffset < text.length);

    const remainder = await recoverOffsets(f, {path: file, expectedSha256, limit: 8_000},
      page.nextOffset, text.length, samples);
    assert.equal(page.text + remainder, text);
    assert.equal(f.approvals.length, samples.length);
    assert.ok(f.approvals.every(item =>
      item.title === 'Allow file read?' && item.conversationId === CHAT));
    t.diagnostic(samples.length + ' pages, largest ' + Math.max(...samples) + ' bytes');
  });

  test(route + ' Gemini line range returns whole lines and an exact next line', async t => {
    const f = await fixture(t, deferred), samples = [], recovered = [];
    const lines = Array.from({length: 145}, (_, i) =>
      i % 11 === 0 ? '' : i + ': ' + escaped.repeat(30));
    const text = lines.map((line, i) =>
      i === lines.length - 1 ? line : line + ['\r\n', '\n', '\r'][i % 3]).join('');
    await f.write('lines.txt', text);
    const endLine = 138, expectedSha256 = sha256(text);
    for (let startLine = 3; startLine <= endLine;) {
      const result = await f.bridge({path: 'lines.txt', startLine, endLine, expectedSha256});
      const page = readPage(result, samples);
      assert.equal(page.sha256, expectedSha256);
      assert.equal(page.totalLines, lines.length);
      assert.equal(page.startLine, startLine);
      assert.ok(page.endLine >= startLine && page.endLine <= endLine);
      assert.equal(page.nextStartLine, page.endLine + 1);
      recovered.push(page.text);
      startLine = page.nextStartLine;
    }
    assert.ok(samples.length > 1);
    assert.equal(recovered.join('\n'), lines.slice(2, endLine).join('\n'));
    t.diagnostic(samples.length + ' pages, largest ' + Math.max(...samples) + ' bytes');
  });

  test(route + ' Gemini literal find continues at the first unread match', async t => {
    const f = await fixture(t, deferred), samples = [];
    const find = 'hit';
    const line = '\u0001'.repeat(80) + find + '\u0001'.repeat(80) + '\u{1f642}\n';
    const repeats = 49;
    const text = line.repeat(repeats);
    await f.write('find.txt', text);
    const expectedSha256 = sha256(text), starts = [];
    for (let offset = 0; offset !== null;) {
      const page = readPage(await f.bridge({
        path: 'find.txt', find, expectedSha256, offset, limit: 8_000,
      }), samples);
      assert.equal(page.sha256, expectedSha256);
      assert.equal(page.searchedFrom, offset);
      assert.equal(page.totalCharacters, text.length);
      assert.ok(page.searchedTo > offset);
      assert.equal(page.nextOffset, page.searchedTo < text.length ? page.searchedTo : null);
      for (const hit of page.matches) {
        assert.ok(hit.start >= offset && hit.start < page.searchedTo);
        assert.equal(text.slice(hit.start, hit.end), find);
        assert.equal(text.slice(hit.excerptStart, hit.excerptEnd), hit.text);
        assert.ok(hit.text.isWellFormed());
        starts.push(hit.start);
      }
      offset = page.nextOffset;
    }
    assert.deepEqual(starts, Array.from({length: repeats}, (_, i) => line.length * i + 80));
    assert.ok(samples.length > 1);
    t.diagnostic(samples.length + ' pages, largest ' + Math.max(...samples) + ' bytes');
  });

  test(route + ' Gemini CSV keeps projected records and advances in source order', async t => {
    const f = await fixture(t, deferred), samples = [], recovered = [];
    const value = '\u65e5\u{1f642}\n"'.repeat(125);
    const records = Array.from({length: 29}, (_, i) =>
      [i % 5 === 0 ? 'skip' : 'keep', i + ': ' + value]);
    const text = records.map(([group, cell]) =>
      group + ',"' + cell.replaceAll('"', '""') + '"\r\n').join('');
    await f.write('records.csv', text);
    const expectedSha256 = sha256(text);
    const selection = {
      delimiter: ',', columns: [2], equals: {column: 1, value: 'keep'}, maxRows: 20,
    };
    for (let fromRow = 1; fromRow !== null;) {
      const page = readPage(await f.bridge({
        path: 'records.csv', expectedSha256, table: {...selection, fromRow},
      }), samples);
      assert.equal(page.sha256, expectedSha256);
      assert.equal(page.fromRow, fromRow);
      assert.equal(page.totalRows, records.length);
      assert.ok(page.rows.length > 0);
      assert.ok(page.nextRow === null || page.nextRow > page.rows.at(-1).row);
      for (const {row, cells: [cell]} of page.rows) {
        assert.equal(text.slice(cell.start, cell.end),
          '"' + cell.value.replaceAll('"', '""') + '"');
        recovered.push([row, cell.value]);
      }
      fromRow = page.nextRow;
    }
    assert.deepEqual(recovered, records.flatMap(([group, cell], index) =>
      group === 'keep' ? [[index + 1, cell]] : []));
    assert.ok(samples.length > 1);
    t.diagnostic(samples.length + ' pages, largest ' + Math.max(...samples) + ' bytes');
  });

  test(route + ' Gemini JSON Pointers retain exact ranges for omitted raw values', async t => {
    const f = await fixture(t, deferred), samples = [];
    const root = {large: '\u65e5\u{1f642}'.repeat(2_000), small: '\u{1f642}', medium: 'x'.repeat(98)};
    const text = JSON.stringify(root);
    const path = 'pointers.json', expectedSha256 = sha256(text);
    await f.write(path, text);
    const pointers = ['/large', '/small', '/medium', '/absent'];
    const page = readPage(await f.bridge({path, json: {pointers}}), samples);
    assert.equal(page.sha256, expectedSha256);
    const [large, small, medium, absent] = page.results;
    assert.deepEqual(page.results.map(item => item.pointer), pointers);
    assert.equal(large.found, true);
    assert.equal(large.rawOmitted, 'response-limit');
    assert.equal(Object.hasOwn(large, 'raw'), false);
    assert.equal(small.raw, JSON.stringify(root.small));
    assert.equal(medium.raw, JSON.stringify(root.medium));
    assert.equal(absent.found, false);
    const limit = large.end - large.start;
    const recovered = await recoverOffsets(f, {path, expectedSha256, limit},
      large.start, large.end, samples);
    assert.equal(recovered, JSON.stringify(root.large));
    t.diagnostic(samples.length + ' pages, largest ' + Math.max(...samples) + ' bytes');
  });
}

for (const route of ['direct', 'deferred']) {
  const deferred = route === 'deferred';
  test(route + ' Gemini ZIP catalog delivers every entry and exact metadata', async t => {
    const f = await fixture(t, deferred), samples = [], entries = [];
    const path = 'sources.zip';
    const {bytes} = makeZip(Array.from({length: 12}, (_, i) => ({
      name: i + '-' + '\u65e5'.repeat(240) + '.txt', data: String(i),
    })));
    await f.write(path, bytes);
    const args = {path, zip: {}};
    const host = await f.read(args);
    const first = await f.bridge(args);
    t.diagnostic('ZIP catalog host ' + Buffer.byteLength(host.content[0].text)
      + ' bytes, first wire ' + Buffer.byteLength(first.content[0].text) + ' bytes');
    const original = parse(host);
    assert.equal(original.entries.length, 12);
    let response = first, fromEntry = 1;
    while (fromEntry !== null) {
      const page = readPage(response, samples);
      assert.equal(page.sha256, sha256(bytes));
      assert.equal(page.totalEntries, original.totalEntries);
      assert.equal(page.fromEntry, fromEntry);
      assert.ok(page.entries.length > 0);
      entries.push(...page.entries);
      fromEntry = page.nextEntry;
      assert.equal(fromEntry, entries.length < original.totalEntries ? entries.length + 1 : null);
      if (fromEntry !== null) {
        response = await f.bridge({path, zip: {fromEntry}, expectedSha256: page.sha256});
      }
    }
    assert.deepEqual(entries, original.entries);
    assert.ok(samples.length > 1);
    assert.equal(f.approvals.length, 1 + samples.length);
    const next = {path, zip: {fromEntry: 2}, expectedSha256: original.sha256};
    await f.write(path, makeZip([{name: 'new.txt', data: 'changed'}]).bytes);
    await assert.rejects(f.bridge(next), /file bytes changed/i);
    f.deny();
    await assert.rejects(f.bridge(next), /declined/);
    t.diagnostic(samples.length + ' pages, largest ' + Math.max(...samples) + ' bytes');
  });

  test(route + ' Gemini ZIP member combines into exact verified text', async t => {
    const f = await fixture(t, deferred), samples = [];
    const path = 'member.zip', text = (escaped.repeat(34) + '\n').repeat(93);
    const {bytes} = makeZip([{name: 'notes.txt', data: text, method: 8}]);
    const expectedSha256 = sha256(bytes), memberSha256 = sha256(text);
    await f.write(path, bytes);
    const args = {path, zip: {entry: 1}, expectedSha256};
    const host = await f.read(args);
    let response = await f.bridge(args);
    t.diagnostic('ZIP member host ' + Buffer.byteLength(host.content[0].text)
      + ' bytes, first wire ' + Buffer.byteLength(response.content[0].text) + ' bytes');
    let recovered = '';
    for (let offset = 0; offset !== null;) {
      const page = readPage(response, samples);
      assert.equal(page.offset, offset);
      assert.equal(page.sha256, expectedSha256);
      assert.equal(page.memberSha256, memberSha256);
      assert.equal(page.contentVerified, true);
      assert.equal(page.totalCharacters, text.length);
      assert.ok(page.text.length > 0 && page.text.isWellFormed());
      recovered += page.text;
      offset = page.nextOffset;
      assert.equal(offset, recovered.length < text.length ? recovered.length : null);
      if (offset !== null) {
        response = await f.bridge({...args, zip: {entry: 1, offset}});
      }
    }
    assert.equal(recovered, text);
    assert.ok(samples.length > 1);
    t.diagnostic(samples.length + ' pages, largest ' + Math.max(...samples) + ' bytes');
  });

  test(route + ' Gemini SQLite catalog delivers all ordered objects and column names', async t => {
    const f = await fixture(t, deferred), samples = [], objects = [];
    const path = 'schema.sqlite';
    f.database(path, db => {
      const columns = Array.from({length: 8}, (_, i) =>
        '"column_' + i + '_' + '\u65e5'.repeat(46) + '" TEXT');
      for (let i = 35; i > 0; i--) {
        db.exec('CREATE TABLE data_' + i + '(' + columns.join(',') + ');');
      }
    });
    const args = {path, sqlite: {}};
    const host = await f.read(args);
    const first = await f.bridge(args);
    t.diagnostic('SQLite catalog host ' + Buffer.byteLength(host.content[0].text)
      + ' bytes, first wire ' + Buffer.byteLength(first.content[0].text) + ' bytes');
    const original = parse(host);
    assert.equal(original.objects.length, 35);
    let response = first, fromObject = 1;
    while (fromObject !== null) {
      const page = readPage(response, samples);
      assert.equal(page.sha256, original.sha256);
      assert.equal(page.totalObjects, original.objects.length);
      assert.equal(page.fromObject, fromObject);
      assert.ok(page.objects.length > 0);
      objects.push(...page.objects);
      fromObject = page.nextObject;
      assert.equal(fromObject, objects.length < original.objects.length ? objects.length + 1 : null);
      if (fromObject !== null) {
        response = await f.bridge({path, sqlite: {fromObject}, expectedSha256: page.sha256});
      }
    }
    assert.deepEqual(objects, original.objects);
    assert.ok(samples.length > 1);
    const continuation = {path, sqlite: {fromObject: 2}, expectedSha256: original.sha256};
    const approvals = f.approvals.length;
    await assert.rejects(f.bridge({path, sqlite: continuation.sqlite}), /requires expectedSha256/);
    assert.equal(f.approvals.length, approvals);
    f.database(path, db => db.exec('CREATE TABLE changed(x);'));
    await assert.rejects(f.bridge(continuation), /bytes changed/i);
    f.deny();
    await assert.rejects(f.bridge(continuation), /declined/);
    t.diagnostic(samples.length + ' pages, largest ' + Math.max(...samples) + ' bytes');
  });

  test(route + ' Gemini SQLite rows retain typed values, identity and source order', async t => {
    const f = await fixture(t, deferred), samples = [], rows = [];
    const path = 'rows.sqlite';
    f.database(path, db => {
      db.exec('CREATE TABLE samples(id INTEGER PRIMARY KEY, label TEXT, payload BLOB);');
      const insert = db.prepare('INSERT INTO samples VALUES(?, ?, ?)');
      for (let i = 1; i <= 8; i++) {
        insert.run(9007199254740991n + BigInt(i), i + '\0' + escaped.repeat(190),
          Buffer.alloc(260, i));
      }
    });
    const {sha256: expectedSha256} = parse(await f.read({path, sqlite: {}}));
    const selection = {table: 'samples', columns: ['payload', 'label', 'id']};
    const args = {path, sqlite: selection, expectedSha256};
    const host = await f.read(args);
    const first = await f.bridge(args);
    t.diagnostic('SQLite rows host ' + Buffer.byteLength(host.content[0].text)
      + ' bytes, first wire ' + Buffer.byteLength(first.content[0].text) + ' bytes');
    const original = parse(host);
    assert.equal(original.rows.length, 8);
    let response = first, fromRow = 1;
    while (fromRow !== null) {
      const page = readPage(response, samples);
      assert.equal(page.sha256, expectedSha256);
      assert.equal(page.fromRow, fromRow);
      assert.equal(page.totalRows, original.totalRows);
      assert.deepEqual(page.columns, selection.columns);
      assert.ok(page.rows.length > 0);
      rows.push(...page.rows);
      fromRow = page.nextRow;
      assert.equal(fromRow, rows.length < original.totalRows ? rows.length + 1 : null);
      if (fromRow !== null) {
        response = await f.bridge({...args, sqlite: {...selection, fromRow}});
      }
    }
    assert.deepEqual(rows, original.rows);
    assert.ok(samples.length > 1);
    t.diagnostic(samples.length + ' pages, largest ' + Math.max(...samples) + ' bytes');
  });
}

for (const route of ['direct', 'deferred']) {
  test(route + ' transport preserves small workspace replies byte-for-byte', async t => {
    const f = await fixture(t, route === 'deferred');
    await f.write('small.txt', 'red\nblue\nred');
    await f.write('small.csv', 'key,red\r\nkey,blue');
    await f.write('small.json', '{"key":[1,2]}');
    const {bytes} = makeZip([{name: 'a.txt', data: 'small'}]);
    await f.write('small.zip', bytes);
    f.database('small.sqlite', db => db.exec(
      "CREATE TABLE data(id INTEGER PRIMARY KEY, label TEXT); INSERT INTO data VALUES(2, 'OK');",
    ));
    const {sha256: sqlPin} = parse(await f.read({path: 'small.sqlite', sqlite: {}}));
    for (const args of [
      {path: 'small.txt'},
      {path: 'small.txt', startLine: 1},
      {path: 'small.txt', find: 'red'},
      {path: 'small.csv', table: {delimiter: ','}},
      {path: 'small.json', json: {pointers: ['/key']}},
      {path: 'small.zip', zip: {}},
      {path: 'small.zip', zip: {entry: 1}, expectedSha256: sha256(bytes)},
      {path: 'small.sqlite', sqlite: {}},
      {path: 'small.sqlite', sqlite: {table: 'data'}, expectedSha256: sqlPin},
    ]) {
      assert.equal(JSON.stringify(await f.bridge(args)), JSON.stringify(await f.read(args)));
    }
  });
}

test('oversized SQLite catalog objects keep their position and support a projected retry', async t => {
  const f = await fixture(t, true);
  const path = 'wide-schema.sqlite';
  f.database(path, db => {
    db.exec('CREATE TABLE first(x); CREATE TABLE last(x);');
    const columns = Array.from({length: 64}, (_, i) =>
      '"column_' + i + '_' + '\u65e5'.repeat(90) + '" TEXT');
    db.exec('CREATE TABLE huge(' + columns.join(',') + ');');
  });
  const first = readPage(await f.bridge({path, sqlite: {}}), []);
  assert.deepEqual(first.objects.map(object => object.name), ['first']);
  assert.equal(first.nextObject, 2);
  assert.equal(first.totalObjects, 3);

  const expectedSha256 = first.sha256;
  const sqlite = {fromObject: first.nextObject};
  const next = {path, sqlite, expectedSha256};
  await assert.rejects(f.bridge(next), /position 2.*includeColumns:false/);
  const projected = {...next, sqlite: {...sqlite, includeColumns: false}};
  const page = readPage(await f.bridge(projected), []);
  assert.deepEqual(page.objects.map(object => [object.name, object.columns]),
    [['huge', 64], ['last', 1]]);
  assert.ok(page.objects.every(object => !Object.hasOwn(object, 'columnNames')));
  assert.equal(page.sha256, expectedSha256);
  assert.equal(page.fromObject, 2);
  assert.equal(page.totalObjects, 3);
  assert.equal(page.nextObject, null);
  const end = readPage(await f.bridge({...next, sqlite: {fromObject: 4}}), []);
  assert.deepEqual(end.objects, []);
  assert.equal(end.nextObject, null);
  await assert.rejects(f.bridge({...next, sqlite: {fromObject: 5}}), /beyond this snapshot/);

  const approvals = f.approvals.length;
  for (const invalid of [
    {fromObject: null}, {fromObject: 0}, {fromObject: 102}, {includeColumns: 'false'},
    {fromObject: 2, table: 'last'}, {includeColumns: false, table: 'last'}, {fromRow: 2},
  ]) {
    await assert.rejects(f.bridge({...next, sqlite: invalid}));
  }
  assert.equal(f.approvals.length, approvals);
});

test('Gemini SQLite checks the exact byte ceiling before publishing a row', async t => {
  const f = await fixture(t, false);
  const path = '\u65e5'.repeat(55) + '.sqlite';
  const base = '\u0001'.repeat(1_200) + '\u{1f642}'.repeat(220) + '"\\';
  f.database(path, db => {
    db.exec('CREATE TABLE data(label TEXT, note TEXT);');
    const insert = db.prepare('INSERT INTO data VALUES(?, ?)');
    insert.run('first', 'brief');
    insert.run('second', base);
  });
  const schema = {path, sqlite: {}};
  const options = {path, sqlite: {table: 'data', fromRow: 2}};
  const catalog = async () => parse(await f.read(schema)).sha256;
  const initial = await f.read({...options, expectedSha256: await catalog()});
  const padding = CAP - Buffer.byteLength(initial.content[0].text);
  assert.ok(padding > 0);
  const sized = base + 'a'.repeat(padding);
  const update = note => f.database(path, db =>
    db.prepare('UPDATE data SET note = ? WHERE rowid = 2').run(note));
  update(sized);
  let expectedSha256 = await catalog();
  const exact = await f.bridge({...options, expectedSha256});
  assert.equal(Buffer.byteLength(exact.content[0].text), CAP);
  assert.deepEqual(exact, await f.read({...options, expectedSha256}));

  update(sized + 'a');
  expectedSha256 = await catalog();
  const next = {...options, expectedSha256};
  const oversized = await f.read(next);
  assert.equal(Buffer.byteLength(oversized.content[0].text), CAP + 1);
  const first = readPage(await f.bridge({...next, sqlite: {table: 'data'}}), []);
  assert.equal(first.nextRow, 2);
  assert.equal(first.totalRows, 2);
  assert.equal(first.rows[0].values[0].value, 'first');
  await assert.rejects(f.bridge(next), /row 2.*fewer selected columns/);
  const narrow = readPage(await f.bridge({
    ...next, sqlite: {...next.sqlite, columns: ['label']},
  }), []);
  assert.equal(narrow.rows[0].values[0].value, 'second');
  assert.equal(narrow.nextRow, null);
});

test('the eager Gemini definition teaches continuation without caller budget arguments', async t => {
  const f = await fixture(t, false);
  const {tools} = await f.list();
  const read = tools.find(tool => tool.name === 'workspace_read');
  assert.ok(Buffer.byteLength(JSON.stringify(read)) <= ANTIGRAVITY_TOOL_DEF_BUDGET);
  assert.match(read.description, /nextOffset as offset, nextStartLine as startLine/);
  assert.match(read.description, /nextRow as table\.fromRow/);
  assert.match(read.description, /offset:start and limit:end-start/);
  assert.match(read.description, /zip\.fromEntry and zip\.offset/);
  assert.match(read.description, /sqlite\.fromObject and sqlite\.fromRow/);
  assert.match(read.description, /Pin sha256 as expectedSha256/);
  assert.equal(Object.hasOwn(read.inputSchema.properties, 'maxBytes'), false);
});

test('each Gemini continuation rechecks permission and the original file fingerprint', async t => {
  const f = await fixture(t, true);
  const text = '\u{1f642}'.repeat(9_000), path = 'bound.txt';
  await f.write(path, text);
  const first = readPage(await f.bridge({path}), []);
  assert.ok(first.nextOffset > 0);
  const next = {path, offset: first.nextOffset, expectedSha256: first.sha256};
  await f.write(path, text + 'changed');
  await assert.rejects(f.bridge(next), /file bytes changed/i);
  f.deny();
  await assert.rejects(f.bridge(next), /declined/);
  assert.equal(f.approvals.length, 3);
});

test('oversized JSON Pointer metadata asks for fewer pointers instead of clipping JSON', async t => {
  const f = await fixture(t, true);
  const path = 'wide-pointers.json';
  await f.write(path, '{}');
  const pointers = Array.from({length: 16}, (_, index) =>
    '/' + '\u65e5'.repeat(500) + index);
  const result = await f.read({path, json: {pointers}});
  assert.equal(parse(result).results.length, pointers.length);
  await assert.rejects(f.bridge({path, json: {pointers}}), /request fewer pointers/i);
  const smaller = readPage(await f.bridge({path, json: {pointers: pointers.slice(0, 3)}}), []);
  assert.deepEqual(smaller.results.map(result => result.pointer), pointers.slice(0, 3));
});

test('oversized individual lines and CSV records give a usable narrower read', async t => {
  const f = await fixture(t, false);
  const huge = '\u65e5'.repeat(4_000);
  await f.write('long.txt', 'prefix\n' + huge);
  const first = readPage(await f.bridge({path: 'long.txt', startLine: 1}), []);
  assert.equal(first.text, 'prefix');
  assert.equal(first.nextStartLine, 2);
  await assert.rejects(f.bridge({path: 'long.txt', startLine: first.nextStartLine,
    expectedSha256: first.sha256}), /line 2 .*response limit.*offset and limit/i);
  await f.write('long.csv', 'short,bound\r\n' + huge + ',recoverable');
  const page = readPage(await f.bridge({path: 'long.csv', table: {delimiter: ','}}), []);
  assert.equal(page.nextRow, 2);
  await assert.rejects(f.bridge({path: 'long.csv', expectedSha256: page.sha256,
    table: {delimiter: ',', fromRow: 2}}), /request fewer columns or use pinned text reads/i);
  const narrow = readPage(await f.bridge({path: 'long.csv', expectedSha256: page.sha256,
    table: {delimiter: ',', fromRow: 2, columns: [2]}}), []);
  assert.equal(narrow.rows[0].cells[0].value, 'recoverable');
});
