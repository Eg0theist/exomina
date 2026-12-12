import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import path from 'node:path';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {codexToolResult} from '../desktop/codex-tool-results.mjs';
import {rndToolText} from '../desktop/rnd-execution.mjs';
import {toolResultHistory} from '../desktop/chat-memory-records.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

const nameFor = index => {
  if (index === 0) return '00000-project-folder';
  if (index === 1) return '00001-project-link';
  return String(index).padStart(5, '0') + '-synthetic-project-report-with-a-readable-filename.txt';
};

test('workspace listing distinguishes a complete 500 entries from an overflow', async t => {
  let tools;
  const root = await temporaryDirectory(t, 'ex-list-', {dispose: () => tools?.close()});
  const workspace = path.join(root, 'project');
  const dataDir = path.join(root, 'data');
  await fs.mkdir(workspace);
  await fs.mkdir(dataDir);

  const approvals = [];
  tools = new WorkspaceTools({
    dataDir,
    getSettings: () => ({workspace}),
    approve: async request => {
      approvals.push(request);
      return true;
    },
  });

  let created = 0;
  for (const size of [0, 499, 500, 501, 2000]) {
    if (size > 0 && created === 0) {
      const directory = path.join(workspace, nameFor(0));
      await fs.mkdir(directory);
      await fs.writeFile(path.join(directory, 'nested-report.txt'), '');
      await fs.symlink(directory, path.join(workspace, nameFor(1)), process.platform === 'win32' ? 'junction' : 'dir');
      created = 2;
    }
    while (created < size) {
      const end = Math.min(size, created + 16);
      await Promise.all(Array.from({length: end - created}, (_, offset) =>
        fs.writeFile(path.join(workspace, nameFor(created + offset)), '')));
      created = end;
    }

    await t.test(String(size) + ' observed entries', async probe => {
      const names = await fs.readdir(workspace);
      assert.equal(names.length, size);
      const expected = names.slice(0, 500).map(name => ({
        name,
        kind: name === nameFor(0) ? 'directory' : name === nameFor(1) ? 'link' : 'file',
      }));
      const expectedText = JSON.stringify(expected);
      approvals.length = 0;

      const readDirectory = fs.readdir;
      let reads = 0;
      probe.mock.method(fs, 'readdir', (...args) => {
        reads++;
        return readDirectory(...args);
      });
      syncBuiltinESMExports();
      let result;
      try {
        result = await tools.call('workspace_list', {}, 'synthetic');
      } finally {
        probe.mock.restoreAll();
        syncBuiltinESMExports();
      }

      assert.equal(reads, 1);
      assert.deepEqual(approvals.map(request => [request.title, request.conversationId]), [['Allow folder listing?', 'synthetic']]);
      assert.deepEqual(result.content[0], {type: 'text', text: expectedText});

      if (size <= 500) {
        assert.equal(result.content.length, 1);
        return;
      }

      const notice = 'Folder listing is partial. Returned 500 of ' + size + ' observed entries.';
      assert.deepEqual(result.content.slice(1), [{type: 'text', text: notice}]);
      assert.deepEqual(codexToolResult(result), {
        success: true,
        contentItems: [
          {type: 'inputText', text: expectedText},
          {type: 'inputText', text: notice},
        ],
      });
      assert.equal(rndToolText(result), expectedText + '\n' + notice);
      const history = toolResultHistory(result);
      assert.match(history, /\[tool output clipped: middle omitted\]/);
      assert.ok(history.endsWith(notice));
    });
  }
});

test('wide listing pages project only relevant entries in the approved directory', async t => {
  let tools;
  const root = await temporaryDirectory(t, 'ex-list-rows-', {dispose: () => tools?.close()});
  const workspace = path.join(root, 'project');
  const dataDir = path.join(root, 'data');
  await Promise.all([fs.mkdir(workspace), fs.mkdir(dataDir)]);
  let approvals = 0;
  tools = new WorkspaceTools({
    dataDir, getSettings: () => ({workspace}),
    approve: async () => { approvals++; return true; },
  });

  const file = index => ({
    name: String(index).padStart(4, '0') + (index % 2 ? '-catalog' : '-notes'),
    kind: 'file',
  });
  const files = Array.from({length: 600}, (_, index) => file(599 - index));
  const folder = {name: 'Å-folder', kind: 'directory'};
  const tiedFolder = {name: 'A\u030a-folder', kind: 'directory'};
  const firstLink = {name: 'a-link', kind: 'link'};
  const lastLink = {name: 'z-link', kind: 'link'};
  const rows = [...files, folder, tiedFolder, lastLink, firstLink];
  let classified = 0;
  let fileNamesRead = 0;
  const entries = rows.map(row => ({
    get name() {
      if (row.kind === 'file') {
        fileNamesRead++;
      }
      return row.name;
    },
    isDirectory() {
      classified++;
      return row.kind === 'directory';
    },
    isSymbolicLink: () => row.kind === 'link',
  }));

  const readDirectory = fs.readdir;
  t.mock.method(fs, 'readdir', (target, options) => target === workspace && options?.withFileTypes
    ? Promise.resolve(entries.slice())
    : readDirectory(target, options));
  syncBuiltinESMExports();
  try {
    async function read(args) {
      classified = 0;
      fileNamesRead = 0;
      return (await tools.call('workspace_list', args, 'synthetic')).content.map(item => item.text);
    }

    await t.test('legacy preview keeps directory order and the full count', async () => {
      const [text, notice] = await read({});
      assert.deepEqual(JSON.parse(text), files.slice(0, 500));
      assert.equal(notice, 'Folder listing is partial. Returned 500 of 604 observed entries.');
      assert.equal(classified, 500);
      assert.equal(fileNamesRead, 500);
    });

    await t.test('filtered name page only classifies the requested rows', async () => {
      const [text, cursor] = await read({filter: 'CATALOG', sort: 'name', offset: 7, limit: 3});
      assert.deepEqual(JSON.parse(text), [file(15), file(17), file(19)]);
      assert.deepEqual(JSON.parse(cursor), {
        offset: 7, returned: 3, total: 300, nextOffset: 10, filter: 'CATALOG',
      });
      assert.equal(classified, 3);
    });

    await t.test('kind page crosses groups and keeps the original order of ties', async () => {
      assert.equal(folder.name.localeCompare(tiedFolder.name), 0);
      const [text, cursor] = await read({sort: 'kind', offset: 1, limit: 3});
      assert.deepEqual(JSON.parse(text), [tiedFolder, firstLink, lastLink]);
      assert.deepEqual(JSON.parse(cursor), {offset: 1, returned: 3, total: 604, nextOffset: 4});
      assert.equal(classified, rows.length);
      assert.equal(fileNamesRead, 0);
    });

    await t.test('past-end page uses the count without inspecting entries', async () => {
      const [text, cursor] = await read({sort: 'kind', offset: 650});
      assert.deepEqual(JSON.parse(text), []);
      assert.deepEqual(JSON.parse(cursor), {
        offset: 650, returned: 0, total: 604, nextOffset: null,
      });
      assert.equal(classified, 0);
      assert.equal(fileNamesRead, 0);
    });
    assert.equal(approvals, 4);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});
