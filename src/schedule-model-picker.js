import { currentPickerModel } from '../desktop/model-choice-guide.mjs';
import { modelVisible } from '../desktop/model-preferences.mjs';
import { claudePickerModels } from '../desktop/claude-models.mjs';

export function scheduleEffortText(efforts = [], id) {
  return efforts.find(item => item.id === id)?.label || (id ? id.charAt(0).toUpperCase() + id.slice(1) : '');
}

export function resolveScheduleModel(models = [], id) {
  const value = !id || id === 'default' ? 'auto' : id;
  return models.find(item => item.id === value)
    || (value === 'auto' ? models.find(item => item.isDefault) || models.find(item => item.id === 'default') : undefined);
}

function providerModelList(provider, providerModels = {}) {
  const raw = Array.isArray(providerModels?.[provider]) ? providerModels[provider] : [];
  return provider === 'claude' ? claudePickerModels(raw) : raw;
}

export function defaultScheduleModelForProvider(provider, providerModels = {}, modelPreferences) {
  const models = providerModelList(provider, providerModels);
  const defaultModel = resolveScheduleModel(models, 'auto');
  if (defaultModel && modelVisible(modelPreferences, provider, 'auto')) return 'auto';
  const visible = models.filter(item => !['auto', 'default'].includes(item.id) && currentPickerModel(provider, item.id) && modelVisible(modelPreferences, provider, item.id));
  const withEfforts = visible.find(item => Array.isArray(item.efforts) && item.efforts.length > 0);
  if (withEfforts) return withEfforts.id;
  if (visible.length > 0) return visible[0].id;
  return 'auto';
}

export function scheduleProviderChange(provider, providerModels = {}, modelPreferences) {
  return {
    provider,
    model: defaultScheduleModelForProvider(provider, providerModels, modelPreferences),
    effort: '',
  };
}

export function scheduleModelChange(form, nextModel, providerModels = {}) {
  const model = nextModel || 'auto';
  const models = providerModelList(form?.provider, providerModels);
  const nextEfforts = resolveScheduleModel(models, model)?.efforts || [];
  const keepEffort = Boolean(form?.effort && nextEfforts.some(item => item.id === form.effort));
  return { model, effort: keepEffort ? form.effort : '' };
}

export function scheduleModelPickerState(form, providerModels = {}, modelPreferences) {
  const provider = form?.provider || '';
  const models = providerModelList(provider, providerModels);
  const currentModel = !form?.model || form.model === 'default' ? 'auto' : form.model;
  const visible = models.filter(item => !['auto', 'default'].includes(item.id) && currentPickerModel(provider, item.id) && modelVisible(modelPreferences, provider, item.id));
  const defaultModel = resolveScheduleModel(models, 'auto');
  const defaultModelLabel = defaultModel?.resolvedLabel
    || /\(currently ([^)]+)\)/.exec(defaultModel?.description || '')?.[1]
    || (defaultModel && !['auto', 'default'].includes(defaultModel.id) ? (defaultModel.label || defaultModel.id) : '');
  const selected = resolveScheduleModel(models, currentModel);
  const efforts = Array.isArray(selected?.efforts) ? selected.efforts : [];
  const defaultEffortLabel = selected?.defaultEffort ? scheduleEffortText(efforts, selected.defaultEffort) : '';
  const hasAnyEfforts = visible.some(item => Array.isArray(item.efforts) && item.efforts.length > 0);
  const effort = form?.effort || '';
  const effortNeedsModel = efforts.length === 0 && !effort && hasAnyEfforts && currentModel === 'auto';
  const showEffortPicker = efforts.length > 0 || Boolean(effort) || effortNeedsModel;
  const unlistedCurrent = currentModel !== 'auto' && !visible.some(item => item.id === currentModel);
  const allowAuto = modelVisible(modelPreferences, provider, 'auto');
  const showAutoOption = allowAuto || currentModel === 'auto';
  return {
    visible,
    currentModel,
    unlistedCurrent,
    showAutoOption,
    useSelect: visible.length > 0 || unlistedCurrent,
    defaultModelLabel,
    efforts,
    defaultEffortLabel,
    effortNeedsModel,
    showEffortPicker,
    effortUnavailable: Boolean(effort && !efforts.some(item => item.id === effort)),
  };
}

export function scheduleCardModelText(task, providerModels = {}) {
  const models = providerModelList(task?.provider, providerModels);
  const id = !task?.model || task.model === 'default' ? 'auto' : task.model;
  const selected = resolveScheduleModel(models, id);
  const parts = [];
  if (id !== 'auto') parts.push(selected?.label || id);
  if (task?.effort) parts.push(scheduleEffortText(selected?.efforts, task.effort));
  return parts.length ? ' · ' + parts.join(' · ') : '';
}
