// Policy gate for opting into automatic approval of locally packaged current-user
// update restarts. Off by default and never writable by AI/app_control.

/**
 * Determines whether an `app_restart_to_update` request may be approved
 * automatically without showing an interactive confirmation prompt.
 *
 * Every guard must hold:
 * 1. The user explicitly enabled `settings.autoApproveLocalUpdates` in Settings -> Updates.
 * 2. The update is a supported, available, locally packaged current-user build
 *    with no unresolved remote merge requirement.
 * 3. The request comes from a live, interactive, Full-access chat (never R&D,
 *    scheduled, background, discovery, or note-work runs).
 * 4. No permission deny rule or lower mode blocks the restart action.
 */
export function canAutoApproveLocalUpdate({ settings, update, conversationId, policy, activeRun, conversation }) {
  if (settings?.autoApproveLocalUpdates !== true) {
    return { allowed: false, reason: 'Auto-apply for locally packaged updates is turned off.' };
  }
  if (!update?.supported || !update?.available) {
    return { allowed: false, reason: 'No staged update is available.' };
  }
  if (update.installation?.mode !== 'current-user') {
    return { allowed: false, reason: 'Protected installations still require interactive Windows approval.' };
  }
  if (update.source !== 'local' || update.merge?.required) {
    return { allowed: false, reason: 'Only locally packaged updates without merge conflicts can auto-apply.' };
  }
  if (typeof conversationId !== 'string' || !conversationId || !activeRun || activeRun.cancelled) {
    return { allowed: false, reason: 'An active interactive chat is required.' };
  }
  if (conversation?.background || activeRun.scheduled || activeRun.rnd || activeRun.discovery || activeRun.noteWork) {
    return { allowed: false, reason: 'Unattended, scheduled, and R&D runs never install updates automatically.' };
  }
  if (policy.modeFor(conversationId) !== 'full') {
    return { allowed: false, reason: 'Auto-apply requires Full access in the requesting chat.' };
  }
  const verdict = policy.evaluate(
    { kind: 'restart', tool: 'app_restart_to_update', target: update.staged?.id || '' },
    conversationId,
  );
  if (verdict.decision === 'deny') {
    return { allowed: false, reason: verdict.reason || 'Blocked by your permission rules.' };
  }
  return { allowed: true };
}
