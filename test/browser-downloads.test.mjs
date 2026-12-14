import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { BrowserDownloads } from '../desktop/browser-downloads.mjs';
import { describeTool, explainAction } from '../desktop/describe.mjs';
import { PermissionPolicy, hostAction, normalizeRule, suggestRule } from '../desktop/permissions.mjs';
import { guardVerdict } from '../desktop/task-steering.mjs';

async function fixture(t, options = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'exomina-test-browser-download-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [], approvals = [];
  const downloads = new BrowserDownloads({
    session: { fetch: async (url, init) => {
      calls.push({ url, init });
      return new Response('file contents', { headers: { 'content-length': '13' } });
    } },
    approve: async input => { approvals.push(input); return true; },
    enabled: () => true,
    active: () => true,
    checkPath: file => {
      if (path.basename(file) === 'protected') throw Error('Private path');
    },
    validateUrl: value => new URL(value).href,
    ...options,
  });
  const file = path.join(dir, 'result.bin');
  const start = target => downloads.call({
    action: 'start', url: 'https://example.test/download', path: target || file,
  }, 'chat-a');
  return { downloads, calls, approvals, dir, file, start };
}

async function completed(downloads, id) {
  for (let i = 0; i < 80; i++) {
    const receipt = await downloads.call({ action: 'status', downloadId: id }, 'chat-a');
    if (!downloads.jobs.get(id).controller) return receipt;
    await delay(25);
  }
  assert.fail('Browser download did not settle.');
}

test('browser download follows browser permissions and streams through the signed-in session', async t => {
  const { downloads, calls, approvals, dir, file, start } = await fixture(t);
  const url = 'https://example.test/download';
  assert.deepEqual(hostAction('browser_download', { action: 'start', url, path: file }), {
    kind: 'browser', tool: 'browser_download', target: url, denyTargets: [file],
  });
  assert.equal(hostAction('browser_download', { action: 'status', downloadId: 'dl-1' }).kind, 'read');
  const initial = await start();
  assert.equal(initial.state, 'requesting');
  assert.equal(approvals[0].requireConfirmation, undefined);
  assert.deepEqual(approvals[0].action, { kind: 'browser', tool: 'browser_download', target: url, denyTargets: [file] });
  assert.match(approvals[0].detail, /example\.test\/download/);
  assert.ok(approvals[0].detail.includes(file));
  assert.equal(calls[0].init.credentials, 'include');
  await assert.rejects(downloads.call({ action: 'status', downloadId: initial.downloadId }, 'chat-b'), /Unknown download/);
  const result = await completed(downloads, initial.downloadId);
  assert.equal(result.state, 'complete');
  assert.equal(result.bytes, 13);
  assert.equal(await readFile(file, 'utf8'), 'file contents');
  assert.deepEqual(await readdir(dir), ['result.bin']);
});

test('browser download runs automatically in Full access and supports per-chat origin grants in Ask and Auto-edit', async t => {
  const settings = { permissionMode: 'full', permissionRules: [] };
  let guards = [];
  const policy = new PermissionPolicy({
    getSettings: () => settings,
    guardFor: action => guardVerdict(guards, action),
  });
  const prompts = [];
  const { downloads, dir } = await fixture(t, {
    approve: async request => {
      const verdict = policy.evaluate(request.action, request.conversationId, {
        requireConfirmation: request.requireConfirmation === true,
      });
      if (verdict.decision === 'allow') return true;
      if (verdict.decision === 'deny') return false;
      prompts.push(request);
      return false;
    },
  });

  // Full access allows multiple downloads without prompting.
  for (const name of ['A1.mp3', 'A2.mp3']) {
    const started = await downloads.call({
      action: 'start', url: `https://assets.example.test/piano/${name}`, path: path.join(dir, name),
    }, 'chat-a');
    assert.equal((await completed(downloads, started.downloadId)).state, 'complete');
  }
  assert.equal(prompts.length, 0);

  // Explicit deny rules (by URL or destination path) and read-only chat guards still block Full access downloads.
  settings.permissionRules = [normalizeRule({ effect: 'deny', tool: 'browser_download', match: 'https://assets.example.test/*' })];
  await assert.rejects(downloads.call({
    action: 'start', url: 'https://assets.example.test/piano/A3.mp3', path: path.join(dir, 'A3.mp3'),
  }, 'chat-a'), /declined/);
  settings.permissionRules = [normalizeRule({ effect: 'deny', tool: 'browser_download', match: dir })];
  await assert.rejects(downloads.call({
    action: 'start', url: 'https://assets.example.test/piano/A3.mp3', path: path.join(dir, 'A3.mp3'),
  }, 'chat-a'), /declined/);
  settings.permissionRules = [];
  guards = [{ id: 'g1', kind: 'read_only', quote: 'read only please' }];
  await assert.rejects(downloads.call({
    action: 'start', url: 'https://assets.example.test/piano/A3.mp3', path: path.join(dir, 'A3.mp3'),
  }, 'chat-a'), /declined/);
  guards = [];

  // Auto-edit and Ask still prompt, suggest an exact-origin rule, and honor per-chat origin grants.
  for (const mode of ['auto-edit', 'ask']) {
    settings.permissionMode = mode;
    policy.clearChat('chat-a');
    prompts.length = 0;
    await assert.rejects(downloads.call({
      action: 'start', url: 'https://assets.example.test/piano/B1.mp3', path: path.join(dir, `${mode}-B1.mp3`),
    }, 'chat-a'), /declined/);
    assert.equal(prompts.length, 1);
    const suggestion = suggestRule(prompts[0].action);
    assert.deepEqual(suggestion, {
      tool: 'browser_download', match: 'https://assets.example.test/*', label: 'assets.example.test',
    });
    const explained = explainAction(prompts[0].action);
    assert.match(explained.headline, /download a file through the browser/i);
    assert.equal(describeTool('browser_download', { path: path.join(dir, 'B1.mp3') }).kind, 'browser');

    policy.grant('chat-a', suggestion);
    const allowed = await downloads.call({
      action: 'start', url: 'https://assets.example.test/piano/B2.mp3', path: path.join(dir, `${mode}-B2.mp3`),
    }, 'chat-a');
    assert.equal((await completed(downloads, allowed.downloadId)).state, 'complete');
    // Different origin or suffix host must still ask.
    await assert.rejects(downloads.call({
      action: 'start', url: 'https://assets.example.test.evil.test/piano/B3.mp3', path: path.join(dir, `${mode}-B3.mp3`),
    }, 'chat-a'), /declined/);
    assert.equal(prompts.length, 2);
  }

  // Read only blocks downloads even when an allow rule and chat grant exist.
  settings.permissionMode = 'read-only';
  settings.permissionRules = [normalizeRule({ effect: 'allow', tool: 'browser_download', match: 'https://assets.example.test/*' })];
  await assert.rejects(downloads.call({
    action: 'start', url: 'https://assets.example.test/piano/C1.mp3', path: path.join(dir, 'C1.mp3'),
  }, 'chat-a'), /declined/);
});

test('browser download does not fetch with denied approval, existing files, or protected files', async t => {
  const { calls, file, dir, start } = await fixture(t, { approve: async () => false });
  await assert.rejects(start(), /declined/);
  await assert.rejects(start(path.join(dir, 'protected')), /Private path/);
  await writeFile(file, 'keep');
  await assert.rejects(start(), /already exists/);
  assert.equal(calls.length, 0);
  assert.equal(await readFile(file, 'utf8'), 'keep');
});

const partialReplies = [
  {
    label: 'single-range',
    body: 'sample',
    headers: {'content-range': 'bytes 0-5/20'},
  },
  {
    label: 'multipart',
    body: [
      '--sample-boundary\r\nContent-Range: bytes 0-1/20\r\n\r\nsa\r\n',
      '--sample-boundary\r\nContent-Range: bytes 18-19/20\r\n\r\nta\r\n',
      '--sample-boundary--\r\n',
    ].join(''),
    headers: {'content-type': 'multipart/byteranges; boundary=sample-boundary'},
  },
];

for (const {label, body, headers} of partialReplies) {
  test(`a ${label} HTTP 206 response cannot complete a browser download`, async t => {
    const {downloads, dir, start} = await fixture(t, {
      session: {
        fetch: async () => new Response(body, {
          status: 206,
          headers: {...headers, 'content-length': String(Buffer.byteLength(body))},
        }),
      },
    });
    const initial = await start();
    const result = await completed(downloads, initial.downloadId);
    assert.equal(result.state, 'failed');
    assert.match(result.error, /partial file.*HTTP 206.*complete file/i);
    assert.equal(result.bytes, 0);
    assert.deepEqual(await readdir(dir), []);
  });
}

test('a late destination collision cannot overwrite an existing file', async t => {
  let release;
  const waited = new Promise(resolve => { release = resolve; });
  const { downloads, file, dir, start } = await fixture(t, {
    session: { fetch: async () => {
      await waited;
      return new Response('download');
    } },
  });
  const initial = await start();
  await writeFile(file, 'keep this file');
  release();
  const result = await completed(downloads, initial.downloadId);
  assert.equal(result.state, 'failed');
  assert.equal(await readFile(file, 'utf8'), 'keep this file');
  assert.deepEqual(await readdir(dir), ['result.bin']);
});

test('cancel aborts a pending request and retains no partial file', async t => {
  const { downloads, dir, start } = await fixture(t, {
    session: { fetch: async (_url, { signal }) => {
      await once(signal, 'abort');
      signal.throwIfAborted();
    } },
  });
  const initial = await start();
  await downloads.call({ action: 'cancel', downloadId: initial.downloadId }, 'chat-a');
  assert.equal((await completed(downloads, initial.downloadId)).state, 'cancelled');
  assert.deepEqual(await readdir(dir), []);
});
