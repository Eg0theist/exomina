import {findTextQuestions, textQuestionGroup} from './text-questions.mjs';

export function toolActivityState(step) {
  if (['running', 'error', 'denied', 'stopped'].includes(step.status)) return step.status;
  if (step.status === 'done' && step.outcomeConfirmed === true) return 'done';
  // Older saved rows did not carry execution evidence. Keep their records quiet
  // without promoting them to proof of either success or failure.
  if (step.status === 'done' && step.outcomeConfirmed === undefined) return 'recorded';
  return step.observational === true ? 'recorded' : 'unknown';
}
export const activityProblem = step => step.kind === 'tool' && ['error', 'denied', 'stopped', 'unknown'].includes(toolActivityState(step));
export function toolActivityTitle(step) {
  const state = toolActivityState(step), title = step.title || step.name || 'Tool';
  if (state === 'done') return step.doneTitle || title;
  return title + ({error: ' (failed)', denied: ' (not allowed)', stopped: ' (completion not confirmed)', unknown: ' (result not confirmed)', recorded: ' (recorded)'}[state] || '');
}
const needsAnswer = group => group && (['waiting', 'open'].includes(group.status) || group.status === 'answered' && ['failed', 'sending'].includes(group.deliveryState));

/** Presentation only. An exact later success can quiet an earlier failed attempt,
 * but an unrelated tool, final prose or a closed stream cannot prove recovery.
 * Keys are generated from full inputs before the saved display text is clipped.
 * Older logs without explicit outcome evidence remain visible conservatively.
 */
export function recoveredActivity(steps = []) {
  const successes = new Set(), recovered = new Set();
  for (let index = steps.length - 1; index >= 0; index--) {
    const step = steps[index];
    if (step.kind !== 'tool' || !step.operationKey) continue;
    if (activityProblem(step) && successes.has(step.operationKey)) recovered.add(step.id);
    if (step.status === 'done' && step.outcomeConfirmed === true) successes.add(step.operationKey);
  }
  return recovered;
}

const hasVisibleText = step => typeof step?.text === 'string' && step.text.trim().length > 0;

/** Keep controls and explicit blockers visible during work. Tool outcomes can
 * still change the picture until the reply settles. Preserve the recorded log.
 */
export function activityVisibility(message, {standard = false, running = false} = {}) {
  const steps = Array.isArray(message?.activity) ? message.activity : [];
  const recovered = recoveredActivity(steps);
  if (!standard) return {
    updates: steps.filter(step => {
      if (!step) return false;
      if (step.kind === 'note' || step.kind === 'status') return hasVisibleText(step);
      return ['followup', 'question', 'reroute', 'brief'].includes(step.kind) || activityProblem(step);
    }),
    details: steps.filter(step => ['tool', 'thinking', 'native'].includes(step?.kind)), recovered,
  };
  const latestNote = running ? steps.findLast(step => step.kind === 'note' && step.text?.trim()) : null;
  let progress = null;
  const updates = steps.filter(step => {
    if (['followup', 'question', 'brief'].includes(step.kind)) return true;
    if (activityProblem(step)) {
      if (recovered.has(step.id)) return false;
      return !running || step.status === 'denied' && Boolean(step.permission);
    }
    if (step.kind === 'status') {
      if (!hasVisibleText(step)) return false;
      if (step.notice === 'handoff') return !running;
      if (step.notice === 'retry') {
        return !running && Boolean(message.error || message.continuationError) && step.status === 'error';
      }
      return ['error', 'denied', 'stopped'].includes(step.status);
    }
    if (step.kind !== 'note' || !hasVisibleText(step)) return false;
    // Keep questions embedded in narration answerable with their original text.
    if (findTextQuestions(step.text).some(question => needsAnswer(textQuestionGroup(message, step.id, question)))) return true;
    if (step !== latestNote) return false;
    const [line] = step.text.trim().split(/\r?\n/, 1);
    const excerpt = line.slice(0, 180).replace(/[\uD800-\uDBFF]$/u, '').trimEnd();
    progress = {step, text: excerpt + (line.length > 180 ? '…' : '')};
    return true;
  });
  const visible = new Set(updates);
  const details = steps.filter(step => {
    if (!step) return false;
    if ((step.kind === 'note' || step.kind === 'status') && !hasVisibleText(step)) return false;
    return ['tool', 'thinking', 'native', 'note', 'status', 'reroute'].includes(step.kind) &&
      (!visible.has(step) || step.kind === 'tool');
  });
  return {updates, details, recovered, progress};
}
