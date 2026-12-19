import React, { useEffect, useRef, useState } from 'react';
import { ChevronRight, Eye, FolderOpen, Maximize2, Minimize2, ShieldCheck, Sparkles } from 'lucide-react';
import Markdown from './Markdown.jsx';
import SelectableText from './SelectableText.jsx';
import AssistantText from './AssistantText.jsx';
import { FollowupCard } from './FollowupReplies.jsx';
import { QuestionCard } from './QuestionCards.jsx';
import { formatDuration } from '../desktop/describe.mjs';
import { parseThoughtBeats } from './cot-stream.js';
import { timelineFlowMessage } from './question-flow.js';
import { normalizeLocalFileLink } from '../desktop/chat-links.mjs';

function useNow(active) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

/** Quiet, tool-free Chain-of-Thought stream styled for Hide HUD (focus) mode. */
function HudReasoning({ steps, running, defaultOpen }) {
  const now = useNow(running);
  const { beats } = parseThoughtBeats(steps, { now });
  const [userOpen, setUserOpen] = useState(null);
  const [full, setFull] = useState(false);
  const scrollRef = useRef(null);
  const pinnedRef = useRef(true);

  const open = userOpen ?? defaultOpen;
  const activeBeat = beats.find(beat => beat.live);
  const totalMs = beats.reduce((sum, beat) => sum + (Number.isFinite(beat.durationMs) ? beat.durationMs : 0), 0);
  const hasProse = beats.some(beat => beat.heading || beat.body);
  const tailKey = `${beats.length}:${beats.at(-1)?.raw?.length || 0}:${activeBeat ? 1 : 0}`;

  useEffect(() => {
    if (!open || !running || full || !pinnedRef.current) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [tailKey, open, running, full]);

  if (!beats.length) return null;

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 28;
  };

  const label = activeBeat
    ? `Thinking${totalMs > 1500 ? ` · ${formatDuration(totalMs)}` : '…'}`
    : `Reasoning${beats.length > 1 ? ` · ${beats.length} steps` : ''}${totalMs >= 1000 ? ` · ${formatDuration(totalMs)}` : ''}`;

  return <div className={`hud-cot ${activeBeat ? 'is-live' : ''} ${open ? 'is-open' : ''} ${full ? 'is-full' : ''}`} aria-label="Chain of thought">
    <div className="hud-cot-bar">
      <button type="button" className="hud-cot-toggle" aria-expanded={open} onClick={() => setUserOpen(!open)}>
        <span className="hud-cot-mark" aria-hidden="true"><Sparkles size={12} /></span>
        <span className="hud-cot-label">{label}</span>
        <ChevronRight size={13} className="hud-cot-caret" />
      </button>
      {open && hasProse && (
        <button type="button" className="hud-cot-expand" onClick={() => setFull(value => !value)} title={full ? 'Compact height' : 'Show full reasoning'}>
          {full ? <><Minimize2 size={11} /><span>Compact</span></> : <><Maximize2 size={11} /><span>Full</span></>}
        </button>
      )}
    </div>
    {open && <div className="hud-cot-body" ref={scrollRef} onScroll={onScroll}>
      <ol className="cot-beats hud-cot-beats">
        {beats.map((beat, index) => (
          <li key={beat.id} className={`cot-beat ${beat.live ? 'is-live' : ''} ${index === beats.length - 1 ? 'is-latest' : ''}`}>
            {beat.toolsBefore > 0 && <div className="cot-gap" aria-hidden="true">
              {Array.from({ length: Math.min(beat.toolsBefore, 8) }, (_, i) => <i key={i} />)}
            </div>}
            <div className="cot-beat-inner">
              {(beat.heading || beat.durationMs >= 1000) && <div className="cot-beat-head">
                {beat.heading && <strong className="cot-beat-title">{beat.heading}</strong>}
                {beat.durationMs >= 1000 && <time className="cot-beat-time">{formatDuration(beat.durationMs)}</time>}
              </div>}
              {beat.body
                ? <SelectableText as="div" className="cot-beat-prose"><Markdown text={beat.body} /></SelectableText>
                : !beat.heading && beat.live ? <p className="cot-beat-waiting">Thinking through the next step…</p> : null}
            </div>
          </li>
        ))}
      </ol>
    </div>}
  </div>;
}

/** Optional quiet progress updates and Chain-of-Thought stream for Hide HUD mode.
 * Keeps the reading column free of tool-call logs and heavy timeline chrome. */
export default function HudActivity({
  message,
  streaming = false,
  showUpdates = false,
  showCot = false,
  onLink,
  onFollowupCancel,
  onQuestionAnswer,
  onQuestionContinue,
}) {
  if (!message || message.role !== 'assistant' || (!showUpdates && !showCot)) return null;
  const flowed = showUpdates ? timelineFlowMessage(message) : message;
  const steps = Array.isArray(flowed.activity) ? flowed.activity : [];
  const running = streaming && !message.finishedAt;

  const updates = showUpdates
    ? steps.filter(step => {
        if (!step) return false;
        if (step.kind === 'note') return Boolean(String(step.text || '').trim());
        if (step.kind === 'brief') return true;
        if (step.kind === 'followup') return Boolean(message.followups?.some(item => item.id === step.followupId));
        if (step.kind === 'question') return Boolean(message.questions?.some(item => item.id === step.questionId));
        if (step.kind === 'status') return ['error', 'denied', 'stopped'].includes(step.status) || step.notice === 'handoff';
        return false;
      })
    : [];

  const hasCot = showCot && steps.some(step => step?.kind === 'thinking' && (step.text?.trim() || step.status === 'running'));
  if (!hasCot && !updates.length) return null;

  const defaultCotOpen = running || !String(message.content || '').trim();

  return <section className="hud-activity" aria-label="Progress and reasoning">
    {hasCot && <HudReasoning steps={steps} running={running} defaultOpen={defaultCotOpen} />}
    {updates.length > 0 && <ol className="hud-updates" aria-label="Progress updates">
      {updates.map(step => {
        if (step.kind === 'followup') {
          const item = message.followups?.find(entry => entry.id === step.followupId);
          return item ? (
            <li key={step.id} data-followup-step-id={step.followupId} className="hud-update-item hud-update-followup">
              <FollowupCard item={item} onLink={onLink} onCancel={onFollowupCancel} />
            </li>
          ) : null;
        }
        if (step.kind === 'question') {
          const group = message.questions?.find(entry => entry.id === step.questionId);
          return group ? (
            <li key={step.id} data-question-step-id={step.questionId} className="hud-update-item hud-update-question">
              <QuestionCard group={group} inlineOnly onAnswer={onQuestionAnswer} onContinue={onQuestionContinue} />
            </li>
          ) : null;
        }
        if (step.kind === 'brief') {
          const item = message.taskBrief?.highlights?.find(entry => entry.id === step.highlightId);
          const title = item?.title || step.title || 'Highlight';
          const itemPath = item?.path ? (normalizeLocalFileLink(item.path) || item.path) : '';
          return <li key={step.id} data-brief-id={step.highlightId} className="hud-update-item hud-update-brief">
            <span className="hud-update-icon" aria-hidden="true"><Eye size={13} /></span>
            <div className="hud-brief-callout">
              <div className="hud-brief-main">
                <strong>{title}</strong>
                {item?.detail && <p>{item.detail}</p>}
              </div>
              {itemPath && onLink && (
                <button type="button" className="hud-pill" title={itemPath} onClick={() => onLink(itemPath)}>
                  <FolderOpen size={12} /><span>File</span>
                </button>
              )}
            </div>
          </li>;
        }
        if (step.kind === 'status') {
          return <li key={step.id} className={`hud-update-item hud-update-status status-${step.status || 'done'}`}>
            <span className="hud-update-icon" aria-hidden="true"><ShieldCheck size={13} /></span>
            <p className="hud-status-text">{step.text}</p>
          </li>;
        }
        return <li key={step.id} data-step-id={step.id} className="hud-update-item hud-update-note">
          <span className="hud-update-dot" aria-hidden="true" />
          <div className="hud-update-prose">
            <AssistantText text={step.text} message={message} stepId={step.id} onLink={onLink} onAnswer={onQuestionAnswer} />
          </div>
        </li>;
      })}
    </ol>}
  </section>;
}
