// Resolve the current reports destination from the same saved rows Library uses
// for navigation. A task's last result can belong to an earlier route or a scan.
export function watchReportDestinations(schedules, conversations) {
  const routes = new Map();
  const watches = schedules.filter(task => task.watch === true && !task.conversationId && task.delivery === 'desktop');
  if (!watches.length) return routes;

  const tasksById = new Map();
  for (const task of schedules) {
    tasksById.set(task.id, tasksById.has(task.id) ? null : task);
  }

  const chatIds = new Set();
  const repeatedChatIds = new Set();
  const reportsByOwner = new Map();
  for (const chat of conversations) {
    if (chatIds.has(chat.id)) repeatedChatIds.add(chat.id);
    chatIds.add(chat.id);

    const owner = tasksById.get(chat.watchTaskId);
    if (!owner || chat.private || chat.channel || chat.background || !sameProject(owner, chat)) continue;
    reportsByOwner.set(owner.id, reportsByOwner.has(owner.id) ? null : chat);
  }

  for (const task of watches) {
    if (task.projectMissing) {
      routes.set(task.id, { status: 'missing-project' });
      continue;
    }

    const host = task.reportTaskId !== task.id ? tasksById.get(task.reportTaskId) : undefined;
    // Match the publisher's fallback for a removed or changed host. Withhold
    // navigation when saved identities are ambiguous, even if publication would use the first row.
    if (tasksById.get(task.id) === null || host === null) {
      routes.set(task.id, { status: 'unavailable', reason: 'ambiguous' });
      continue;
    }
    const owner = host?.watch === true && !host.conversationId && !host.reportTaskId
      && sameProject(task, host) ? host : task;
    const sharedWith = owner === task ? null : owner.name;
    const chat = reportsByOwner.get(owner.id);

    if (chat === undefined) {
      routes.set(task.id, { status: 'on-finding', sharedWith });
    } else if (chat === null || repeatedChatIds.has(chat.id)) {
      routes.set(task.id, { status: 'unavailable', reason: 'ambiguous', sharedWith });
    } else if (!chat.id || chat.watchScanTaskId) {
      routes.set(task.id, { status: 'unavailable', sharedWith });
    } else {
      routes.set(task.id, { status: 'open', sharedWith, chat });
    }
  }
  return routes;
}

function sameProject(a, b) {
  return (a.projectId || '') === (b.projectId || '');
}
