// Solaris: path-traced Cycles 3D Coastal Water Sanctuary (32:9 & 16:9 seamless loops)
// paired with an ultra-lightweight live optical aura and a borderless, tool-free
// Chain-of-Thought reading sanctuary and parallel task constellation.
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowUpRight, Sparkles } from 'lucide-react';
import { resolveTheme } from '../desktop/themes.mjs';
import { api } from './transport.js';
import { useWorkHour } from './work-hour.js';
import useFollowScroll from './useFollowScroll.js';
import { duration, latestCompletion } from './scene-feed.js';
import { formatDuration } from '../desktop/describe.mjs';
import { buildSolarisModel, solarisEmitters, solarisLayout } from './solaris.js';
import { startSolarisAura } from './solaris-aura.js';
import SceneVideo from './SceneVideo.jsx';
import Markdown from './Markdown.jsx';
import SelectableText from './SelectableText.jsx';
import './solaris.css';

const VIEW_KEY = 'exomina.solaris.view';
const VIEWS = ['sanctuary', 'mind', 'chat'];
const NOOP = () => {};
const savedView = () => {
  try {
    const value = localStorage.getItem(VIEW_KEY);
    return VIEWS.includes(value) ? value : 'sanctuary';
  } catch {
    return 'sanctuary';
  }
};

function SolarisMind({
  task,
  mind,
  waiting,
  working,
  offline,
  finished,
  selectedId,
  onPick,
  onViewChat,
  onFocusReset,
  focusedOverride,
}) {
  const follow = useFollowScroll(true, task?.id || selectedId || 'mind', { intentOnly: true });
  const items = mind.items;
  const activeThought = items.findLast(item => item.kind === 'thought' && item.live);
  const statusWord = waiting
    ? 'Waiting for you'
    : activeThought
      ? 'Thinking'
      : task?.status === 'active' || working
        ? (mind.activeVerb ? mind.activeVerb.charAt(0).toUpperCase() + mind.activeVerb.slice(1) : 'Working')
        : task?.status === 'failed'
          ? 'Stopped'
          : task?.status === 'done'
            ? 'Finished'
            : 'Standing by';

  const planTotal = mind.plan?.steps?.length || 0;
  const planDone = planTotal ? mind.plan.steps.filter(step => step.status === 'completed').length : 0;

  return <section className="solaris-mind" aria-label="Live chain of thought" data-live={task?.status === 'active' || working || undefined} data-waiting={waiting || undefined}>
    <header className="solaris-mind-head">
      <div className="solaris-mind-title">
        <i className="solaris-dot" style={task?.color ? { '--lane': task.color } : undefined} data-state={waiting ? 'waiting' : task?.status || (working ? 'active' : 'idle')} aria-hidden="true" />
        <h1>{task?.title || 'Exomina'}</h1>
        <span className="solaris-state-word">{statusWord}</span>
        {task?.elapsed && <time className="solaris-elapsed">{task.elapsed}</time>}
      </div>
      <div className="solaris-mind-meta">
        {mind.activeVerb && activeThought && <span className="solaris-whisper-verb">{mind.activeVerb}</span>}
        {planTotal > 0 && <span className="solaris-plan-pill" title={mind.plan.label}>{planDone}/{planTotal} · {mind.plan.label}</span>}
        {focusedOverride && <button type="button" className="solaris-link" onClick={onFocusReset}>Follow active</button>}
        {task && task.id !== selectedId && <button type="button" className="solaris-link" onClick={() => onPick?.(task)}>Open <ArrowUpRight size={12} /></button>}
      </div>
    </header>

    {finished && <p key={finished.id} className="solaris-seal" role="status" data-status={finished.status}>
      <strong>{finished.status === 'error' ? 'Stopped' : 'Finished'}</strong>
      <span>{finished.title || finished.source}</span>
      {finished.took != null && <time>{duration(finished.took)}</time>}
    </p>}

    <div
      className="solaris-scroll"
      ref={follow.ref}
      onScroll={follow.onScroll}
      onWheel={follow.onIntent}
      onPointerDown={follow.onIntent}
      onTouchStart={follow.onIntent}
      onKeyDown={follow.onIntent}
      tabIndex={0}
      aria-label="Chain of thought stream"
    >
      {items.length > 0 ? <ol className="solaris-chain">
        {items.map((item, index) => {
          const isLatest = index === items.length - 1;
          const ageFromEnd = items.length - 1 - index;
          const fade = item.live || isLatest ? 'fresh' : ageFromEnd <= 2 ? 'recent' : 'older';

          if (item.kind === 'thought') {
            return <li key={item.id} className={`solaris-item is-thought fade-${fade} ${item.live ? 'is-live' : ''}`}>
              {item.toolsBefore > 0 && <div className="solaris-beads" aria-hidden="true">
                {Array.from({ length: Math.min(item.toolsBefore, 9) }, (_, i) => <i key={i} />)}
              </div>}
              <div className="solaris-thought">
                {(item.heading || item.durationMs >= 1000) && <div className="solaris-thought-head">
                  {item.heading && <h2>{item.heading}</h2>}
                  {item.durationMs >= 1000 && <time>{formatDuration(item.durationMs)}</time>}
                </div>}
                {item.body
                  ? <SelectableText as="div" className="solaris-prose"><Markdown text={item.body} /></SelectableText>
                  : !item.heading && item.live
                    ? <p className="solaris-thinking-cue"><Sparkles size={13} aria-hidden="true" /><span>Reasoning through the next step…</span></p>
                    : null}
              </div>
            </li>;
          }

          if (item.kind === 'reply' || item.kind === 'update') {
            return <li key={item.id} className={`solaris-item is-${item.kind} fade-${fade} ${item.live ? 'is-live' : ''}`}>
              {item.toolsBefore > 0 && <div className="solaris-beads" aria-hidden="true">
                {Array.from({ length: Math.min(item.toolsBefore, 9) }, (_, i) => <i key={i} />)}
              </div>}
              <div className="solaris-crystal">
                <span className="solaris-crystal-tag">{item.kind === 'reply' ? (item.live ? 'Answering' : 'Answer') : 'Update'}</span>
                <SelectableText as="div" className="solaris-crystal-prose"><Markdown text={item.text} /></SelectableText>
              </div>
            </li>;
          }

          if (item.kind === 'problem') {
            return <li key={item.id} className="solaris-item is-problem fade-fresh">
              <p className="solaris-problem">{item.text}</p>
            </li>;
          }

          if (item.kind === 'done') {
            return <li key={item.id} className={`solaris-item is-done fade-${fade}`} data-status={item.status}>
              <span>{item.status === 'error' ? 'Stopped with a problem' : 'Completed'}</span>
              {item.took != null && <time>{duration(item.took)}</time>}
            </li>;
          }

          return null;
        })}
      </ol> : <div className="solaris-quiet">
        <p className="solaris-quiet-lead">
          {waiting
            ? 'A question is waiting for you.'
            : working || task?.status === 'active'
              ? (mind.activeVerb ? `${mind.activeVerb.charAt(0).toUpperCase() + mind.activeVerb.slice(1)}…` : 'Listening for the first thought…')
              : 'Quiet.'}
        </p>
        <p className="solaris-quiet-sub">
          {offline
            ? 'Reconnecting to background research…'
            : working || task?.status === 'active'
              ? 'Reasoning and conclusions appear here as they form.'
              : 'Send a message below, or let background work run. Reasoning unfolds here without tool clutter.'}
        </p>
      </div>}
    </div>

    {(follow.paused || offline) && <footer className="solaris-mind-foot">
      {offline ? <span className="solaris-offline">Reconnecting to research…</span> : <span />}
      {follow.paused && <button type="button" className="solaris-follow" onClick={follow.resume}><ArrowDown size={12} />Follow live</button>}
    </footer>}
  </section>;
}

function SolarisSurface({
  appearance,
  theme,
  hud,
  working,
  waiting,
  message,
  privateChat,
  onOpenRnd,
  onOpenChat,
  selectedId,
  selectedTitle,
  others,
  scrollTarget,
  needsInput,
  announceRef,
}) {
  const rootRef = useRef(null);
  const canvasRef = useRef(null);
  const engineRef = useRef(null);
  const laneMemory = useRef(new Map());
  const seenRows = useRef(new Map());
  const sceneRef = useRef({});

  const [view, setViewState] = useState(savedView);
  const [focusedId, setFocusedId] = useState(null);
  const [hoveredSat, setHoveredSat] = useState(null);
  const [target, setTarget] = useState(null);
  const [geometry, setGeometry] = useState(null);
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1920,
    height: typeof window !== 'undefined' ? window.innerHeight : 1080,
  }));
  const [tickNow, setTickNow] = useState(Date.now);
  const [reducedSystem, setReducedSystem] = useState(() => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

  const solarisMedia = useMemo(() => {
    const base = typeof document !== 'undefined' ? document.baseURI : 'http://localhost/';
    const asset = rel => new URL(rel, base).href;
    return {
      src: asset('theme-art/solaris.webm'),
      poster: asset('theme-art/solaris.webp'),
      position: { x: 0.5, y: 0.5 },
      wide: {
        src: asset('theme-art/solaris-wide.webm'),
        poster: asset('theme-art/solaris-wide.webp'),
      },
    };
  }, []);

  const setView = next => {
    setViewState(prev => {
      const resolved = typeof next === 'function' ? next(prev) : next;
      try { localStorage.setItem(VIEW_KEY, resolved); } catch { /* ignore */ }
      return resolved;
    });
  };

  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!query) return;
    const onChange = () => setReducedSystem(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (!hud) return undefined;
    const sync = () => { if (!document.hidden) setTickNow(Date.now()); };
    sync();
    const timer = setInterval(sync, working || waiting ? 1000 : 10000);
    document.addEventListener('visibilitychange', sync);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', sync); };
  }, [hud, working, waiting]);

  // Keyboard shortcuts in no-HUD: Alt+S jumps to Sanctuary (toggles Mind), Alt+M toggles Mind.
  useEffect(() => {
    if (!hud || privateChat || needsInput) return;
    const onKey = event => {
      if (!event.altKey || event.ctrlKey || event.metaKey) return;
      const key = event.key.toLowerCase();
      if (key === 'm') {
        event.preventDefault();
        setView(current => current === 'mind' ? 'sanctuary' : 'mind');
      } else if (key === 's') {
        event.preventDefault();
        setView(current => current === 'sanctuary' ? 'mind' : 'sanctuary');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hud, privateChat, needsInput]);

  const { state, program, rows, tasks, offline, now: hookNow } = useWorkHour({
    working,
    waiting,
    message,
    privateChat,
    selectedId,
    selectedTitle,
    others,
    includeThinking: true,
  });

  const now = Math.max(hookNow, tickNow);
  const shownView = privateChat || needsInput ? 'chat' : view;
  const prefersReducedNow = typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  const reduced = appearance.motion === 'reduced' || reducedSystem || prefersReducedNow;

  // Bind to .chat-scroll portal target whenever HUD is hidden.
  useEffect(() => {
    const next = hud ? scrollTarget?.current || null : null;
    setTarget(prev => prev === next ? prev : next);
  });

  const model = useMemo(() => {
    const built = buildSolarisModel({
      rows,
      tasks,
      research: program,
      waiting,
      selectedId,
      focusedId,
      colors: theme.colors,
      now,
      laneMemory: laneMemory.current,
    });
    laneMemory.current = built.lanes;
    return built;
  }, [rows, tasks, program, waiting, selectedId, focusedId, theme.colors, now]);

  // Clear manual task focus if that task leaves the 1-hour horizon.
  useEffect(() => {
    if (focusedId && !model.constellation.some(item => item.id === focusedId)) {
      setFocusedId(null);
    }
  }, [focusedId, model.constellation]);

  const layout = useMemo(
    () => solarisLayout(viewport.width, viewport.height, { hasTasks: model.constellation.length > 0 || !!program }),
    [viewport.width, viewport.height, model.constellation.length, program],
  );
  const emitters = useMemo(() => solarisEmitters(model.constellation, layout), [model.constellation, layout]);
  const finished = latestCompletion(rows, now, 8000);

  // Announce completion inside Solaris Sanctuary & Mind without duplicate app toasts.
  const streaming = Boolean(hud && (shownView === 'sanctuary' || (shownView === 'mind' && target)));
  useEffect(() => {
    if (!announceRef) return;
    announceRef.current = streaming;
    return () => { announceRef.current = false; };
  }, [announceRef, streaming]);

  // Sync Solaris view & viewport tier onto .app-frame attributes so solaris.css stays 100% free of :has() selectors.
  useLayoutEffect(() => {
    const frame = document.querySelector('.app-frame');
    if (!frame) return;
    if (hud) {
      frame.dataset.solarisView = shownView;
      frame.dataset.solarisTier = layout.tier;
    } else {
      frame.removeAttribute('data-solaris-view');
      frame.removeAttribute('data-solaris-tier');
    }
    return () => {
      frame.removeAttribute('data-solaris-view');
      frame.removeAttribute('data-solaris-tier');
    };
  }, [hud, shownView, layout.tier]);

  const primaryUsage = state.usage?.[0] || null;
  const sanctuaryActive = Boolean(hud && shownView === 'sanctuary');

  // Keep live aura parameters fresh without restarting the canvas engine.
  const visibleRef = useRef({ app: true });
  sceneRef.current = {
    mode: state.mode,
    waiting: !!waiting,
    reduced,
    sanctuary: sanctuaryActive,
    quiet: !hud || shownView === 'chat',
    visible: visibleRef.current.app && (typeof document === 'undefined' || !document.hidden),
    colors: theme.colors,
    geometry,
    emitters,
    orbits: model.orbits,
    cadence: model.cadence,
    focusedId: model.focusedTask?.id || null,
    hoveredId: hoveredSat?.id || null,
    rdUsage: program && primaryUsage ? { remaining: primaryUsage.remaining, reserve: primaryUsage.reserve } : null,
  };

  // Interactive hover & click for orbiting task satellites in Sanctuary mode.
  useEffect(() => {
    if (!sanctuaryActive || reduced) {
      setHoveredSat(null);
      return;
    }
    let frame = 0;
    const isUi = el => Boolean(el?.closest?.('.composer-region,.solaris-switch,.solaris-whisper,.solaris-rnd-mini,.sidebar,.topbar,button,textarea,input,a'));
    const onMove = event => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (isUi(event.target)) { setHoveredSat(null); return; }
        const rect = canvasRef.current?.getBoundingClientRect();
        if (!rect) return;
        const hit = engineRef.current?.hitTest(event.clientX - rect.left, event.clientY - rect.top);
        setHoveredSat(prev => {
          if (!hit) return prev ? null : prev;
          if (prev && prev.id === hit.id && Math.abs(prev.x - hit.x) < 4 && Math.abs(prev.y - hit.y) < 4) return prev;
          return hit;
        });
      });
    };
    const onClick = event => {
      if (isUi(event.target)) return;
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;
      const hit = engineRef.current?.hitTest(event.clientX - rect.left, event.clientY - rect.top);
      if (!hit) return;
      if (focusedId === hit.id) {
        setView('mind');
      } else {
        setFocusedId(hit.id);
      }
    };
    const onLeave = () => setHoveredSat(null);
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('click', onClick);
    document.documentElement.addEventListener('pointerleave', onLeave);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('click', onClick);
      document.documentElement.removeEventListener('pointerleave', onLeave);
    };
  }, [sanctuaryActive, reduced, focusedId]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const root = rootRef.current;
    if (!canvas || !root) return;
    const engine = startSolarisAura(canvas, { getScene: () => sceneRef.current });
    engineRef.current = engine;
    root.dataset.engine = engine.mode;

    const resize = () => {
      const box = root.parentElement || root;
      const rect = box.getBoundingClientRect();
      const w = rect.width || window.innerWidth || 1;
      const h = rect.height || window.innerHeight || 1;
      setViewport(prev => (Math.abs(prev.width - w) < 1 && Math.abs(prev.height - h) < 1 ? prev : { width: w, height: h }));
      engine.resize(w, h);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(root.parentElement || root);
    resize();

    const syncVisibility = () => {
      sceneRef.current.visible = visibleRef.current.app && !document.hidden;
      engine.refresh();
    };
    document.addEventListener('visibilitychange', syncVisibility);
    const unsub = api.onEvent?.(event => {
      if (event.type === 'companion.visibility') {
        visibleRef.current.app = event.visible === true;
        syncVisibility();
      }
    });

    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', syncVisibility);
      unsub?.();
      engine.stop();
      engineRef.current = null;
    };
  }, []);

  // Wake aura when visual state or video geometry changes.
  const stateSig = `${state.mode}|${waiting}|${reduced}|${hud}|${shownView}|${layout.tier}|${theme.colors.ground}|${theme.colors.accent}|${model.activeCount}|${geometry?.frame?.left || 0}|${geometry?.frame?.width || 0}`;
  useEffect(() => { engineRef.current?.refresh(); }, [stateSig]);

  // Translate incoming work rows into physical fluid impulses:
  // - new/growing thinking -> laminar cognitive current plume
  // - silent tool step -> crisp optical concentric ripple (zero text noise!)
  // - task finished -> luminous completion wave
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const isInitial = seenRows.current.size === 0 && rows.length > 0;
    const emitterByLane = new Map(emitters.map(item => [item.id, item]));
    const fallback = emitters[0] || { x: layout.oceanFocus.x, y: layout.oceanFocus.y, hueIndex: 0 };

    for (const row of rows) {
      const sig = `${row.status || ''}:${row.text?.length || 0}`;
      const prev = seenRows.current.get(row.id);
      if (prev === sig) continue;
      seenRows.current.set(row.id, sig);
      if (isInitial) continue;
      const em = emitterByLane.get(row.lane) || fallback;
      const research = row.source === 'R&D' || row.kind === 'research';
      if (row.kind === 'done') {
        engine.pulse({ kind: row.status === 'error' ? 'problem' : 'done', taskId: row.lane, x: em.x, y: em.y, hueIndex: em.hueIndex, research });
      } else if (row.kind === 'tool') {
        if (!prev) engine.pulse({ kind: ['error', 'denied'].includes(row.status) ? 'problem' : 'tool', taskId: row.lane, x: em.x, y: em.y, hueIndex: em.hueIndex, research });
      } else if (row.kind === 'thinking' || row.kind === 'note') {
        engine.pulse({ kind: 'thought', taskId: row.lane, x: em.x, y: em.y, hueIndex: em.hueIndex, research });
      }
    }
    if (seenRows.current.size > 400) {
      const activeIds = new Set(rows.map(row => row.id));
      for (const id of seenRows.current.keys()) if (!activeIds.has(id)) seenRows.current.delete(id);
    }
  }, [rows, emitters, layout.oceanFocus.x, layout.oceanFocus.y]);

  const pick = task => {
    if (!task) return;
    if (task.isResearch || task.kind === 'research') onOpenRnd?.();
    else if (task.id === selectedId) setView('chat');
    else onOpenChat?.(task.id);
  };

  const showConstellation = model.constellation.length > 0;
  const focusedTask = model.focusedTask;
  const hoveredTask = hoveredSat ? model.constellation.find(item => item.id === hoveredSat.id) : null;
  const whisperNote = waiting
    ? 'Waiting for your answer'
    : focusedTask?.gist
      || (model.mind.activeVerb ? model.mind.activeVerb.charAt(0).toUpperCase() + model.mind.activeVerb.slice(1) : '')
      || (focusedTask?.status === 'active' || working ? 'Thinking' : focusedTask?.status === 'failed' ? 'Stopped' : focusedTask?.status === 'done' ? 'Finished' : '');

  return <div
    className="solaris"
    ref={rootRef}
    data-mode={waiting ? 'waiting' : state.mode}
    data-view={hud ? shownView : undefined}
    data-tier={layout.tier}
    data-reduced={reduced || undefined}
  >
    <div className="solaris-stage" aria-hidden="true">
      <SceneVideo media={solarisMedia} reduced={reduced} onProblem={NOOP} centered hud={hud} onGeometry={setGeometry} />
      <canvas ref={canvasRef} className="solaris-canvas" aria-hidden="true" />
      <div className="solaris-scrim" aria-hidden="true" />
    </div>

    {hud && <>
      <nav className="solaris-switch" aria-label="Solaris view">
        <button type="button" aria-pressed={shownView === 'sanctuary'} disabled={privateChat || needsInput} onClick={() => setView('sanctuary')} title="Pure coastal sanctuary with live orbital telemetry (Alt+S)">Sanctuary</button>
        <button type="button" aria-pressed={shownView === 'mind'} disabled={privateChat || needsInput} onClick={() => setView('mind')} title="Live chain of thought without tool clutter (Alt+M)">Mind</button>
        <button type="button" aria-pressed={shownView === 'chat'} onClick={() => setView('chat')} title="Read the full conversation">Chat</button>
        {needsInput && <span className="solaris-alert-tag">Your answer is needed</span>}
      </nav>

      {shownView === 'sanctuary' && hoveredTask && hoveredSat && (
        <div
          className="solaris-orbit-peek"
          style={{
            left: `${Math.round(hoveredSat.x)}px`,
            top: `${Math.round(hoveredSat.y)}px`,
            '--lane': hoveredTask.color,
          }}
          data-side={hoveredSat.x > viewport.width * 0.62 ? 'left' : 'right'}
          aria-hidden="true"
        >
          <div className="solaris-orbit-peek-head">
            <i className="solaris-dot" data-state={hoveredTask.status} />
            <strong>{hoveredTask.title}</strong>
            {hoveredTask.elapsed && <time>{hoveredTask.elapsed}</time>}
          </div>
          {hoveredTask.gist && <p>{hoveredTask.gist}</p>}
          <span>{focusedId === hoveredTask.id ? 'Click to open Mind' : 'Click to focus orbit'}</span>
        </div>
      )}

      {shownView === 'sanctuary' && program && (
        <button
          type="button"
          className="solaris-rnd-mini"
          onClick={onOpenRnd}
          title={`R&D · ${program.status}: ${program.task || program.name} (${state.completed} closed${primaryUsage ? ` · ${primaryUsage.remaining}% left` : ''})`}
        >
          <i className="solaris-dot" data-state={program.status === 'running' ? 'active' : 'done'} aria-hidden="true" />
          <span className="solaris-rnd-mini-label">R&amp;D</span>
          {primaryUsage && <span className="solaris-rnd-mini-bar" aria-hidden="true">
            <span style={{ width: `${Math.max(0, Math.min(100, primaryUsage.remaining))}%` }} />
            <i style={{ left: `${Math.max(0, Math.min(100, primaryUsage.reserve))}%` }} />
          </span>}
          <span className="solaris-rnd-mini-count">{state.completed}</span>
        </button>
      )}

      {shownView === 'sanctuary' && (
        <div className="solaris-whisper" data-idle={(!focusedTask && !working && !waiting && !finished) || undefined} data-waiting={waiting || undefined}>
          {finished ? (
            <button type="button" className="solaris-whisper-btn is-seal" data-status={finished.status} onClick={() => setView('mind')}>
              <i className="solaris-dot" data-state={finished.status === 'error' ? 'failed' : 'done'} aria-hidden="true" />
              <strong>{finished.status === 'error' ? 'Stopped' : 'Finished'}</strong>
              <span className="solaris-whisper-sep" aria-hidden="true">·</span>
              <span className="solaris-whisper-note">{finished.title || finished.source}</span>
              {finished.took != null && <time>{duration(finished.took)}</time>}
            </button>
          ) : focusedTask ? (
            <button type="button" className="solaris-whisper-btn" style={{ '--lane': focusedTask.color }} onClick={() => setView('mind')} title="Open Mind view to read the full chain of thought">
              <i className="solaris-dot" data-state={waiting ? 'waiting' : focusedTask.status} aria-hidden="true" />
              <strong>{focusedTask.title}</strong>
              {whisperNote && <>
                <span className="solaris-whisper-sep" aria-hidden="true">·</span>
                <span className="solaris-whisper-note">{whisperNote}</span>
              </>}
              {focusedTask.elapsed && <time>{focusedTask.elapsed}</time>}
            </button>
          ) : (
            <button type="button" className="solaris-whisper-btn is-quiet" onClick={() => setView('mind')} title="Open Mind view">
              <i className="solaris-dot" data-state={waiting ? 'waiting' : working ? 'active' : 'idle'} aria-hidden="true" />
              <span>{waiting ? 'Waiting for your answer' : working ? 'Thinking…' : offline ? 'Reconnecting…' : 'Sanctuary'}</span>
            </button>
          )}

          {model.constellation.length > 1 && (
            <div className="solaris-pips" role="group" aria-label="Switch focused orbit">
              {model.constellation.map(task => {
                const isFocused = focusedTask?.id === task.id;
                return <button
                  key={task.id}
                  type="button"
                  className="solaris-pip"
                  style={{ '--lane': task.color }}
                  data-state={task.status}
                  aria-pressed={isFocused}
                  aria-label={`Focus ${task.title}`}
                  title={`${task.title}${task.gist ? ' · ' + task.gist : ''}`}
                  onClick={() => setFocusedId(focusedId === task.id ? null : task.id)}
                />;
              })}
            </div>
          )}
        </div>
      )}

      {shownView === 'mind' && showConstellation && <aside className="solaris-constellation" aria-label="Active and recent work">
        <ul className="solaris-tasks">
          {model.constellation.map(task => {
            const focused = model.focusedTask?.id === task.id;
            return <li key={task.id} style={{ '--lane': task.color }} data-state={task.status} data-focused={focused || undefined}>
              <button
                type="button"
                className="solaris-task-btn"
                aria-pressed={focused}
                onClick={() => setFocusedId(focusedId === task.id ? null : task.id)}
                title={focused ? 'Showing this task’s reasoning' : `Watch ${task.title}`}
              >
                <span className="solaris-task-top">
                  <i className="solaris-dot" data-state={task.status} aria-hidden="true" />
                  <strong>{task.title}</strong>
                  {task.elapsed && <time>{task.elapsed}</time>}
                </span>
                {task.gist && <span className="solaris-task-gist">{task.gist}</span>}
              </button>
              <button type="button" className="solaris-task-open" aria-label={`Open ${task.title}`} title={`Open ${task.title}`} onClick={() => pick(task)}>
                <ArrowUpRight size={13} />
              </button>
            </li>;
          })}
        </ul>
      </aside>}

      {shownView === 'mind' && program && <aside className="solaris-rnd" aria-label="Research and development">
        <div className="solaris-rnd-row">
          <button type="button" className="solaris-rnd-link" onClick={onOpenRnd}>
            <span className="solaris-rnd-kicker">R&amp;D · {program.status}</span>
            <strong>{program.task || program.name}</strong>
          </button>
          <span className="solaris-rnd-counts">
            {state.completed} closed · {state.sources} sources{state.files !== null ? ` · ${state.files} files` : ''}
          </span>
        </div>
        {primaryUsage && <div className="solaris-allowance" title={`${primaryUsage.label}: ${primaryUsage.remaining}% left, stops at ${primaryUsage.reserve}%`}>
          <div className="solaris-bar" aria-hidden="true">
            <span className="solaris-bar-fill" style={{ width: `${Math.max(0, Math.min(100, primaryUsage.remaining))}%` }} />
            <i className="solaris-bar-reserve" style={{ left: `${Math.max(0, Math.min(100, primaryUsage.reserve))}%` }} />
          </div>
          <span>{primaryUsage.label} · {primaryUsage.remaining}% left (reserve {primaryUsage.reserve}%)</span>
        </div>}
      </aside>}

      {shownView === 'mind' && target && createPortal(
        <SolarisMind
          task={model.focusedTask}
          mind={model.mind}
          waiting={waiting}
          working={working}
          offline={offline}
          finished={finished}
          selectedId={selectedId}
          onPick={pick}
          onViewChat={() => setView('chat')}
          onFocusReset={() => setFocusedId(null)}
          focusedOverride={Boolean(focusedId)}
        />,
        target,
      )}
    </>}
  </div>;
}

export default function Solaris(props) {
  const [dark, setDark] = useState(() => typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => setDark(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  const theme = resolveTheme(props.appearance, dark);
  return theme.effect === 'solaris' ? <SolarisSurface {...props} theme={theme} /> : null;
}
