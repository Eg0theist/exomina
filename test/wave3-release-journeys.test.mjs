// End-to-end 0.8 release acceptance journeys:
// 1. Overnight work resumption (Morning Strip + Unified Automations + One-Click R&D Adoption)
// 2. 60-second first-time user setup (Fresh profile -> Standard mode -> 4-step setup -> 8 core Settings)
// 3. Real second-device backup/restore & integration health reconnect
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { temporaryDirectory } from './support/temporary-directory.mjs';

import { Store } from '../desktop/store.mjs';
import { MemoryStore } from '../desktop/note-store.mjs';
import {
  createLibraryBackup,
  verifyLibraryBackup,
  inspectLibraryBackup,
  restoreLibraryBackup,
} from '../desktop/library-backup.mjs';
import { buildMorningStrip } from '../desktop/morning-strip.mjs';
import { buildHealthIssues, buildReleasePipeline } from '../desktop/system-health.mjs';
import { firstRunSteps } from '../desktop/first-run.mjs';
import { buildAutomationsOverview } from '../desktop/automations-hub.mjs';
import { previewAdoptionDiff, adoptSelectedFiles } from '../desktop/rnd-adoption-queue.mjs';

const execFileAsync = promisify(execFile);

async function git(cwd, args) {
  const { stdout } = await execFileAsync('git', args, { cwd, windowsHide: true });
  return String(stdout || '').trim();
}

test('0.8 Journey 1: Overnight work resumption surfaces real results, hides silent watches, and adopts R&D with git checkpoints', async t => {
  const root = await temporaryDirectory(t, 'exomina-journey1-');
  const srcDir = path.join(root, 'source');
  const candDir = path.join(root, 'candidate');
  const backupDir = path.join(root, 'backups');
  await mkdir(path.join(srcDir, 'desktop'), { recursive: true });
  await mkdir(path.join(srcDir, 'test'), { recursive: true });
  await mkdir(path.join(candDir, 'desktop'), { recursive: true });
  await mkdir(path.join(candDir, 'test'), { recursive: true });

  await writeFile(path.join(srcDir, 'desktop', 'helper.mjs'), 'export const greet = name => `Hi ${name}`;\n', 'utf8');
  await writeFile(path.join(srcDir, 'test', 'helper.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { greet } from '../desktop/helper.mjs';\ntest('greet', () => assert.equal(greet('Alex'), 'Hi Alex'));\n", 'utf8');

  await git(srcDir, ['init']);
  await git(srcDir, ['config', 'user.name', 'Exomina Test']);
  await git(srcDir, ['config', 'user.email', 'test@exomina.invalid']);
  await git(srcDir, ['add', '-A']);
  await git(srcDir, ['commit', '-m', 'initial snapshot']);

  // Overnight R&D produced a verified improvement in candidate.
  await writeFile(path.join(candDir, 'desktop', 'helper.mjs'), 'export const greet = name => `Hello, ${name}!`;\n', 'utf8');
  await writeFile(path.join(candDir, 'test', 'helper.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { greet } from '../desktop/helper.mjs';\ntest('greet', () => assert.equal(greet('Alex'), 'Hello, Alex!'));\n", 'utf8');

  const now = Date.parse('2026-12-06T08:00:00Z');
  const schedules = [
    { id: 'watch-quiet', name: 'Lean 4 watch', frequency: 'interval', intervalMinutes: 60, watch: true, enabled: true, last: { status: 'quiet', at: '2026-12-06T07:00:00Z' } },
    { id: 'watch-hit', name: 'Release monitor', frequency: 'daily', time: '06:00', watch: true, enabled: true, last: { status: 'complete', at: '2026-12-06T06:02:00Z', conversationId: 'chat-hit' } },
  ];
  const rndPrograms = [
    {
      id: 'rnd-1',
      name: 'Chief Mechanic',
      sourceFolder: srcDir,
      workspace: candDir,
      tasks: [{ id: 't1', title: 'Improve greeting formatting', status: 'done', lastAt: '2026-12-06T04:15:00Z' }],
      adoption: {
        checkedAt: '2026-12-06T04:16:00Z',
        files: [
          { path: 'desktop/helper.mjs', status: 'modified' },
          { path: 'test/helper.test.mjs', status: 'modified' },
        ],
      },
    },
  ];
  const conversations = [
    { id: 'chat-hit', title: 'Release monitor finding', updatedAt: '2026-12-06T06:02:00Z', provider: 'codex', messages: [] },
    { id: 'chat-main', title: 'Exomina Setup', projectId: 'proj-1', updatedAt: '2026-12-05T23:40:00Z', provider: 'antigravity', messages: [{ id: 'm1', role: 'assistant', questions: [{ id: 'q1', status: 'waiting' }] }] },
  ];

  // Morning Strip shows the finding + R&D changes + waiting question, while silently suppressing the quiet hourly watch.
  const strip = buildMorningStrip({
    now,
    conversations,
    schedules,
    rndPrograms,
    projects: [{ id: 'proj-1', name: 'Exomina', folder: srcDir }],
  });
  assert.equal(strip.silentSkipped, 1);
  assert.equal(strip.verifiedChanged.length, 2);
  assert.equal(strip.waitingOnYou.length, 1);
  assert.equal(strip.waitingOnYou[0].kind, 'question');
  assert.equal(strip.resume[0].id, 'chat-hit');

  // Unified Automations reflects quiet watch count accurately.
  const autos = buildAutomationsOverview({ schedules });
  assert.equal(autos.counts.quietWatches, 1);
  assert.equal(autos.counts.active, 2);

  // One-Click Adoption Queue diffs, backs up, adopts, runs tests, and creates local git commit.
  const diff = await previewAdoptionDiff({ workspace: candDir, sourceFolder: srcDir, filePath: 'desktop/helper.mjs' });
  assert.equal(diff.added, 1);
  assert.equal(diff.removed, 1);

  const adopted = await adoptSelectedFiles({
    workspace: candDir,
    sourceFolder: srcDir,
    files: ['desktop/helper.mjs', 'test/helper.test.mjs'],
    programName: 'Chief Mechanic',
    backupRoot: backupDir,
    runTests: true,
    createGitCheckpoints: true,
  });
  assert.equal(adopted.adopted.length, 2);
  assert.equal(adopted.testResult.ran, true);
  assert.equal(adopted.testResult.passed, true);
  assert.notEqual(adopted.beforeCommit, adopted.afterCommit);
});

test('0.8 Journey 2: 60-second first-time user setup progresses cleanly in Standard mode', async t => {
  const root = await temporaryDirectory(t, 'exomina-journey2-');
  const store = new Store(path.join(root, 'profile'), { workspace: path.join(root, 'workspace') });
  await store.init();

  // Safe default permission mode for brand-new user is 'ask' (never 'full').
  assert.equal(store.state.settings.permissionMode, 'ask');

  // Step 0: nothing connected yet, no workspace explicitly set yet
  const s0 = firstRunSteps({ connections: [], workspace: '', conversations: [] });
  assert.equal(s0.shouldShow, true);
  assert.equal(s0.completedCount, 0);
  assert.equal(s0.activeStep, 'connect');

  // Step 1: connect one AI
  const connections = [{ id: 'codex', connected: true, available: true }];
  const s1 = firstRunSteps({ connections, workspace: '', conversations: [] });
  assert.equal(s1.completedCount, 1);
  assert.equal(s1.activeStep, 'folder');

  // Step 2: pick one folder
  const s2 = firstRunSteps({ connections, workspace: store.state.settings.workspace, conversations: [] });
  assert.equal(s2.completedCount, 2);
  assert.equal(s2.activeStep, 'task');

  // Step 3: finish one real task -> all 4 steps complete and onboarding auto-hides!
  const conversations = [{
    id: 'first-chat',
    title: 'Organise my folder',
    messages: [
      { id: 'u1', role: 'user', content: 'Organise my folder' },
      { id: 'a1', role: 'assistant', content: 'Here is a clean plan for your folder.' },
    ],
  }];
  const s3 = firstRunSteps({ connections, workspace: store.state.settings.workspace, conversations });
  assert.equal(s3.completedCount, 4);
  assert.equal(s3.shouldShow, false);

  // Verify Standard Settings layout remains compact (8 core desktop sections).
  const settingsLayoutSrc = await readFile(new URL('../src/SettingsLayout.jsx', import.meta.url), 'utf8');
  assert.match(settingsLayoutSrc, /export function visibleSettingsSections/);
  assert.match(settingsLayoutSrc, /core:\s*true/);
  assert.match(settingsLayoutSrc, /Show all/);
});

test('0.8 Journey 3: Real second-device backup, verification, restore, and integration reconnect', async t => {
  const root = await temporaryDirectory(t, 'exomina-journey3-');
  const device1Data = path.join(root, 'device1-data');
  const device1Work = path.join(root, 'device1-work');
  const backupFolder = path.join(root, 'backup-out');
  const device2Dest = path.join(root, 'device2-restore');
  for (const dir of [device1Data, device1Work, backupFolder, device2Dest]) {
    await mkdir(dir, { recursive: true });
  }
  for (const rel of ['memory/notes.sqlite', 'chat-memory/tree.sqlite', 'archive.sqlite']) {
    const file = path.join(device1Data, rel);
    await mkdir(path.dirname(file), { recursive: true });
    new DatabaseSync(file).close();
  }

  // Populate Device 1 with real memory note, project, conversation, and schedule.
  const mem1 = new MemoryStore(device1Data);
  await mem1.note('Prefer plain, tight prose for technical summaries.', { conversationId: 'chat-1' });
  mem1.close();

  const device1State = {
    settings: {
      workspace: device1Work,
      provider: 'antigravity',
      model: 'gemini-4-neon',
      permissionMode: 'full',
      smartRouting: true,
      autoApproveLocalUpdates: true,
    },
    conversations: [
      {
        id: 'chat-1',
        title: '0.8 Architecture',
        provider: 'antigravity',
        permissionMode: 'full',
        messages: [
          { id: 'u1', role: 'user', content: 'Keep it clean.' },
          { id: 'a1', role: 'assistant', content: 'Verified and staged.' },
        ],
      },
    ],
    projects: [{ id: 'proj-1', name: 'Exomina', folder: device1Work, instructions: 'Always verify.' }],
    prompts: [{ id: 'pr-1', name: 'Audit', shortcut: 'audit', text: 'Run a deep audit.' }],
    schedules: [{ id: 'sch-1', name: 'Nightly check', enabled: true, frequency: 'daily', time: '03:00', delivery: 'desktop' }],
  };

  // 1. Create verified backup from Device 1
  const backup = await createLibraryBackup({
    dataDir: device1Data,
    folder: backupFolder,
    workspace: device1Work,
    state: device1State,
  });
  assert.equal(backup.counts.chats, 1);

  // 2. Independently verify & inspect backup integrity before restoring
  const verified = await verifyLibraryBackup(backup.path);
  assert.equal(verified.verifiedFiles, backup.files.length);
  const inspected = await inspectLibraryBackup(backup.path);
  assert.equal(inspected.manifest.counts.chats, 1);
  assert.ok(inspected.receipt);

  // 3. Restore onto clean Device 2
  const restored = await restoreLibraryBackup({
    folder: backup.path,
    destination: device2Dest,
    executable: 'C:/Example/Exomina.exe',
  });
  const device2Store = new Store(restored.profile, { workspace: restored.workspace });
  await device2Store.init();

  // Threads, projects, prompts, and memories survive; risky permissions & schedules reset safely!
  assert.equal(device2Store.state.conversations.length, 1);
  assert.equal(device2Store.state.conversations[0].title, '0.8 Architecture');
  assert.equal(device2Store.state.conversations[0].permissionMode, 'ask');
  assert.equal(device2Store.state.projects[0].name, 'Exomina');
  assert.equal(device2Store.state.schedules[0].enabled, false);

  const mem2 = new MemoryStore(restored.profile);
  const recalled = await mem2.recall('plain tight prose');
  mem2.close();
  assert.ok(recalled.some(n => n.text.includes('plain, tight prose')));

  // 4. Integration & Release Health Strip surfaces offline phone/MCP after restore, then clears on reconnect!
  const beforeReconnect = buildHealthIssues({
    mcpServers: [{ id: 'suno', name: 'Suno', enabled: true }],
    mcpStatus: [{ id: 'suno', connected: false, state: 'offline' }],
    phone: { configured: true, enabled: true, connected: false, error: 'HTTP 502 while listing devices' },
  });
  assert.equal(beforeReconnect.length, 2);

  const afterReconnect = buildHealthIssues({
    mcpServers: [{ id: 'suno', name: 'Suno', enabled: true }],
    mcpStatus: [{ id: 'suno', connected: true, state: 'connected', toolCount: 5 }],
    phone: { configured: true, enabled: true, connected: true, error: '' },
  });
  assert.deepEqual(afterReconnect, []);

  const pipeline = buildReleasePipeline({
    supported: true,
    installed: { id: 'rel-080', version: '0.8.0', localQualification: 1 },
    available: false,
    lastResult: { buildId: 'rel-080', status: 'installed' },
  });
  assert.equal(pipeline.stages.every(s => s.status === 'done'), true);
});
