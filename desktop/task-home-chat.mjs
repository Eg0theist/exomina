// One chat per scheduled task. A task that is not bound to a chosen chat used to open a new
// chat on every run, filling the sidebar. Its first run's chat now becomes the task's home,
// and later runs continue there.
//
// Excluded on purpose: watches (they publish to a shared report chat and discard quiet scans),
// folder-trigger runs (untrusted event data must not reach a reused chat's context), and
// research/discovery runs (they use restricted scopes in their own chats).

export const TASK_HOME_START = Symbol('scheduled home start');

export class TaskHomeBusyError extends Error {
  constructor() {
    super('The task’s home chat is replying. Try again when it is free.');
  }
}

export function taskHomeSendOptions(home) {
  return home ? {conversationId: home.id, [TASK_HOME_START]: true} : {};
}

export function assertTaskHomeIdle(payload, active) {
  if (payload[TASK_HOME_START] === true && active.has(payload.conversationId)) {
    throw new TaskHomeBusyError();
  }
}

export const ownsHomeChat = task => !!task?.id && !task.conversationId && task.watch !== true && !task.event && !task.research && !task.discovery;

const usable = (chat, task) => !!chat && chat.private !== true && !chat.channel
  && !chat.archived && !chat.watchTaskId && !chat.watchScanTaskId
  && (chat.projectId || '') === (task.projectId || '');

/** The task's home chat, or null when the next run should start a new one. */
export function taskHomeChat(conversations = [], task, workflowRuns = []) {
  if (!ownsHomeChat(task)) {
    return null;
  }
  const tagged = conversations.filter(chat =>
    chat.scheduledTaskId === task.id && usable(chat, task));
  if (tagged.length) {
    return tagged.reduce((a, b) =>
      (Date.parse(b.updatedAt) || 0) > (Date.parse(a.updatedAt) || 0) ? b : a);
  }
  // Older task chats can be adopted from their saved run and first prompt.
  // An ownership tag or a recorded choice of destination takes precedence.
  const prompt = String(task.prompt || '').trim();
  const byId = new Map(conversations.map(chat => [chat.id, chat]));
  for (let i = workflowRuns.length - 1; i >= 0; i--) {
    const run = workflowRuns[i];
    if (run?.taskId !== task.id || !run.conversationId) {
      continue;
    }
    const chat = byId.get(run.conversationId);
    byId.delete(run.conversationId);
    if (!usable(chat, task) || chat.scheduledTaskId) {
      continue;
    }
    const messages = chat.messages || [];
    if (messages.find(message => message?.role === 'user')?.content !== prompt) {
      continue;
    }
    if (messages.some(message => message?.scheduled?.taskId === task.id)) {
      continue;
    }
    return chat;
  }
  return null;
}
