const efforts = {astra: 'max', opus: 'high', sol: 'max'};
export const discordFamilies = Object.keys(efforts);

export function discordFamily(value) {
  if (value === 'claude') return 'opus';
  return discordFamilies.includes(value) ? value : 'astra';
}

export function discordResponderLabel(value) {
  const family = discordFamily(value);
  const name = family[0].toUpperCase() + family.slice(1);
  return `Latest ${name} (${efforts[family]} effort)`;
}

export function discordSelection(value, models) {
  const family = discordFamily(value);
  const provider = family === 'opus' ? 'claude' : 'codex';
  const candidates = [];
  for (const model of models[provider] || []) {
    const version = family === 'opus'
      ? /\bopus[ -]+(\d+(?:[.-]\d+)*)\b/i.exec([model.resolvedModel,model.label,model.id].join(' '))?.[1]
      : /^gpt-(\d+(?:\.\d+)*)-(astra|sol)$/.exec(model.id)?.[1];
    if (family === 'opus' ? !/(?:^|-)opus(?:-|$)/i.test(model.id) : !model.id.endsWith('-' + family)) continue;
    if (version || model.id === 'opus') candidates.push({id:model.id,version:version || '0'});
  }
  candidates.sort((a,b) => b.version.replaceAll('-', '.').localeCompare(a.version.replaceAll('-', '.'), 'en', {numeric:true}));
  if (!candidates.length) throw Error(`No ${family} model is available on your connection.`);
  return {provider, model: candidates[0].id, effort: efforts[family]};
}
