import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { MemoryStore } from '../desktop/memory.mjs';
import { MEMORY_NOTE_MAX_BYTES } from '../desktop/note-store.mjs';
import { WorkspaceTools } from '../desktop/workspace-tools.mjs';
import { AppInspection } from '../desktop/app-inspection.mjs';
import { createMemoryAddDraft, normalizeMemoryDraft } from '../src/memory-add-draft.js';

test('memory_note accepts up to 512 UTF-8 bytes, validates BEFORE approval, and reports exact byte length', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'exomina-w1-mem-'));
  const store = new MemoryStore(dir);
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });
  await store.init();

  assert.equal(MEMORY_NOTE_MAX_BYTES, 512);
  let approvalCalls = 0;
  const approve = async () => { approvalCalls++; return true; };

  // 320-byte note (previously failed at 280!) now saves cleanly
  const medium = 'Decision: ' + 'a'.repeat(310);
  const ok = await store.call('memory_note', { text: medium }, approve, 'chat-1');
  assert.equal(ok.isError, false);
  assert.equal(approvalCalls, 1);

  // Oversized 520-byte note fails BEFORE asking for approval, and reports exact byte length
  const tooLong = 'x'.repeat(520);
  await assert.rejects(
    store.call('memory_note', { text: tooLong }, approve, 'chat-1'),
    /512 UTF-8 bytes \(got 520 bytes\)/
  );
  assert.equal(approvalCalls, 1, 'oversized memory_note must not prompt for approval');

  // Multiline note fails BEFORE asking for approval
  await assert.rejects(
    store.call('memory_note', { text: 'line one\nline two' }, approve, 'chat-1'),
    /one line/
  );
  assert.equal(approvalCalls, 1, 'multiline memory_note must not prompt for approval');

  // Prompt brief still respects its compact byte budget
  const brief = await store.brief({ query: 'Decision' });
  assert.ok(Buffer.byteLength(brief.stable, 'utf8') < 4096);
});

test('memory-add-draft normalizes pasted line breaks and supports 512 UTF-8 bytes', async () => {
  assert.equal(normalizeMemoryDraft('First line\n  Second line\r\nThird'), 'First line Second line Third');
  let draftValue = '', open = true, submitted = null;
  const controller = createMemoryAddDraft({
    setDraft: v => { draftValue = v; },
    setOpen: v => { open = v; },
  });
  await controller.submit('First line\nSecond line', async (text, clear) => {
    submitted = text;
    clear();
  });
  assert.equal(submitted, 'First line Second line');
  assert.equal(draftValue, '');
  assert.equal(open, false);
});

test('workspace_read returns sha256, supports startLine/endLine, has smart binary hints, and slim description', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'exomina-w1-ws-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = path.join(root, 'ws'), dataDir = path.join(root, 'data');
  await mkdir(workspace); await mkdir(dataDir);
  await writeFile(path.join(workspace, 'lines.txt'), 'L1\nL2\nL3\nL4\nL5', 'utf8');
  await writeFile(path.join(workspace, 'img.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]));
  await writeFile(path.join(workspace, 'clip.wav'), Buffer.from('RIFF\x24\x00\x00\x00WAVE\x00\x00', 'binary'));
  await writeFile(path.join(workspace, 'pack.zip'), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]));
  await writeFile(path.join(workspace, 'data.sqlite'), Buffer.from('SQLite format 3\0test', 'binary'));
  await writeFile(path.join(workspace, 'app.exe'), Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]));

  const tools = new WorkspaceTools({ dataDir, getSettings: () => ({ workspace }), approve: async () => true });
  t.after(() => tools.close());

  // Slim description (well under ACP's ~1,150 B drop threshold!)
  const readDef = tools.definitions.find(d => d.name === 'workspace_read');
  assert.ok(Buffer.byteLength(readDef.description, 'utf8') < 700, `workspace_read description should be compact, got ${Buffer.byteLength(readDef.description, 'utf8')} B`);

  // Ordinary read returns sha256
  const ordinary = JSON.parse((await tools.call('workspace_read', { path: 'lines.txt' }, 'c')).content[0].text);
  assert.match(ordinary.sha256, /^[a-f0-9]{64}$/);

  // Line-range read
  const ranged = JSON.parse((await tools.call('workspace_read', { path: 'lines.txt', startLine: 2, endLine: 4 }, 'c')).content[0].text);
  assert.equal(ranged.startLine, 2);
  assert.equal(ranged.endLine, 4);
  assert.equal(ranged.totalLines, 5);
  assert.equal(ranged.text, 'L2\nL3\nL4');
  assert.equal(ranged.nextStartLine, 5);
  assert.equal(ranged.sha256, ordinary.sha256);

  // Smart binary hints
  await assert.rejects(tools.call('workspace_read', { path: 'img.png' }, 'c'), /binary file \(image\).*image_read/);
  await assert.rejects(tools.call('workspace_read', { path: 'clip.wav' }, 'c'), /binary file \(WAV audio\).*audio_inspect/);
  await assert.rejects(tools.call('workspace_read', { path: 'pack.zip' }, 'c'), /binary file \(ZIP archive\).*zip:\{\}/);
  await assert.rejects(tools.call('workspace_read', { path: 'data.sqlite' }, 'c'), /binary file \(SQLite database\).*sqlite:\{\}/);
  await assert.rejects(tools.call('workspace_read', { path: 'app.exe' }, 'c'), /binary file \(Windows executable\/library\).*analysis_select/);
});

test('workspace_list supports pagination, deterministic sorting, and substring filter', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'exomina-w1-list-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = path.join(root, 'ws'), dataDir = path.join(root, 'data');
  await mkdir(workspace); await mkdir(dataDir);
  await mkdir(path.join(workspace, 'z-dir'));
  await writeFile(path.join(workspace, 'a-alpha.txt'), 'a');
  await writeFile(path.join(workspace, 'b-beta.txt'), 'b');
  await writeFile(path.join(workspace, 'c-alpha.txt'), 'c');

  const tools = new WorkspaceTools({ dataDir, getSettings: () => ({ workspace }), approve: async () => true });
  t.after(() => tools.close());

  const page1 = await tools.call('workspace_list', { offset: 0, limit: 2, sort: 'kind' }, 'c');
  const items1 = JSON.parse(page1.content[0].text);
  const meta1 = JSON.parse(page1.content[1].text);
  assert.deepEqual(items1, [{ name: 'z-dir', kind: 'directory' }, { name: 'a-alpha.txt', kind: 'file' }]);
  assert.deepEqual(meta1, { offset: 0, returned: 2, total: 4, nextOffset: 2 });

  const filtered = await tools.call('workspace_list', { filter: 'ALPHA' }, 'c');
  assert.deepEqual(JSON.parse(filtered.content[0].text).map(i => i.name), ['a-alpha.txt', 'c-alpha.txt']);
});

test('app_inspect uses 10-minute snapshot TTL and supports diagnostics recent & errorsOnly on huge chats', async () => {
  let clock = 1000;
  const bigOutput = 'Synthetic line of ordinary tool output.\n'.repeat(120);
  const messages = Array.from({ length: 240 }, (_, i) => ({
    id: `m-${i}`,
    role: 'assistant',
    provider: 'antigravity',
    ...(i === 238 ? { error: 'Timeout error' } : {}),
    activity: [
      { id: `e-${i}`, kind: 'tool', name: 'workspace_shell', status: i === 235 ? 'error' : 'done', output: i === 235 ? 'boom' : bigOutput },
    ],
  }));
  const state = { settings: { memoryEnabled: true }, conversations: [{ id: 'chat', title: 'Long chat', messages }], projects: [{ id: 'p1', name: 'Audit', instructions: 'No Claude', blockedProviders: ['claude'] }] };
  const inspector = new AppInspection({
    getState: () => state,
    authorize: async () => true,
    now: () => clock,
  });

  const readAll = async args => {
    let text = '', snapshot, offset = 0;
    for (;;) {
      const page = JSON.parse((await inspector.call({ ...args, ...(snapshot ? { snapshot, offset } : {}), limit: 32000 }, 'chat')).content[0].text);
      text += page.text;
      snapshot = page.snapshot;
      if (page.nextOffset === null) return JSON.parse(text);
      offset = page.nextOffset;
    }
  };

  // Full diagnostics would overflow, but recent: 5 succeeds cleanly!
  const recentData = await readAll({ section: 'diagnostics', recent: 5 });
  assert.equal(recentData.totalAssistantMessages, 240);
  assert.equal(recentData.returnedMessages, 5);
  assert.equal(recentData.messages[0].id, 'm-235');

  // errorsOnly returns only messages with errors/failed steps
  const errData = await readAll({ section: 'diagnostics', errorsOnly: true });
  assert.deepEqual(errData.messages.map(m => m.id), ['m-235', 'm-238']);

  // Snapshot survives 5 minutes (300s) and expires after 10 minutes (600s)
  const snap1 = JSON.parse((await inspector.call({ section: 'projects', limit: 20 }, 'chat')).content[0].text);
  clock += 5 * 60 * 1000;
  const snap2 = JSON.parse((await inspector.call({ section: 'projects', snapshot: snap1.snapshot, offset: snap1.nextOffset, limit: 32000 }, 'chat')).content[0].text);
  assert.match(snap1.text + snap2.text, /blockedProviders/);
  clock += 6 * 60 * 1000;
  await assert.rejects(inspector.call({ section: 'projects', snapshot: snap1.snapshot, offset: 0 }, 'chat'), /expired/);
});
