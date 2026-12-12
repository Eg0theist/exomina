import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {antigravityToolLease} from '../desktop/antigravity-tools.mjs';
import {ANTIGRAVITY_RESULT_BUDGET} from '../desktop/antigravity-results.mjs';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

const CHAT = 'listing-fixture';
const HOST_CAP = 64 * 1024;
const wireBytes = result => Buffer.byteLength(JSON.stringify(result));

async function fixture(t) {
  let tools, lease;
  const root = await temporaryDirectory(t, 'ex-list-page-', {
    dispose: async () => {
      lease?.close();
      await tools?.close();
    },
  });
  const workspace = path.join(root, 'w');
  const dataDir = path.join(root, 'd');
  await Promise.all([mkdir(workspace), mkdir(dataDir)]);
  const approvals = [];
  let allowed = true;
  tools = new WorkspaceTools({
    dataDir, getSettings: () => ({workspace}),
    approve: async request => {
      approvals.push(request);
      return allowed;
    },
  });
  const list = args => tools.call('workspace_list', args, CHAT);
  const toolDefinitions = tools.definitions.filter(item => item.name === 'workspace_list');
  const script = fileURLToPath(new URL('../desktop/mcp-stdio.mjs', import.meta.url));
  lease = await antigravityToolLease({
    gateway: {script}, callTool: tools.call.bind(tools),
  }, {conversationId: CHAT, toolDefinitions}, {acpFallback: true});
  const env = lease.config.mcpServers.exomina.env;

  async function bridge(args, delegated = false) {
    const params = delegated
      ? {name: 'exomina_call', arguments: {name: 'workspace_list', arguments: args}}
      : {name: 'workspace_list', arguments: args};
    const response = await fetch(env.EXOMINA_TOOL_GATEWAY, {
      method: 'POST',
      headers: {authorization: 'Bearer ' + env.EXOMINA_TOOL_TOKEN},
      body: JSON.stringify({method: 'tools/call', params, conversationId: CHAT}),
    });
    const result = await response.json();
    assert.equal(response.status, 200, result.error);
    return result;
  }

  async function populate(folder, total, suffix) {
    const dir = path.join(workspace, folder);
    await mkdir(dir);
    const entries = Array.from({length: total}, (_, index) => ({
      name: String(index).padStart(4, '0') + suffix, kind: 'file',
    }));
    for (let at = 0; at < entries.length; at += 16) {
      await Promise.all(entries.slice(at, at + 16).map(entry =>
        writeFile(path.join(dir, entry.name), '')));
    }
    return entries;
  }
  return {list, bridge, approvals, populate, deny: () => { allowed = false; }};
}

async function allPages(read, args, expected, bytes, cap) {
  const recovered = [];
  let offset = 0, pages = 0, largest = 0;
  do {
    const page = await read(offset === 0 ? args : {...args, offset});
    pages++;
    const size = bytes(page);
    largest = Math.max(size, largest);
    assert.ok(size <= cap, 'Complete page is ' + size + ' bytes');
    const entries = JSON.parse(page.content[0].text);
    const cursor = JSON.parse(page.content[1].text);
    assert.ok(entries.length > 0);
    assert.deepEqual(cursor, {
      offset, returned: entries.length, total: expected.length,
      nextOffset: offset + entries.length < expected.length ? offset + entries.length : null,
      ...(args.filter ? {filter: args.filter} : {}),
    });
    recovered.push(...entries);
    offset = cursor.nextOffset;
  } while (offset !== null);
  assert.deepEqual(recovered, expected);
  return {pages, largest};
}

test('oversized host listing fits complete rows and a cursor in every MCP response', async t => {
  const f = await fixture(t);
  const expected = await f.populate('wide', 500, '-' + '測🙂'.repeat(32) + '.txt');
  const result = await allPages(f.list, {path: 'wide'}, expected, wireBytes, HOST_CAP);
  assert.ok(result.pages > 1);
  assert.equal(f.approvals.length, result.pages);
  assert.ok(f.approvals.every(item =>
    item.title === 'Allow folder listing?' && item.conversationId === CHAT));
  t.diagnostic(result.pages + ' host pages, largest ' + result.largest + ' bytes');
});

test('Gemini receives parseable folder pages through both tool entry points', async t => {
  const f = await fixture(t);
  const ordinary = await f.populate('long', 150, '-chapter-note-'.repeat(8) + '.txt');
  const wide = await f.populate('wide', 500, '-' + '測🙂'.repeat(32) + '.txt');
  const delivered = result => Buffer.byteLength(result.content.map(item => item.text).join('\n'));
  const cases = [
    [{path: 'long', filter: 'CHAPTER', sort: 'kind', maxBytes: HOST_CAP}, ordinary, false],
    [{path: 'wide'}, wide, true],
  ];
  let count = 0;
  for (const [args, expected, delegated] of cases) {
    const result = await allPages(input => f.bridge(input, delegated), args,
      expected, delivered, ANTIGRAVITY_RESULT_BUDGET);
    assert.ok(result.pages > 1);
    count += result.pages;
    t.diagnostic(args.path + ': ' + result.pages + ' Gemini pages, largest '
      + result.largest + ' bytes');
  }
  assert.equal(f.approvals.length, count);
});

test('small listings reach Gemini byte-for-byte unchanged', async t => {
  const f = await fixture(t);
  await f.populate('short', 20, '-summary.txt');
  const args = {path: 'short'};
  const raw = await f.list(args);
  assert.equal(raw.content.length, 1);
  assert.equal(JSON.stringify(await f.bridge(args)), JSON.stringify(raw));
});

test('a caller can lower the byte cap without bypassing the next approval', async t => {
  const f = await fixture(t);
  const expected = await f.populate('long', 45, '-chapter-note-'.repeat(8) + '.txt');
  const bytes = 4096;
  for (const maxBytes of [null, 4095, 65_537, 4096.5, '4096']) {
    await assert.rejects(f.list({path: 'long', maxBytes}), /byte limit/i);
  }
  assert.equal(f.approvals.length, 0);
  const result = await allPages(f.bridge, {path: 'long', maxBytes: bytes},
    expected, wireBytes, bytes);
  assert.ok(result.pages > 1);
  const first = await f.list({path: 'long', maxBytes: bytes});
  const {nextOffset} = JSON.parse(first.content[1].text);
  f.deny();
  await assert.rejects(f.list({path: 'long', maxBytes: bytes, offset: nextOffset}), /declined/);
  assert.equal(f.approvals.length, result.pages + 2);
});
