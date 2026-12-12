import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultScheduleModelForProvider,
  scheduleCardModelText,
  scheduleModelChange,
  scheduleModelPickerState,
  scheduleProviderChange,
} from '../src/schedule-model-picker.js';

const providerModels = {
  antigravity: [
    { id: 'gemini-4-orchestrator', label: 'Gemini 4 Orchestrator', efforts: [] },
    {
      id: 'gemini-4-neon',
      label: 'Gemini 4 Neon',
      defaultEffort: 'high',
      efforts: [
        { id: 'low', label: 'Low' },
        { id: 'medium', label: 'Medium' },
        { id: 'high', label: 'High' },
        { id: 'xhigh', label: 'Extra high' },
      ],
    },
    {
      id: 'gemini-4-argon',
      label: 'Gemini 4 Argon',
      defaultEffort: 'high',
      efforts: [
        { id: 'low', label: 'Low' },
        { id: 'medium', label: 'Medium' },
        { id: 'high', label: 'High' },
        { id: 'xhigh', label: 'Extra high' },
      ],
    },
  ],
  codex: [
    {
      id: 'gpt-6',
      label: 'GPT-6',
      isDefault: true,
      defaultEffort: 'medium',
      efforts: [
        { id: 'low', label: 'Low' },
        { id: 'medium', label: 'Medium' },
        { id: 'high', label: 'High' },
      ],
    },
    {
      id: 'gpt-6-mini',
      label: 'GPT-6 mini',
      efforts: [{ id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }],
    },
  ],
  claude: [
    {
      id: 'default',
      label: 'Default (Opus 5.5)',
      resolvedLabel: 'Opus 5.5',
      isDefault: true,
      efforts: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }, { id: 'max', label: 'Max' }],
    },
    { id: 'opus', label: 'Opus 5.5', efforts: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }, { id: 'max', label: 'Max' }] },
    { id: 'claude-fable-5-2', label: 'Fable 5.2', efforts: [{ id: 'high', label: 'High' }] },
  ],
};

test('antigravity without an isDefault entry auto-picks first model with efforts when switching provider', () => {
  assert.equal(defaultScheduleModelForProvider('antigravity', providerModels), 'gemini-4-neon');
  assert.deepEqual(scheduleProviderChange('antigravity', providerModels), {
    provider: 'antigravity',
    model: 'gemini-4-neon',
    effort: '',
  });
  assert.deepEqual(scheduleProviderChange('codex', providerModels), {
    provider: 'codex',
    model: 'auto',
    effort: '',
  });
});

test('existing antigravity task on auto keeps reasoning picker visible with model-required prompt', () => {
  const autoState = scheduleModelPickerState({ provider: 'antigravity', model: 'auto', effort: '' }, providerModels);
  assert.equal(autoState.useSelect, true);
  assert.equal(autoState.showEffortPicker, true);
  assert.equal(autoState.effortNeedsModel, true);
  assert.deepEqual(autoState.efforts, []);

  const neonState = scheduleModelPickerState({ provider: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' }, providerModels);
  assert.equal(neonState.showEffortPicker, true);
  assert.equal(neonState.effortNeedsModel, false);
  assert.equal(neonState.defaultEffortLabel, 'High');
  assert.deepEqual(neonState.efforts.map(item => item.id), ['low', 'medium', 'high', 'xhigh']);
});

test('scheduleModelChange preserves supported effort and clears unsupported effort', () => {
  assert.deepEqual(
    scheduleModelChange({ provider: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' }, 'gemini-4-argon', providerModels),
    { model: 'gemini-4-argon', effort: 'xhigh' },
  );
  assert.deepEqual(
    scheduleModelChange({ provider: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' }, 'gemini-4-orchestrator', providerModels),
    { model: 'gemini-4-orchestrator', effort: '' },
  );
  assert.deepEqual(
    scheduleModelChange({ provider: 'codex', model: 'gpt-6', effort: 'high' }, 'gpt-6-mini', providerModels),
    { model: 'gpt-6-mini', effort: '' },
  );
});

test('claude picker orders Fable first, keeps unlisted saved models, and respects modelPreferences', () => {
  const state = scheduleModelPickerState({ provider: 'claude', model: 'claude-fable-5-1', effort: 'high' }, providerModels);
  assert.equal(state.visible[0].id, 'claude-fable-5-2');
  assert.equal(state.defaultModelLabel, 'Opus 5.5');
  assert.equal(state.unlistedCurrent, true);
  assert.equal(state.effortUnavailable, true);

  const restricted = { models: { antigravity: ['gemini-4-argon'] } };
  assert.equal(defaultScheduleModelForProvider('antigravity', providerModels, restricted), 'gemini-4-argon');
  const restrictedState = scheduleModelPickerState({ provider: 'antigravity', model: 'gemini-4-argon', effort: '' }, providerModels, restricted);
  assert.equal(restrictedState.showAutoOption, false);
  assert.deepEqual(restrictedState.visible.map(item => item.id), ['gemini-4-argon']);
});

test('scheduleCardModelText summarizes explicit model and effort cleanly', () => {
  assert.equal(scheduleCardModelText({ provider: 'antigravity', model: 'auto', effort: '' }, providerModels), '');
  assert.equal(
    scheduleCardModelText({ provider: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' }, providerModels),
    ' · Gemini 4 Neon · Extra high',
  );
  assert.equal(
    scheduleCardModelText({ provider: 'codex', model: 'auto', effort: 'high' }, providerModels),
    ' · High',
  );
});

test('Codex pickers retain saved versions but only offer reported GPT 6.2 and later', () => {
  const ids = ['gpt-5.6-sol', 'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-6.2-astra'];
  const catalog = {codex: ids.map(id => ({id}))};
  const form = {provider: 'codex', model: 'gpt-6.1-sol'};
  const choices = prefs => scheduleModelPickerState(form, catalog, prefs).visible.map(item => item.id);
  assert.deepEqual(choices(), ids.slice(3));
  assert.equal(scheduleModelPickerState(form, catalog).unlistedCurrent, true);
  assert.equal(scheduleModelPickerState(form, catalog).currentModel, form.model);
  const added = ['gpt-6.3-astra', 'gpt-6.10-sol', 'gpt-7', 'future-alias'];
  catalog.codex.push(...added.map(id => ({id})));
  assert.deepEqual(choices(), [...ids.slice(3), ...added]);
  assert.deepEqual(choices({models: {codex: [ids[0], ids[3]]}}), [ids[3]]);
  const other = scheduleModelPickerState({provider: 'local'}, {local: catalog.codex});
  assert.equal(other.visible.length, catalog.codex.length);
});
