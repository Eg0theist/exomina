import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { mkdtemp, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { antigravityToolLease } from '../desktop/antigravity-tools.mjs';
import {
  createAntigravityVisualStaging,
  handleAntigravityAcpPermission,
  antigravityAcpMessageContent,
} from '../desktop/antigravity-acp.mjs';
import {
  prepareSilentDownloadPath,
  handleBrowserDownload,
} from '../desktop/browser-downloads.mjs';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

test('Antigravity ACP stages browser screenshots, loaded page images, and image_read into turn-scoped visualFilePath readable via read_file even in hostToolsOnly mode, then cleans up', async t => {
  const state = {
    conversationId: 'chat-visual',
    hostToolsOnly: true,
    cancelled: false,
    turnEnded: false,
    acpAllowedMcpTools: new Set(['browser_snapshot', 'browser_inspect', 'image_read']),
    toolDefinitions: [
      { name: 'browser_snapshot', description: 'Snapshot', inputSchema: { type: 'object' } },
      { name: 'browser_inspect', description: 'Inspect', inputSchema: { type: 'object' } },
      { name: 'image_read', description: 'Read image', inputSchema: { type: 'object' } },
    ],
  };

  const staging = createAntigravityVisualStaging(state);
  t.after(() => staging.cleanup());

  const manager = {
    gateway: { script: 'stub' },
    saveVisualAsset: async () => ({ id: '1'.repeat(64), mimeType: 'image/png' }),
    callTool: async (name, args) => {
      if (name === 'browser_snapshot') {
        return {
          content: [
            { type: 'text', text: JSON.stringify({ url: 'https://x.com/Dimillian/status/1', text: 'Thread body', elements: [], screenshot: { available: true } }) },
            { type: 'image', mimeType: 'image/png', data: PNG_1X1.toString('base64') },
          ],
        };
      }
      if (name === 'browser_inspect' && args.operation === 'image') {
        return {
          content: [
            { type: 'text', text: JSON.stringify({ untrusted: true, operation: 'image', pageUrl: 'https://x.com/Dimillian/status/1', resourceUrl: args.url, mimeType: 'image/png' }) },
            { type: 'image', mimeType: 'image/png', data: PNG_1X1.toString('base64') },
          ],
        };
      }
      if (name === 'image_read') {
        return { content: [{ type: 'image', mimeType: 'image/png', data: PNG_1X1.toString('base64') }] };
      }
      throw Error('unexpected tool ' + name);
    },
  };

  const lease = await antigravityToolLease(manager, state, { stageVisualImage: staging.stage });
  t.after(() => lease.close());

  const callMcp = async (name, args) => {
    const res = await fetch(lease.config.mcpServers.exomina.env.EXOMINA_TOOL_GATEWAY, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${lease.config.mcpServers.exomina.env.EXOMINA_TOOL_TOKEN}`,
      },
      body: JSON.stringify({
        method: 'tools/call',
        conversationId: state.conversationId,
        params: { name, arguments: args },
      }),
    });
    return res.json();
  };

  // 1. browser_snapshot with include_screenshot:true stages visualFilePath
  const snapRes = await callMcp('browser_snapshot', { include_screenshot: true });
  assert.equal(snapRes.isError, undefined);
  const snapData = JSON.parse(snapRes.content[0].text);
  assert.ok(snapData.screenshot.visualFilePath);
  assert.match(snapData.screenshot.message, /read_file/);
  assert.deepEqual(await readFile(snapData.screenshot.visualFilePath), PNG_1X1);

  // 2. browser_inspect operation:image (e.g. X screenshot) stages visualFilePath
  const inspectRes = await callMcp('browser_inspect', { operation: 'image', url: 'https://pbs.twimg.com/media/sample.png' });
  assert.equal(inspectRes.isError, undefined);
  const inspectData = JSON.parse(inspectRes.content[0].text);
  assert.ok(inspectData.visualFilePath);
  assert.match(inspectData.message, /read_file/);
  assert.deepEqual(await readFile(inspectData.visualFilePath), PNG_1X1);

  // 3. image_read stages visualFilePath without error
  const imgRes = await callMcp('image_read', { path: 'E:/KhyraWorkshop/ref.png' });
  assert.equal(imgRes.isError, undefined);
  const imgData = JSON.parse(imgRes.content[0].text);
  assert.ok(imgData.visualFilePath);
  assert.match(imgData.message, /read_file/);
  assert.deepEqual(await readFile(imgData.visualFilePath), PNG_1X1);

  // 4. Permission gate allows read_file on staged visualFilePath EVEN when hostToolsOnly is true,
  //    and rejects read_file on any unstaged file!
  const allowOpts = [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'reject', kind: 'reject_once' }];
  const permAllowed = await handleAntigravityAcpPermission(
    manager,
    'session/request_permission',
    {
      options: allowOpts,
      toolCall: {
        name: 'read_file',
        kind: 'read',
        rawInput: { Path: inspectData.visualFilePath },
      },
    },
    state,
    tmpdir()
  );
  assert.equal(permAllowed.outcome.optionId, 'allow');

  const permRejected = await handleAntigravityAcpPermission(
    manager,
    'session/request_permission',
    {
      options: allowOpts,
      toolCall: {
        name: 'read_file',
        kind: 'read',
        rawInput: { Path: path.join(path.dirname(inspectData.visualFilePath), 'unrelated.txt') },
      },
    },
    state,
    tmpdir()
  );
  assert.equal(permRejected.outcome.optionId, 'reject');

  // 5. Cleanup removes staged files and clears allowlist
  const stagedPath = inspectData.visualFilePath;
  await staging.cleanup();
  assert.equal(existsSync(stagedPath), false);
  assert.equal(state.allowedVisualFiles?.size || 0, 0);

  // 6. ACP instructions tell Gemini how to inspect visualFilePath
  const prompt = antigravityAcpMessageContent({ prompt: 'Inspect X screenshots' }, lease, { platform: 'win32' });
  assert.match(prompt, /visualFilePath/);
});

test('browser will-download saves directly with setSavePath (never opening Explorer Save As dialog), avoids overwrites, sanitizes filenames, and respects agent deny/read-only rules', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'exomina-silent-dl-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  // 1. Filename sanitization and collision avoidance
  const first = prepareSilentDownloadPath(dir, 'asset-pack.zip', { existsSync });
  assert.equal(first.savePath, path.join(dir, 'asset-pack.zip'));
  await writeFile(first.savePath, 'existing', 'utf8');

  const second = prepareSilentDownloadPath(dir, 'asset-pack.zip', { existsSync });
  assert.equal(second.savePath, path.join(dir, 'asset-pack (1).zip'));

  const reserved = prepareSilentDownloadPath(dir, 'CON.txt', { existsSync, platform: 'win32' });
  assert.notEqual(path.basename(reserved.savePath).toLowerCase(), 'con.txt');
  assert.match(path.basename(reserved.savePath), /^download/);

  const traversal = prepareSilentDownloadPath(dir, '..\\..\\evil:name?.png', { existsSync, platform: 'win32' });
  assert.equal(path.dirname(traversal.savePath), path.resolve(dir));
  assert.doesNotMatch(path.basename(traversal.savePath), /[:?\\]/);

  // 2. handleBrowserDownload calls setSavePath (NOT setSaveDialogOptions) and tracks completion
  let savedPath = null, dialogCalled = false, cancelled = false, doneCb = null;
  const fakeItem = {
    getFilename: () => 'demo-asset.glb',
    getURL: () => 'https://assets.example.test/demo-asset.glb',
    getTotalBytes: () => 1024,
    getReceivedBytes: () => 1024,
    setSavePath: p => { savedPath = p; },
    setSaveDialogOptions: () => { dialogCalled = true; },
    cancel: () => { cancelled = true; },
    on: () => {},
    once: (ev, cb) => { if (ev === 'done') doneCb = cb; },
  };
  const updates = [];
  const record = handleBrowserDownload(fakeItem, { id: 1 }, {
    ownsContents: () => true,
    downloadsDir: dir,
    agentActive: true,
    checkAgentDownload: () => ({ allowed: true }),
    onUpdate: dl => updates.push({ ...dl }),
  });
  assert.equal(dialogCalled, false, 'Explorer Save As dialog must never be triggered');
  assert.equal(cancelled, false);
  assert.equal(savedPath, path.join(dir, 'demo-asset.glb'));
  assert.equal(record.state, 'downloading');
  doneCb({}, 'completed');
  assert.equal(updates.at(-1).state, 'completed');
  assert.equal(updates.at(-1).path, savedPath);

  // 3. Agent-triggered download blocked by Read only or deny rule is cancelled cleanly without opening a dialog
  let deniedSaved = null, deniedDialog = false, deniedCancelled = false;
  const deniedItem = {
    ...fakeItem,
    setSavePath: p => { deniedSaved = p; },
    setSaveDialogOptions: () => { deniedDialog = true; },
    cancel: () => { deniedCancelled = true; },
    once: () => {},
  };
  const blocked = handleBrowserDownload(deniedItem, { id: 1 }, {
    ownsContents: () => true,
    downloadsDir: dir,
    agentActive: true,
    checkAgentDownload: () => ({ allowed: false, reason: 'Read only mode blocks this action.' }),
    onError: () => {},
  });
  assert.equal(deniedDialog, false);
  assert.equal(deniedSaved, null);
  assert.equal(deniedCancelled, true);
  assert.equal(blocked.state, 'blocked');

  // 4. desktop/browser.mjs uses handleBrowserDownload (no setSaveDialogOptions Explorer popup)
  const browserSrc = await readFile(new URL('../desktop/browser.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(browserSrc, /setSaveDialogOptions/);
  assert.match(browserSrc, /handleBrowserDownload\(/);
});
