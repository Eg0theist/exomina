// Pure Morning Strip / Resume-Work Home projection.
// Zero Node built-ins so both desktop and renderer bundles can import it directly.
import { buildHealthIssues } from './system-health.mjs';

const RECENT_MS = 36 * 60 * 60 * 1000;

const parseTime = value => {
  const ms = Date.parse(value || '');
  return Number.isFinite(ms) ? ms : 0;
};

const folderName = folder => {
  if (!folder || typeof folder !== 'string') return '';
  return folder.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || folder;
};

/**
 * Builds the calm 3-part Morning Strip:
 * - verifiedChanged: only items that actually produced a result (silent watches stay hidden)
 * - waitingOnYou: approvals, unanswered questions, blocked runs, broken configured integrations
 * - resume: recent active/resumable chats with project & folder context
 */
export function buildMorningStrip({
  conversations = [],
  approvals = [],
  schedules = [],
  workflowRuns = [],
  rndPrograms = [],
  workPlans = [],
  projects = [],
  updateStatus = null,
  integrations = {},
  runningIds = [],
  now = Date.now(),
} = {}) {
  const verifiedChanged = [];
  const waitingOnYou = [];
  const resume = [];
  let silentSkipped = 0;

  const projectMap = new Map((Array.isArray(projects) ? projects : []).map(p => [p.id, p]));
  const runningSet = new Set(Array.isArray(runningIds) ? runningIds : []);

  // 1. Staged or recently installed updates
  if (updateStatus?.available && updateStatus?.staged) {
    verifiedChanged.push({
      id: `update:staged:${updateStatus.staged.id}`,
      kind: 'update',
      title: `Exomina ${updateStatus.staged.version || 'update'} is staged and ready`,
      detail: updateStatus.staged.localQualification === 1 ? 'Passed local qualification checks.' : 'Ready to apply when you choose.',
      at: updateStatus.staged.builtAt || null,
      action: { type: 'settings', section: 'updates', label: 'Review update' },
    });
  } else if (
    updateStatus?.lastResult?.status === 'installed' &&
    updateStatus.installed?.id === updateStatus.lastResult.buildId &&
    now - parseTime(updateStatus.lastResult.finishedAt) <= RECENT_MS
  ) {
    verifiedChanged.push({
      id: `update:installed:${updateStatus.installed.id}`,
      kind: 'update',
      title: `Exomina ${updateStatus.installed.version || ''} installed`,
      detail: 'Running the updated build cleanly.',
      at: updateStatus.lastResult.finishedAt || null,
      action: { type: 'settings', section: 'updates', label: 'View release' },
    });
  }

  // 2. R&D programs: completed tasks / changed candidate files vs blocked/interrupted
  for (const program of Array.isArray(rndPrograms) ? rndPrograms : []) {
    const files = program?.adoption?.files || [];
    const doneTasks = (program?.tasks || []).filter(
      task => task?.status === 'done' && task.title !== 'Work recorded before task tracking'
    );
    if (files.length > 0 || doneTasks.length > 0) {
      verifiedChanged.push({
        id: `rnd:adopt:${program.id}`,
        kind: 'rnd',
        title: files.length > 0
          ? `${program.name || 'R&D brief'}: ${files.length} changed ${files.length === 1 ? 'file' : 'files'} ready`
          : `${program.name || 'R&D brief'}: ${doneTasks.length} finished ${doneTasks.length === 1 ? 'task' : 'tasks'}`,
        detail: [
          doneTasks.length ? `${doneTasks.length} finished ${doneTasks.length === 1 ? 'task' : 'tasks'}` : '',
          program.adoption?.conflicts ? `${program.adoption.conflicts} source conflict${program.adoption.conflicts === 1 ? '' : 's'}` : '',
          program.adoption?.selfChanges ? `${program.adoption.selfChanges} flagged` : '',
        ].filter(Boolean).join(' · ') || 'Candidate changes ready to review.',
        at: program.adoption?.checkedAt || doneTasks.at(-1)?.lastAt || null,
        action: { type: 'library', tab: 'rnd', label: 'Review & adopt' },
      });
    }
    if (program?.status === 'interrupted' || program?.recoveryRequired || program?.invalidConfiguration) {
      waitingOnYou.push({
        id: `rnd:blocked:${program.id}`,
        kind: 'rnd',
        severity: 'warn',
        title: `R&D paused: ${program.name || 'Brief'}`,
        detail: program.reason || 'Review the interrupted step before resuming.',
        at: program.steps?.at(-1)?.finishedAt || null,
        action: { type: 'library', tab: 'rnd', label: 'Inspect R&D' },
      });
    }
  }

  // 3. Scheduled tasks: hide quiet watches, surface real findings & recovery blockers
  for (const task of Array.isArray(schedules) ? schedules : []) {
    const status = task?.last?.status;
    const lastAt = task.last?.at || task.last?.finishedAt || null;
    if (task?.watch && status === 'quiet') {
      silentSkipped++;
      continue;
    }
    if (task?.recoveryRequired || task?.projectMissing || status === 'failed' || status === 'source_changed' || status === 'source_unavailable') {
      waitingOnYou.push({
        id: `schedule:blocked:${task.id}`,
        kind: 'schedule',
        severity: status === 'failed' ? 'error' : 'warn',
        title: `${task.name || 'Scheduled task'} needs attention`,
        detail: task.projectMissing
          ? 'Assigned project is missing.'
          : task.recoveryRequired
            ? 'Review recovered history before resuming.'
            : task.last?.error || `Last run: ${status}.`,
        at: lastAt,
        action: { type: 'library', tab: 'automations', label: 'Open automations' },
      });
      continue;
    }
    if (status === 'complete' && (!task.watch || task.last?.conversationId) && (!lastAt || now - parseTime(lastAt) <= RECENT_MS)) {
      verifiedChanged.push({
        id: `schedule:done:${task.id}`,
        kind: 'schedule',
        title: `${task.name || 'Scheduled task'} finished`,
        detail: task.watch ? 'Watch saved a new finding.' : 'Completed with a saved result.',
        at: lastAt,
        action: task.last?.conversationId
          ? { type: 'chat', conversationId: task.last.conversationId, label: 'Open result' }
          : { type: 'library', tab: 'automations', label: 'Open automations' },
      });
    }
  }

  // 4. Unfinished workflow runs needing review / reconciliation
  for (const run of Array.isArray(workflowRuns) ? workflowRuns : []) {
    const delivery = run?.delivery?.status;
    if (delivery === 'unknown' || delivery === 'blocked' || run?.status === 'interrupted' || (run?.status === 'ready' && delivery === 'pending')) {
      waitingOnYou.push({
        id: `workflow:${run.id}`,
        kind: 'workflow',
        severity: delivery === 'unknown' ? 'error' : 'warn',
        title: `${run.name || 'Workflow run'} waiting for review`,
        detail: delivery === 'unknown'
          ? 'Delivery outcome is unknown; confirm before resending.'
          : run.status === 'interrupted'
            ? 'Generation was interrupted.'
            : 'Saved report is ready to review and send.',
        at: run.finishedAt || run.startedAt || null,
        action: { type: 'library', tab: 'workflows', label: 'Review workflow' },
      });
    }
  }

  // 5. Work plans paused on review/checkpoint or completed recently
  for (const plan of Array.isArray(workPlans) ? workPlans : []) {
    const steps = Array.isArray(plan?.steps) ? plan.steps : [];
    if (
      plan?.status === 'needs-review' || plan?.status === 'blocked' || Boolean(plan?.issue) || Boolean(plan?.stopReason) ||
      steps.some(s => ['review', 'interrupted', 'missing', 'revision requested'].includes(s?.status))
    ) {
      waitingOnYou.push({
        id: `plan:blocked:${plan.id}`,
        kind: 'plan',
        severity: 'warn',
        title: `Plan needs input: ${plan.title || plan.name || 'Work plan'}`,
        detail: plan.issue || plan.reason || (steps.some(s => s?.status === 'review')
          ? 'Step result ready for your review.'
          : 'Paused waiting for your review.'),
        at: plan.updatedAt || null,
        action: { type: 'library', tab: 'plans', label: 'Open plan' },
      });
      continue;
    }
    const completed = plan?.status === 'completed' || plan?.phase === 'complete' ||
      (steps.length > 0 && steps.every(s => ['accepted', 'done', 'completed'].includes(s?.status) || Boolean(s?.accepted)));
    if (!completed) continue;

    const latestAcceptedAt = steps.reduce((latest, step) => {
      const acceptedAt = step?.accepted?.at;
      return parseTime(acceptedAt) > parseTime(latest) ? acceptedAt : latest;
    }, null);
    const completedAt = plan.updatedAt || plan.finishedAt || latestAcceptedAt;
    if (completedAt && now - parseTime(completedAt) <= RECENT_MS) {
      verifiedChanged.push({
        id: `plan:done:${plan.id}`,
        kind: 'plan',
        title: `Plan completed: ${plan.title || plan.name || 'Work plan'}`,
        detail: 'All steps finished.',
        at: completedAt,
        action: plan.conversationId
          ? { type: 'chat', conversationId: plan.conversationId, label: 'Open chat' }
          : { type: 'library', tab: 'plans', label: 'View plan' },
      });
    }
  }

  // 6. Pending approvals
  for (const approval of Array.isArray(approvals) ? approvals : []) {
    waitingOnYou.push({
      id: `approval:${approval.id}`,
      kind: 'approval',
      severity: 'error',
      title: `Approval waiting: ${approval.title || approval.tool || 'Action'}`,
      detail: approval.detail || 'Needs your confirmation before continuing.',
      at: approval.createdAt || null,
      action: approval.conversationId
        ? { type: 'chat', conversationId: approval.conversationId, label: 'Review' }
        : { type: 'approval', approvalId: approval.id, label: 'Review' },
    });
  }

  // 7. Unanswered question cards + Resumable recent chats
  const usableChats = (Array.isArray(conversations) ? conversations : [])
    .filter(chat => chat && !chat.private && !chat.archived && !chat.background)
    .sort((a, b) => parseTime(b.updatedAt) - parseTime(a.updatedAt));

  for (const chat of usableChats) {
    const messages = Array.isArray(chat.messages) ? chat.messages : [];
    const pendingQuestions = messages.flatMap(msg =>
      (Array.isArray(msg?.questions) ? msg.questions : []).filter(q => ['waiting', 'open'].includes(q?.status))
    );
    if (pendingQuestions.length > 0) {
      waitingOnYou.push({
        id: `question:${chat.id}`,
        kind: 'question',
        severity: 'warn',
        title: `Question in “${chat.title || 'Untitled chat'}”`,
        detail: `${pendingQuestions.length} unanswered ${pendingQuestions.length === 1 ? 'question' : 'questions'} waiting for your reply.`,
        at: chat.updatedAt || null,
        action: { type: 'chat', conversationId: chat.id, label: 'Answer' },
      });
    }
  }

  for (const chat of usableChats.slice(0, 4)) {
    const project = chat.projectId ? projectMap.get(chat.projectId) : null;
    const isRunning = runningSet.has(chat.id);
    const hasPending = waitingOnYou.some(item => item.action?.conversationId === chat.id);
    resume.push({
      id: chat.id,
      title: chat.title || 'Untitled chat',
      projectName: project?.name || '',
      folder: folderName(project?.folder || ''),
      updatedAt: chat.updatedAt || null,
      status: isRunning ? 'working' : hasPending ? 'waiting' : 'ready',
      provider: chat.provider || '',
    });
  }

  // 8. Broken configured integrations (quiet when healthy)
  const healthIssues = buildHealthIssues({
    mcpServers: integrations.mcpServers,
    mcpStatus: integrations.mcpStatus,
    phone: integrations.phone,
    sync: integrations.sync,
    messaging: integrations.messaging,
    chatMemory: integrations.chatMemory,
    updateStatus,
  });
  for (const issue of healthIssues) {
    waitingOnYou.push({
      id: `health:${issue.id}`,
      kind: 'health',
      severity: issue.severity,
      title: issue.label,
      detail: issue.detail,
      at: null,
      action: issue.destination.startsWith('settings:')
        ? { type: 'settings', section: issue.destination.slice('settings:'.length), label: 'Inspect' }
        : { type: 'navigate', page: issue.destination, label: 'Inspect' },
    });
  }

  verifiedChanged.sort((a, b) => parseTime(b.at) - parseTime(a.at));

  return {
    verifiedChanged: verifiedChanged.slice(0, 6),
    waitingOnYou: waitingOnYou.slice(0, 6),
    resume,
    silentSkipped,
    healthIssues,
  };
}
