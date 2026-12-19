import React, { useEffect, useId, useRef, useState } from 'react';
import { Ban, Bot, Brain, Check, ChevronRight, Circle, CircleAlert, Eye, FilePen, FileText, FolderOpen, Globe2, Image, LoaderCircle, Maximize2, Minimize2, Monitor, Search, ShieldCheck, Sparkles, Terminal, Wrench } from 'lucide-react';
import Markdown from './Markdown.jsx';
import SelectableText from './SelectableText.jsx';
import AssistantText from './AssistantText.jsx';
import { activitySummary, formatDuration } from '../desktop/describe.mjs';
import { parseThoughtBeats } from './cot-stream.js';
import './activity.css';
import { api } from './transport.js';
import { FollowupCard } from './FollowupReplies.jsx';
import {QuestionCard} from './QuestionCards.jsx';
import NativeActivity, {NativeHelperActivity,nativeActivitySummary} from './NativeActivity.jsx';
import {isHelperStep} from '../desktop/helper-step.mjs';
import { useStandardView, useDiagnosticsView } from './InterfaceView.jsx';
import DiagnosticInspector from './DiagnosticInspector.jsx';
import {activityProblem, activityVisibility, toolActivityState, toolActivityTitle} from '../desktop/activity-visibility.mjs';
import { normalizeLocalFileLink } from '../desktop/chat-links.mjs';

// Standard view describes the work in one plain sentence instead of a step log.
const PLAIN = [['read', 'read', 'file', 'files'], ['write', 'changed', 'file', 'files'], ['web', 'checked', 'web page', 'web pages'], ['browser', 'checked', 'web page', 'web pages'], ['search', 'ran', 'search', 'searches'], ['execute', 'ran', 'command', 'commands'], ['desktop', 'took', 'desktop action', 'desktop actions'], ['image', 'worked with', 'image', 'images'], ['agent', 'asked', 'helper', 'helpers'], ['memory', 'used memory', '', '']];
export function plainActivity(steps = []) {
  const tools = steps.filter(step => step.kind === 'tool' && toolActivityState(step) === 'done');
  const counts = new Map();
  for (const step of tools) { const row = PLAIN.find(item => item[0] === step.category) || ['tool', 'used', 'tool', 'tools']; const key = row[1] + '|' + row[2]; counts.set(key, { row, n: (counts.get(key)?.n || 0) + 1 }); }
  const parts = [...counts.values()].map(({ row, n }) => row[2] ? `${row[1]} ${n} ${n === 1 ? row[2] : row[3]}` : row[1]);
  if (!parts.length) return '';
  const text = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const ICON = { read: FileText, write: FilePen, execute: Terminal, search: Search, web: Globe2, browser: Globe2, desktop: Monitor, memory: Brain, image: Image, agent: Bot, app: Sparkles, tool: Wrench };
const span = step => { const ms = Date.parse(step.endedAt || '') - Date.parse(step.startedAt || ''); return Number.isFinite(ms) ? ms : null; };

/** Ticks once a second while something is running. */
function useNow(active) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { if (!active) return; const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, [active]);
  return now;
}

function StatusIcon({ status }) {
  if (status === 'running') return <LoaderCircle size={13} className="spin step-state running" aria-label="In progress" />;
  if (status === 'error') return <CircleAlert size={13} className="step-state error" aria-label="Failed" />;
  if (status === 'denied' || status === 'stopped') return <Ban size={13} className="step-state denied" aria-label={status === 'denied' ? 'Not allowed' : 'Stopped'} />;
  if (status === 'unknown') return <CircleAlert size={13} className="step-state denied" aria-label="Result not confirmed" />;
  if (status === 'recorded') return <Circle size={13} className="step-state" aria-label="Recorded" />;
  return <Check size={13} className="step-state done" aria-label="Done" />;
}

function ThinkingStep({ step, now, live }) {
  const running = step.status === 'running';
  const elapsed = running ? now - Date.parse(step.startedAt) : span(step);
  const text = String(step.text || '').trim();
  const [open, setOpen] = useState(null);
  const expanded = open ?? false;
  const label = running ? `Thinking${elapsed > 1500 ? ` · ${formatDuration(elapsed)}` : '…'}` : `Thought for ${formatDuration(elapsed) || 'a moment'}`;
  return <li className={`activity-step thinking ${running ? 'is-running' : ''}`}>
    <span className="step-icon"><Brain size={14} /></span>
    <div className="step-main">
      {text ? <button type="button" className="step-head" onClick={() => setOpen(!expanded)} aria-expanded={expanded}><span className="step-title">{label}</span><ChevronRight size={13} className="step-caret" /></button> : <div className="step-head static"><span className="step-title">{label}</span></div>}
      {text && expanded && <SelectableText as="div" className="thinking-text"><Markdown text={text} /></SelectableText>}
    </div>
  </li>;
}

function ToolStep({ step, now, recovered = false, message, live }) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(null);
  const fields = step.deferred ? loaded?.fields : step;
  const loadState = step.deferred ? loaded?.state : undefined;
  const hasDetails = Boolean(step.deferred || step.input || step.output || step.detail);
  const toggle = () => {
    if (!open && step.deferred && (!loaded || loaded.state === 'error')) {
      setLoaded({ state: 'loading' });
      api.invoke('conversations.step', { messageId: message.id, stepId: step.id }).then(
        fields => setLoaded(fields?.input || fields?.output || fields?.detail
          ? { state: 'ready', fields } : { state: 'missing' }),
        () => setLoaded({ state: 'error' }),
      );
    }
    setOpen(!open);
  };
  const payload = open && <>
    {loadState === 'loading' && <p className="step-loading" role="status">Loading…</p>}
    {loadState === 'missing' && <p className="step-loading">The details of this step are no longer available.</p>}
    {loadState === 'error' && <p className="step-loading" role="alert">Could not load these details. Close and reopen to retry.</p>}
    {fields?.detail && <p>{fields.detail}</p>}
    {fields?.input && <><span className="step-label">Request</span><SelectableText>{fields.input}</SelectableText></>}
    {fields?.output && <><span className="step-label">Result</span><SelectableText>{fields.output}</SelectableText></>}
  </>;
  if (isHelperStep(step)) {
    return <NativeHelperActivity step={step} helpers={message.helpers || []} provider={message.provider}
      live={live} open={open} onToggle={toggle} hasDetails={hasDetails}>{payload}</NativeHelperActivity>;
  }
  const state = toolActivityState(step), running = state === 'running';
  const Icon = ICON[step.category] || Wrench;
  const elapsed = running ? now - Date.parse(step.startedAt) : span(step);
  const title = toolActivityTitle(step);
  return <li className={`activity-step tool status-${state} kind-${step.category || 'tool'}`}>
    <span className="step-icon"><Icon size={14} /></span>
    <div className="step-main">
      <button type="button" className="step-head" onClick={toggle} aria-expanded={hasDetails ? open : undefined} disabled={!hasDetails}>
        <span className="step-title">{title}</span>
        {step.target && <code className="step-target" title={step.target}>{step.target}</code>}
        <span className="step-meta">{elapsed !== null && elapsed >= 1000 && formatDuration(elapsed)}<StatusIcon status={state} />{hasDetails && <ChevronRight size={13} className="step-caret" />}</span>
      </button>
      {recovered && <p className="step-recovery">The same action succeeded on a later attempt.</p>}
      {step.permission && <p className="step-permission"><ShieldCheck size={12} />{step.permission}</p>}
      {open && <div className="step-details">{payload}</div>}
    </div>
  </li>;
}

/** Direct, tool-free Chain-of-Thought panel shown outside Work details. */
function ReasoningTrail({ steps, now, running, open, onToggle }) {
  const { beats } = parseThoughtBeats(steps, { now });
  const [full, setFull] = useState(false);
  const scrollRef = useRef(null);
  const pinnedRef = useRef(true);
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

  return <div className={`cot-panel ${activeBeat ? 'is-live' : ''} ${open ? 'is-open' : ''} ${full ? 'is-full' : ''}`} aria-label="Chain of thought">
    <div className="cot-bar">
      <button type="button" className="cot-toggle" aria-expanded={open} onClick={onToggle}>
        <span className="cot-mark" aria-hidden="true"><Sparkles size={12} /></span>
        <span className="cot-label">{label}</span>
        <ChevronRight size={13} className="cot-caret" />
      </button>
      {open && hasProse && <button type="button" className="cot-expand" onClick={() => setFull(value => !value)} title={full ? 'Compact height' : 'Show full reasoning'}>
        {full ? <><Minimize2 size={11} /><span>Compact</span></> : <><Maximize2 size={11} /><span>Full</span></>}
      </button>}
    </div>
    {open && <div className="cot-body" ref={scrollRef} onScroll={onScroll}>
      <ol className="cot-beats">
        {beats.map((beat, index) => <li key={beat.id} className={`cot-beat ${beat.live ? 'is-live' : ''} ${index === beats.length - 1 ? 'is-latest' : ''}`}>
          {beat.toolsBefore > 0 && <div className="cot-gap" aria-hidden="true">
            {Array.from({ length: Math.min(beat.toolsBefore, 8) }, (_, i) => <i key={i} />)}
          </div>}
          <div className="cot-beat-inner">
            {(beat.heading || beat.durationMs >= 1000) && <div className="cot-beat-head">
              {beat.heading && <strong className="cot-beat-title">{beat.heading}</strong>}
              {beat.durationMs >= 1000 && <time className="cot-beat-time">{formatDuration(beat.durationMs)}</time>}
            </div>}
            {beat.body ? <SelectableText as="div" className="cot-beat-prose"><Markdown text={beat.body} /></SelectableText>
              : !beat.heading && beat.live ? <p className="cot-beat-waiting">Thinking through the next step…</p> : null}
          </div>
        </li>)}
      </ol>
    </div>}
  </div>;
}

/** A reply's work: thinking, narration, tool steps and permission decisions. */
export default function ActivityTimeline({ message, streaming = false, providerName = 'The AI', onLink, onFollowupCancel,onQuestionAnswer,onQuestionContinue,onOpenBoard,jumpTarget = null }) {
  const steps = Array.isArray(message?.activity) ? message.activity : [];
  const running = streaming && !message?.finishedAt;
  const now = useNow(running);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [standardOpen, setStandardOpen] = useState(false);
  const [revealedStepId, setRevealedStepId] = useState(null);
  const [advancedCotOpen, setAdvancedCotOpen] = useState(true);
  const [standardCotOpen, setStandardCotOpen] = useState(false);
  const detailId = useId();
  const standard = useStandardView();
  const diagnostics = useDiagnosticsView();
  const quietLive = standard && running;
  const {updates, details, recovered, progress} = activityVisibility(message, {standard, running});
  const canReview = !standard || !running && details.length > 0;
  useEffect(() => {
    setRevealedStepId(null);
  }, [message?.id]);
  useEffect(() => {
    if (!jumpTarget?.id) return;
    if (jumpTarget.kind === 'step') {
      const inDetails = details.some(step => step.id === jumpTarget.id);
      if (inDetails) {
        if (canReview) {
          if (standard) setStandardOpen(true);
          else setAdvancedOpen(true);
        } else {
          setRevealedStepId(jumpTarget.id);
        }
      }
    }
  }, [jumpTarget?.seq, jumpTarget?.id, jumpTarget?.kind, canReview, standard]);
  if (!steps.length && !running) return diagnostics&&message.contextMetrics?<DiagnosticInspector message={message}/>:null;
  const visibleUpdates = (!canReview && revealedStepId && !updates.some(step => step.id === revealedStepId))
    ? (() => {
        const extra = steps.find(step => step.id === revealedStepId);
        if (!extra) return updates;
        const included = new Set([...updates.map(s => s.id), extra.id]);
        return steps.filter(step => included.has(step.id));
      })()
    : updates;
  const expanded = canReview && (standard ? standardOpen : advancedOpen);
  const toggleDetails = () => (standard ? setStandardOpen : setAdvancedOpen)(value => !value);
  const canShowThinking = !quietLive && steps.some(step => step.kind === 'thinking' && (step.text?.trim() || step.status === 'running'));
  const cotOpen = standard ? standardCotOpen : advancedCotOpen;
  const toggleCot = () => (standard ? setStandardCotOpen : setAdvancedCotOpen)(value => !value);
  const showCotPanel = canShowThinking && (!standard || cotOpen);
  const needsAttention = Boolean(message.error || standard && message.continuationError) || updates.some(step => activityProblem(step) || step.kind === 'status' && ['error', 'denied', 'stopped'].includes(step.status));
  const summary = quietLive ? null : activitySummary(message);
  const total = running ? now - Date.parse(message?.startedAt || '') : summary.totalMs;
  const current = !standard && running && steps.findLast(step => step.status === 'running');
  const plain = standard && !running && plainActivity(steps);
  const head = running
    ? (current?.kind === 'thinking' ? 'Thinking' : `${providerName} is working`)
    : standard ? (message.error ? 'Work stopped.' : needsAttention ? 'Work has recorded problems.' : plain ? plain + '.' : `Done in ${formatDuration(total) || 'a moment'}.`)
    : `Worked for ${formatDuration(total) || 'a moment'}`;
  const timing = message?.timing || {};
  const parts = standard ? [] : [Number.isFinite(timing.firstOutputMs) && `first response ${formatDuration(timing.firstOutputMs) || 'under 1s'}`, summary.thinkingMs >= 1000 && `thought for ${formatDuration(summary.thinkingMs)}`, summary.tools && `${summary.tools} ${summary.tools === 1 ? 'step' : 'steps'}`].filter(Boolean);
  const handled = (message.followups || []).filter(item => item.taskStatus === 'handled').length;
  const blocked = (message.followups || []).filter(item => item.taskStatus === 'blocked').length;
  if (handled) parts.push(`${handled} ${handled === 1 ? 'follow-up' : 'follow-ups'} handled`);
  if (blocked) parts.push(`${blocked} ${blocked === 1 ? 'follow-up needs' : 'follow-ups need'} attention`);
  // Where the wait before the first response went, for anyone comparing speed.
  const timingTitle = [Number.isFinite(timing.prepareMs) && `Exomina prepared the request in ${(timing.prepareMs / 1000).toFixed(1)}s`, Number.isFinite(timing.runtimeMs) && `the runtime was ready after ${(timing.runtimeMs / 1000).toFixed(1)}s`, Number.isFinite(timing.firstOutputMs) && `the model responded after ${(timing.firstOutputMs / 1000).toFixed(1)}s`].filter(Boolean).join(', ');
  const nativeSummary = standard ? [] : ['plan', 'usage', 'diff']
    .map(kind => nativeActivitySummary(steps.findLast(step => step.native?.kind === kind && !step.native.omitted)?.native))
    .filter(Boolean);
  if (plain && !needsAttention) parts.unshift(`took ${formatDuration(total) || 'a moment'}`);
  const renderUpdate = step => step.kind === 'followup' ? <li key={step.id} data-followup-step-id={step.followupId} className="activity-step followup-step">{message.followups?.find(item => item.id === step.followupId) && <FollowupCard item={message.followups.find(item => item.id === step.followupId)} onLink={onLink} onCancel={onFollowupCancel}/>}</li>
    : step.kind==='question'?<li key={step.id} data-question-step-id={step.questionId} className="activity-step question-step">{message.questions?.find(item=>item.id===step.questionId)&&<QuestionCard group={message.questions.find(item=>item.id===step.questionId)} onAnswer={onQuestionAnswer} onContinue={onQuestionContinue}/>}</li>
    : step.kind==='brief'?(()=>{const item=message.taskBrief?.highlights?.find(entry=>entry.id===step.highlightId);const title=item?.title||step.title||'Highlight';const itemPath=item?.path?(normalizeLocalFileLink(item.path)||item.path):'';return <li key={step.id} data-brief-id={step.highlightId} className="activity-step brief-step"><span className="step-icon"><Eye size={13}/></span><div className="step-main"><div className="brief-callout"><div className="brief-callout-main"><strong>{title}</strong>{item?.detail&&<p>{item.detail}</p>}</div><div className="brief-callout-actions">{itemPath&&onLink&&<button type="button" className="tb-mini" title={itemPath} onClick={()=>onLink(itemPath)}><FolderOpen size={12}/><span>File</span></button>}{onOpenBoard&&<button type="button" className="tb-mini accent" onClick={onOpenBoard}>Open board</button>}</div></div></div></li>;})()
    : step.kind==='reroute'?<NativeActivity key={step.id} step={step}/>
    : step.kind === 'tool' ? <li key={step.id} className={`activity-step status status-${toolActivityState(step)}`}>
      <span className="step-icon"><CircleAlert size={14}/></span>
      <div className="step-main">
        <p className="step-permission">{quietLive ? step.permission : step.status === 'denied' ? `${step.title || step.name} was not allowed.` : step.status === 'stopped' ? `${step.title || step.name} stopped before completion was confirmed.` : toolActivityState(step) === 'unknown' ? `${step.title || step.name} returned a result without confirming success.` : `${step.title || step.name} encountered a problem.`}</p>
        {canReview && <button type="button" className="activity-problem-details" onClick={toggleDetails} aria-expanded={expanded} aria-controls={detailId}>{expanded?'Hide details':'View details'}</button>}
      </div>
    </li>
    : step === progress?.step ? <li key={step.id} data-step-id={step.id} className="activity-step activity-progress"><p role="status">{progress.text}</p></li>
    : step.kind === 'note' ? (typeof step.text === 'string' && step.text.trim() ? <li key={step.id} data-step-id={step.id} className="activity-step note"><span className="step-icon"><span className="note-dot" /></span><div className="step-main note-text"><AssistantText text={step.text} message={message} stepId={step.id} onLink={onLink} onAnswer={onQuestionAnswer} /></div></li> : null)
    : (typeof step.text === 'string' && step.text.trim() ? <li key={step.id} className={`activity-step status status-${step.status}`}><span className="step-icon"><ShieldCheck size={14} /></span><div className="step-main"><p className="step-permission">{step.text}</p></div></li> : null);
  const header = <>
    {running ? <span className="activity-pulse" aria-hidden="true" /> : needsAttention ? <CircleAlert size={14} className="activity-warning" aria-label="Work has recorded problems" /> : <Check size={14} className="activity-done" />}
    <span className="activity-title">{head}</span>
    <span className="activity-sub" title={!standard && !running && timingTitle ? timingTitle.charAt(0).toUpperCase() + timingTitle.slice(1) + '.' : undefined}>{running && Number.isFinite(total) ? formatDuration(total) : parts.join(' · ')}</span>
  </>;
  return <section className={`activity ${running ? 'is-running' : ''} ${expanded ? 'is-open' : ''} ${standard ? 'is-plain' : ''} ${needsAttention ? 'has-problems' : ''}`} aria-label="What the AI did">
    <div className="activity-head-row">
      {canReview ? <button type="button" className="activity-head" onClick={toggleDetails} aria-expanded={expanded} aria-controls={detailId}>
        {header}
        <span className="activity-details-label">{expanded ? 'Hide details' : standard ? 'See what it did' : 'Work details'}</span><ChevronRight size={14} className="activity-caret" />
      </button> : <div className="activity-head">{header}</div>}
      {standard && canShowThinking && <button type="button" className={`activity-cot-chip ${cotOpen ? 'is-on' : ''}`} aria-pressed={cotOpen} onClick={toggleCot} title="Show chain of thought without tool details"><Sparkles size={12} /><span>Reasoning</span></button>}
    </div>
    {!!nativeSummary.length && <div className="activity-native-summary" aria-label="Provider work summary">{nativeSummary.map((text,index)=><span key={index}>{text}</span>)}</div>}
    {showCotPanel && <ReasoningTrail steps={steps} now={now} running={running} open={cotOpen} onToggle={toggleCot} />}
    {!!visibleUpdates.length && <ol className="activity-steps activity-updates" aria-label="Progress updates">
      {visibleUpdates.map(renderUpdate)}
    </ol>}
    {expanded && <ol id={detailId} className="activity-steps activity-work-details" aria-label="Commands, plans and provider details">
      {details.map(step => {
        if (step.kind === 'native') return <NativeActivity key={step.id} step={step} />;
        if (step.kind === 'thinking') return <ThinkingStep key={step.id} step={step} now={now} live={running} />;
        if (step.kind !== 'tool') return renderUpdate(step);
        // Pending and loaded details belong to the saved step on this reply.
        return <ToolStep key={JSON.stringify([message.id, step.id])} step={step} message={message}
          now={now} live={running} recovered={recovered.has(step.id)} />;
      })}
    </ol>}
    {diagnostics&&<DiagnosticInspector message={message}/>}
  </section>;
}
