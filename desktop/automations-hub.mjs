// Unified Automations hub projection: normalizes Schedules & Watches,
// Folder Triggers, Work Plans, and Feature Automations under one mental model.
// Zero Node built-ins so both desktop and renderer bundles can import it directly.

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function scheduleSummary(task) {
  if (task.frequency === 'interval') return `Every ${task.intervalMinutes}m${task.watch ? ' · watch' : ''}`;
  if (task.frequency === 'once') return 'One-time schedule';
  if (task.frequency === 'weekly') return `Weekly · ${DAYS[task.day] || 'day'} ${task.time || ''}`.trim();
  return `Daily · ${task.time || ''}`.trim();
}

/**
 * Unifies all 4 Exomina automation types into one sortable, filterable overview.
 */
export function buildAutomationsOverview({
  schedules = [],
  triggers = [],
  triggerSettings = {},
  workPlans = [],
  features = [],
  projects = [],
} = {}) {
  const projectMap = new Map((Array.isArray(projects) ? projects : []).map(p => [p.id, p.name]));
  const scheduleMap = new Map((Array.isArray(schedules) ? schedules : []).map(s => [s.id, s]));
  const items = [];

  for (const task of Array.isArray(schedules) ? schedules : []) {
    const lastStatus = task?.last?.status || '';
    const quiet = Boolean(task?.watch && lastStatus === 'quiet');
    const needsAttention = Boolean(
      task?.recoveryRequired ||
      task?.projectMissing ||
      ['failed', 'source_changed', 'source_unavailable'].includes(lastStatus)
    );
    const state = needsAttention
      ? 'needs-attention'
      : lastStatus === 'running'
        ? 'running'
        : task.enabled ? 'active' : 'paused';
    items.push({
      id: `schedule:${task.id}`,
      rawId: task.id,
      kind: 'schedule',
      kindLabel: task.watch ? 'Watch' : 'Schedule',
      name: task.name || 'Untitled schedule',
      summary: scheduleSummary(task),
      detail: task.projectMissing
        ? 'Assigned project is missing.'
        : task.recoveryRequired
          ? 'Review recovered history before resuming.'
          : task.last?.error || (quiet ? 'Quiet · nothing to report' : lastStatus ? `Last run: ${lastStatus}` : 'No recorded run'),
      projectName: task.projectId ? (projectMap.get(task.projectId) || '') : '',
      enabled: task.enabled === true,
      state,
      quiet,
      needsAttention,
      canRun: !task.projectMissing && !task.recoveryRequired && lastStatus !== 'running',
      nextRun: task.enabled && !task.projectMissing ? task.nextRun || null : null,
      conversationId: task.last?.conversationId || task.conversationId || null,
      sourceTab: 'tasks',
    });
  }

  const triggersGloballyOn = triggerSettings?.enabled !== false;
  for (const trigger of Array.isArray(triggers) ? triggers : []) {
    const linked = scheduleMap.get(trigger.taskId);
    const needsAttention = Boolean(trigger.taskMissing || trigger.projectMissing || trigger.needsSourceReview);
    const active = triggersGloballyOn && trigger.enabled === true && !needsAttention;
    items.push({
      id: `trigger:${trigger.id}`,
      rawId: trigger.id,
      kind: 'trigger',
      kindLabel: 'Folder trigger',
      name: trigger.name || 'Folder trigger',
      summary: trigger.folder || 'Watched folder',
      detail: trigger.taskMissing
        ? 'Linked schedule is missing.'
        : trigger.projectMissing
          ? 'Linked project is missing.'
          : trigger.needsSourceReview
            ? 'Review source changes before re-arming.'
            : `${trigger.filter ? `Filter: ${trigger.filter} · ` : ''}Runs ${linked?.name || 'linked task'}`,
      projectName: linked?.projectId ? (projectMap.get(linked.projectId) || '') : '',
      enabled: trigger.enabled === true,
      state: needsAttention ? 'needs-attention' : active ? 'active' : 'paused',
      quiet: false,
      needsAttention,
      nextRun: null,
      conversationId: null,
      sourceTab: 'tasks',
    });
  }

  for (const plan of Array.isArray(workPlans) ? workPlans : []) {
    const status = String(plan.status || 'draft');
    const steps = Array.isArray(plan.steps) ? plan.steps : [];
    const doneSteps = steps.filter(s => ['accepted', 'done', 'completed'].includes(s?.status) || Boolean(s?.accepted)).length;
    const needsAttention = ['blocked', 'needs-review', 'failed'].includes(status) || Boolean(plan.issue) || Boolean(plan.stopReason) ||
      steps.some(s => ['review', 'interrupted', 'missing', 'revision requested'].includes(s?.status));
    const running = !needsAttention && (
      ['running', 'active', 'in-progress'].includes(status) || plan.phase === 'running' ||
      steps.some(s => ['running', 'starting', 'coordinator reviewing', 'review queued'].includes(s?.status))
    );
    const completed = !needsAttention && !running && (
      ['completed', 'done', 'complete'].includes(status) || plan.phase === 'complete' || (steps.length > 0 && doneSteps === steps.length)
    );
    items.push({
      id: `plan:${plan.id}`,
      rawId: plan.id,
      kind: 'plan',
      kindLabel: 'Work plan',
      name: plan.title || plan.name || 'Work plan',
      summary: steps.length ? `${doneSteps}/${steps.length} steps complete` : `Status: ${plan.phase || status}`,
      detail: plan.issue || plan.reason || (steps.some(s => s?.status === 'review')
        ? 'Step result ready for your review.'
        : steps.some(s => ['interrupted', 'missing'].includes(s?.status))
          ? 'A step was interrupted or its chat is missing.'
          : plan.goal || 'Multi-step automated plan.'),
      projectName: plan.projectId ? (projectMap.get(plan.projectId) || '') : '',
      enabled: running,
      state: needsAttention ? 'needs-attention' : running ? 'running' : completed ? 'completed' : 'paused',
      quiet: false,
      needsAttention,
      nextRun: null,
      conversationId: plan.conversationId || null,
      sourceTab: 'plans',
    });
  }

  for (const feature of Array.isArray(features) ? features : []) {
    const autos = feature?.app?.automations || [];
    const hostAutomations = feature?.hostState?.automations || {};
    for (const auto of autos) {
      const entry = hostAutomations[auto.id] || {};
      const enabled = feature.enabled === true && entry.enabled === true;
      const needsAttention = Boolean(entry.lastError || feature.error);
      const cadence = auto.every ? `Every ${auto.every}m` : auto.daily ? `Daily · ${auto.daily}` : 'Scheduled';
      items.push({
        id: `feature:${feature.id}:${auto.id}`,
        rawId: auto.id,
        featureId: feature.id,
        kind: 'feature',
        kindLabel: 'Feature automation',
        name: `${feature.name || feature.id} · ${auto.title || auto.id}`,
        summary: cadence,
        detail: entry.lastError || feature.error || (enabled ? 'Enabled inside feature sandbox.' : 'Off until enabled in Tools.'),
        projectName: '',
        enabled,
        state: needsAttention ? 'needs-attention' : enabled ? 'active' : 'paused',
        quiet: false,
        needsAttention,
        nextRun: entry.nextRunAt || null,
        conversationId: null,
        sourceTab: 'tools',
      });
    }
  }

  const order = { 'needs-attention': 0, running: 1, active: 2, paused: 3, completed: 4 };
  items.sort((a, b) => (order[a.state] ?? 9) - (order[b.state] ?? 9) || a.name.localeCompare(b.name));

  const counts = {
    total: items.length,
    active: items.filter(i => i.state === 'active' || i.state === 'running').length,
    paused: items.filter(i => i.state === 'paused').length,
    needsAttention: items.filter(i => i.needsAttention).length,
    quietWatches: items.filter(i => i.quiet).length,
    byKind: {
      schedule: items.filter(i => i.kind === 'schedule').length,
      trigger: items.filter(i => i.kind === 'trigger').length,
      plan: items.filter(i => i.kind === 'plan').length,
      feature: items.filter(i => i.kind === 'feature').length,
    },
  };

  return { items, counts };
}
