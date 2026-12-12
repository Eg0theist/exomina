// Labels come from the connected runtime, never a host-maintained version map.
const text = value => typeof value === 'string' && value.length <= 300 ? value.trim() : '';
// The 2.1.321 release introduced Fable 5.2. Some existing-profile catalogues
// still offer only a pinned 5.1 row. Ask that runtime about the explicit release
// instead of relabelling the old ID or assuming the alias resolves differently.
export const FABLE_UPGRADE_MODEL = 'claude-fable-5-2';
export function needsFableUpgradeProbe(models, runtimeVersion) {
  const runtime = /^(\d+)\.(\d+)\.(\d+)$/.exec(text(runtimeVersion));
  if (!runtime || Number(runtime[1]) < 2 || Number(runtime[1]) === 2 && Number(runtime[2]) < 1 || Number(runtime[1]) === 2 && Number(runtime[2]) === 1 && Number(runtime[3]) < 321) return false;
  const fable = models.filter(model => /\bfable\b/i.test(`${model.id} ${model.resolvedModel || ''}`));
  return fable.length > 0 && fable.every(model => {
    const version = /^claude-fable-(\d+)(?:-(\d+))?(?:\[1m\])?$/.exec(model.resolvedModel || model.id);
    return version && (Number(version[1]) < 5 || Number(version[1]) === 5 && Number(version[2] || 0) < 2);
  });
}
// Once a newer Fable release is advertised, older Fable rows are hidden from
// the catalogue. Only rows with a parseable claude-fable-N-M identity are
// compared; unknown or custom identities are left untouched. Saved selections
// that still name an older ID keep that ID and show as an unlisted version.
export function withoutSupersededFable(models = []) {
  const version = model => {
    const match = /^claude-fable-(\d+)(?:-(\d+))?(?:\[1m\])?$/.exec(model.resolvedModel || model.id || '');
    return match ? [Number(match[1]), Number(match[2] || 0)] : null;
  };
  const newest = models.map(version).filter(Boolean).sort((a, b) => b[0] - a[0] || b[1] - a[1])[0];
  if (!newest) return models;
  return models.filter(model => {
    const v = version(model);
    return !v || (v[0] === newest[0] && v[1] === newest[1]);
  });
}
// Presentation order only. The provider default and explicit selections keep
// their identities; putting Fable first never opts a user into its billing.
export function claudePickerModels(models = []) {
  const isFable = model => /\bfable\b/i.test(`${model.id || ''} ${model.resolvedModel || ''} ${model.label || ''}`);
  const rank = model => ['auto', 'default'].includes(model.id) ? 0 : isFable(model) ? 1 : 2;
  const version = model => /^claude-fable-(\d+)(?:-(\d+))?/.exec(model.resolvedModel || model.id || '')?.slice(1).map(value => Number(value || 0)) || [];
  return [...models].sort((a, b) => {
    const difference = rank(a) - rank(b);
    if (difference || !isFable(a) || !isFable(b)) return difference;
    const av = version(a), bv = version(b);
    return av.length && bv.length ? bv[0] - av[0] || bv[1] - av[1] : 0;
  });
}
function nameFromId(id) {
  const match = /^claude-(fable|opus|sonnet|haiku)-(\d+(?:-\d{1,2})?)(?:-\d{8})?(\[[a-z0-9]+\])?$/i.exec(id);
  if (!match) return '';
  const family = match[1][0].toUpperCase() + match[1].slice(1).toLowerCase();
  return `${family} ${match[2].replace('-', '.')}${match[3] ? ` (${match[3].slice(1, -1).toUpperCase()})` : ''}`;
}
export function claudeModelIdentity(model) {
  const id = text(model.value), display = text(model.displayName) || id;
  const resolvedModel = text(model.resolvedModel) || (/^claude-/.test(id) ? id : '');
  // Older SDKs omitted resolvedModel but included the version in description.
  // Only use that fallback when no resolved identity is available.
  const described = /^(?:Claude )?((?:Fable|Opus|Sonnet|Haiku) \d+(?:\.\d+)?(?: \([^)]{1,40}\))?)(?:\s*·|$)/i.exec(text(model.description))?.[1];
  const currentDefault = /\(currently ([^)]+)\)/i.exec(text(model.description))?.[1];
  const resolvedLabel = resolvedModel ? nameFromId(resolvedModel) || resolvedModel : described || (id === 'default' ? currentDefault : '') || '';
  return { label: resolvedLabel ? id === 'default' ? `Default (${resolvedLabel})` : resolvedLabel : display,
    ...(resolvedModel ? { resolvedModel } : {}), ...(resolvedLabel ? { resolvedLabel } : {}) };
}
