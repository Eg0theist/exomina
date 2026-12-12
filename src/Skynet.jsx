// Skynet: Abyssal Mercury Pool smoked-glass stage, live 2.5D WebGL2 optical engine, and HUD-hidden Core console.
// Runs real-time 3D perspective mercury ripples, gazing optical eye, and counter-rotating chrome Vernier rings
// directly over the 4K photographic plates, falling back cleanly to untouched static plates under reduced motion.
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { resolveTheme } from '../desktop/themes.mjs';
import { api } from './transport.js';
import { mainWindowVisibility } from './window-activity.js';
import { useWorkHour } from './work-hour.js';
import { duration, latestCompletion } from './scene-feed.js';
import { helioClock, helioLine, helioWork } from './heliograph.js';
import { defaultSkynetUrls, skynetBackdropLayout } from './skynet.js';
import { startSkynetMercury25D } from './skynet-mercury-25d.js';

const INTERACTIVE_OR_CONTENT_SELECTOR = [
  'button', 'a', 'input', 'textarea', 'select', 'label', 'summary', 'details',
  '[role="button"]', '[role="dialog"]', '[role="menu"]', '[role="menuitem"]',
  '.composer', '.sidebar', '.topbar', '.window-header',
  '.message', '.message-card', '.message-content', '.work-card', '.approval-card',
  '.content-page', '.settings-panel', '.modal', '.popover',
  '.skynet-hud', '.standard-home', '.welcome', '.chat-guards',
  '.connect-hint', '.usage-banner', '.draft-recovery', '.composer-caption',
].join(',');

const VIEW_KEY = 'exomina.skynet.view';
const VIEWS = ['grid', 'chat'];
const savedView = () => {
  try {
    const value = localStorage.getItem(VIEW_KEY);
    return VIEWS.includes(value) ? value : 'grid';
  } catch {
    return 'grid';
  }
};

function SkynetStage({
  appearance,
  hud: bare,
  working,
  waiting,
  message,
  privateChat,
  onOpenRnd,
  selectedId,
  selectedTitle,
  others,
  needsInput,
}) {
  const rootRef = useRef(null);
  const stageRef = useRef(null);
  const innerRef = useRef(null);
  const canvasRef = useRef(null);
  const engineRef = useRef(null);
  const [view, setView] = useState(savedView);
  const [tier, setTier] = useState('standard');
  const [webglReady, setWebglReady] = useState(false);

  const urls = useMemo(() => defaultSkynetUrls(), []);

  const { state, program, rows, tasks, offline } = useWorkHour({
    working,
    waiting,
    message,
    privateChat,
    selectedId,
    selectedTitle,
    others,
  });

  const shownView = privateChat || needsInput ? 'chat' : view;
  const mode = waiting ? 'waiting' : state.mode === 'working' || working ? 'working' : 'idle';
  const showCore = Boolean(bare && shownView === 'grid');
  const reduced = appearance.motion === 'reduced';

  useEffect(() => {
    try { localStorage.setItem(VIEW_KEY, view); } catch { /* ignore */ }
  }, [view]);

  useLayoutEffect(() => {
    const frame = rootRef.current?.closest?.('.app-frame');
    if (!frame) return undefined;
    frame.dataset.skynetTier = tier;
    if (bare) frame.dataset.skynetView = shownView; else delete frame.dataset.skynetView;
    return () => {
      delete frame.dataset.skynetView;
      delete frame.dataset.skynetTier;
    };
  }, [bare, shownView, tier]);

  // Track stage geometry so ultrawide displays keep the orb at full vertical height without cropping.
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const next = skynetBackdropLayout(rect.width, rect.height);
      setTier(prev => (prev === next.tier ? prev : next.tier));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Real-time 2.5D WebGL2 optical engine (mercury ripples, living gazing eye, counter-rotating Vernier rings).
  // Falls back transparently to the static 4K plates underneath if reduced motion is active or WebGL2 is unavailable.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    let active = true;
    setWebglReady(false);

    const subscribeVisibility = callback => {
      let nativeVisible = mainWindowVisibility.isVisible();
      const emit = () => callback(nativeVisible);
      const unsubMain = mainWindowVisibility.subscribe(vis => {
        nativeVisible = vis;
        emit();
      });
      const unsubApi = api.onEvent?.(event => {
        if (event.type === 'companion.visibility') {
          nativeVisible = event.visible === true;
          emit();
        }
      });
      return () => {
        unsubMain?.();
        unsubApi?.();
      };
    };

    const engine = startSkynetMercury25D(canvas, {
      urls,
      motion: appearance.motion,
      initialView: showCore ? 'core' : 'workspace',
      initialMode: mode,
      subscribeVisibility,
      onReady: () => { if (active) setWebglReady(true); },
      onFallback: () => { if (active) setWebglReady(false); },
    });
    engineRef.current = engine;
    if (typeof window !== 'undefined') {
      window.__exominaSkynet25d = () => engine.getState();
    }

    return () => {
      active = false;
      engine.stop();
      engineRef.current = null;
      if (typeof window !== 'undefined' && window.__exominaSkynet25d) {
        delete window.__exominaSkynet25d;
      }
      setWebglReady(false);
    };
  }, [appearance.motion, urls]);

  useEffect(() => {
    engineRef.current?.setView(showCore ? 'core' : 'workspace');
  }, [showCore]);

  useEffect(() => {
    engineRef.current?.setMode(mode);
  }, [mode]);

  // Pointer gaze tracking, subtle specular/parallax response, and open-background 3D click ripples.
  useEffect(() => {
    const inner = innerRef.current;
    const prefersReduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced || prefersReduced) {
      inner?.style.setProperty('--sky-px', '0px');
      inner?.style.setProperty('--sky-py', '0px');
      return undefined;
    }

    if (webglReady) {
      inner?.style.setProperty('--sky-px', '0px');
      inner?.style.setProperty('--sky-py', '0px');
    }

    let raf = 0;
    let tx = 0;
    let ty = 0;
    const flushCssParallax = () => {
      raf = 0;
      inner?.style.setProperty('--sky-px', `${tx.toFixed(1)}px`);
      inner?.style.setProperty('--sky-py', `${ty.toFixed(1)}px`);
    };

    const onMove = event => {
      const stage = stageRef.current;
      const rect = stage?.getBoundingClientRect?.();
      if (webglReady && rect && rect.width > 0 && rect.height > 0) {
        const sx = (event.clientX - rect.left) / rect.width;
        const sy = (event.clientY - rect.top) / rect.height;
        engineRef.current?.setPointer(sx * 2 - 1, sy * 2 - 1, sx, sy);
        return;
      }
      const w = Math.max(1, window.innerWidth || 1280);
      const h = Math.max(1, window.innerHeight || 720);
      tx = (event.clientX / w - 0.5) * -10;
      ty = (event.clientY / h - 0.5) * -6;
      if (!raf) raf = window.requestAnimationFrame(flushCssParallax);
    };

    const onLeave = () => {
      engineRef.current?.setPointerLeave();
      tx = 0;
      ty = 0;
      if (!webglReady && !raf) raf = window.requestAnimationFrame(flushCssParallax);
    };

    const onPointerDown = event => {
      if (!webglReady || event.button !== 0) return;
      const target = event.target;
      if (target instanceof Element && target.closest(INTERACTIVE_OR_CONTENT_SELECTOR)) return;
      engineRef.current?.spawnRippleAtScreen(event.clientX, event.clientY);
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('pointerleave', onLeave);
    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerleave', onLeave);
      window.removeEventListener('pointerdown', onPointerDown);
      if (raf) window.cancelAnimationFrame(raf);
      inner?.style.setProperty('--sky-px', '0px');
      inner?.style.setProperty('--sky-py', '0px');
    };
  }, [reduced, webglReady]);

  const finished = latestCompletion(state.events);
  const work = helioWork(rows, { working: mode === 'working' });
  const prose = rows.findLast(row => row.text || row.kind === 'plan');
  const liveRow = rows.findLast(row => row.live && !['note', 'status'].includes(row.kind));
  const toolRow = rows.findLast(row => row.kind === 'tool');
  const done = finished && mode === 'idle' ? finished : null;
  const usage = state.usage?.[0] || null;
  const researchActive = program?.status === 'running';

  const statusCode = waiting
    ? 'AWAITING GATE'
    : mode === 'working'
      ? 'SYNTHESIZING'
      : done?.status === 'error'
        ? 'FAULT'
        : 'COHERENT';
  const heading = waiting
    ? 'Operator authorization required'
    : mode === 'working'
      ? (work.doing || 'Executing directive')
      : done
        ? (done.title || done.source || 'Directive complete')
        : selectedTitle || 'Abyssal Mercury Core standing by';
  const detail = waiting
    ? 'Open chat to review and approve'
    : mode === 'working'
      ? (prose ? helioLine(prose.text || prose.label, 140) : liveRow ? helioLine(liveRow.label || liveRow.text || '', 110) : 'Active synthesis stream')
      : done
        ? (done.took != null ? `Completed · ${duration(done.took)}` : 'Completed')
        : offline
          ? 'Link interrupted · attempting reconnect'
          : rows.length
            ? `Last activity ${helioClock(rows.at(-1).at)}`
            : 'Enter a directive below';

  const stateTone = waiting ? 'waiting' : mode === 'working' ? 'working' : done?.status === 'error' ? 'failed' : 'idle';

  return <div
    ref={rootRef}
    className="skynet"
    data-mode={mode}
    data-tier={tier}
    data-view={bare ? shownView : undefined}
    data-core={showCore ? 'true' : undefined}
    data-reduced={reduced ? 'true' : undefined}
  >
    <div ref={stageRef} className="skynet-stage" data-tier={tier} data-mode={mode} data-core={showCore ? 'true' : undefined} data-webgl={webglReady ? 'ready' : 'fallback'} aria-hidden="true">
      <div ref={innerRef} className="skynet-stage-inner">
        <img
          className={`skynet-backdrop is-workspace${showCore ? '' : ' is-visible'}`}
          src={urls.workspace}
          alt=""
          decoding="async"
          draggable={false}
        />
        <img
          className={`skynet-backdrop is-core${showCore ? ' is-visible' : ''}`}
          src={urls.core}
          alt=""
          decoding="async"
          draggable={false}
        />
      </div>
      <canvas
        ref={canvasRef}
        className={`skynet-mercury-canvas${webglReady ? ' is-ready' : ''}`}
        data-ready={webglReady ? 'true' : 'false'}
      />
      <div className="skynet-veil" />
    </div>

    {bare && <>
      {shownView === 'grid' && <>
        <section className="skynet-hud skynet-ident" aria-label="Skynet system status">
          <p className="skynet-kicker">EXOMINA // ABYSSAL MERCURY CORE</p>
          <p className="skynet-status-line" data-state={stateTone}>
            <i className="skynet-beacon" aria-hidden="true" />
            <span>{statusCode}</span>
            {tasks.length > 0 && <span className="skynet-count">{tasks.length} ACTIVE</span>}
          </p>
          {work.tally && <p className="skynet-meta">1H LOG · {work.tally}</p>}
        </section>

        {(program || offline || usage) && <section className="skynet-hud skynet-rnd" aria-label="Autonomous R&D unit">
          {offline && <p className="skynet-kicker">LINK OFFLINE</p>}
          {program && <>
            <p className="skynet-kicker">{researchActive ? 'AUTONOMOUS R&D // ACTIVE' : `AUTONOMOUS R&D // ${String(program.status || 'STANDBY').toUpperCase()}`}</p>
            <h2>{program.task || program.name}</h2>
            <p className="skynet-meta">
              {state.completed} closed · {state.sources} sources{state.files !== null ? ` · ${state.files} staged` : ''}
            </p>
          </>}
          {usage && <div className="skynet-meter" aria-label={`${usage.label} reserve ${usage.remaining}%`}>
            <div className="skynet-meter-head">
              <span>{usage.label}</span>
              <span>{usage.remaining}%</span>
            </div>
            <div className="skynet-meter-track">
              <i style={{ width: `${Math.max(0, Math.min(100, usage.remaining))}%` }} />
            </div>
          </div>}
          {program && <button type="button" className="skynet-btn" onClick={onOpenRnd}>Open R&D ↗</button>}
        </section>}

        {(mode !== 'idle' || done || offline) && <button
          type="button"
          className="skynet-hud skynet-readout"
          data-state={stateTone}
          onClick={() => setView('chat')}
          title="Open conversation channel"
          aria-live="polite"
        >
          <span className="skynet-readout-tag">{statusCode}</span>
          <strong>{heading}</strong>
          <span className="skynet-readout-detail">{detail}</span>
          {toolRow && mode === 'working' && (
            <code className="skynet-readout-trace">{[toolRow.label, toolRow.target].filter(Boolean).join(' · ')}</code>
          )}
        </button>}
      </>}

      <div className="skynet-hud skynet-switch" role="group" aria-label="Skynet display mode">
        <button
          type="button"
          aria-pressed={shownView === 'grid'}
          disabled={privateChat || needsInput}
          onClick={() => setView('grid')}
        >Core</button>
        <button
          type="button"
          aria-pressed={shownView === 'chat'}
          onClick={() => setView('chat')}
        >Chat</button>
      </div>
    </>}
  </div>;
}

export default function Skynet(props) {
  const [dark, setDark] = useState(() => (
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : true
  ));
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => setDark(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  const theme = resolveTheme(props.appearance, dark);
  return theme.effect === 'skynet' ? <SkynetStage {...props} theme={theme} /> : null;
}
