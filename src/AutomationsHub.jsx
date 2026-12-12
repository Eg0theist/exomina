import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowRight, Pause, Play, RefreshCw, Sparkles } from 'lucide-react';
import { api } from './transport.js';
import { buildAutomationsOverview } from '../desktop/automations-hub.mjs';
import './automations-hub.css';

const FILTERS = [
  ['all', 'All'],
  ['attention', 'Needs attention'],
  ['schedule', 'Schedules & watches'],
  ['trigger', 'Folder triggers'],
  ['plan', 'Work plans'],
  ['feature', 'Feature automations'],
];

export default function AutomationsHub({
  schedules = [],
  projects = [],
  conversations = [],
  onChooseTab,
  onSettings,
  onOpenChat,
  onOpenTools,
  onRefresh,
}) {
  const [filter, setFilter] = useState('all');
  const [showQuiet, setShowQuiet] = useState(false);
  const [extra, setExtra] = useState({ triggers: [], triggerSettings: {}, workPlans: [], features: [] });
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const result = await api.invoke('automations.overview');
      if (result) setExtra(result);
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const unsub = api.onEvent?.(event => {
      if (['state.changed', 'agent.changed', 'plans.changed', 'features.changed'].includes(event.type)) load();
    });
    return () => unsub?.();
  }, [load]);

  const overview = useMemo(() => buildAutomationsOverview({
    schedules: extra.schedules || schedules,
    triggers: extra.triggers || [],
    triggerSettings: extra.triggerSettings || {},
    workPlans: extra.workPlans || [],
    features: extra.features || [],
    projects,
  }), [extra, schedules, projects]);

  const visibleItems = useMemo(() => overview.items.filter(item => {
    if (!showQuiet && item.quiet && filter === 'all') return false;
    if (filter === 'attention') return item.needsAttention;
    if (filter !== 'all') return item.kind === filter;
    return true;
  }), [overview.items, filter, showQuiet]);

  const runAction = async (id, fn) => {
    setBusyId(id);
    setError('');
    try {
      await fn();
      await load();
      await onRefresh?.();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusyId('');
    }
  };

  return (
    <section className="automations-hub" aria-label="Unified automations">
      <div className="automations-summary">
        <div className="automations-summary-stats">
          <span><strong>{overview.counts.active}</strong> active</span>
          <span><strong>{overview.counts.paused}</strong> paused</span>
          {overview.counts.needsAttention > 0 && <span><strong>{overview.counts.needsAttention}</strong> {overview.counts.needsAttention === 1 ? 'needs' : 'need'} attention</span>}
          {overview.counts.quietWatches > 0 && <span><strong>{overview.counts.quietWatches}</strong> quiet {overview.counts.quietWatches === 1 ? 'watch' : 'watches'}</span>}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {overview.counts.quietWatches > 0 && (
            <label className="automations-quiet-toggle">
              <input type="checkbox" checked={showQuiet} onChange={e => setShowQuiet(e.target.checked)} />
              Show quiet watches
            </label>
          )}
          <button type="button" className="text-button" onClick={load} disabled={loading}>
            <RefreshCw size={13} />Refresh
          </button>
        </div>
      </div>

      <div className="automations-filters" role="group" aria-label="Filter automations">
        {FILTERS.map(([id, label]) => {
          const count = id === 'all'
            ? overview.counts.total - (showQuiet ? 0 : overview.counts.quietWatches)
            : id === 'attention'
              ? overview.counts.needsAttention
              : overview.counts.byKind[id] || 0;
          return (
            <button
              key={id}
              type="button"
              className={`automations-filter-btn ${filter === id ? 'active' : ''}`}
              aria-pressed={filter === id}
              onClick={() => setFilter(id)}
            >
              {label} ({count})
            </button>
          );
        })}
      </div>

      {error && <p className="inline-error" role="alert">{error}</p>}
      {loading && !overview.items.length && <p role="status">Loading automations…</p>}

      {visibleItems.length > 0 ? (
        <div className="workbench-cards">
          {visibleItems.map(item => (
            <section className="workbench-card" key={item.id} aria-label={item.name}>
              <div className="workbench-card-title">
                <h2>{item.name}</h2>
                <span className="tag">{item.kindLabel}</span>
                <span className={`tag ${item.needsAttention ? 'automation-tag-attention' : item.state === 'active' || item.state === 'running' ? 'automation-tag-active' : ''}`}>
                  {item.state === 'needs-attention' ? 'Needs attention' : item.state === 'running' ? 'Running' : item.state === 'active' ? 'Active' : item.state === 'completed' ? 'Completed' : 'Paused'}
                </span>
              </div>
              <div className="automation-card-meta">
                <span>{item.summary}</span>
                {item.projectName && <span>· {item.projectName}</span>}
                {item.nextRun && <span>· Next: {new Date(item.nextRun).toLocaleString()}</span>}
              </div>
              <p>{item.detail}</p>
              <div className="workbench-actions">
                {item.kind === 'schedule' && (
                  <>
                    <button type="button" className="secondary-button" disabled={busyId === item.id || item.canRun === false || item.state === 'running'} onClick={() => runAction(item.id, () => api.invoke('schedules.run', { id: item.rawId }))}>
                      <Play size={13} />Run now
                    </button>
                    <button type="button" className="secondary-button" disabled={busyId === item.id} onClick={() => runAction(item.id, () => api.invoke('schedules.toggle', { id: item.rawId, enabled: !item.enabled }))}>
                      {item.enabled ? <Pause size={13} /> : <Play size={13} />}
                      {item.enabled ? 'Pause' : 'Resume'}
                    </button>
                    <button type="button" className="text-button" onClick={() => onChooseTab?.('tasks', item.rawId)}>
                      Configure<ArrowRight size={13} />
                    </button>
                  </>
                )}
                {item.kind === 'trigger' && (
                  <button type="button" className="text-button" onClick={() => onSettings ? onSettings('local-ai') : onChooseTab?.('tasks')}>
                    Manage triggers<ArrowRight size={13} />
                  </button>
                )}
                {item.kind === 'plan' && (
                  <button type="button" className="secondary-button" onClick={() => onChooseTab?.('plans')}>
                    Open work plan<ArrowRight size={13} />
                  </button>
                )}
                {item.kind === 'feature' && (
                  <>
                    <button type="button" className="secondary-button" disabled={busyId === item.id} onClick={() => runAction(item.id, () => api.invoke('features.automation', { id: item.featureId, automation: item.rawId, action: item.enabled ? 'off' : 'on' }))}>
                      {item.enabled ? <Pause size={13} /> : <Play size={13} />}
                      {item.enabled ? 'Turn off' : 'Turn on'}
                    </button>
                    {onOpenTools && (
                      <button type="button" className="text-button" onClick={onOpenTools}>
                        Open in Tools<ArrowRight size={13} />
                      </button>
                    )}
                  </>
                )}
                {item.conversationId && conversations.some(c => c.id === item.conversationId) && (
                  <button type="button" className="text-button" onClick={() => onOpenChat?.(conversations.find(c => c.id === item.conversationId))}>
                    Open chat<ArrowRight size={13} />
                  </button>
                )}
              </div>
            </section>
          ))}
        </div>
      ) : !loading && (
        <div className="workbench-empty">
          <Sparkles size={26} strokeWidth={1.3} />
          <h2>{filter === 'attention' ? 'Nothing blocked or broken' : 'No automations match this filter'}</h2>
          <p>{overview.counts.quietWatches > 0 && !showQuiet && filter === 'all' ? `${overview.counts.quietWatches} quiet watch${overview.counts.quietWatches === 1 ? ' is' : 'es are'} staying out of your way. Toggle "Show quiet watches" to inspect them.` : 'Schedules, folder triggers, work plans, and feature automations all appear here together.'}</p>
        </div>
      )}
    </section>
  );
}
