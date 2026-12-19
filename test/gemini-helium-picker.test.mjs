import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import {
  AntigravityProvider,
  parseAntigravityModels,
  groupAntigravityModels,
  antigravityModelSlug,
  resolveAcpModelSelection,
} from '../desktop/provider-antigravity.mjs';
import { ModelChoiceCheck } from '../desktop/model-choice-check.mjs';
import { modelTier, chooseBackgroundModel } from '../desktop/model-tiers.mjs';
import { modelTaskRole, modelTaskChoice } from '../desktop/model-choice-guide.mjs';
import { orchestratorModel } from '../desktop/delegation.mjs';
import { usageBlocksSelection } from '../desktop/model-preferences.mjs';
import { createPrivatePathGuard } from '../desktop/private-path-guard.mjs';

const AGY_160_LISTING = [
  'gemini-4-neon-high\tGemini 4 Neon (High)',
  'gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)',
  'gemini-4-neon-medium\tGemini 4 Neon (Medium)',
  'gemini-4-neon-low\tGemini 4 Neon (Low)',
  'gemini-4-carbon-medium\tGemini 4 Carbon (Medium)',
  'gemini-4-carbon-high\tGemini 4 Carbon (High)',
  'gemini-4-carbon-low\tGemini 4 Carbon (Low)',
  'gemini-helium-high\tGemini Helium (High)',
  'gemini-helium-xhigh\tGemini Helium (XHigh)',
  'gemini-helium-medium\tGemini Helium (Medium)',
  'gemini-helium-low\tGemini Helium (Low)',
  'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)',
  'gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)',
  'gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)',
  'gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)',
  'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
  'gemini-pro-orchestrator\tOrchestrator (Carbon)',
  'claude-opus-5-5-low\tClaude Opus 5.5 (Low)',
  'claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)',
  'claude-opus-5-5-high\tClaude Opus 5.5 (High)',
  'claude-sonnet-5-5-low\tClaude Sonnet 5.5 (Low)',
  'claude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)',
  'claude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)',
  '',
].join('\n');

test('agy 1.6.0 listing parses and groups Gemini Helium with all four thinking levels and maps slugs/ACP options', () => {
  const raw = parseAntigravityModels(AGY_160_LISTING);
  const grouped = groupAntigravityModels(raw);
  const helium = grouped.find(item => item.id === 'gemini-helium');
  assert.deepEqual(helium, {
    id: 'gemini-helium',
    label: 'Gemini Helium',
    efforts: [
      { id: 'low', label: 'Low' },
      { id: 'medium', label: 'Medium' },
      { id: 'high', label: 'High' },
      { id: 'xhigh', label: 'Extra high' },
    ],
    defaultEffort: 'high',
  });
  assert.equal(antigravityModelSlug(raw, 'gemini-helium', 'xhigh'), 'gemini-helium-xhigh');
  assert.equal(antigravityModelSlug(raw, 'gemini-helium', undefined), 'gemini-helium-high');

  const configOptions = [
    {
      id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'gemini-4-neon',
      options: [
        { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
        { value: 'gemini-helium', name: 'Gemini Helium' },
      ],
    },
    {
      id: 'thought_level', name: 'Thinking Level', category: 'thought_level', type: 'select', currentValue: 'high',
      options: [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
        { value: 'xhigh', name: 'Extra' },
      ],
    },
  ];
  assert.deepEqual(
    resolveAcpModelSelection(configOptions, 'gemini-helium', 'xhigh'),
    { model: 'gemini-helium', thoughtLevel: 'xhigh' }
  );
  assert.deepEqual(
    resolveAcpModelSelection(configOptions, 'gemini-helium-low', undefined),
    { model: 'gemini-helium', thoughtLevel: 'low' }
  );

  // Usage scope: Gemini usage blocks gemini-helium, Claude/GPT usage does not.
  const future = new Date(Date.now() + 3600_000).toISOString();
  const entry = {
    provider: 'antigravity',
    updatedAt: new Date().toISOString(),
    windows: [
      { id: 'gemini-models:5h', usedPercent: 0, resetsAt: future, modelScope: ['gemini'] },
      { id: 'claude-and-gpt-models:5h', usedPercent: 100, resetsAt: future, modelScope: ['claude', 'gpt'] },
    ],
  };
  assert.equal(usageBlocksSelection(entry, { provider: 'antigravity', model: 'gemini-helium' }), false);
  entry.windows[0].usedPercent = 100;
  assert.equal(usageBlocksSelection(entry, { provider: 'antigravity', model: 'gemini-helium' }), true);
});

test('Gemini Helium, Hydrogen, Carbon, and Neon classify cleanly across tiers, picker guide, background work, and delegation', () => {
  const grouped = groupAntigravityModels(parseAntigravityModels(AGY_160_LISTING));

  assert.equal(modelTier({ id: 'gemini-helium', label: 'Gemini Helium' }), 'light');
  assert.equal(modelTier({ id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' }), 'light');
  assert.equal(modelTier({ id: 'gemini-4-carbon', label: 'Gemini 4 Carbon' }), 'balanced');
  assert.equal(modelTier({ id: 'gemini-4-neon', label: 'Gemini 4 Neon' }), 'deep');

  assert.deepEqual(chooseBackgroundModel(grouped), {
    model: 'gemini-helium',
    effort: 'low',
    tier: 'light',
  });

  assert.equal(modelTaskRole({ id: 'gemini-helium', label: 'Gemini Helium' }), 'light');
  assert.equal(modelTaskRole({ id: 'gemini-4-carbon', label: 'Gemini 4 Carbon' }), 'balanced');
  assert.equal(modelTaskRole({ id: 'gemini-4-neon', label: 'Gemini 4 Neon' }), 'deep');

  assert.equal(modelTaskChoice(grouped, 'quick')?.model, 'gemini-helium');
  assert.equal(modelTaskChoice(grouped, 'quick')?.effort, 'low');
  assert.equal(modelTaskChoice(grouped, 'everyday')?.model, 'gemini-4-carbon');
  assert.equal(modelTaskChoice(grouped, 'everyday')?.effort, 'medium');
  assert.equal(modelTaskChoice(grouped, 'difficult')?.model, 'gemini-4-neon');
  assert.equal(modelTaskChoice(grouped, 'difficult')?.effort, 'high');

  assert.equal(orchestratorModel('antigravity', 'gemini-4-neon'), true);
  assert.equal(orchestratorModel('antigravity', 'gemini-helium'), false);
  assert.equal(orchestratorModel('antigravity', 'gemini-4-hydrogen'), false);
  assert.equal(orchestratorModel('antigravity', 'gemini-4-carbon'), false);
});

test('successful agy update invalidates cached Antigravity models and emits models.changed', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'exomina-agy-upd-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const events = [];
  const modelCache = new Map([['antigravity', { time: Date.now(), models: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon' }] }]]);
  const manager = {
    dataDir: dir,
    environment: () => ({}),
    stopChild: () => {},
    modelCache,
    emit: event => events.push(event),
  };
  let nextCode = 0;
  const provider = new AntigravityProvider(manager, {
    spawnImpl: () => {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      setImmediate(() => {
        child.stdout.end(nextCode === 0 ? 'Updated to 1.6.0\n' : '');
        child.stderr.end(nextCode === 0 ? '' : 'network error\n');
        setImmediate(() => child.emit('close', nextCode));
      });
      return child;
    },
    updateEveryMs: 0,
  });
  provider.models = [{ id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' }];

  await provider.scheduleUpdate('C:\\agy\\agy.exe');
  assert.equal(provider.models, null);
  assert.equal(modelCache.has('antigravity'), false);
  assert.deepEqual(events, [{ type: 'models.changed', provider: 'antigravity' }]);

  // A failed update keeps the existing cached models and emits nothing.
  events.length = 0;
  nextCode = 1;
  provider.models = [{ id: 'gemini-helium-high', label: 'Gemini Helium (High)' }];
  modelCache.set('antigravity', { time: Date.now(), models: [{ id: 'gemini-helium', label: 'Gemini Helium' }] });
  await provider.scheduleUpdate('C:\\agy\\agy.exe');
  assert.equal(provider.models.length, 1);
  assert.equal(modelCache.has('antigravity'), true);
  assert.deepEqual(events, []);
});

test('ACP session/new syncs newly reported models like Gemini Helium into cache and emits models.changed once per change', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'exomina-agy-acp-sync-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'Private', 'data');
  const accountsDir = path.join(root, 'Private', 'accounts');
  const workspace = path.join(root, 'Workspace');
  for (const dir of [dataDir, accountsDir, workspace]) await mkdir(dir, { recursive: true });
  const guard = createPrivatePathGuard({ dataDir, privateDirs: [accountsDir] });

  const makeChild = availableModels => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    let buf = '';
    const send = obj => child.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n');
    child.stdin.setEncoding('utf8');
    child.stdin.on('data', chunk => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') {
          send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
        } else if (msg.method === 'session/new') {
          send({
            id: msg.id,
            result: {
              sessionId: 'sess-helium-1',
              models: { availableModels, currentModelId: 'gemini-4-neon-high' },
              configOptions: [
                {
                  id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'gemini-4-neon',
                  options: [
                    { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
                    { value: 'gemini-helium', name: 'Gemini Helium' },
                  ],
                },
                {
                  id: 'thought_level', name: 'Thinking Level', category: 'thought_level', type: 'select', currentValue: 'high',
                  options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
                },
              ],
            },
          });
        } else if (msg.method === 'session/set_config_option') {
          send({ id: msg.id, result: {} });
        } else if (msg.method === 'session/prompt') {
          send({ method: 'session/update', params: { sessionId: 'sess-helium-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } } } });
          send({ id: msg.id, result: { stopReason: 'end_turn' } });
        }
      }
    });
    child.kill = () => {
      if (child.killed) return;
      child.killed = true;
      child.stdout.end();
      child.stderr.end();
      setImmediate(() => { child.emit('exit', 0, null); child.emit('close', 0, null); });
    };
    return child;
  };

  const available = [
    { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
    { modelId: 'gemini-helium-high', name: 'Gemini Helium (High)' },
    { modelId: 'gemini-helium-low', name: 'Gemini Helium (Low)' },
  ];
  const emitted = [];
  const modelCache = new Map();
  const manager = {
    dataDir: accountsDir,
    workspace,
    platform: 'linux',
    gateway: { script: path.resolve('desktop', 'mcp-stdio.mjs') },
    prepare: async () => {},
    environment: () => ({}),
    modelCache,
    checkPrivatePath: req => guard.check(req),
    isBrowserEnabled: () => false,
    getAdditionalWorkspaces: () => [],
    approveDetailed: async () => ({ approved: true, scope: 'once' }),
    emit: event => { if (event.type === 'models.changed') emitted.push(event); },
    spawn: () => makeChild(available),
    stopChild: proc => proc.kill(),
    delta: (state, text) => { state.text = (state.text || '') + text; },
    thinking: () => {},
    toolStep: () => {},
    callTool: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
  };
  const provider = new AntigravityProvider(manager, { executablePath: process.execPath, transport: 'acp' });

  await provider.run({ conversationId: 'conv-1', message: {} }, { prompt: 'hi', model: 'gemini-helium', effort: 'low', noTools: true, workspace });
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].provider, 'antigravity');
  assert.ok(emitted[0].models.some(m => m.id === 'gemini-helium' && m.label === 'Gemini Helium'));
  assert.ok(modelCache.get('antigravity')?.models.some(m => m.id === 'gemini-helium'));

  // A second turn with the exact same availableModels does not re-emit models.changed.
  await provider.run({ conversationId: 'conv-2', message: {} }, { prompt: 'hi again', model: 'gemini-helium', effort: 'low', noTools: true, workspace });
  assert.equal(emitted.length, 1);
});

test('ModelChoiceCheck passes force refresh to loader and honors maxAgeMs for stale picker checks', async () => {
  const loadCalls = [];
  let clock = 1_000_000;
  const check = new ModelChoiceCheck({
    load: async options => {
      loadCalls.push(options);
      return { antigravity: [{ id: 'gemini-helium', label: 'Gemini Helium' }] };
    },
    apply: () => {},
    now: () => new Date(clock).toISOString(),
  });

  await check.refresh({ force: true });
  assert.deepEqual(loadCalls, [{ refresh: true }]);

  // Within maxAgeMs, a stale-check refresh returns the existing ready state without reloading.
  clock += 60_000;
  const cached = await check.refresh({ maxAgeMs: 10 * 60_000 });
  assert.equal(cached.status, 'ready');
  assert.equal(loadCalls.length, 1);

  // Once older than maxAgeMs, it forces a fresh reload.
  clock += 10 * 60_000;
  await check.refresh({ maxAgeMs: 10 * 60_000 });
  assert.deepEqual(loadCalls, [{ refresh: true }, { refresh: true }]);
});
