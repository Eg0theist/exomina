/** Questions and follow-ups remain in their chronological timeline position even when
 * an older or bounded work history has no activity row for them. */
import {findTextQuestions,textQuestionSignature} from '../desktop/text-questions.mjs';
export function questionFlowMessage(message) {
  const activity = [...(Array.isArray(message.activity) ? message.activity : [])];
  const present = new Set(activity.filter(step => step.kind === 'question').map(step => step.questionId));
  for (const group of message.questions || []) {
    if (group.source?.kind === 'assistant-text') {
      const text = group.source.stepId === 'content' ? message.content : activity.find(step => step.id === group.source.stepId && step.kind === 'note')?.text;
      if (findTextQuestions(text).some(question => question.start === group.source.start && textQuestionSignature(question) === group.source.signature)) continue;
    }
    if (present.has(group.id)) continue;
    const step = { id: 'question:' + group.id, kind: 'question', questionId: group.id, status: 'done', startedAt: group.createdAt };
    const anchored = group.activityAfterId ? activity.findIndex(item => item.id === group.activityAfterId) : -1;
    const stamp = Date.parse(group.createdAt || '');
    const dated = Number.isFinite(stamp) ? activity.findIndex(item => Date.parse(item.startedAt || '') > stamp) : -1;
    const index = anchored >= 0 ? anchored + 1 : dated >= 0 ? dated : activity.length;
    activity.splice(index, 0, step);
    present.add(group.id);
  }
  return { ...message, activity };
}
export function timelineFlowMessage(message) {
  const base = questionFlowMessage(message);
  const followups = Array.isArray(message?.followups) ? message.followups : [];
  if (!followups.length) return base;
  const activity = [...base.activity];
  const present = new Set(activity.filter(step => step.kind === 'followup').map(step => step.followupId));
  for (const item of followups) {
    if (!item?.id || present.has(item.id)) continue;
    const startedAt = item.createdAt || item.deliveredAt || item.acknowledgedAt || item.handledAt || '';
    const status = item.taskStatus === 'handled' ? 'done'
      : item.taskStatus === 'blocked' ? 'denied'
      : item.taskStatus === 'cancelled' ? 'stopped' : 'running';
    const step = { id: item.activityId || 'followup:' + item.id, kind: 'followup', followupId: item.id, status, ...(startedAt ? { startedAt } : {}) };
    const stamp = Date.parse(startedAt);
    const dated = Number.isFinite(stamp) ? activity.findIndex(entry => Date.parse(entry.startedAt || '') > stamp) : -1;
    const index = dated >= 0 ? dated : activity.length;
    activity.splice(index, 0, step);
    present.add(item.id);
  }
  return { ...base, activity };
}
