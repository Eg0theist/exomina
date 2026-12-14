import {rndProviderMode} from '../desktop/rnd-provider.mjs';

export function rndProviderSelection(provider, connection, preferredModel) {
  const mode = rndProviderMode(provider);
  const api = mode === 'api';
  return {
    provider,
    model: api ? connection.model : preferredModel,
    effort: '',
    connectionId: api ? connection.rndConnectionId : undefined,
    apiEndpoint: api ? connection.baseUrl : undefined,
    apiLocal: api ? Boolean(connection.local) : undefined,
    allowPaidApi: false,
    ...(mode === 'reserve' ? {} : {maxCyclesPerDay: 1}),
  };
}

export function rndSavePayload(form) {
  const {apiEndpoint, apiLocal, connectionId, allowPaidApi, ...payload} = form;
  const mode = rndProviderMode(form.provider);
  if (mode === 'steps' || mode === 'api') {
    for (const key of ['reservePercent', 'nearResetReserve', 'nearResetMinutes', 'useFinalReserve', 'finalReservePercent', 'finalResetMinutes']) {
      delete payload[key];
    }
  }
  if (mode === 'api') {
    delete payload.effort;
    payload.connectionId = connectionId;
    if (!apiLocal && allowPaidApi === true) payload.allowPaidApi = true;
  }
  return payload;
}

/** Lowering a reserve also lowers the later reserves it bounds. */
export function patchRndForm(previous, changes) {
  const next = {...previous, ...changes};
  const numeric = value => typeof value === 'number' && Number.isFinite(value);
  if (Object.hasOwn(changes, 'reservePercent') && numeric(next.reservePercent) && numeric(next.nearResetReserve)) next.nearResetReserve = Math.min(next.nearResetReserve, next.reservePercent);
  if ((Object.hasOwn(changes, 'reservePercent') || Object.hasOwn(changes, 'nearResetReserve')) && numeric(next.nearResetReserve) && numeric(next.finalReservePercent)) next.finalReservePercent = Math.min(next.finalReservePercent, next.nearResetReserve);
  if (Object.hasOwn(changes, 'nearResetMinutes') && numeric(next.nearResetMinutes) && numeric(next.finalResetMinutes)) next.finalResetMinutes = Math.min(next.finalResetMinutes, next.nearResetMinutes);
  return next;
}
