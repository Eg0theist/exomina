/** Lowering a reserve also lowers the later reserves it bounds. */
export function patchRndForm(previous, changes) {
  const next = {...previous, ...changes};
  const numeric = value => typeof value === 'number' && Number.isFinite(value);
  if (Object.hasOwn(changes, 'reservePercent') && numeric(next.reservePercent) && numeric(next.nearResetReserve)) next.nearResetReserve = Math.min(next.nearResetReserve, next.reservePercent);
  if ((Object.hasOwn(changes, 'reservePercent') || Object.hasOwn(changes, 'nearResetReserve')) && numeric(next.nearResetReserve) && numeric(next.finalReservePercent)) next.finalReservePercent = Math.min(next.finalReservePercent, next.nearResetReserve);
  if (Object.hasOwn(changes, 'nearResetMinutes') && numeric(next.nearResetMinutes) && numeric(next.finalResetMinutes)) next.finalResetMinutes = Math.min(next.finalResetMinutes, next.nearResetMinutes);
  return next;
}
