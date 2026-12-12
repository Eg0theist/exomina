import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ExecutionClient } from '../desktop/execution-client.mjs';
import { startExecutionHost } from '../desktop/execution-host.mjs';
import { executionEndpoint } from '../desktop/execution-protocol.mjs';

const retainedUnits = 512 * 1024;

async function recover(t, examples) {
  const root = await mkdtemp(path.join(tmpdir(), 'exomina-transcript-recovery-'));
  const offline = new ExecutionClient({ root });
  const connected = new ExecutionClient({ root });
  let host;
  t.after(async () => {
    offline.close();
    connected.close();
    try {
      await host?.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  const folder = path.join(root, 'transcripts');
  await mkdir(folder);
  const records = [];
  for (const example of examples) {
    const id = 'pty:' + randomUUID();
    const index = {
      id, conversationId: 'synthetic-chat', owner: 'user', status: 'running',
      workspace: root, cwd: root, baseCursor: 0, nextCursor: 0, ...example.index,
    };
    records.push(index);

    const snapshot = {
      version: 1, baseCursor: 0, nextCursor: example.text.length,
      cwd: path.join(root, 'last-folder'), text: example.text, ...example.snapshot,
    };
    const payload = JSON.stringify(snapshot) + (example.extraBytes ?? '');
    await writeFile(path.join(folder, id.slice(4) + '.json'), payload);
  }
  await writeFile(path.join(root, 'session-index.json'), JSON.stringify(records));

  const direct = await offline.existing();
  const token = randomBytes(32).toString('hex');
  const nonce = randomUUID(), endpoint = executionEndpoint(root);
  host = await startExecutionHost({ root, endpoint, token, nonce });
  await connected.connect({ token, nonce, endpoint, pid: process.pid });
  return {
    direct, reopened: await connected.existing(), connected,
    cwd: path.join(root, 'last-folder'),
  };
}

function views(rows, expectedText) {
  return rows.map(row => ({
    exact: row.text === expectedText, units: row.text?.length ?? 0,
    range: [row.baseCursor, row.nextCursor], status: row.status, cwd: row.cwd,
  }));
}

test('the offline and restarted readers recover a full JSON-escaped transcript', async t => {
  const text = '\x1b'.repeat(retainedUnits - 2) + '雪\n';
  const baseCursor = 37, nextCursor = baseCursor + text.length;
  const cursors = { baseCursor, nextCursor };
  const result = await recover(t, [{ text, snapshot: cursors, index: cursors }]);
  const expected = {
    exact: true, units: retainedUnits, range: [baseCursor, nextCursor],
    status: 'unavailable', cwd: result.cwd,
  };
  assert.deepEqual(views([...result.direct, ...result.reopened], text), [expected, expected]);
});

test('the saved transcript keeps its cursor interval when the index is newer', async t => {
  const text = 'Saved snow 雪.\r\n';
  const baseCursor = 40, nextCursor = baseCursor + text.length;
  const result = await recover(t, [{
    text, snapshot: { baseCursor, nextCursor },
    index: { baseCursor: 140, nextCursor: 155 },
  }]);
  const [row] = result.reopened;
  const page = await result.connected.request('read', {
    id: row.id, conversationId: row.conversationId, owner: row.owner,
    cursor: baseCursor + 6,
  });
  const expected = {
    exact: true, units: text.length, range: [baseCursor, nextCursor],
    status: 'unavailable', cwd: result.cwd,
  };
  assert.deepEqual({
    recovery: views([...result.direct, ...result.reopened], text),
    page: { text: page.text, cursor: page.cursor, nextCursor: page.nextCursor },
  }, {
    recovery: [expected, expected],
    page: { text: text.slice(6), cursor: baseCursor + 6, nextCursor },
  });
});

test('the saved transcript can be newer than the session index', async t => {
  const text = 'Later output\r\n';
  const baseCursor = 91, nextCursor = baseCursor + text.length;
  const result = await recover(t, [{
    text, snapshot: { baseCursor, nextCursor },
    index: { baseCursor: 47, nextCursor: 82 },
  }]);
  const expected = {
    exact: true, units: text.length, range: [baseCursor, nextCursor],
    status: 'unavailable', cwd: result.cwd,
  };
  assert.deepEqual(views([...result.direct, ...result.reopened], text), [expected, expected]);
});

test('invalid or excessive snapshots leave healthy transcripts readable', async t => {
  const good = 'Ordinary output\r\n';
  const long = 'x'.repeat(retainedUnits + 1);
  const { direct, reopened } = await recover(t, [
    { text: 'Broken interval', snapshot: { baseCursor: 5, nextCursor: 5 } },
    { text: long },
    { text: 'Excessive file', extraBytes: ' '.repeat(4 * 1024 * 1024) },
    { text: good },
  ]);
  assert.deepEqual(direct.map(row => row.text?.length ?? 0), [0, 0, 0, good.length]);
  assert.deepEqual(reopened.map(row => row.text?.length ?? 0), [0, 0, 0, good.length]);
  assert.equal(direct[3].text, good);
  assert.equal(reopened[3].text, good);
});
