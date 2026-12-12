import React, { useMemo, useState } from 'react';
import { Check, MessageSquarePlus, X } from 'lucide-react';
import { computeInlineDiff, formatRevisionPrompt } from '../desktop/inline-annotations.mjs';
import './inline-annotate.css';

export function InlineTextAnnotator({ quote = '', onAdd, onClose }) {
  const hasSelectedQuote = Boolean(quote && quote.trim());
  const [excerpt, setExcerpt] = useState(quote);
  const [note, setNote] = useState('');

  const submit = event => {
    event.preventDefault();
    if (!note.trim()) return;
    onAdd?.({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      kind: 'text',
      quote: excerpt.trim().slice(0, 280),
      note: note.trim(),
    });
    setNote('');
    onClose?.();
  };

  return (
    <form className="inline-annotate-box" onSubmit={submit} aria-label="Add inline text annotation">
      {hasSelectedQuote ? (
        <blockquote className="inline-annotate-quote">“{excerpt}”</blockquote>
      ) : (
        <input
          type="text"
          className="inline-annotate-input"
          aria-label="Passage to revise (optional)"
          placeholder="Optional snippet from the reply to anchor this note"
          value={excerpt}
          onChange={e => setExcerpt(e.target.value)}
        />
      )}
      <textarea
        autoFocus
        rows={2}
        maxLength={1000}
        aria-label="Revision note"
        placeholder="What should change here? (e.g. tighten pacing, keep this detail, make tone calmer)"
        value={note}
        onChange={e => setNote(e.target.value)}
      />
      <div className="inline-annotate-actions">
        <button type="button" className="text-button" onClick={onClose}>Cancel</button>
        <button type="submit" className="primary-button small" disabled={!note.trim()}>
          <Check size={13} />Keep note
        </button>
      </div>
    </form>
  );
}

export function InlineAnnotationTray({ annotations = [], onRemove, onClear, onInsertDraft }) {
  if (!annotations.length) return null;
  return (
    <section className="inline-annotation-tray" aria-label="Inline revision notes">
      <div className="inline-annotation-tray-head">
        <strong><MessageSquarePlus size={13} style={{ verticalAlign: '-2px', marginRight: 6 }} aria-hidden="true" />{annotations.length} inline revision {annotations.length === 1 ? 'note' : 'notes'}</strong>
        <div className="inline-annotate-actions">
          <button type="button" className="text-button" onClick={onClear}>Clear</button>
          <button type="button" className="primary-button small" onClick={() => onInsertDraft?.(formatRevisionPrompt(annotations))}>
            Add to draft
          </button>
        </div>
      </div>
      <ul className="inline-annotation-list">
        {annotations.map((item, idx) => (
          <li key={item.id || idx} className="inline-annotation-item">
            <div className="inline-annotation-item-body">
              <small>
                {item.kind === 'image'
                  ? `${item.label || `Image ${(item.imageIndex ?? 0) + 1}`} · x=${item.box?.x ?? 0}% y=${item.box?.y ?? 0}% (${item.box?.w ?? 0}×${item.box?.h ?? 0}%)`
                  : item.quote ? `“${item.quote}”` : 'General note'}
              </small>
              <span>{item.note}</span>
            </div>
            <button type="button" className="icon-button" aria-label={`Remove annotation ${idx + 1}`} onClick={() => onRemove?.(item.id)}>
              <X size={13} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function InlineReplyCompare({ beforeText = '', afterText = '', onClose }) {
  const diff = useMemo(() => computeInlineDiff(beforeText, afterText), [beforeText, afterText]);
  return (
    <section className="inline-compare-panel" aria-label="Before and after comparison">
      <div className="inline-compare-head">
        <span>Before / after comparison · +{diff.added} / -{diff.removed} lines{diff.truncated ? ' (truncated)' : ''}</span>
        {onClose && <button type="button" className="text-button" onClick={onClose}>Hide compare</button>}
      </div>
      {diff.changed ? (
        <pre className="inline-compare-body">
          {diff.segments.map((seg, idx) => (
            <span key={idx} className={`inline-compare-line ${seg.type}`}>
              {seg.type === 'added' ? '+ ' : seg.type === 'removed' ? '- ' : '  '}{seg.text}{'\n'}
            </span>
          ))}
        </pre>
      ) : (
        <small>Both replies have identical text.</small>
      )}
    </section>
  );
}
