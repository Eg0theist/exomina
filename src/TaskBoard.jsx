import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle, ArrowDown, Brain, Check, CheckCircle2, ChevronRight, Circle,
  ExternalLink, Eye, FileText, FolderOpen, HelpCircle, Image as ImageIcon,
  Layers, LayoutList, LoaderCircle, Maximize2, MessageSquare, MessageSquareReply,
  Pin, Sparkles, X, ZoomIn, ZoomOut,
} from 'lucide-react';
import { api } from './transport.js';
import { mediaBlob } from './image-assets.js';
import { formatDuration } from '../desktop/describe.mjs';
import { basenameOf, deriveTaskBoard } from './task-board.js';
import Markdown from './Markdown.jsx';
import SelectableText from './SelectableText.jsx';
import './task-board.css';

const thumbCache = new Map();
const inflightThumbs = new Map();
const MAX_THUMB_CACHE = 30;

function evictUnusedThumbs() {
  for (const [key, entry] of thumbCache) {
    if (thumbCache.size <= MAX_THUMB_CACHE) break;
    if (entry.refs > 0) continue;
    thumbCache.delete(key);
    if (entry.url?.startsWith('blob:')) {
      try { URL.revokeObjectURL(entry.url); } catch {}
    }
  }
}

async function fetchMediaObjectUrl({ conversationId, item, full = false }) {
  if (item.assetId) {
    const result = await api.invoke('asset.read', { id: item.assetId });
    const blob = await mediaBlob(result, item.attachment || { id: item.assetId, mimeType: result?.mimeType || 'image/png', kind: 'image' });
    return { url: URL.createObjectURL(blob), width: 0, height: 0, path: '' };
  }
  if (item.path) {
    const result = await api.invoke('chat.previewImage', { conversationId, path: item.path, full, maxDimension: full ? 0 : 480 });
    const bytes = Uint8Array.from(atob(result.dataBase64), ch => ch.charCodeAt(0));
    const blob = new Blob([bytes], { type: result.mimeType || 'image/png' });
    return { url: URL.createObjectURL(blob), width: result.width || 0, height: result.height || 0, path: result.path || item.path };
  }
  return null;
}

function acquireThumb({ conversationId, item }) {
  const key = `thumb:${conversationId || ''}:${item.assetId || item.path || ''}:${item.updatedAt || ''}`;
  const existing = thumbCache.get(key);
  if (existing) {
    thumbCache.delete(key);
    existing.refs++;
    thumbCache.set(key, existing);
    return { key, promise: Promise.resolve(existing) };
  }
  let pending = inflightThumbs.get(key);
  if (!pending) {
    pending = fetchMediaObjectUrl({ conversationId, item, full: false })
      .then(media => {
        if (!media) return null;
        const entry = { ...media, refs: 0 };
        thumbCache.set(key, entry);
        evictUnusedThumbs();
        return entry;
      })
      .finally(() => { inflightThumbs.delete(key); });
    inflightThumbs.set(key, pending);
  }
  const promise = pending.then(entry => {
    if (entry) entry.refs++;
    return entry;
  });
  return { key, promise };
}

function releaseThumb(key) {
  const entry = thumbCache.get(key);
  if (!entry) return;
  entry.refs = Math.max(0, entry.refs - 1);
  evictUnusedThumbs();
}

function useNow(active) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function PreviewThumb({ conversationId, item, compact = false, onOpen }) {
  const [state, setState] = useState({ status: 'idle', url: '' });

  useEffect(() => {
    if (!item?.isImage || (!item.path && !item.assetId) || !api) return undefined;
    let cancelled = false;
    let heldKey = null;
    setState({ status: 'loading', url: '' });
    const { key, promise } = acquireThumb({ conversationId, item });
    promise
      .then(media => {
        if (cancelled) {
          if (media) releaseThumb(key);
          return;
        }
        if (media?.url) {
          heldKey = key;
          setState({ status: 'ready', url: media.url, width: media.width, height: media.height });
        }
      })
      .catch(() => {
        if (!cancelled) setState({ status: 'error', url: '' });
      });
    return () => {
      cancelled = true;
      if (heldKey) releaseThumb(heldKey);
    };
  }, [conversationId, item?.assetId, item?.path, item?.updatedAt, item?.isImage]);

  if (!item?.isImage) return null;
  if (compact) {
    if (state.status !== 'ready') return <ImageIcon size={13} className="tb-strip-icon" aria-hidden="true" />;
    return <img className="tb-strip-thumb" src={state.url} alt="" decoding="async" />;
  }
  if (state.status === 'error') {
    return <div className="tb-thumb-fallback"><ImageIcon size={16} /><span>{basenameOf(item.path || item.title)}</span></div>;
  }
  return <button type="button" className="tb-thumb-trigger" onClick={() => onOpen?.(item)} title="Inspect full size" aria-label={`Inspect ${item.title} full size`}>
    {state.status === 'ready'
      ? <img src={state.url} alt={item.title} decoding="async" />
      : <span className="tb-thumb-loading"><LoaderCircle size={15} className="spin" /></span>}
    <span className="tb-thumb-zoom" aria-hidden="true"><Maximize2 size={12} /></span>
  </button>;
}

function BoardImageLightbox({ conversationId, item, onClose, onLink, onReply }) {
  const dialogRef = useRef(null);
  const closeRef = useRef(null);
  const [media, setMedia] = useState(null);
  const [error, setError] = useState('');
  const [actualSize, setActualSize] = useState(false);

  useLayoutEffect(() => {
    const node = dialogRef.current;
    if (node?.isConnected && !node.open) {
      if (typeof node.showModal === 'function') node.showModal();
      else node.setAttribute('open', '');
    }
    closeRef.current?.focus({ preventScroll: true });
    return () => { if (node?.open) node.close(); };
  }, []);

  useEffect(() => {
    if (!item) return undefined;
    let cancelled = false;
    let ownedUrl = '';
    setMedia(null);
    setError('');
    setActualSize(false);
    fetchMediaObjectUrl({ conversationId, item, full: true })
      .then(result => {
        if (cancelled) {
          if (result?.url?.startsWith('blob:')) { try { URL.revokeObjectURL(result.url); } catch {} }
          return;
        }
        ownedUrl = result?.url || '';
        setMedia(result);
      })
      .catch(cause => { if (!cancelled) setError(String(cause?.message || 'Image could not be loaded.')); });
    return () => {
      cancelled = true;
      if (ownedUrl.startsWith('blob:')) { try { URL.revokeObjectURL(ownedUrl); } catch {} }
    };
  }, [conversationId, item]);

  if (!item) return null;
  const meta = [
    item.title,
    media?.width && media?.height ? `${media.width} × ${media.height}` : '',
    item.path ? basenameOf(item.path) : '',
  ].filter(Boolean).join(' · ');

  return createPortal(
    <dialog
      ref={dialogRef}
      className="image-lightbox tb-lightbox"
      aria-label={`Preview: ${item.title}`}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === '+' || event.key === '=' || event.key === '0') { event.preventDefault(); setActualSize(v => !v); }
      }}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className="image-lightbox-shell" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
        <header className="image-lightbox-bar">
          <span className="image-lightbox-meta">{meta}</span>
          <div className="image-lightbox-actions">
            {onReply && <button type="button" className="image-lightbox-btn" onClick={() => { onReply(item); onClose(); }}>
              <MessageSquareReply size={14} /><span>Reply on this</span>
            </button>}
            {item.path && onLink && <button type="button" className="image-lightbox-btn" onClick={() => onLink(item.path)}>
              <FolderOpen size={14} /><span>Show file</span>
            </button>}
            {media?.url && <button type="button" className="image-lightbox-btn" aria-pressed={actualSize} onClick={() => setActualSize(v => !v)}>
              {actualSize ? <ZoomOut size={15} /> : <ZoomIn size={15} />}
              <span>{actualSize ? 'Fit to screen' : 'Actual size'}</span>
            </button>}
            <button ref={closeRef} type="button" className="image-lightbox-btn image-lightbox-close" aria-label="Close preview" onClick={onClose}>
              <X size={16} />
            </button>
          </div>
        </header>
        <div className={`image-lightbox-stage ${actualSize ? 'is-actual' : ''}`} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
          {error ? <p className="tb-lightbox-error" role="alert">{error}</p>
            : media?.url
              ? <img src={media.url} alt={item.title} className={actualSize ? 'is-actual' : ''} onClick={() => setActualSize(v => !v)} />
              : <div className="tb-lightbox-loading" role="status"><LoaderCircle size={22} className="spin" /><span>Loading full preview…</span></div>}
        </div>
        {item.detail && <div className="tb-lightbox-caption">{item.detail}</div>}
      </div>
    </dialog>,
    document.body,
  );
}

const KIND_LABELS = {
  preview: 'Preview',
  decision: 'Decision',
  finding: 'Finding',
  warning: 'Warning',
  artifact: 'File',
};

const FOLLOWUP_BADGE = {
  pending: 'Queued',
  working: 'Handling',
  handled: 'Done',
  blocked: 'Needs attention',
  cancelled: 'Stopped',
};

function StepIcon({ status }) {
  if (status === 'done') return <CheckCircle2 size={14} className="tb-step-icon is-done" aria-hidden="true" />;
  if (status === 'active') return <LoaderCircle size={14} className="tb-step-icon is-active spin" aria-hidden="true" />;
  if (status === 'blocked') return <AlertTriangle size={14} className="tb-step-icon is-blocked" aria-hidden="true" />;
  return <Circle size={13} className="tb-step-icon is-pending" aria-hidden="true" />;
}

/** Slim sticky live status strip pinned above the scrolling chat messages. */
export const TaskBriefStrip = memo(function TaskBriefStrip({
  conversationId,
  message,
  running = false,
  boardOpen = false,
  onToggleBoard,
  onOpenBoardTab,
  onOpenQuestion,
  onLink,
  onReplyHighlight,
}) {
  const now = useNow(running);
  const [lightboxItem, setLightboxItem] = useState(null);
  const board = useMemo(() => deriveTaskBoard(message, { running, now }), [message, running, now]);

  if (!board.hasContent) return null;

  const leadHighlight = board.attentionHighlights[0] || board.highlights[0] || null;
  const stepText = board.stepCounts.total > 0 ? `${board.stepCounts.done}/${board.stepCounts.total}` : '';
  const timeText = running && Number.isFinite(board.elapsedMs) ? formatDuration(board.elapsedMs) : '';

  return <>
    <section className={`task-brief-strip ${running ? 'is-running' : ''} ${boardOpen ? 'is-board-open' : ''}`} aria-label="Live task overview">
      <button type="button" className="tb-strip-main" onClick={onToggleBoard} title={boardOpen ? 'Hide Task Board' : 'Open Task Board'}>
        {running
          ? <span className="activity-pulse" aria-hidden="true" />
          : board.blockedFollowupsCount > 0
            ? <AlertTriangle size={14} className="tb-strip-warn" aria-hidden="true" />
            : <Check size={14} className="tb-strip-done" aria-hidden="true" />}
        <span className="tb-strip-phase">{board.phase || (running ? 'Working…' : 'Task summary')}</span>
        {stepText && <span className="tb-strip-meta">{stepText} steps</span>}
        {timeText && <span className="tb-strip-meta">{timeText}</span>}
      </button>

      <div className="tb-strip-pills">
        {leadHighlight && (
          <button
            type="button"
            className={`tb-strip-pill ${leadHighlight.attention ? 'is-attention' : ''}`}
            title={leadHighlight.detail || leadHighlight.title}
            onClick={() => {
              if (leadHighlight.isImage) setLightboxItem(leadHighlight);
              else onOpenBoardTab?.('overview');
            }}
          >
            {leadHighlight.isImage
              ? <PreviewThumb conversationId={conversationId} item={leadHighlight} compact />
              : <Pin size={12} aria-hidden="true" />}
            <span>{leadHighlight.title}</span>
            {board.highlights.length > 1 && <small>+{board.highlights.length - 1}</small>}
          </button>
        )}

        {board.openQuestions.length > 0 && (
          <button
            type="button"
            className="tb-strip-pill is-attention"
            onClick={() => onOpenQuestion?.(board.openQuestions[0].id)}
          >
            <HelpCircle size={12} aria-hidden="true" />
            <span>{board.openQuestions.length === 1 ? '1 question' : `${board.openQuestions.length} questions`}</span>
          </button>
        )}

        {board.followups.length > 0 && (
          <button
            type="button"
            className={`tb-strip-pill ${board.blockedFollowupsCount > 0 ? 'is-warn' : board.openFollowupsCount > 0 ? 'is-live' : ''}`}
            onClick={() => onOpenBoardTab?.('overview')}
            title="View follow-ups in the Task Board"
          >
            {board.openFollowupsCount > 0 ? <LoaderCircle size={12} className="spin" aria-hidden="true" /> : <MessageSquare size={12} aria-hidden="true" />}
            <span>
              {board.openFollowupsCount > 0
                ? `${board.openFollowupsCount} active follow-up${board.openFollowupsCount === 1 ? '' : 's'}`
                : `${board.followups.length} follow-up${board.followups.length === 1 ? '' : 's'}`}
            </span>
          </button>
        )}

        <button
          type="button"
          className={`tb-strip-toggle ${boardOpen ? 'active' : ''}`}
          aria-expanded={boardOpen}
          onClick={onToggleBoard}
        >
          <LayoutList size={13} aria-hidden="true" />
          <span>Board</span>
          <ChevronRight size={13} className="tb-strip-caret" aria-hidden="true" />
        </button>
      </div>
    </section>
    {lightboxItem && (
      <BoardImageLightbox
        conversationId={conversationId}
        item={lightboxItem}
        onClose={() => setLightboxItem(null)}
        onLink={onLink}
        onReply={onReplyHighlight}
      />
    )}
  </>;
});

/** Expandable right-hand Task Board panel: overview, previews/highlights, plan, follow-ups, updates and CoT. */
const TaskBoardPanel = memo(function TaskBoardPanel({
  conversationId,
  message,
  running = false,
  tab = 'overview',
  onTabChange,
  onJump,
  onLink,
  onReplyHighlight,
  onOpenQuestion,
  onClose,
}) {
  const now = useNow(running);
  const board = useMemo(() => deriveTaskBoard(message, { running, now }), [message, running, now]);
  const [lightboxItem, setLightboxItem] = useState(null);
  const cotScrollRef = useRef(null);
  const cotPinnedRef = useRef(true);

  const tailKey = `${board.beats.length}:${board.beats.at(-1)?.raw?.length || 0}`;
  useEffect(() => {
    if (tab !== 'reasoning' || !running || !cotPinnedRef.current) return;
    const el = cotScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [tab, running, tailKey]);

  const handleCotScroll = useCallback(() => {
    const el = cotScrollRef.current;
    if (!el) return;
    cotPinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 36;
  }, []);

  const progressPct = board.stepCounts.total > 0
    ? Math.round((board.stepCounts.done / board.stepCounts.total) * 100)
    : 0;

  return <>
    <aside className="task-board" aria-label="Task Board">
      <header className="tb-head">
        <div className="tb-head-title">
          <strong>Task Board</strong>
          <span role="status">
            {running
              ? `Live${Number.isFinite(board.elapsedMs) ? ` · ${formatDuration(board.elapsedMs)}` : ''}`
              : Number.isFinite(board.elapsedMs) ? `Done · ${formatDuration(board.elapsedMs)}` : 'Current task'}
          </span>
        </div>
        <button type="button" className="icon-button" aria-label="Close Task Board" title="Close Task Board" onClick={onClose}>
          <X size={16} />
        </button>
      </header>

      <nav className="tb-tabs" role="tablist" aria-label="Task Board views">
        <button type="button" role="tab" aria-selected={tab === 'overview'} className={tab === 'overview' ? 'active' : ''} onClick={() => onTabChange('overview')}>
          <Layers size={13} aria-hidden="true" /><span>Overview</span>
          {board.highlights.length > 0 && <small>{board.highlights.length}</small>}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'updates'} className={tab === 'updates' ? 'active' : ''} onClick={() => onTabChange('updates')}>
          <FileText size={13} aria-hidden="true" /><span>Updates</span>
          {board.notes.length > 0 && <small>{board.notes.length}</small>}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'reasoning'} className={tab === 'reasoning' ? 'active' : ''} onClick={() => onTabChange('reasoning')}>
          <Brain size={13} aria-hidden="true" /><span>Reasoning</span>
          {board.beats.length > 0 && <small>{board.beats.length}</small>}
        </button>
      </nav>

      {tab === 'overview' && (
        <div className="tb-body">
          <section className="tb-section tb-status-card">
            <div className="tb-status-row">
              {running ? <span className="activity-pulse" aria-hidden="true" /> : <Check size={14} className="tb-strip-done" aria-hidden="true" />}
              <strong className="tb-phase-label">{board.phase || (running ? 'Working on your request' : 'Ready')}</strong>
            </div>
            {board.summary && <p className="tb-summary-text">{board.summary}</p>}
            {running && board.liveGist && board.liveGist !== board.phase && (
              <p className="tb-live-gist"><Sparkles size={11} aria-hidden="true" /><span>{board.liveGist}</span></p>
            )}
            {board.stepCounts.total > 0 && (
              <div className="tb-progress-wrap" aria-label={`${board.stepCounts.done} of ${board.stepCounts.total} steps done`}>
                <div className="tb-progress-track"><div className="tb-progress-fill" style={{ width: `${progressPct}%` }} /></div>
                <span>{board.stepCounts.done}/{board.stepCounts.total}</span>
              </div>
            )}
          </section>

          {board.openQuestions.length > 0 && (
            <section className="tb-section">
              <h3 className="tb-section-title">Needs your input</h3>
              <ul className="tb-list">
                {board.openQuestions.map(q => (
                  <li key={q.id} className="tb-card is-attention">
                    <div className="tb-card-head">
                      <span className="tb-kind-pill is-attention"><HelpCircle size={11} />{q.header}</span>
                    </div>
                    <p className="tb-card-detail">{q.question}</p>
                    <div className="tb-card-actions">
                      <button type="button" className="tb-mini primary" onClick={() => onOpenQuestion?.(q.id)}>Answer</button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {board.highlights.length > 0 && (
            <section className="tb-section">
              <h3 className="tb-section-title">For your review &amp; highlights</h3>
              <ul className="tb-list">
                {board.highlights.map(item => (
                  <li key={item.id} className={`tb-card kind-${item.kind} ${item.attention ? 'is-attention' : ''}`}>
                    <div className="tb-card-head">
                      <span className={`tb-kind-pill kind-${item.kind}`}>{KIND_LABELS[item.kind] || 'Note'}</span>
                      {item.attention && <span className="tb-review-tag"><Eye size={11} />Look</span>}
                      {item.auto && <span className="tb-auto-tag">Auto</span>}
                    </div>
                    <strong className="tb-card-title">{item.title}</strong>
                    {item.isImage && <PreviewThumb conversationId={conversationId} item={item} onOpen={setLightboxItem} />}
                    {item.detail && <p className="tb-card-detail">{item.detail}</p>}
                    <div className="tb-card-actions">
                      {item.path && onLink && (
                        <button type="button" className="tb-mini" title={item.path} onClick={() => onLink(item.path)}>
                          <FolderOpen size={12} /><span>{basenameOf(item.path)}</span>
                        </button>
                      )}
                      {item.url && onLink && (
                        <button type="button" className="tb-mini" title={item.url} onClick={() => onLink(item.url)}>
                          <ExternalLink size={12} /><span>Open link</span>
                        </button>
                      )}
                      {item.stepId && onJump && (
                        <button type="button" className="tb-mini" onClick={() => onJump(item.stepId.startsWith('brief:') ? { kind: 'brief', id: item.id } : { kind: 'step', id: item.stepId })}>
                          Jump
                        </button>
                      )}
                      {onReplyHighlight && (
                        <button type="button" className="tb-mini accent" onClick={() => onReplyHighlight(item)}>
                          <MessageSquareReply size={12} /><span>Reply on this</span>
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {board.steps.length > 0 && (
            <section className="tb-section">
              <h3 className="tb-section-title">Plan</h3>
              <ol className="tb-plan-list">
                {board.steps.map(step => (
                  <li key={step.id} className={`tb-plan-row status-${step.status}`}>
                    <StepIcon status={step.status} />
                    <div>
                      <span className="tb-plan-label">{step.label}</span>
                      {step.detail && <p className="tb-plan-detail">{step.detail}</p>}
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          )}

          {board.followups.length > 0 && (
            <section className="tb-section">
              <h3 className="tb-section-title">Follow-ups ({board.followups.length})</h3>
              <ul className="tb-list">
                {board.followups.map(item => (
                  <li key={item.id} className={`tb-followup-row status-${item.taskStatus}`}>
                    <button type="button" className="tb-followup-jump" onClick={() => onJump?.({ kind: 'followup', id: item.id })}>
                      <div className="tb-followup-top">
                        <span className={`tb-followup-badge status-${item.taskStatus}`}>
                          {item.isOpen && <LoaderCircle size={11} className="spin" aria-hidden="true" />}
                          {FOLLOWUP_BADGE[item.taskStatus] || item.taskStatus}
                        </span>
                        <ChevronRight size={13} className="tb-jump-arrow" aria-hidden="true" />
                      </div>
                      <p className="tb-followup-text">{item.excerpt}</p>
                      {item.summary && <p className="tb-followup-summary">{item.summary}</p>}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {!board.highlights.length && !board.steps.length && !board.followups.length && !board.openQuestions.length && (
            <p className="tb-empty">Key highlights, visual previews, checklist progress, and follow-ups will collect here automatically as the task progresses.</p>
          )}
        </div>
      )}

      {tab === 'updates' && (
        <div className="tb-body">
          {!board.notes.length
            ? <p className="tb-empty">Progress updates written during work will stay pinned here, even across long tasks and chat switches.</p>
            : <ol className="tb-updates-list">
                {board.notes.map(note => (
                  <li key={note.id} className="tb-update-card">
                    <div className="tb-update-prose">
                      <SelectableText as="div"><Markdown text={note.text} onLink={onLink} /></SelectableText>
                    </div>
                    <div className="tb-card-actions">
                      {onJump && <button type="button" className="tb-mini" onClick={() => onJump({ kind: 'step', id: note.id })}>Jump in chat</button>}
                    </div>
                  </li>
                ))}
              </ol>}
        </div>
      )}

      {tab === 'reasoning' && (
        <div className="tb-body tb-reasoning-body" ref={cotScrollRef} onScroll={handleCotScroll}>
          {!board.beats.length
            ? <p className="tb-empty">Chain-of-thought reasoning will stream here when the active model reports it.</p>
            : <>
                <ol className="cot-beats tb-cot-beats">
                  {board.beats.map((beat, index) => (
                    <li key={beat.id} className={`cot-beat ${beat.live ? 'is-live' : ''} ${index === board.beats.length - 1 ? 'is-latest' : ''}`}>
                      {beat.toolsBefore > 0 && <div className="cot-gap" aria-hidden="true">
                        {Array.from({ length: Math.min(beat.toolsBefore, 8) }, (_, i) => <i key={i} />)}
                      </div>}
                      <div className="cot-beat-inner">
                        {(beat.heading || beat.durationMs >= 1000) && <div className="cot-beat-head">
                          {beat.heading && <strong className="cot-beat-title">{beat.heading}</strong>}
                          {beat.durationMs >= 1000 && <time className="cot-beat-time">{formatDuration(beat.durationMs)}</time>}
                        </div>}
                        {beat.body
                          ? <SelectableText as="div" className="cot-beat-prose"><Markdown text={beat.body} onLink={onLink} /></SelectableText>
                          : !beat.heading && beat.live ? <p className="cot-beat-waiting">Thinking through the next step…</p> : null}
                      </div>
                    </li>
                  ))}
                </ol>
                {board.beats.length > 3 && (
                  <button
                    type="button"
                    className="tb-cot-latest"
                    onClick={() => {
                      cotPinnedRef.current = true;
                      if (cotScrollRef.current) cotScrollRef.current.scrollTop = cotScrollRef.current.scrollHeight;
                    }}
                  >
                    <ArrowDown size={12} /><span>Latest reasoning</span>
                  </button>
                )}
              </>}
        </div>
      )}
    </aside>

    {lightboxItem && (
      <BoardImageLightbox
        conversationId={conversationId}
        item={lightboxItem}
        onClose={() => setLightboxItem(null)}
        onLink={onLink}
        onReply={onReplyHighlight}
      />
    )}
  </>;
});
export default TaskBoardPanel;
