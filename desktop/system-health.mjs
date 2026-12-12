// Pure System Health & Release Pipeline projection.
// Zero Node built-ins so both desktop and renderer bundles can import it directly.

/**
 * Build the 5-stage release timeline from update status:
 * Candidate -> Qualified -> Staged -> Installed -> Verified
 */
export function buildReleasePipeline(updateStatus = null) {
  const installed = updateStatus?.installed || null;
  const staged = updateStatus?.staged || null;
  const available = updateStatus?.available === true && !!staged;
  const last = updateStatus?.lastResult || null;
  const inProgress = updateStatus?.inProgress === true;
  const verifyingStartup = updateStatus?.verifyingStartup === true;
  const waitingToInstall = available && !inProgress && !verifyingStartup;
  const stagedBuildSuffix = available && installed?.version && staged?.version && installed.version === staged.version && staged.id
    ? staged.id.slice(0, 8)
    : '';
  const autoBlocked = updateStatus?.autoBlocked === true;
  const merge = updateStatus?.merge || null;
  const remoteRelease = updateStatus?.remote?.release || null;
  const rollbackAvailable = Boolean(updateStatus?.installation?.previousApp);

  const installedVerified = Boolean(
    installed?.id && (
      (last?.buildId === installed.id && last?.status === 'installed') ||
      installed.localQualification === 1 ||
      (!verifyingStartup && !inProgress && (!last || last.buildId !== installed.id || last.status === 'installed'))
    )
  );

  const hasCandidate = Boolean(available || remoteRelease || staged || installed);
  const qualified = Boolean(
    (available && (staged.localQualification === 1 || updateStatus?.source === 'public' || merge?.phase === 'verified')) ||
    (!available && installed)
  );
  const stages = [
    {
      id: 'candidate',
      label: 'Candidate',
      status: hasCandidate ? 'done' : 'pending',
      detail: available
        ? `v${staged.version || '?'}${stagedBuildSuffix ? ` · ${stagedBuildSuffix}` : ''}`
        : remoteRelease ? `v${remoteRelease.version || '?'}` : installed ? `v${installed.version || '?'}` : 'None',
    },
    {
      id: 'qualified',
      label: 'Qualified',
      status: merge?.required && merge.phase !== 'verified'
        ? 'warning'
        : qualified ? 'done' : remoteRelease ? 'active' : 'pending',
      detail: merge?.required && merge.phase !== 'verified'
        ? `Merge ${merge.phase || 'needed'}`
        : available
          ? (staged.localQualification === 1 ? 'Local QA passed' : 'Signed release')
          : installed ? 'Checks passed' : 'Waiting',
    },
    {
      id: 'staged',
      label: 'Staged',
      status: autoBlocked
        ? 'error'
        : available
          ? 'active'
          : installed ? 'done' : 'pending',
      detail: autoBlocked
        ? 'Previous install stopped'
        : available
          ? (stagedBuildSuffix ? `${stagedBuildSuffix} ready` : `v${staged.version || '?'} ready`)
          : installed ? `v${installed.version || '?'}` : 'None',
    },
    {
      id: 'installed',
      label: 'Installed',
      status: waitingToInstall
        ? (last?.status === 'failed' && last.buildId === staged?.id ? 'error' : 'pending')
        : inProgress
          ? 'active'
          : last?.status === 'failed' && (!installed || last.buildId !== installed.id)
            ? 'error'
            : installed ? 'done' : 'pending',
      detail: waitingToInstall
        ? (installed ? `Current v${installed.version || '?'}` : 'Pending apply')
        : inProgress
          ? 'Updating…'
          : installed ? `v${installed.version || '?'}` : 'Not installed',
    },
    {
      id: 'verified',
      label: 'Verified',
      status: verifyingStartup
        ? 'active'
        : last?.status === 'rolled-back' || last?.status === 'recovery-opened'
          ? 'warning'
          : !waitingToInstall && installedVerified ? 'done' : 'pending',
      detail: verifyingStartup
        ? 'Verifying startup…'
        : last?.status === 'rolled-back'
          ? 'Rolled back safely'
          : waitingToInstall ? 'After restart' : installedVerified ? 'Running clean' : 'Unverified',
    },
  ];

  return {
    supported: updateStatus?.supported === true,
    mode: updateStatus?.installation?.mode || '',
    installedVersion: installed?.version || '',
    installedId: installed?.id || '',
    stagedVersion: available ? (staged?.version || '') : '',
    stagedId: available ? (staged?.id || '') : '',
    available,
    inProgress,
    autoBlocked,
    rollbackAvailable,
    lastStatus: last?.status || '',
    lastMessage: last?.message || '',
    stages,
  };
}

/**
 * Returns only broken or degraded configured integrations and subsystems.
 * Healthy or unconfigured items produce zero noise (empty array).
 */
export function buildHealthIssues({
  mcpServers = [],
  mcpStatus = [],
  phone = null,
  sync = null,
  messaging = null,
  chatMemory = null,
  updateStatus = null,
} = {}) {
  const issues = [];
  const statusMap = new Map((Array.isArray(mcpStatus) ? mcpStatus : []).map(item => [item.id, item]));

  for (const server of Array.isArray(mcpServers) ? mcpServers : []) {
    if (!server?.enabled || server.featurePackage) continue;
    const st = statusMap.get(server.id);
    if (!st || st.connected || st.connecting) continue;
    const isError = Boolean(st.error || st.state === 'error');
    issues.push({
      id: `mcp:${server.id}`,
      severity: isError ? 'error' : 'warn',
      category: 'integration',
      label: `${server.name || server.id} ${isError ? 'error' : 'offline'}`,
      detail: st.error || 'Configured remote tool server is currently disconnected.',
      destination: 'tools',
    });
  }

  if (phone?.configured && phone?.enabled && !phone.connected && phone.error) {
    issues.push({
      id: 'phone:relay',
      severity: 'warn',
      category: 'integration',
      label: 'Phone relay unreachable',
      detail: phone.error,
      destination: 'settings:phone',
    });
  }

  if (sync?.enabled && !sync.connected && sync.error) {
    issues.push({
      id: 'sync:error',
      severity: 'warn',
      category: 'integration',
      label: 'Sync interrupted',
      detail: sync.error,
      destination: 'settings:integrations',
    });
  }

  for (const channel of ['discord', 'telegram']) {
    const ch = messaging?.[channel];
    if (ch?.enabled && (ch.error || ch.state === 'error')) {
      issues.push({
        id: `messaging:${channel}`,
        severity: 'warn',
        category: 'integration',
        label: `${channel === 'discord' ? 'Discord' : 'Telegram'} bridge issue`,
        detail: ch.error || 'Messaging bridge reported an error.',
        destination: 'settings:messaging',
      });
    }
  }

  const memErr = chatMemory?.lastError || chatMemory?.background?.lastError;
  if (chatMemory?.enabled && memErr) {
    issues.push({
      id: 'memory:worker',
      severity: 'warn',
      category: 'memory',
      label: 'Memory indexing paused',
      detail: String(memErr),
      destination: 'settings:memory',
    });
  }

  if (updateStatus?.autoBlocked) {
    issues.push({
      id: 'update:blocked',
      severity: 'warn',
      category: 'updates',
      label: 'Update needs retry',
      detail: updateStatus.lastResult?.message || 'Previous update attempt did not finish.',
      destination: 'settings:updates',
    });
  } else if (updateStatus?.lastResult?.status === 'failed' && (!updateStatus.installed || updateStatus.lastResult.buildId !== updateStatus.installed.id)) {
    issues.push({
      id: 'update:failed',
      severity: 'error',
      category: 'updates',
      label: 'Last update failed',
      detail: updateStatus.lastResult.message || 'Check Updates to retry or recover.',
      destination: 'settings:updates',
    });
  }

  return issues;
}
