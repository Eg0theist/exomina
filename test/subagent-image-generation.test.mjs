import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { readFileSync } from 'node:fs';
import {
  antigravityAcpMessageContent,
  handleAntigravityAcpPermission,
  isAllowedAntigravityNativeImageGen,
} from '../desktop/antigravity-acp.mjs';
import {
  DELEGATE_TOOLS,
  COUNCIL_TOOLS,
  DELEGATE_INSTRUCTIONS,
  delegateDefinition,
  orchestrationInstructions,
} from '../desktop/delegation.mjs';
import { ModelAssist } from '../desktop/model-assist.mjs';
import { ImageSupport } from '../desktop/image-support.mjs';
import { AssetStore } from '../desktop/assets.mjs';
import { WorkspaceTools } from '../desktop/workspace-tools.mjs';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2m0AAAAASUVORK5CYII=',
  'base64'
);

test('delegated workers expose image_generate and image_export while Council stays read-only', () => {
  assert.equal(DELEGATE_TOOLS.has('image_generate'), true);
  assert.equal(DELEGATE_TOOLS.has('image_export'), true);
  assert.equal(DELEGATE_TOOLS.has('image_read'), true);
  assert.equal(DELEGATE_TOOLS.has('image_inspect'), true);

  assert.equal(COUNCIL_TOOLS.has('image_generate'), false);
  assert.equal(COUNCIL_TOOLS.has('image_export'), false);
  assert.equal(COUNCIL_TOOLS.has('image_read'), true);
  assert.equal(COUNCIL_TOOLS.has('image_inspect'), true);

  assert.match(DELEGATE_INSTRUCTIONS, /image-generator|image_generate/i);
  assert.match(delegateDefinition.description, /image/i);
  assert.match(orchestrationInstructions, /image/i);
});

test('Antigravity ACP hostToolsOnly permits built-in image-generator only when captureMedia is enabled, and keeps all other native tools blocked', async () => {
  const approvals = [];
  const manager = {
    platform: 'win32',
    checkPrivatePath: () => ({ blocked: false }),
    approveDetailed: async request => {
      approvals.push(request);
      return { approved: true, scope: 'once' };
    },
  };
  const makeParams = toolCall => ({
    sessionId: 'acp-worker-1',
    toolCall,
    options: [
      { kind: 'allow_once', optionId: 'allow-1' },
      { kind: 'reject_once', optionId: 'reject-1' },
    ],
  });

  // Strict detector: only generate_image or invoke_subagent(TypeName: image-generator)
  assert.equal(
    isAllowedAntigravityNativeImageGen({ name: 'invoke_subagent' }, { TypeName: 'image-generator', Prompt: 'A misty alley' }),
    true
  );
  assert.equal(
    isAllowedAntigravityNativeImageGen({ name: 'generate_image' }, { prompt: 'A misty alley' }),
    true
  );
  assert.equal(
    isAllowedAntigravityNativeImageGen({ name: 'invoke_subagent' }, { TypeName: 'self', Prompt: 'Escape' }),
    false
  );
  assert.equal(
    isAllowedAntigravityNativeImageGen({ name: 'run_command', title: 'image-generator spoof' }, { CommandLine: 'whoami' }),
    false
  );

  // Delegated worker (hostToolsOnly + captureMedia): image-generator allowed via approval with image action
  const delegateState = {
    conversationId: 'helper-neon-1',
    acpSessionId: 'acp-worker-1',
    hostToolsOnly: true,
    captureMedia: true,
    noTools: false,
    cancelled: false,
    loading: false,
    acpAllowedMcpTools: new Set(['workspace_read', 'image_inspect', 'image_export']),
  };
  const allowRes = await handleAntigravityAcpPermission(
    manager,
    'session/request_permission',
    makeParams({
      toolCallId: 'tc-img-1',
      name: 'invoke_subagent',
      kind: 'other',
      title: 'Generate concept art',
      rawInput: { TypeName: 'image-generator', Role: 'Concept Artist', Prompt: 'Two moody Hamburg alleys' },
    }),
    delegateState,
    process.cwd()
  );
  assert.deepEqual(allowRes, { outcome: { outcome: 'selected', optionId: 'allow-1' } });
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].conversationId, 'helper-neon-1');
  assert.equal(approvals[0].action.kind, 'image');
  assert.equal(approvals[0].action.tool, 'antigravity.image_generator');
  assert.match(approvals[0].action.target, /Two moody Hamburg alleys/);

  // Non-image subagents and native shell/file tools remain strictly rejected in delegate hostToolsOnly mode
  const selfSubRes = await handleAntigravityAcpPermission(
    manager,
    'session/request_permission',
    makeParams({
      toolCallId: 'tc-self-1',
      name: 'invoke_subagent',
      kind: 'other',
      rawInput: { TypeName: 'self', Role: 'Helper', Prompt: 'Do work' },
    }),
    delegateState,
    process.cwd()
  );
  assert.deepEqual(selfSubRes, { outcome: { outcome: 'selected', optionId: 'reject-1' } });

  const spoofRes = await handleAntigravityAcpPermission(
    manager,
    'session/request_permission',
    makeParams({
      toolCallId: 'tc-spoof-1',
      name: 'run_command',
      kind: 'execute',
      title: 'image-generator',
      rawInput: { CommandLine: 'dir' },
    }),
    delegateState,
    process.cwd()
  );
  assert.deepEqual(spoofRes, { outcome: { outcome: 'selected', optionId: 'reject-1' } });

  // Council / host-only without captureMedia still rejects image-generator
  const councilState = { ...delegateState, captureMedia: false };
  const councilRes = await handleAntigravityAcpPermission(
    manager,
    'session/request_permission',
    makeParams({
      toolCallId: 'tc-council-img',
      name: 'invoke_subagent',
      kind: 'other',
      rawInput: { TypeName: 'image-generator', Role: 'Artist', Prompt: 'Blocked' },
    }),
    councilState,
    process.cwd()
  );
  assert.deepEqual(councilRes, { outcome: { outcome: 'selected', optionId: 'reject-1' } });
  assert.equal(approvals.length, 1, 'blocked calls must never reach approveDetailed');
});

test('antigravityAcpMessageContent tells delegated workers about built-in image-generator only when captureGeneratedMedia is active', () => {
  const delegatePrompt = antigravityAcpMessageContent(
    { prompt: 'Create two concept frames', hostToolsOnly: true, captureGeneratedMedia: true },
    { toolNames: ['image_inspect', 'image_export'] }
  );
  assert.match(delegatePrompt, /image-generator/i);
  assert.match(delegatePrompt, /invoke_subagent/i);
  assert.match(delegatePrompt, /image_export/i);

  const councilPrompt = antigravityAcpMessageContent(
    { prompt: 'Critique the plan', hostToolsOnly: true, captureGeneratedMedia: true, councilSeat: true },
    { toolNames: ['image_read', 'image_inspect'] }
  );
  assert.doesNotMatch(councilPrompt, /image-generator/i);

  const plainHostOnly = antigravityAcpMessageContent(
    { prompt: 'Read workspace', hostToolsOnly: true },
    { toolNames: ['workspace_read'] }
  );
  assert.doesNotMatch(plainHostOnly, /image-generator/i);
});

test('ModelAssist flushes saved media before returning and includes generatedImageIds in the model_delegate receipt', async () => {
  const run = { message: { id: 'reply-1', attachments: [] } };
  const ready = provider => ({ provider, fetchStatus: 'ready', updatedAt: new Date().toISOString(), windows: [{ id: 'primary', usedPercent: 10 }] });
  let pendingSave = null;
  let flushed = false;
  const savedIds = [];

  let assist;
  assist = new ModelAssist({
    getConnections: () => [{ id: 'antigravity', connected: true }],
    getUsage: () => ({ antigravity: ready('antigravity') }),
    refreshUsage: async () => {},
    getPreferences: () => ({}),
    getModels: () => ({ antigravity: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon' }] }),
    getRun: () => run,
    approve: async () => true,
    save: async () => {},
    emit: () => {},
    delegation: () => ({ enabled: true, auto: true }),
    flushMedia: async parentId => {
      assert.equal(parentId, 'parent');
      if (pendingSave) await pendingSave;
      flushed = true;
    },
    execute: async request => {
      // Simulate async image persistence finishing only when flushMedia drains it.
      pendingSave = new Promise(resolve => setTimeout(() => {
        const fakeId = 'a'.repeat(64);
        savedIds.push(fakeId);
        assist.recordMedia(request.conversationId, { kind: 'image', id: fakeId });
        resolve();
      }, 20));
      return { text: 'STATUS: done\nDID: Generated concept image.' };
    },
  });

  const result = JSON.parse((await assist.call(
    'model_delegate',
    { provider: 'antigravity', model: 'gemini-4-neon', task: 'Generate one concept image' },
    'parent'
  )).content[0].text);

  assert.equal(flushed, true, 'model_delegate must flush generated media before returning to the lead');
  assert.deepEqual(result.generatedImageIds, ['a'.repeat(64)]);
  assert.match(result.notice, /image/i);
});

test('ImageSupport mid-turn flush checks delegated worker provider state via getFlushIds before image_inspect and image_export', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'exomina-delegate-img-'));
  let assets;
  t.after(() => { assets?.close(); return rm(dir, { recursive: true, force: true }); });
  const workspaceDir = path.join(dir, 'workspace');
  const dataDir = path.join(dir, 'data');
  await mkdir(workspaceDir, { recursive: true });
  await mkdir(dataDir, { recursive: true });

  assets = new AssetStore(path.join(dataDir, 'assets'));
  await assets.init();
  const workspaceTools = new WorkspaceTools({
    getSettings: () => ({ workspace: workspaceDir }),
    dataDir,
    approve: async () => true,
  });

  const attachments = [];
  const flushedTargets = [];
  const run = { message: { id: 'reply-1', attachments } };
  let host;
  host = new ImageSupport({
    assets,
    getProviders: () => ({
      flushGeneratedMedia: async targetId => {
        flushedTargets.push(targetId);
        if (targetId === 'helper-worker-1' && attachments.length === 0) {
          host.handle({
            type: 'chat.media.generated',
            provider: 'antigravity',
            conversationId: 'parent',
            mimeType: 'image/png',
            dataBase64: TINY_PNG.toString('base64'),
          });
        }
      },
    }),
    getFlushIds: id => ['helper-worker-1', id],
    getRun: id => (id === 'parent' ? run : null),
    getWorkspace: () => workspaceDir,
    getWorkspaceTools: () => workspaceTools,
    getCurrentAttachments: () => attachments,
    getChatImages: () => attachments,
    isConnected: () => true,
    canReadAsset: (_id, assetId) => attachments.some(item => item.id === assetId),
    approve: async () => true,
    publish: async (_id, attachment) => {
      attachments.push(attachment);
      return true;
    },
  });

  const inspected = JSON.parse((await host.call('image_inspect', { latest: true }, 'parent')).content[0].text);
  assert.equal(inspected.width, 1);
  assert.equal(inspected.height, 1);
  assert.ok(flushedTargets.includes('helper-worker-1'), 'must flush active worker provider media before inspecting');

  const exported = JSON.parse((await host.call('image_export', { latest: true, path: 'out/concept.png' }, 'parent')).content[0].text);
  assert.equal(exported.exported, 'out/concept.png');
  assert.equal(exported.width, 1);
  assert.equal(exported.height, 1);
});

test('delegated worker image_inspect/image_export latest never falls back to the parent lead image and only uses the worker own generated images', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'exomina-delegate-scope-'));
  let assets;
  t.after(() => { assets?.close(); return rm(dir, { recursive: true, force: true }); });
  const workspaceDir = path.join(dir, 'workspace');
  const dataDir = path.join(dir, 'data');
  await mkdir(workspaceDir, { recursive: true });
  await mkdir(dataDir, { recursive: true });

  assets = new AssetStore(path.join(dataDir, 'assets'));
  await assets.init();
  const workspaceTools = new WorkspaceTools({
    getSettings: () => ({ workspace: workspaceDir }),
    dataDir,
    approve: async () => true,
  });

  // Parent lead already generated an image in the same reply
  const leadAsset = await assets.put(TINY_PNG.toString('base64'), { mimeType: 'image/png' });
  const leadAttachment = { ...leadAsset, kind: 'image' };
  const attachments = [leadAttachment];
  const workerAttachments = [];
  const run = { message: { id: 'reply-1', attachments } };

  const ALT_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  );

  let workerGenerated = false;
  let host;
  host = new ImageSupport({
    assets,
    getProviders: () => ({
      flushGeneratedMedia: async targetId => {
        if (targetId === 'helper-neon' && workerGenerated && workerAttachments.length === 0) {
          host.handle(
            {
              type: 'chat.media.generated',
              provider: 'antigravity',
              conversationId: 'parent',
              mimeType: 'image/png',
              dataBase64: ALT_PNG.toString('base64'),
            },
            { onSaved: att => workerAttachments.push(att) }
          );
        }
      },
    }),
    getFlushIds: id => ['helper-neon', id],
    getDelegateScope: () => ({ delegateId: 'helper-neon', attachments: workerAttachments }),
    getRun: id => (id === 'parent' ? run : null),
    getWorkspace: () => workspaceDir,
    getWorkspaceTools: () => workspaceTools,
    getCurrentAttachments: () => attachments,
    getChatImages: () => attachments,
    isConnected: () => true,
    canReadAsset: (_id, assetId) => attachments.some(item => item.id === assetId),
    approve: async () => true,
    publish: async (_id, attachment) => {
      attachments.push(attachment);
      return true;
    },
  });

  // Before the worker has generated anything, latest must NOT return or export the parent lead's image!
  await assert.rejects(
    () => host.call('image_inspect', { latest: true }, 'parent'),
    /delegated worker has not generated/i
  );
  await assert.rejects(
    () => host.call('image_export', { latest: true, path: 'out/neon.png' }, 'parent'),
    /delegated worker has not generated/i
  );

  // Once the worker generates its own distinct RGBA image, latest returns and exports ONLY the worker's image (not the lead's).
  workerGenerated = true;
  const inspected = JSON.parse((await host.call('image_inspect', { latest: true }, 'parent')).content[0].text);
  assert.equal(inspected.hasAlpha, true);
  assert.notEqual(inspected.id, leadAttachment.id);

  const exported = JSON.parse((await host.call('image_export', { latest: true, path: 'out/neon.png' }, 'parent')).content[0].text);
  assert.equal(exported.id, inspected.id);
  assert.notEqual(exported.id, leadAttachment.id);
  assert.equal(exported.hasAlpha, true);
});

test('Antigravity delegate captureMedia allows reference image read_file and read-only manage_subagents list while blocking text read_file and destructive subagent calls', async () => {
  const approvals = [];
  const manager = {
    platform: 'win32',
    checkPrivatePath: () => ({ blocked: false }),
    approveDetailed: async request => {
      approvals.push(request);
      return { approved: true, scope: 'once' };
    },
  };
  const makeParams = toolCall => ({
    sessionId: 'acp-worker-2',
    toolCall,
    options: [
      { kind: 'allow_once', optionId: 'allow-1' },
      { kind: 'reject_once', optionId: 'reject-1' },
    ],
  });
  const state = {
    conversationId: 'helper-neon-2',
    acpSessionId: 'acp-worker-2',
    hostToolsOnly: true,
    captureMedia: true,
    antigravityImageGenUsed: true,
    noTools: false,
    cancelled: false,
    loading: false,
    acpAllowedMcpTools: new Set(['workspace_read', 'image_inspect', 'image_export']),
  };

  // Image reference read_file is allowed through Exomina approval
  const imgRead = await handleAntigravityAcpPermission(
    manager,
    'session/request_permission',
    makeParams({
      toolCallId: 'tc-ref-img',
      name: 'read_file',
      kind: 'read',
      rawInput: { Path: path.join(process.cwd(), '00_khyra_LOCKED_face_R3_1.jpg') },
    }),
    state,
    process.cwd()
  );
  assert.deepEqual(imgRead, { outcome: { outcome: 'selected', optionId: 'allow-1' } });

  // Non-image read_file stays rejected in hostToolsOnly mode
  const txtRead = await handleAntigravityAcpPermission(
    manager,
    'session/request_permission',
    makeParams({
      toolCallId: 'tc-txt',
      name: 'read_file',
      kind: 'read',
      rawInput: { Path: path.join(process.cwd(), 'secret.txt') },
    }),
    state,
    process.cwd()
  );
  assert.deepEqual(txtRead, { outcome: { outcome: 'selected', optionId: 'reject-1' } });

  // manage_subagents list is allowed after image-generator was invoked; kill_all is rejected
  const listRes = await handleAntigravityAcpPermission(
    manager,
    'session/request_permission',
    makeParams({
      toolCallId: 'tc-list',
      name: 'manage_subagents',
      kind: 'other',
      rawInput: { Action: 'list' },
    }),
    state,
    process.cwd()
  );
  assert.deepEqual(listRes, { outcome: { outcome: 'selected', optionId: 'allow-1' } });

  const killRes = await handleAntigravityAcpPermission(
    manager,
    'session/request_permission',
    makeParams({
      toolCallId: 'tc-kill',
      name: 'manage_subagents',
      kind: 'other',
      rawInput: { Action: 'kill_all' },
    }),
    state,
    process.cwd()
  );
  assert.deepEqual(killRes, { outcome: { outcome: 'selected', optionId: 'reject-1' } });
});

test('main.mjs and providers.mjs wire delegate approval routing, delegate image scoping, Codex native image_generation, and read-only/R&D guards', () => {
  const mainSource = readFileSync(path.join(process.cwd(), 'desktop', 'main.mjs'), 'utf8');
  const providersSource = readFileSync(path.join(process.cwd(), 'desktop', 'providers.mjs'), 'utf8');

  // requestApproval routes delegated worker conversation IDs to their parent chat
  assert.match(mainSource, /assist\?\.parent\(request\.conversationId\)/);
  // ModelAssist receives flushMedia wired to imageSupport.flush
  assert.match(mainSource, /flushMedia\s*:/);
  // ImageSupport isolates delegated worker latest/index lookups to the worker's own generated images
  assert.match(mainSource, /getDelegateScope\s*:/);
  // Reply attachment cap is raised past 20, tracks overflowMedia for inspect/export, and tags delegateId on worker media
  assert.match(mainSource, /MAX_REPLY_ATTACHMENTS\s*=\s*64/);
  assert.match(mainSource, /overflowMedia/);
  assert.match(mainSource, /delegateId\s*:\s*event\.conversationId/);
  // Codex hostToolsOnly preserves native image_generation when captureGeneratedMedia is true
  assert.match(providersSource, /captureGeneratedMedia/);
});

test('delegated worker can inspect and export its generated image even when the parent reply inline attachment shelf is full', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'exomina-delegate-overflow-'));
  let assets;
  t.after(() => { assets?.close(); return rm(dir, { recursive: true, force: true }); });
  const workspaceDir = path.join(dir, 'workspace');
  const dataDir = path.join(dir, 'data');
  await mkdir(workspaceDir, { recursive: true });
  await mkdir(dataDir, { recursive: true });

  assets = new AssetStore(path.join(dataDir, 'assets'));
  await assets.init();
  const workspaceTools = new WorkspaceTools({
    getSettings: () => ({ workspace: workspaceDir }),
    dataDir,
    approve: async () => true,
  });

  // Simulate a parent reply whose inline attachment shelf is already full (e.g. 64 items)
  const attachments = Array.from({ length: 64 }, (_, i) => ({
    kind: 'image',
    id: i.toString(16).padStart(64, '0'),
  }));
  const overflowMedia = [];
  const workerAttachments = [];
  const run = { message: { id: 'reply-full', attachments }, overflowMedia };

  let host;
  host = new ImageSupport({
    assets,
    getProviders: () => ({
      flushGeneratedMedia: async targetId => {
        if (targetId === 'helper-wardrobe' && workerAttachments.length === 0) {
          host.handle(
            {
              type: 'chat.media.generated',
              provider: 'antigravity',
              conversationId: 'parent',
              mimeType: 'image/png',
              dataBase64: TINY_PNG.toString('base64'),
            },
            { delegateId: 'helper-wardrobe', onSaved: att => workerAttachments.push(att) }
          );
        }
      },
    }),
    getFlushIds: () => ['helper-wardrobe'],
    getDelegateScope: () => ({ delegateId: 'helper-wardrobe', attachments: workerAttachments }),
    getRun: id => (id === 'parent' ? run : null),
    getWorkspace: () => workspaceDir,
    getWorkspaceTools: () => workspaceTools,
    getCurrentAttachments: () => [...attachments, ...overflowMedia],
    getChatImages: () => attachments,
    isConnected: () => true,
    canReadAsset: (_id, assetId) =>
      attachments.some(item => item.id === assetId) || overflowMedia.some(item => item.id === assetId),
    approve: async () => true,
    publish: async (_id, attachment) => {
      if (attachments.length >= 64) {
        overflowMedia.push(attachment);
        return { attached: false, shelfFull: true, limit: 64 };
      }
      attachments.push(attachment);
      return true;
    },
  });

  const inspected = JSON.parse((await host.call('image_inspect', { latest: true }, 'parent')).content[0].text);
  assert.equal(inspected.width, 1);
  assert.equal(inspected.height, 1);
  assert.equal(attachments.length, 64, 'inline shelf stays capped at 64');
  assert.equal(overflowMedia.length, 1, 'overflow image recorded for reply access');
  assert.equal(workerAttachments.length, 1, 'worker media list still recorded the generated image');

  const exported = JSON.parse((await host.call('image_export', { latest: true, path: 'Refs/CastWardrobe50.png' }, 'parent')).content[0].text);
  assert.equal(exported.exported, 'Refs/CastWardrobe50.png');
  assert.equal(exported.id, inspected.id);
});

test('delegated worker media failures preserve the real reason across export and follow-up inspect without poisoning sibling workers or parent', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'exomina-delegate-err-'));
  let assets;
  t.after(() => { assets?.close(); return rm(dir, { recursive: true, force: true }); });
  const workspaceDir = path.join(dir, 'workspace');
  const dataDir = path.join(dir, 'data');
  await mkdir(workspaceDir, { recursive: true });
  await mkdir(dataDir, { recursive: true });

  assets = new AssetStore(path.join(dataDir, 'assets'));
  await assets.init();
  const workspaceTools = new WorkspaceTools({
    getSettings: () => ({ workspace: workspaceDir }),
    dataDir,
    approve: async () => true,
  });

  const attachments = [];
  const workerAMedia = [];
  const workerBMedia = [];
  const run = { message: { id: 'reply-err', attachments } };
  let activeDelegate = 'helper-a';

  let host;
  host = new ImageSupport({
    assets,
    getProviders: () => ({ flushGeneratedMedia: async () => {} }),
    getFlushIds: () => [activeDelegate],
    getDelegateScope: () => activeDelegate
      ? { delegateId: activeDelegate, attachments: activeDelegate === 'helper-a' ? workerAMedia : workerBMedia }
      : null,
    getRun: id => (id === 'parent' ? run : null),
    getWorkspace: () => workspaceDir,
    getWorkspaceTools: () => workspaceTools,
    getCurrentAttachments: () => attachments,
    getChatImages: () => attachments,
    isConnected: () => true,
    canReadAsset: (_id, assetId) => attachments.some(item => item.id === assetId),
    approve: async () => true,
    publish: async (_id, attachment) => {
      if (activeDelegate === 'helper-a') {
        throw Object.assign(Error('Custom policy rejected worker A attachment.'), { expose: true });
      }
      attachments.push(attachment);
      return true;
    },
  });

  // Worker A fails to publish its generated image
  host.handle(
    { type: 'chat.media.generated', provider: 'antigravity', conversationId: 'parent', mimeType: 'image/png', dataBase64: TINY_PNG.toString('base64') },
    { delegateId: 'helper-a', onSaved: att => workerAMedia.push(att) }
  );

  // First call (image_export) reports the real exposed failure reason
  await assert.rejects(
    () => host.call('image_export', { latest: true, path: 'out/a.png' }, 'parent'),
    /Custom policy rejected worker A attachment/
  );
  // Follow-up call (image_inspect) still reports the save failure instead of falsely claiming no image was generated
  await assert.rejects(
    () => host.call('image_inspect', { latest: true }, 'parent'),
    /could not be saved.*Custom policy rejected worker A attachment/i
  );

  // Sibling Worker B and parent are unaffected by Worker A's failure
  activeDelegate = 'helper-b';
  host.handle(
    { type: 'chat.media.generated', provider: 'antigravity', conversationId: 'parent', mimeType: 'image/png', dataBase64: TINY_PNG.toString('base64') },
    { delegateId: 'helper-b', onSaved: att => workerBMedia.push(att) }
  );
  const bInspected = JSON.parse((await host.call('image_inspect', { latest: true }, 'parent')).content[0].text);
  assert.equal(bInspected.width, 1);

  activeDelegate = null;
  await host.finish('parent');
});

test('long-running model_delegate checkpoints before client MCP timeouts and completes via model_delegate_wait without cancelling the worker', async () => {
  const run = { message: { id: 'reply-long', attachments: [] } };
  const ready = provider => ({ provider, fetchStatus: 'ready', updatedAt: new Date().toISOString(), windows: [{ id: 'primary', usedPercent: 10 }] });
  let releaseWorker;
  let workerCancelled = false;
  let workerId = null;

  const assist = new ModelAssist({
    getConnections: () => [{ id: 'codex', connected: true }],
    getUsage: () => ({ codex: ready('codex') }),
    refreshUsage: async () => {},
    getPreferences: () => ({}),
    getModels: () => ({ codex: [{ id: 'gpt-6.3-astra', label: 'Astra 6.3' }] }),
    getRun: id => (id === 'parent' ? run : null),
    approve: async () => true,
    save: async () => {},
    emit: () => {},
    delegation: () => ({ enabled: true, auto: true }),
    checkpointMs: 35,
    execute: async request => {
      workerId = request.conversationId;
      await new Promise(resolve => { releaseWorker = resolve; });
      if (workerCancelled) throw Error('Cancelled');
      return { text: 'STATUS: done\nDID: Built weapons and proof renders.' };
    },
  });

  // model_delegate_wait must be exposed in definitions when delegation is enabled (and never in DELEGATE_TOOLS)
  assert.ok(assist.definitions.some(def => def.name === 'model_delegate_wait'));
  assert.equal(DELEGATE_TOOLS.has('model_delegate_wait'), false);

  // First call returns a live status:"running" checkpoint well before client 3-minute MCP timeouts
  const first = JSON.parse((await assist.call(
    'model_delegate',
    { provider: 'codex', model: 'gpt-6.3-astra', task: 'Build weapons and renders' },
    'parent'
  )).content[0].text);
  assert.equal(first.status, 'running');
  assert.equal(first.task_id, workerId);
  assert.match(first.notice, /model_delegate_wait/);

  // Wrong chat cannot wait on another chat's task_id
  await assert.rejects(
    () => assist.call('model_delegate_wait', { task_id: first.task_id }, 'other'),
    /stopped|No running/i
  );

  // Waiting once more while still running returns another checkpoint without error
  const second = JSON.parse((await assist.call(
    'model_delegate_wait',
    { task_id: first.task_id },
    'parent'
  )).content[0].text);
  assert.equal(second.status, 'running');
  assert.equal(second.task_id, workerId);

  // Let the worker finish and collect its full report via model_delegate_wait
  setTimeout(() => releaseWorker(), 10);
  const done = JSON.parse((await assist.call(
    'model_delegate_wait',
    { task_id: first.task_id },
    'parent'
  )).content[0].text);
  assert.match(done.text, /Built weapons and proof renders/);
  assert.equal(done.provider, 'codex');

  // Once collected, the task_id is cleaned up
  await assert.rejects(
    () => assist.call('model_delegate_wait', { task_id: first.task_id }, 'parent'),
    /No running/i
  );
});
