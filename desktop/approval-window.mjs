/** How long a pending approval waits, and how its outcome is told to the AI.
 * An unanswered request is not a refusal: reporting it as one makes the AI
 * tell the user they declined something they never saw. */
export const APPROVAL_MS=5*60*1000;
// Requests forwarded to Discord arrive a minute late and reach someone who may be out.
export const APPROVAL_AWAY_MS=30*60*1000;

export function approvalWindowMs(hub){
  try{return hub?.desktopIdentity?.()?APPROVAL_AWAY_MS:APPROVAL_MS;}catch{return APPROVAL_MS;}
}

export function restartOutcome(decision){
  const after=' The update stays staged until the user chooses Apply update.';
  if(decision?.timedOut)return 'Nobody answered the restart request before it expired. The user did not decline it and may not have seen it.'+after;
  if(decision?.stopped)return 'The reply stopped before the restart request was answered.'+after;
  // Approved by the user but refused by a rule or a changed task state.
  if(decision?.scope&&decision.scope!=='deny')return `The restart was blocked: ${decision.message||'the task or permission policy changed'}.`+after;
  return (decision?.message?`The user declined the restart: ${decision.message}`:'The user declined the restart.')+after;
}
