import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceTools } from '../desktop/workspace-tools.mjs';
import { fitAntigravityCall, fitAntigravityDefinition, fitAntigravityResult, ANTIGRAVITY_RESULT_BUDGET, ANTIGRAVITY_TOOL_DEF_BUDGET } from '../desktop/antigravity-results.mjs';
import { WORKSPACE_INLINE_BYTES } from '../desktop/workspace-text-result.mjs';
import { ModelAssist } from '../desktop/model-assist.mjs';
import { delegateDefinition, delegatePrompt, orchestrationInstructions, DELEGATE_INSTRUCTIONS } from '../desktop/delegation.mjs';

async function workspaceFixture(t, { approve = async () => true, outsideReadMode = () => 'none' } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'exomina-shell-cap-test-'));
  const dataDir = path.join(root, 'private-data');
  const workspace = path.join(root, 'workspace');
  const logBase = path.join(root, 'os-temp');
  await mkdir(dataDir, { recursive: true });
  await mkdir(workspace, { recursive: true });
  await mkdir(logBase, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  const tools = new WorkspaceTools({
    dataDir,
    shellLogBaseDir: logBase,
    getSettings: () => ({ workspace }),
    approve,
    outsideReadMode,
  });
  t.after(() => tools.close());
  return { root, dataDir, workspace, logBase, tools };
}

test('oversized workspace_shell output keeps head and tail intact inside inline budget and saves a workspace_read-accessible log file outside Private and outside the workspace', async t => {
  const { tools, workspace, dataDir, logBase } = await workspaceFixture(t);
  const cmd = "Write-Output 'HEAD_BANNER_START'; 1..500 | ForEach-Object { Write-Output ('MIDDLE_NOISE_LINE_' + $_.ToString('D4') + '_' + ('x' * 70)) }; Write-Output 'TAIL_FAILURE_SUMMARY: 2 failed, 498 passed'";
  const args = { command: cmd, timeoutSeconds: 20 };
  Object.defineProperty(args, WORKSPACE_INLINE_BYTES, { value: ANTIGRAVITY_RESULT_BUDGET });

  const rawResult = await tools.call('workspace_shell', args, 'chat-a');
  const serialized = rawResult.content[0].text;
  assert.ok(Buffer.byteLength(serialized, 'utf8') <= ANTIGRAVITY_RESULT_BUDGET, `expected <= ${ANTIGRAVITY_RESULT_BUDGET} bytes, got ${Buffer.byteLength(serialized, 'utf8')}`);

  const parsed = JSON.parse(serialized);
  assert.equal(parsed.exitCode, 0);
  assert.equal(parsed.outputCompacted, true);
  assert.ok(parsed.totalOutputChars > 35000);
  assert.ok(parsed.totalOutputLines >= 500);
  assert.ok(parsed.omittedChars > 20000);
  assert.ok(parsed.output.includes('HEAD_BANNER_START'), 'head banner must survive compaction');
  assert.ok(parsed.output.includes('TAIL_FAILURE_SUMMARY: 2 failed, 498 passed'), 'tail failure summary must survive compaction');
  assert.equal(typeof parsed.outputLogPath, 'string');
  assert.ok(parsed.outputLogPath.toLowerCase().startsWith(logBase.toLowerCase()), 'log file must live in non-private temp folder');
  assert.ok(!parsed.outputLogPath.toLowerCase().startsWith(dataDir.toLowerCase()), 'log file must stay outside Private dataDir');
  assert.ok(!parsed.outputLogPath.toLowerCase().startsWith(workspace.toLowerCase()), 'log file must not pollute workspace/git tree');

  // The full log is readable via workspace_read (both startLine/endLine and find) for the same chat even when outsideReadMode is 'none'.
  const fullOnDisk = await readFile(parsed.outputLogPath, 'utf8');
  assert.ok(fullOnDisk.includes('MIDDLE_NOISE_LINE_0250_'));

  const middleSlice = JSON.parse((await tools.call('workspace_read', { path: parsed.outputLogPath, startLine: 249, endLine: 253 }, 'chat-a')).content[0].text);
  assert.ok(middleSlice.text.includes('MIDDLE_NOISE_LINE_0250_'), 'workspace_read startLine/endLine must read omitted middle lines');

  const found = JSON.parse((await tools.call('workspace_read', { path: parsed.outputLogPath, find: 'MIDDLE_NOISE_LINE_0250_', limit: 64000 }, 'chat-a')).content[0].text);
  assert.ok(found.matches.length >= 1, 'workspace_read find must locate omitted middle lines in the saved log');

  // Another conversation cannot read chat-a's shell log when outsideReadMode is 'none'.
  await assert.rejects(
    tools.call('workspace_read', { path: parsed.outputLogPath, startLine: 1, endLine: 5 }, 'chat-b'),
    /outside/i,
  );

  // Writing to a shell log path is always refused.
  await assert.rejects(
    tools.call('workspace_write', { path: parsed.outputLogPath, text: 'tampered' }, 'chat-a'),
    /outside/i,
  );
});

test('formatShellResult handles multi-byte UTF-8 and heavy JSON escaping inside strict byte ceilings, and shell log store evicts oldest logs', async t => {
  const { formatShellResult, createShellLogStore } = await import('../desktop/shell-output.mjs');
  const heavy = {
    exitCode: 1,
    signal: null,
    output: 'KOPF_ÄÖÜ\n' + 'pfad\\mit\\"quotes\\"\\und\\äöü\n'.repeat(1500) + 'ENDE_FEHLER_ÄÖÜ',
    timedOut: false,
    truncated: false,
    cancelled: false,
  };
  const compacted = formatShellResult(heavy, { inlineBytes: 4096, outputLogPath: 'C:\\Temp\\exomina-shell-logs-x\\cmd-0001.log' });
  const wire = JSON.stringify(compacted);
  assert.ok(Buffer.byteLength(wire, 'utf8') <= 4096);
  assert.equal(compacted.outputCompacted, true);
  assert.ok(compacted.output.includes('KOPF_ÄÖÜ'));
  assert.ok(compacted.output.includes('ENDE_FEHLER_ÄÖÜ'));
  assert.equal(compacted.output.includes('\uFFFD'), false);

  const root = await mkdtemp(path.join(os.tmpdir(), 'exomina-log-ring-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createShellLogStore({ baseDir: root, maxLogs: 2 });
  t.after(() => store.close());
  const p1 = await store.save('first', 'c1');
  const p2 = await store.save('second', 'c1');
  const p3 = await store.save('third', 'c1');
  assert.equal(store.isAllowed(p1, 'c1'), false, 'oldest log must be evicted past maxLogs');
  assert.equal(store.isAllowed(p2, 'c1'), true);
  assert.equal(store.isAllowed(p3, 'c1'), true);
  assert.equal(store.isAllowed(p3, 'c2'), false);
});

test('fitAntigravityCall propagates inline byte budget for workspace_shell and fitAntigravityResult preserves JSON head+tail on oversized shell JSON', () => {
  const shellTool = { name: 'workspace_shell', inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } };
  const fittedCall = fitAntigravityCall(shellTool, { command: 'npm test' });
  assert.equal(fittedCall.args[WORKSPACE_INLINE_BYTES], ANTIGRAVITY_RESULT_BUDGET);

  const bigJson = {
    exitCode: 1,
    signal: null,
    output: 'START_MARKER\n' + 'middle log line '.repeat(2000) + '\nEND_FAILURE_MARKER: AssertionError',
    timedOut: false,
    truncated: false,
    cancelled: false,
  };
  const fitted = fitAntigravityResult('workspace_shell', { content: [{ type: 'text', text: JSON.stringify(bigJson) }] });
  assert.ok(Buffer.byteLength(fitted.content[0].text, 'utf8') <= ANTIGRAVITY_RESULT_BUDGET);
  const parsed = JSON.parse(fitted.content[0].text);
  assert.equal(parsed.exitCode, 1);
  assert.equal(parsed.outputCompacted, true);
  assert.ok(parsed.output.includes('START_MARKER'));
  assert.ok(parsed.output.includes('END_FAILURE_MARKER: AssertionError'));
});

test('model_delegate supports host-preloaded files slices, enforces limits, includes them in prompt and ask-first approvals, and keeps Antigravity schema compact', async () => {
  const fittedDef = fitAntigravityDefinition(delegateDefinition);
  assert.ok(Buffer.byteLength(JSON.stringify(fittedDef), 'utf8') <= ANTIGRAVITY_TOOL_DEF_BUDGET);
  assert.ok('files' in fittedDef.inputSchema.properties, 'files property must survive Antigravity schema compaction');
  assert.match(orchestrationInstructions, /files/);
  assert.match(DELEGATE_INSTRUCTIONS, /preloaded/i);

  const run = { message: {} };
  const ready = provider => ({ provider, fetchStatus: 'ready', updatedAt: new Date().toISOString(), windows: [{ id: 'primary', usedPercent: 10 }] });
  const requests = [];
  const approvals = [];
  const readCalls = [];

  const assist = new ModelAssist({
    getConnections: () => [{ id: 'codex', connected: true }],
    getUsage: () => ({ codex: ready('codex') }),
    refreshUsage: async () => {},
    getPreferences: () => ({}),
    getModels: () => ({ codex: [{ id: 'gpt-6.1-sol' }] }),
    getRun: () => run,
    approve: async req => { approvals.push(req); return true; },
    save: async () => {},
    delegation: () => ({ enabled: true, auto: false }),
    readFiles: async (files, id) => {
      readCalls.push({ files, id });
      return [{
        path: 'desktop/sample.mjs',
        startLine: 10,
        endLine: 12,
        totalLines: 40,
        sha256: 'a'.repeat(64),
        text: 'export const x = 1;\nexport const y = 2;\nexport const z = 3;',
        nextStartLine: 13,
      }];
    },
    execute: async request => {
      requests.push(request);
      return { text: 'STATUS: done\nDID: updated\nEVIDENCE: ok\nOPEN: nothing' };
    },
  });

  const response = JSON.parse((await assist.call('model_delegate', {
    task: 'Update x to 2',
    files: [{ path: 'desktop/sample.mjs', startLine: 10, endLine: 12 }],
    done_when: 'Tests pass',
  }, 'parent-chat')).content[0].text);

  assert.equal(readCalls.length, 1);
  assert.deepEqual(readCalls[0].files, [{ path: 'desktop/sample.mjs', startLine: 10, endLine: 12 }]);
  assert.equal(approvals.length, 1);
  assert.match(approvals[0].detail, /desktop\/sample\.mjs/);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].files.length, 1);
  assert.equal(response.preloadedFiles, 1);

  const prompt = delegatePrompt({
    task: requests[0].task,
    context: requests[0].context,
    files: requests[0].files,
    doneWhen: requests[0].doneWhen,
  });
  assert.ok(prompt.includes('desktop/sample.mjs'));
  assert.ok(prompt.includes('lines 10-12 of 40'));
  assert.ok(prompt.includes('export const x = 1;'));
  assert.ok(prompt.indexOf('export const x = 1;') < prompt.indexOf('Task:\nUpdate x to 2'));

  // Validation rejects bad ranges and too many files.
  await assert.rejects(
    assist.call('model_delegate', { task: 'x', files: [{ path: 'a.js', startLine: 20, endLine: 10 }] }, 'parent-chat'),
    /endLine/i,
  );
  await assert.rejects(
    assist.call('model_delegate', { task: 'x', files: Array.from({ length: 9 }, (_, i) => ({ path: `f${i}.js` })) }, 'parent-chat'),
    /files|8/i,
  );
});
