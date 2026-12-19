import React, { useMemo, useState } from 'react';
import {
  Bug, Check, ChevronDown, ChevronRight, ExternalLink, LoaderCircle,
  Play, RotateCcw, Sparkles, Trash2, Unlink, X,
} from 'lucide-react';
import './issue-inbox.css';

const CATEGORY_LABELS = {
  image_export: 'Image export',
  worker_timeout: 'Worker timeout',
  tool_error: 'Tool error',
  provider_error: 'Provider error',
  ui_bug: 'UI bug',
  other: 'Issue',
};

function shortTime(iso) {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const diffSec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export default function IssueInboxStrip({
  inbox,
  running = false,
  onConfigure,
  onTriageNow,
  onUpdateItem,
  onClearClosed,
  onOpenChat,
}) {
  const [expanded, setExpanded] = useState(false);
  const [filter, setFilter] = useState('active');
  const [openDetails, setOpenDetails] = useState(() => new Set());
  const [busyId, setBusyId] = useState('');

  const items = Array.isArray(inbox?.items) ? inbox.items : [];
  const openCount = Number(inbox?.openCount || 0);
  const triagingCount = Number(inbox?.triagingCount || 0);
  const closedCount = Math.max(0, items.length - openCount - triagingCount);

  const visibleItems = useMemo(() => {
    if (filter === 'all') return items;
    return items.filter(item => item.status === 'open' || item.status === 'triaging');
  }, [items, filter]);

  if (!inbox?.targetConversationId) return null;

  const toggleDetails = id => {
    setOpenDetails(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const runAction = async (key, fn) => {
    if (busyId) return;
    setBusyId(key);
    try { await fn(); } finally { setBusyId(''); }
  };

  return (
    <section
      className={`issue-inbox-strip ${openCount > 0 ? 'has-open' : ''} ${expanded ? 'is-expanded' : ''}`}
      aria-label="Exomina Issue Inbox"
    >
      <div className="issue-inbox-bar">
        <button
          type="button"
          className="issue-inbox-summary"
          aria-expanded={expanded}
          onClick={() => setExpanded(v => !v)}
        >
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <Bug size={14} className="issue-inbox-icon" />
          <strong className="issue-inbox-title">Issue Inbox</strong>
          {openCount > 0 && <span className="issue-inbox-badge is-open">{openCount} open</span>}
          {triagingCount > 0 && (
            <span className="issue-inbox-badge is-triaging">
              <LoaderCircle size={11} className="spin" />
              {triagingCount} triaging
            </span>
          )}
          {openCount === 0 && triagingCount === 0 && (
            <span className="issue-inbox-meta">Watching other chats · 0 open</span>
          )}
          {inbox.autoTriageScheduled && openCount > 0 && (
            <span className="issue-inbox-meta">· Auto-triage queued</span>
          )}
        </button>

        <div className="issue-inbox-controls">
          <button
            type="button"
            className={`issue-inbox-pill ${inbox.autoTriage ? 'is-on' : ''}`}
            aria-pressed={inbox.autoTriage}
            disabled={busyId === 'auto'}
            title={inbox.autoTriage
              ? 'Auto-triage is on: reports queue here and automatically wake this chat when idle'
              : 'Queue only: reports collect here silently until you click Triage now or enable Auto-triage'}
            onClick={() => runAction('auto', () => onConfigure({ autoTriage: !inbox.autoTriage }))}
          >
            <Sparkles size={12} />
            <span>{inbox.autoTriage ? 'Auto-triage: On' : 'Auto-triage: Off'}</span>
          </button>

          <button
            type="button"
            className="issue-inbox-pill is-action"
            disabled={openCount === 0 || running || busyId === 'triage'}
            title={openCount === 0
              ? 'No open reports to triage'
              : running
                ? 'Wait for the current reply to finish'
                : 'Send open reports to this chat for investigation now'}
            onClick={() => runAction('triage', () => onTriageNow())}
          >
            {busyId === 'triage' ? <LoaderCircle size={12} className="spin" /> : <Play size={11} />}
            <span>Triage now</span>
          </button>
        </div>
      </div>

      {expanded && (
        <div className="issue-inbox-drawer">
          <div className="issue-inbox-drawer-head">
            <div className="issue-inbox-tabs" role="tablist" aria-label="Filter issues">
              <button
                type="button"
                role="tab"
                aria-selected={filter === 'active'}
                className={filter === 'active' ? 'active' : ''}
                onClick={() => setFilter('active')}
              >
                Open ({openCount + triagingCount})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filter === 'all'}
                className={filter === 'all' ? 'active' : ''}
                onClick={() => setFilter('all')}
              >
                All ({items.length})
              </button>
            </div>

            <div className="issue-inbox-drawer-actions">
              <label className="issue-inbox-check">
                <input
                  type="checkbox"
                  checked={inbox.captureRuntimeFaults !== false}
                  disabled={busyId === 'capture'}
                  onChange={e => runAction('capture', () => onConfigure({ captureRuntimeFaults: e.target.checked }))}
                />
                <span>Auto-capture runtime faults</span>
              </label>

              {closedCount > 0 && (
                <button
                  type="button"
                  className="issue-inbox-text-btn"
                  disabled={busyId === 'clear'}
                  onClick={() => runAction('clear', () => onClearClosed())}
                >
                  <Trash2 size={12} />
                  <span>Clear closed</span>
                </button>
              )}

              <button
                type="button"
                className="issue-inbox-text-btn"
                disabled={busyId === 'unbind'}
                title="Stop binding this chat as the Issue Inbox"
                onClick={() => runAction('unbind', () => onConfigure({ targetConversationId: null }))}
              >
                <Unlink size={12} />
                <span>Unbind</span>
              </button>
            </div>
          </div>

          {visibleItems.length === 0 ? (
            <p className="issue-inbox-empty">
              {filter === 'active'
                ? 'No open reports. Faults from other chats and internal runtime errors will appear here automatically.'
                : 'No issue reports recorded yet.'}
            </p>
          ) : (
            <ul className="issue-inbox-list">
              {visibleItems.map(item => {
                const isDetailOpen = openDetails.has(item.id);
                const closed = item.status === 'resolved' || item.status === 'dismissed';
                return (
                  <li key={item.id} className={`issue-inbox-card status-${item.status}`}>
                    <div className="issue-inbox-card-head">
                      <span className={`issue-cat-pill cat-${item.category}`}>
                        {CATEGORY_LABELS[item.category] || 'Issue'}
                      </span>
                      <span className="issue-source-tag">
                        {item.source === 'runtime' ? 'Runtime' : 'Chat report'}
                      </span>
                      {item.occurrences > 1 && (
                        <span className="issue-occ-pill" title={`Seen ${item.occurrences} times`}>
                          ×{item.occurrences}
                        </span>
                      )}
                      {item.sourceConversationTitle && (
                        <button
                          type="button"
                          className="issue-chat-link"
                          title={`Open ${item.sourceConversationTitle}`}
                          onClick={() => item.sourceConversationId && onOpenChat?.({ id: item.sourceConversationId })}
                        >
                          <span>{item.sourceConversationTitle}</span>
                          <ExternalLink size={10} />
                        </button>
                      )}
                      <span className="issue-time">{shortTime(item.lastSeenAt || item.createdAt)}</span>
                    </div>

                    <div className="issue-inbox-card-body">
                      <button
                        type="button"
                        className="issue-summary-btn"
                        aria-expanded={isDetailOpen}
                        onClick={() => toggleDetails(item.id)}
                      >
                        {isDetailOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        <span>{item.summary}</span>
                      </button>
                      {item.resolution && (
                        <p className="issue-resolution">Resolution: {item.resolution}</p>
                      )}
                      {isDetailOpen && (
                        <div className="issue-details-box">
                          {item.toolName && <div className="issue-detail-meta">Tool: <code>{item.toolName}</code> · ID: <code>{item.id}</code></div>}
                          {!item.toolName && <div className="issue-detail-meta">ID: <code>{item.id}</code></div>}
                          <pre className="issue-details-pre">{item.details}</pre>
                        </div>
                      )}
                    </div>

                    <div className="issue-inbox-card-actions">
                      {item.status === 'open' && (
                        <button
                          type="button"
                          className="issue-card-btn is-primary"
                          disabled={running || !!busyId}
                          onClick={() => runAction(`triage:${item.id}`, () => onTriageNow([item.id]))}
                        >
                          <Play size={11} />
                          <span>Triage</span>
                        </button>
                      )}
                      {!closed ? (
                        <>
                          <button
                            type="button"
                            className="issue-card-btn"
                            disabled={!!busyId}
                            onClick={() => runAction(`res:${item.id}`, () => onUpdateItem({ id: item.id, status: 'resolved' }))}
                          >
                            <Check size={11} />
                            <span>Resolve</span>
                          </button>
                          <button
                            type="button"
                            className="issue-card-btn"
                            disabled={!!busyId}
                            onClick={() => runAction(`dis:${item.id}`, () => onUpdateItem({ id: item.id, status: 'dismissed' }))}
                          >
                            <X size={11} />
                            <span>Dismiss</span>
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="issue-card-btn"
                          disabled={!!busyId}
                          onClick={() => runAction(`reopen:${item.id}`, () => onUpdateItem({ id: item.id, status: 'open' }))}
                        >
                          <RotateCcw size={11} />
                          <span>Reopen</span>
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
