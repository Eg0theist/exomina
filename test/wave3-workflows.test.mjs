import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { temporaryDirectory } from './support/temporary-directory.mjs';

import { buildReleasePipeline, buildHealthIssues } from '../desktop/system-health.mjs';
import { buildMorningStrip } from '../desktop/morning-strip.mjs';
import { firstRunSteps } from '../desktop/first-run.mjs';
import { buildAutomationsOverview } from '../desktop/automations-hub.mjs';
import {
  normalizeAdoptionPath,
  buildAdoptionQueue,
  previewAdoptionDiff,
  adoptSelectedFiles,
} from '../desktop/rnd-adoption-queue.mjs';
import {
  normalizeImageBox,
  formatRevisionPrompt,
  computeInlineDiff,
} from '../desktop/inline-annotations.mjs';
import { isSimpleLookupTurn, chooseSmartRoute } from '../desktop/smart-routing.mjs';
import { recordContextMetrics, contextMetricsView } from '../desktop/context-metrics.mjs';
import { parseExominaLink, parseAppDestination } from '../desktop/app-destinations.mjs';
import { WAVE3_IPC_METHODS, handleWave3Ipc } from '../desktop/main-ipc-wave3.mjs';

const execFileAsync = promisify(execFile);

async function git(cwd, args) {
  const { stdout } = await execFileAsync('git', args, { cwd, windowsHide: true });
  return String(stdout || '').trim();
}

test('System Health & Release Pipeline maps all 5 stages and stays silent when configured integrations are healthy', () => {
  const stagedPipeline = buildReleasePipeline({
    supported: true,
    installed: { id: 'inst-1', version: '0.7.174', localQualification: 1 },
    staged: { id: 'stg-2', version: '0.8.0', localQualification: 1, builtAt: '2026-12-05T15:00:00Z' },
    available: true,
    installation: { mode: 'current-user', previousApp: 'C:\\Prev\\App' },
    lastResult: { buildId: 'inst-1', status: 'installed' },
  });
  assert.deepEqual(stagedPipeline.stages.map(s => s.id), ['candidate', 'qualified', 'staged', 'installed', 'verified']);
  assert.equal(stagedPipeline.stages.find(s => s.id === 'staged').status, 'active');
  assert.equal(stagedPipeline.rollbackAvailable, true);

  const healthyIssues = buildHealthIssues({
    mcpServers: [{ id: 'suno', name: 'Suno', enabled: true }],
    mcpStatus: [{ id: 'suno', connected: true, toolCount: 5 }],
    phone: { configured: true, enabled: true, connected: true, error: '' },
    sync: { enabled: false },
    messaging: { discord: { enabled: true, state: 'connected' } },
    chatMemory: { enabled: true, lastError: null },
  });
  assert.deepEqual(healthyIssues, []);

  const brokenIssues = buildHealthIssues({
    mcpServers: [{ id: 'suno', name: 'Suno', enabled: true }],
    mcpStatus: [{ id: 'suno', connected: false, state: 'offline', toolCount: 0 }],
    phone: { configured: true, enabled: true, connected: false, error: 'HTTP 502 while listing devices' },
    chatMemory: { enabled: true, background: { lastError: 'Quota reached' } },
  });
  assert.equal(brokenIssues.length, 3);
  assert.ok(brokenIssues.some(i => i.id === 'mcp:suno' && i.destination === 'tools'));
  assert.ok(brokenIssues.some(i => i.id === 'phone:relay' && i.destination === 'settings:phone'));
  assert.ok(brokenIssues.some(i => i.id === 'memory:worker' && i.destination === 'settings:memory'));
});

test('Morning Strip surfaces real results and blockers while suppressing silent watches', () => {
  const now = Date.parse('2026-12-05T15:00:00Z');
  const strip = buildMorningStrip({
    now,
    conversations: [
      {
        id: 'c1',
        title: 'Exomina Setup',
        projectId: 'p1',
        provider: 'antigravity',
        updatedAt: '2026-12-05T14:30:00Z',
        messages: [{ id: 'm1', role: 'assistant', questions: [{ id: 'q1', status: 'waiting' }] }],
      },
      { id: 'c2', title: 'Private scratch', private: true, updatedAt: '2026-12-05T14:55:00Z' },
    ],
    projects: [{ id: 'p1', name: 'Exomina', folder: 'C:\\Program Files\\Exomina\\Source' }],
    approvals: [{ id: 'a1', title: 'Apply update', conversationId: 'c1', detail: 'Install 0.8.0' }],
    schedules: [
      { id: 's1', name: 'Hourly quiet watch', watch: true, last: { status: 'quiet', at: '2026-12-05T14:00:00Z' } },
      { id: 's2', name: 'Morning briefing', watch: false, last: { status: 'complete', at: '2026-12-05T09:00:00Z', conversationId: 'c1' } },
    ],
    rndPrograms: [
      {
        id: 'r1',
        name: 'Chief Mechanic',
        tasks: [{ id: 't1', title: 'Fix cache race', status: 'done', lastAt: '2026-12-05T08:00:00Z' }],
        adoption: { checkedAt: '2026-12-05T08:05:00Z', files: [{ path: 'desktop/cache.mjs', status: 'modified' }] },
      },
    ],
    integrations: {
      mcpServers: [{ id: 'suno', name: 'Suno', enabled: true }],
      mcpStatus: [{ id: 'suno', connected: false, state: 'offline' }],
    },
  });

  assert.equal(strip.silentSkipped, 1);
  assert.ok(!strip.verifiedChanged.some(item => item.title.includes('Hourly quiet watch')));
  assert.ok(strip.verifiedChanged.some(item => item.kind === 'rnd'));
  assert.ok(strip.verifiedChanged.some(item => item.kind === 'schedule' && item.title.includes('Morning briefing')));
  assert.ok(strip.waitingOnYou.some(item => item.kind === 'approval'));
  assert.ok(strip.waitingOnYou.some(item => item.kind === 'question'));
  assert.ok(strip.waitingOnYou.some(item => item.kind === 'health' && item.title.includes('Suno')));
  assert.equal(strip.resume.length, 1);
  assert.equal(strip.resume[0].projectName, 'Exomina');
  assert.equal(strip.resume[0].folder, 'Source');
});

test('Unified Automations combines schedules, folder triggers, work plans, and feature automations', () => {
  const overview = buildAutomationsOverview({
    projects: [{ id: 'p1', name: 'Fantasy' }],
    schedules: [
      { id: 's1', name: 'Daily digest', frequency: 'daily', time: '09:00', enabled: true, projectId: 'p1', last: { status: 'complete' } },
      { id: 's2', name: 'Quiet watch', frequency: 'interval', intervalMinutes: 60, watch: true, enabled: true, last: { status: 'quiet' } },
    ],
    triggers: [
      { id: 'tr1', name: 'Drop folder', folder: 'C:\\Inbox', taskId: 's1', filter: '*.md', enabled: true },
    ],
    triggerSettings: { enabled: true },
    workPlans: [
      { id: 'wp1', title: 'Polish chapter 3', status: 'needs-review', steps: [{ status: 'done' }, { status: 'pending' }], projectId: 'p1' },
    ],
    features: [
      {
        id: 'feat1',
        name: 'Weather Card',
        enabled: true,
        app: { automations: [{ id: 'sync', title: 'Refresh forecast', every: 30 }] },
        hostState: { automations: { sync: { enabled: true } } },
      },
    ],
  });

  assert.equal(overview.counts.total, 5);
  assert.equal(overview.counts.needsAttention, 1);
  assert.equal(overview.counts.quietWatches, 1);
  assert.deepEqual(overview.counts.byKind, { schedule: 2, trigger: 1, plan: 1, feature: 1 });
  // Needs attention sorts first.
  assert.equal(overview.items[0].kind, 'plan');
  assert.equal(overview.items[0].state, 'needs-attention');
  // Destinations accept exomina://library/automations and exomina://automations.
  assert.equal(parseExominaLink('exomina://library/automations')?.destination, 'workbench:automations');
  assert.equal(parseExominaLink('exomina://automations')?.destination, 'workbench:automations');
  assert.equal(parseAppDestination('workbench:automations')?.tab, 'automations');
});

test('Release Pipeline tracks a staged build separately from the running build', () => {
  const installed = { id: 'old-build', version: '0.8.0' };
  const staged = { id: 'abcdef123456', version: '0.8.0' };
  const stages = status => Object.fromEntries(buildReleasePipeline({
    installed, staged, available: true, ...status,
  }).stages.map(stage => [stage.id, stage]));

  const waiting = stages();
  assert.equal(waiting.candidate.detail, 'v0.8.0 · abcdef12');
  assert.equal(waiting.staged.detail, 'abcdef12 ready');
  assert.equal(waiting.installed.status, 'pending');
  assert.equal(waiting.installed.detail, 'Current v0.8.0');
  assert.equal(waiting.verified.status, 'pending');
  assert.equal(waiting.verified.detail, 'After restart');
  assert.equal(stages({ installed: null }).installed.detail, 'Pending apply');
  assert.equal(stages({ lastResult: { status: 'failed', buildId: staged.id } }).installed.status, 'error');
  assert.equal(stages({ lastResult: { status: 'failed', buildId: 'other-build' } }).installed.status, 'pending');
  for (const [status, detail] of [['rolled-back', 'Rolled back safely'], ['recovery-opened', 'After restart']]) {
    const { verified } = stages({ lastResult: { status } });
    assert.equal(verified.status, 'warning');
    assert.equal(verified.detail, detail);
  }
  assert.equal(stages({ inProgress: true }).installed.status, 'active');
  assert.equal(stages({ verifyingStartup: true }).verified.status, 'active');

  const current = stages({ available: false, staged: null });
  assert.equal(current.installed.status, 'done');
  assert.equal(current.installed.detail, 'v0.8.0');
  assert.equal(current.verified.status, 'done');
  assert.equal(current.verified.detail, 'Running clean');
});

test('Automations allows retrying failed schedules and projects real work plan states', () => {
  const { items } = buildAutomationsOverview({
    schedules: [
      { id: 'failed', last: { status: 'failed' } },
      { id: 'missing', projectMissing: true },
      { id: 'recovery', recoveryRequired: true },
      { id: 'running', last: { status: 'running' } },
    ],
    workPlans: [
      { id: 'complete', phase: 'complete' },
      { id: 'accepted', steps: [{ status: 'accepted' }, { accepted: { at: '2026-12-05T14:00:00Z' } }] },
      { id: 'review', phase: 'running', steps: [{ status: 'accepted' }, { status: 'review' }] },
      { id: 'interrupted', steps: [{ status: 'interrupted' }] },
      { id: 'running-phase', phase: 'running' },
      { id: 'running-step', phase: 'idle', steps: [{ status: 'running' }] },
      { id: 'issue', phase: 'complete', issue: 'Needs a decision', reason: 'Fallback' },
      { id: 'stopped', phase: 'paused', stopReason: 'User stopped the plan' },
    ],
  });
  const byId = Object.fromEntries(items.map(item => [item.id, item]));
  assert.equal(byId['schedule:failed'].state, 'needs-attention');
  assert.equal(byId['schedule:failed'].canRun, true);
  for (const id of ['missing', 'recovery', 'running']) {
    assert.equal(byId[`schedule:${id}`].canRun, false, id);
  }
  for (const [id, state] of [
    ['complete', 'completed'], ['accepted', 'completed'], ['review', 'needs-attention'],
    ['interrupted', 'needs-attention'], ['running-phase', 'running'], ['running-step', 'running'],
    ['issue', 'needs-attention'], ['stopped', 'needs-attention'],
  ]) {
    assert.equal(byId[`plan:${id}`].state, state, id);
  }
  assert.equal(byId['plan:complete'].summary, 'Status: complete');
  assert.equal(byId['plan:accepted'].summary, '2/2 steps complete');
  assert.equal(byId['plan:review'].summary, '1/2 steps complete');
  assert.equal(byId['plan:review'].detail, 'Step result ready for your review.');
  assert.equal(byId['plan:interrupted'].detail, 'A step was interrupted or its chat is missing.');
  assert.equal(byId['plan:issue'].detail, 'Needs a decision');
});

test('Morning Strip uses actual completion timestamps and opens approvals without a chat', () => {
  const recent = '2026-12-05T14:00:00Z';
  const old = '2026-12-03T14:00:00Z';
  const strip = buildMorningStrip({
    now: Date.parse('2026-12-05T15:00:00Z'),
    rndPrograms: [
      { id: 'tasks', name: 'Research', tasks: [{ status: 'done' }], adoption: { files: [] } },
      { id: 'files', name: 'Changes', adoption: { files: [{ path: 'example.mjs' }] } },
    ],
    schedules: [
      { id: 'recent', last: { status: 'complete', finishedAt: recent } },
      { id: 'old', last: { status: 'complete', finishedAt: old } },
    ],
    workPlans: [
      { id: 'review', phase: 'running', steps: [{ status: 'review' }] },
      { id: 'issue', phase: 'paused', issue: 'Resolve conflict', reason: 'Fallback' },
      { id: 'stopped', stopReason: 'Stopped' },
      { id: 'legacy-blocked', status: 'blocked', reason: 'Legacy reason' },
      { id: 'accepted', steps: [{ status: 'accepted', accepted: { at: recent } }, { accepted: { at: old } }] },
      { id: 'complete', phase: 'complete', finishedAt: recent },
      { id: 'legacy-done', status: 'completed', updatedAt: recent, finishedAt: old },
      { id: 'old', phase: 'complete', steps: [{ status: 'accepted', accepted: { at: old } }] },
      { id: 'undated', phase: 'complete', steps: [{ status: 'accepted' }] },
    ],
    approvals: [{ id: 'live' }, { id: 'chat', conversationId: 'c1' }],
  });
  const changed = Object.fromEntries(strip.verifiedChanged.map(item => [item.id, item]));
  const waiting = Object.fromEntries(strip.waitingOnYou.map(item => [item.id, item]));
  assert.equal(changed['rnd:adopt:tasks'].title, 'Research: 1 finished task');
  assert.equal(changed['rnd:adopt:files'].title, 'Changes: 1 changed file ready');
  assert.equal(changed['schedule:done:recent'].at, recent);
  assert.ok(!changed['schedule:done:old']);
  for (const id of ['accepted', 'complete', 'legacy-done']) {
    assert.equal(changed[`plan:done:${id}`].at, recent, id);
  }
  assert.ok(!changed['plan:done:old']);
  assert.ok(!changed['plan:done:undated']);
  assert.equal(waiting['plan:blocked:review'].detail, 'Step result ready for your review.');
  assert.equal(waiting['plan:blocked:issue'].detail, 'Resolve conflict');
  assert.equal(waiting['plan:blocked:stopped'].detail, 'Paused waiting for your review.');
  assert.equal(waiting['plan:blocked:legacy-blocked'].detail, 'Legacy reason');
  assert.deepEqual(waiting['approval:live'].action, { type: 'approval', approvalId: 'live', label: 'Review' });
  assert.deepEqual(waiting['approval:chat'].action, { type: 'chat', conversationId: 'c1', label: 'Review' });
});

test('One-Click R&D Adoption Queue detects overlaps, rejects unsafe paths, previews diffs, backs up, and creates local git checkpoints', async t => {
  const root = await temporaryDirectory(t, 'exomina-rnd-adopt-');
  const sourceDir = path.join(root, 'source');
  const candidateDir = path.join(root, 'candidate');
  const backupRoot = path.join(root, 'backups');
  await mkdir(path.join(sourceDir, 'desktop'), { recursive: true });
  await mkdir(path.join(sourceDir, 'test'), { recursive: true });
  await mkdir(path.join(candidateDir, 'desktop'), { recursive: true });
  await mkdir(path.join(candidateDir, 'test'), { recursive: true });

  await writeFile(path.join(sourceDir, 'desktop', 'feature.mjs'), 'export const answer = () => 41;\n', 'utf8');
  await writeFile(path.join(sourceDir, 'test', 'feature.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { answer } from '../desktop/feature.mjs';\ntest('answer', () => assert.equal(answer(), 41));\n", 'utf8');

  // Reproduce a cached clean status for same-length edits with preserved times.
  const stamp = new Date('2025-08-01T12:00:00Z');
  const selected = ['desktop/feature.mjs', 'test/feature.test.mjs'];
  for (const rel of selected) await utimes(path.join(sourceDir, rel), stamp, stamp);
  await git(sourceDir, ['init']);
  await git(sourceDir, ['config', 'core.checkStat', 'minimal']);
  await git(sourceDir, ['config', 'core.autocrlf', 'false']);
  await git(sourceDir, ['config', 'user.name', 'Test User']);
  await git(sourceDir, ['config', 'user.email', 'test@example.invalid']);
  await git(sourceDir, ['add', '-A']);
  await git(sourceDir, ['commit', '-m', 'baseline']);

  // Candidate improves answer to 42 and updates its test.
  await writeFile(path.join(candidateDir, 'desktop', 'feature.mjs'), 'export const answer = () => 42;\n', 'utf8');
  await writeFile(path.join(candidateDir, 'test', 'feature.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { answer } from '../desktop/feature.mjs';\ntest('answer', () => assert.equal(answer(), 42));\n", 'utf8');

  for (const rel of selected) await utimes(path.join(candidateDir, rel), stamp, stamp);

  // Unsafe path rejection
  assert.throws(() => normalizeAdoptionPath('../escape.mjs'), /traversal|Invalid/i);
  assert.throws(() => normalizeAdoptionPath('C:/Windows/win.ini'), /Invalid/i);
  assert.throws(() => normalizeAdoptionPath('.rnd-evidence/log.json'), /bookkeeping/i);

  // Cross-program overlap detection
  const queue = buildAdoptionQueue([
    { id: 'p1', name: 'Mechanic', adoption: { files: [{ path: 'desktop/feature.mjs', status: 'modified' }] }, tasks: [] },
    { id: 'p2', name: 'Scout', adoption: { files: [{ path: 'desktop/feature.mjs', status: 'modified' }] }, tasks: [] },
  ]);
  assert.equal(queue.totalOverlaps, 1);
  assert.deepEqual(queue.units[0].files[0].overlaps, ['Scout']);
  assert.equal(queue.units[0].files[0].recommended, false);

  // Inline diff preview
  const preview = await previewAdoptionDiff({
    workspace: candidateDir,
    sourceFolder: sourceDir,
    filePath: 'desktop/feature.mjs',
  });
  assert.equal(preview.status, 'modified');
  assert.equal(preview.added, 1);
  assert.equal(preview.removed, 1);
  assert.ok(preview.lines.some(l => l.type === 'add' && l.text.includes('42')));
  assert.ok(preview.lines.some(l => l.type === 'remove' && l.text.includes('41')));

  // Add an unrelated dirty file in sourceDir; scoped adoption commit must NOT sweep it in!
  await writeFile(path.join(sourceDir, 'unrelated-work.txt'), 'keep unstaged\n', 'utf8');

  // Adopt with backup, scoped local git checkpoint, and targeted test qualification
  const receipt = await adoptSelectedFiles({
    workspace: candidateDir,
    sourceFolder: sourceDir,
    files: ['desktop/feature.mjs', 'test/feature.test.mjs'],
    programName: 'Mechanic',
    backupRoot,
    runTests: true,
    createGitCheckpoints: true,
  });

  assert.equal(receipt.adopted.length, 2);
  assert.ok(receipt.beforeCommit);
  assert.ok(receipt.afterCommit);
  assert.notEqual(receipt.beforeCommit, receipt.afterCommit);
  assert.equal(receipt.afterCheckpointCreated, true);
  for (const rel of selected) {
    assert.equal(await git(sourceDir, ['show', 'HEAD:' + rel]), (await readFile(path.join(candidateDir, rel), 'utf8')).trim());
  }
  assert.equal(receipt.testResult.ran, true);
  assert.equal(receipt.testResult.passed, true);

  const updatedContent = await readFile(path.join(sourceDir, 'desktop', 'feature.mjs'), 'utf8');
  assert.match(updatedContent, /42/);
  const backedUp = await readFile(path.join(receipt.backupDir, 'files', 'desktop', 'feature.mjs'), 'utf8');
  assert.match(backedUp, /41/);
  const log = await git(sourceDir, ['log', '--oneline', '-n', '2']);
  assert.match(log, /rnd: adopt 2 files from Mechanic/);
  const committedFiles = await git(sourceDir, ['show', '--name-only', '--pretty=format:', 'HEAD']);
  assert.doesNotMatch(committedFiles, /unrelated-work\.txt/);
  const statusAfter = await git(sourceDir, ['status', '--porcelain']);
  assert.match(statusAfter, /unrelated-work\.txt/);
});

test('Inline Annotate & Revise formats text spans and image bounding boxes and computes before/after diff', () => {
  assert.deepEqual(normalizeImageBox({ x: -5, y: 12.4, w: 40.6, h: 200 }), { x: 0, y: 12, w: 41, h: 88 });

  const prompt = formatRevisionPrompt([
    { kind: 'text', quote: 'The tower rose ten kilometers.', note: 'Lower the height so it feels grounded.' },
    { kind: 'image', label: 'Image 1', imageId: 'abcdef1234567890', box: { x: 10, y: 20, w: 30, h: 25 }, note: 'Soften the glare on the wet street.' },
  ]);
  assert.match(prompt, /these 2 inline notes/);
  assert.match(prompt, /On "The tower rose ten kilometers\.": Lower the height/);
  assert.match(prompt, /\[Image 1 \(abcdef1234\), region x=10% y=20% w=30% h=25%\] Soften the glare/);

  const diff = computeInlineDiff('Line one\nOld line two\nLine three', 'Line one\nNew line two\nLine three\nLine four');
  assert.equal(diff.changed, true);
  assert.equal(diff.removed, 1);
  assert.equal(diff.added, 2);
});

test('Context Metrics records bounded breakdown without leaking prompt text, and Smart Routing routes quick lookups across connected providers', () => {
  const message = {};
  const recorded = recordContextMetrics(message, {
    prompt: 'System prompt\nUser question',
    provider: 'antigravity',
    lane: 'tools',
    breakdown: { chatBytes: 4000, memoryBytes: 1200, toolsBytes: 3500, attachmentsBytes: 0, systemBytes: 800, maxBytes: 200000 },
  });
  const view = contextMetricsView(recorded);
  assert.equal(view.snapshots[0].breakdown.chatBytes, 4000);
  assert.equal(view.snapshots[0].breakdown.toolsBytes, 3500);
  assert.equal(view.snapshots[0].breakdown.maxBytes, 200000);
  assert.doesNotMatch(JSON.stringify(view), /System prompt|User question|token|cost|hash|saved/);

  // Smart routing disabled -> keeps flagship
  const connections = [
    { id: 'antigravity', connected: true, available: true },
    { id: 'codex', connected: true, available: true },
    { id: 'claude', connected: true, available: true },
  ];
  const providerModels = {
    antigravity: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon' }],
    codex: [{ id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra' }, { id: 'gpt-6-luna', label: 'GPT-6-Luna', efforts: [{ id: 'low' }, { id: 'high' }] }],
    claude: [{ id: 'opus', label: 'Opus 5.5' }, { id: 'haiku', label: 'Haiku 5.5' }],
  };
  const flagship = { provider: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' };

  assert.equal(chooseSmartRoute({ enabled: false, text: 'What is the capital of Saxony?', current: flagship, connections, providerModels }).routed, false);

  // Quick lookup enabled -> routes cross-provider to light model (codex / gpt-6-luna)
  const routed = chooseSmartRoute({
    enabled: true,
    text: 'What is the capital of Saxony?',
    lane: 'chat',
    current: flagship,
    connections,
    providerModels,
  });
  assert.equal(routed.routed, true);
  assert.equal(routed.target.provider, 'codex');
  assert.equal(routed.target.model, 'gpt-6-luna');
  assert.equal(routed.target.effort, 'low');

  // Project blocks codex -> routes cross-provider to claude haiku instead
  const blockCodex = chooseSmartRoute({
    enabled: true,
    text: 'Summarize what an AST is in two sentences.',
    lane: 'chat',
    current: flagship,
    connections,
    providerModels,
    allowProvider: id => id !== 'codex',
  });
  assert.equal(blockCodex.routed, true);
  assert.equal(blockCodex.target.provider, 'claude');
  assert.equal(blockCodex.target.model, 'haiku');

  // Complex or coding prompt -> keeps flagship!
  assert.equal(isSimpleLookupTurn({ text: 'Refactor desktop/main.mjs and audit the permissions flow' }), false);
  const complex = chooseSmartRoute({
    enabled: true,
    text: 'Refactor desktop/main.mjs and audit the permissions flow',
    lane: 'chat',
    current: flagship,
    connections,
    providerModels,
  });
  assert.equal(complex.routed, false);
  assert.deepEqual(complex.target, flagship);
});

test('Wave 3 IPC handler serves home.morningStrip and automations.overview cleanly', async () => {
  assert.ok(WAVE3_IPC_METHODS.has('home.morningStrip'));
  assert.ok(WAVE3_IPC_METHODS.has('automations.overview'));
  assert.ok(WAVE3_IPC_METHODS.has('rnd.adoption.apply'));

  const plans = [{ id: 'real-plan', phase: 'running', steps: [{ status: 'review' }] }];
  const strip = await handleWave3Ipc('home.morningStrip', {}, {
    store: { state: { conversations: [], settings: { externalMcpServers: [] } } },
    workbench: { view: () => ({ schedules: [], workflowRuns: [], projects: [] }) },
    workPlans: { view: () => plans },
    rnd: { view: () => ({ programs: [] }) },
    updater: { status: async () => ({ supported: true, installed: { id: 'b1', version: '0.8.0' }, available: false }) },
    approvals: new Map(),
    active: new Map(),
    external: { status: [] },
  });
  assert.ok(Array.isArray(strip.pipeline.stages));
  assert.equal(strip.pipeline.stages.length, 5);
  assert.deepEqual(strip.healthIssues, []);
  assert.equal(strip.waitingOnYou[0]?.id, 'plan:blocked:real-plan');

  const calls = [];
  const hostState = { automations: { sync: { enabled: true } } };
  const deps = {
    workPlans: { view: () => plans },
    featurePackages: { view: async () => [{ id: 'feature', enabled: true, app: { automations: [{ id: 'sync' }] } }] },
    featureSandbox: {
      hostView: async id => {
        calls.push(id);
        return hostState;
      },
      view: async () => null,
    },
  };
  const overview = await handleWave3Ipc('automations.overview', {}, deps);
  assert.deepEqual(calls, ['feature']);
  assert.deepEqual(overview.workPlans, plans);
  assert.equal(overview.items.find(item => item.kind === 'plan')?.state, 'needs-attention');
  assert.deepEqual(overview.features[0].hostState, hostState);
  assert.equal(overview.items.find(item => item.kind === 'feature')?.state, 'active');

  const legacy = await handleWave3Ipc('automations.overview', {}, {
    ...deps,
    workPlans: { view: () => ({ plans }) },
    featureSandbox: { view: async () => hostState },
  });
  assert.deepEqual(legacy.workPlans, plans);
  assert.equal(legacy.items.find(item => item.kind === 'feature')?.enabled, true);
});
