import React, { useCallback, useRef, useState } from 'react';
import { Gauge } from 'lucide-react';
import useDismiss from './useDismiss.js';
import './context-meter.css';

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes >= 10240 ? 0 : 1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function latestContextSummary(messages = []) {
  const latest = [...(Array.isArray(messages) ? messages : [])]
    .reverse()
    .find(m => m?.role === 'assistant' && m?.contextMetrics?.snapshots?.length);
  const snap = latest?.contextMetrics?.snapshots?.at(-1);
  if (!snap) return null;
  const total = snap.promptBytes || 0;
  const bd = snap.breakdown || null;
  const maxBytes = bd?.maxBytes || 200_000;
  const pct = Math.min(100, Math.round((total / Math.max(1, maxBytes)) * 100));
  return { snap, total, bd, maxBytes, pct, warn: pct >= 75 };
}

export default function ContextMeter({ messages = [], smartRouting = false, embedded = false }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(wrap, open, close);

  const summary = latestContextSummary(messages);
  if (!summary) return null;
  const { snap, total, bd, pct, warn } = summary;

  // Breakdown rows only include sections inside the assembled prompt so they reconcile to `total`.
  // Tool schemas are transmitted out-of-band and shown separately in the footer.
  const parts = bd ? [
    { label: 'Chat history', bytes: bd.chatBytes || 0 },
    { label: 'Memory & notes', bytes: bd.memoryBytes || 0 },
    { label: 'Attachments', bytes: bd.attachmentsBytes || 0 },
    { label: 'System & prompt', bytes: bd.systemBytes || 0 },
    { label: 'Unclassified prompt context', bytes: bd.unclassifiedBytes || 0 },
  ].filter(p => p.bytes > 0) : [
    { label: 'Chat tree', bytes: snap.treeViewBytes || 0 },
    { label: 'Other prompt context', bytes: Math.max(0, total - (snap.treeViewBytes || 0)) },
  ].filter(p => p.bytes > 0);

  const denom = Math.max(1, total, parts.reduce((sum, p) => sum + p.bytes, 0));
  const separateToolsBytes = bd?.toolsBytes > 0 ? bd.toolsBytes : 0;

  const breakdownContent = (
    <>
      <div className="context-meter-head">
        <strong>Last turn prompt · {formatBytes(total)}</strong>
        <span className={`context-meter-bar ${warn ? 'warn' : ''}`} title={bd?.maxBytes ? `${pct}% of provider prompt budget` : undefined} aria-hidden="true">
          <span style={{ width: `${Math.max(8, pct)}%` }} />
        </span>
      </div>
      <div className="context-meter-rows">
        {parts.map(part => {
          const share = Math.min(100, Math.round((part.bytes / denom) * 100));
          return (
            <div key={part.label} className="context-meter-row">
              <span>{part.label}</span>
              <span>{formatBytes(part.bytes)}</span>
              <div className="context-meter-track" aria-hidden="true">
                <span style={{ width: `${Math.max(2, share)}%` }} />
              </div>
            </div>
          );
        })}
      </div>
      <div className="context-meter-foot">
        {snap.resumedSession ? 'Resumed session (delta sent)' : 'Full turn prompt'} · {snap.lane === 'chat' ? 'Lean chat lane' : 'Tools lane'}
        {separateToolsBytes > 0 ? ` · ${formatBytes(separateToolsBytes)} tool schemas (separate)` : ''}
        {smartRouting ? ' · Smart route on' : ''}
        {Number.isFinite(snap.cacheMarkedBytes) && snap.cacheMarkedBytes > 0 ? ` · ${formatBytes(snap.cacheMarkedBytes)} cache-marked` : ''}
      </div>
    </>
  );

  if (embedded) {
    return (
      <div className="context-meter-embedded" aria-label="Context breakdown">
        {breakdownContent}
      </div>
    );
  }

  return (
    <div className="context-meter-wrap" ref={wrap}>
      <button
        type="button"
        className="context-meter-chip"
        aria-label={`Context size ${formatBytes(total)}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={`Last turn prompt: ${formatBytes(total)}${bd?.maxBytes ? ` (${pct}% of budget)` : ''} · Click for breakdown`}
        onClick={() => setOpen(v => !v)}
      >
        <Gauge size={12} aria-hidden="true" />
        <span>{formatBytes(total)}</span>
        <span className={`context-meter-bar ${warn ? 'warn' : ''}`} aria-hidden="true">
          <span style={{ width: `${Math.max(8, pct)}%` }} />
        </span>
      </button>

      {open && (
        <div className="context-meter-popover" role="dialog" aria-label="Context breakdown">
          {breakdownContent}
        </div>
      )}
    </div>
  );
}
