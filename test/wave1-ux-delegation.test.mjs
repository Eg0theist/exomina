import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { THEME_PROFILE } from '../desktop/themes.mjs';
import { ModelAssist } from '../desktop/model-assist.mjs';
import { DELEGATE_PROVIDERS, orchestratorModel, orchestrationInstructions } from '../desktop/delegation.mjs';
import { LIBRARY_TABS, COMPOSER_CONTROLS, parseAppDestination } from '../desktop/app-destinations.mjs';
import { pageDestinations } from '../src/navigation-destinations.js';

const ready = provider => ({ provider, fetchStatus: 'ready', updatedAt: new Date().toISOString(), windows: [{ id: 'primary', usedPercent: 30 }] });

test('Wave 1 delegation supports Antigravity workers and cross-provider lead models', async () => {
  assert.ok(DELEGATE_PROVIDERS.has('antigravity'));
  assert.equal(orchestratorModel('antigravity', 'gemini-4-neon'), true);
  assert.equal(orchestratorModel('codex', 'gpt-6-astra'), true);
  assert.equal(orchestratorModel('claude', 'claude-opus-5-5'), true);
  assert.equal(orchestratorModel('antigravity', 'gemini-2.5-flash'), false);
  assert.doesNotMatch(orchestrationInstructions, /lighter Claude model/i);

  const run = { message: {} };
  const usage = { codex: { ...ready('codex'), windows: [{ id: 'primary', usedPercent: 100 }] }, antigravity: ready('antigravity') };
  const requests = [];
  const assist = new ModelAssist({
    getConnections: () => [{ id: 'codex', connected: true }, { id: 'antigravity', connected: true }],
    getUsage: () => usage,
    refreshUsage: async () => {},
    getPreferences: () => ({}),
    getModels: () => ({
      codex: [{ id: 'gpt-6.1-sol' }],
      antigravity: [{ id: 'gemini-4-neon' }, { id: 'gemini-4-argon' }, { id: 'gemini-2.5-flash' }],
    }),
    getRun: () => run,
    approve: async () => true,
    delegation: () => ({ enabled: true, auto: true }),
    execute: async req => { requests.push(req); return { text: 'STATUS: done' }; },
  });

  await assist.call('model_delegate', { task: 'Check files', difficulty: 'simple' }, 'parent');
  assert.equal(requests[0].provider, 'antigravity');
  assert.equal(requests[0].model, 'gemini-2.5-flash');
  assert.equal(requests[0].tools, true);

  await assist.call('model_delegate', { task: 'Run build', provider: 'antigravity', model: 'gemini-4-argon' }, 'parent');
  assert.equal(requests[1].provider, 'antigravity');
  assert.equal(requests[1].model, 'gemini-4-argon');
});

test('Wave 1 navigation destinations cover every Library tab and composer control with Library naming', () => {
  const desktop = pageDestinations(true);
  const workbench = desktop.find(item => item.id === 'workbench');
  assert.equal(workbench?.label, 'Library');
  for (const [tab] of LIBRARY_TABS) {
    assert.ok(desktop.some(item => item.id === `workbench:${tab}`), `missing workbench:${tab}`);
  }
  for (const [control] of COMPOSER_CONTROLS) {
    assert.ok(desktop.some(item => item.id === `composer:${control}`), `missing composer:${control}`);
  }
  for (const item of desktop) {
    assert.ok(parseAppDestination(item.id), `unparseable destination: ${item.id}`);
  }
  const web = pageDestinations(false);
  assert.equal(web.some(item => item.id.startsWith('workbench')), false);
});

test('Wave 1 Standard Settings exposes ~8 core sections while preserving search and direct navigation', () => {
  const src = readFileSync(new URL('../src/SettingsLayout.jsx', import.meta.url), 'utf8');
  const start = src.indexOf('const groups = [');
  const end = src.indexOf('/** Open panels on first use');
  assert.ok(start >= 0 && end > start);
  const code = src.slice(start, end)
    .replace(/export function /g, 'function ')
    + '\nglobalThis.__out = { settingsDestinations, visibleSettingsSections };';
  const icons = Object.fromEntries(['Settings2', 'Palette', 'MessageSquare', 'Zap', 'Brain', 'Unplug'].map(name => [name, () => null]));
  const ctx = vm.createContext({ ...icons });
  vm.runInContext(code, ctx);
  const { settingsDestinations, visibleSettingsSections } = ctx.__out;

  const allDesktop = settingsDestinations(true);
  const ids = items => Array.from(items, item => item.id);
  const destinationIds = Array.from(allDesktop, item => item.section);
  const coreIds = ['general', 'updates', 'defaults', 'usage', 'appearance', 'permissions', 'memory', 'connections'];
  const optionalIds = THEME_PROFILE === 'beta' ? ['marketing'] : ['marketing', 'spending'];
  assert.deepEqual(Array.from(allDesktop.filter(item => item.optional), item => item.section), optionalIds);
  assert.equal(destinationIds.includes('spending'), THEME_PROFILE === 'personal');
  assert.ok(allDesktop.some(item => item.id === 'settings:voice' && /microphone/.test(item.keywords)));
  for (const id of [...coreIds, 'voice', 'clients', 'skills', 'workers']) assert.ok(destinationIds.includes(id), id);

  const standardCore = visibleSettingsSections(true, { standard: true, showAll: false, currentId: 'general' });
  assert.deepEqual(ids(standardCore), coreIds);
  const withSelectedAdvanced = visibleSettingsSections(true, { standard: true, showAll: false, currentId: 'voice' });
  assert.deepEqual(ids(withSelectedAdvanced), destinationIds.filter(id => coreIds.includes(id) || id === 'voice'));
  const nonOptionalIds = destinationIds.filter(id => !optionalIds.includes(id));
  const expanded = visibleSettingsSections(true, { standard: true, showAll: true, currentId: 'general' });
  assert.deepEqual(ids(expanded), nonOptionalIds);
  const advancedView = visibleSettingsSections(true, { standard: false, showAll: false, currentId: 'general' });
  assert.deepEqual(ids(advancedView), nonOptionalIds);
  const withOptional = visibleSettingsSections(true, { standard: false, showAll: true, showOptional: true, currentId: 'general' });
  assert.deepEqual(ids(withOptional), destinationIds);
  for (const currentId of optionalIds) {
    const directOptional = visibleSettingsSections(true, { standard: false, showAll: false, currentId });
    assert.deepEqual(ids(directOptional), destinationIds.filter(id => !optionalIds.includes(id) || id === currentId));
  }
});

test('Wave 1 composer model/provider changes stay chat-scoped with explicit default save', () => {
  const appSrc = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  const start = appSrc.indexOf('const saveModel =');
  const end = appSrc.indexOf('const saveModelDefault =');
  assert.ok(start >= 0 && end > start);
  const handlers = appSrc.slice(start, end);
  assert.doesNotMatch(handlers, /saveSettings\(/, 'composer handlers must not silently mutate global settings');
  const pickerSrc = readFileSync(new URL('../src/ModelPicker.jsx', import.meta.url), 'utf8');
  assert.match(pickerSrc, /Use as default for new chats/);
  assert.match(pickerSrc, /Applies to this chat only/);
});
