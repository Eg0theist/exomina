// Rapture Derelict: you stand on the mezzanine of a flooded, abandoned Art Deco picture house.
// The conversation is thrown onto a stained tarpaulin lashed to an iron pipe and hung on chains
// in front of the ruined stage, the message box is a cast-iron console bolted to the rail, the rail's gauge reads R&D reserve, its
// intercom lamps show what Exomina is doing, and with the HUD hidden the stage wall carries a
// projected title card instead of the screen.
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { resolveTheme } from '../desktop/themes.mjs';
import { api } from './transport.js';
import { useWorkHour } from './work-hour.js';
import { duration, latestCompletion } from './scene-feed.js';
import { helioClock, helioLine, helioWork } from './heliograph.js';
import { HALL, RAIL, defaultRaptureUrls, startRapture } from './rapture.js';
import './rapture.css';

const VIEW_KEY = 'exomina.rapture.view';
const VIEWS = ['hall', 'chat'];
const savedView = () => {
  try {
    const value = localStorage.getItem(VIEW_KEY);
    return VIEWS.includes(value) ? value : 'hall';
  } catch {
    return 'hall';
  }
};
const pct = value => `${(value * 100).toFixed(3)}%`;
// The sheet artwork is 1254px square; `s` is the scale it is drawn at.
const SHEET = { size: 1254, hem: 125, above: 40, below: 160 };
const sameRect = (a, b) => a === b || (a && b && Math.abs((a.s || 0) - (b.s || 0)) < 0.004 && Math.abs(a.left - b.left) < 1 && Math.abs(a.top - b.top) < 1 && Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1);

function RaptureStage({ appearance, hud: bare, working, waiting, message, privateChat, onOpenRnd, selectedId, selectedTitle, others, needsInput }) {
  const rootRef = useRef(null);
  const hostRef = useRef(null);
  const sceneRef = useRef(null);
  const fxRef = useRef(null);
  const overRef = useRef(null);
  const railLayerRef = useRef(null);
  const railRef = useRef(null);
  const fittingsRef = useRef(null);
  const engineRef = useRef(null);

  const urls = useMemo(() => defaultRaptureUrls(), []);
  const [view, setView] = useState(savedView);
  const [geo, setGeo] = useState(null);
  const [screen, setScreen] = useState(null);

  const { state, program, rows, offline } = useWorkHour({ working, waiting, message, privateChat, selectedId, selectedTitle, others });
  const shownView = privateChat || needsInput ? 'chat' : view;
  const mode = waiting ? 'waiting' : state.mode === 'working' || working ? 'working' : 'idle';
  const reduced = appearance.motion === 'reduced';

  useEffect(() => {
    try { localStorage.setItem(VIEW_KEY, view); } catch { /* ignore */ }
  }, [view]);

  // The app frame carries the view (for layout rules) and the two material textures, so the
  // sidebar and message box outside this component can be made of the same steel as the room.
  useLayoutEffect(() => {
    const frame = hostRef.current?.closest?.('.app-frame');
    if (!frame) return undefined;
    frame.style.setProperty('--rap-steel', `url("${urls.steel}")`);
    frame.style.setProperty('--rap-cloth', `url("${urls.screen}")`);
    frame.style.setProperty('--rap-sheet', `url("${urls.sheet}")`);
    frame.style.setProperty('--rap-console', `url("${urls.console}")`);
    if (bare) frame.dataset.raptureView = shownView; else delete frame.dataset.raptureView;
    return () => {
      delete frame.dataset.raptureView;
      frame.style.removeProperty('--rap-steel');
      frame.style.removeProperty('--rap-cloth');
      frame.style.removeProperty('--rap-sheet');
      frame.style.removeProperty('--rap-console');
      frame.style.removeProperty('--rap-sheet-s');
    };
  }, [bare, shownView, urls]);

  useEffect(() => {
    const engine = startRapture(
      { container: hostRef.current, scene: sceneRef.current, fx: fxRef.current, over: overRef.current, rail: railRef.current, railLayer: railLayerRef.current, fittings: fittingsRef.current },
      {
        urls,
        motion: appearance.motion,
        mode,
        quiet: !bare,
        onGeometry: next => setGeo(prev => (prev && prev.width === next.width && prev.height === next.height ? prev : next)),
        subscribeVisibility: callback => api.onEvent?.(event => { if (event.type === 'companion.visibility') callback(event.visible === true); }),
      },
    );
    engineRef.current = engine;
    return () => { engine.stop(); engineRef.current = null; };
  }, [appearance.motion, urls]);

  useEffect(() => { engineRef.current?.setScene({ mode, quiet: !bare }); }, [mode, bare]);

  // The sheet hangs where the conversation column is, wide enough that its stitched hem, grommets
  // and bloodied edges stay outside the text, and long enough that its pipes frame the column.
  useLayoutEffect(() => {
    const shell = hostRef.current?.closest?.('.main-shell');
    if (!shell) return undefined;
    let watched = [];
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => measure()) : null;
    function measure() {
      const scroll = shell.querySelector('.chat-page .chat-scroll');
      const targets = [shell, scroll, scroll?.querySelector('.messages')].filter(Boolean);
      if (observer && (targets.length !== watched.length || targets.some((el, i) => el !== watched[i]))) {
        observer.disconnect();
        targets.forEach(el => observer.observe(el));
        watched = targets;
      }
      if (!scroll) { setScreen(prev => (prev === null ? prev : null)); return; }
      const outer = shell.getBoundingClientRect();
      const box = scroll.getBoundingClientRect();
      const messages = scroll.querySelector('.messages')?.getBoundingClientRect();
      const column = messages && messages.width > 200 ? messages : box;
      const width = Math.max(300, Math.min(box.width - 8, column.width / 0.84));
      const s = Math.max(0.2, Math.min(0.85, width / SHEET.size, ((width - column.width) / 2 + 8) / SHEET.hem));
      const next = { left: column.left + column.width / 2 - outer.left - width / 2, top: box.top - outer.top - SHEET.above * s, width, height: box.height + (SHEET.above + SHEET.below) * s, s };
      setScreen(prev => (sameRect(prev, next) ? prev : next));
    }
    measure();
    const pages = typeof MutationObserver === 'function' ? new MutationObserver(() => measure()) : null;
    pages?.observe(shell, { childList: true });
    const chatPage = shell.querySelector('.chat-page');
    if (chatPage) pages?.observe(chatPage, { childList: true });
    return () => { observer?.disconnect(); pages?.disconnect(); };
  }, [selectedId, bare, shownView, privateChat]);

  // The conversation fades out before it reaches the lashings and the frayed hem.
  useLayoutEffect(() => {
    const frame = hostRef.current?.closest?.('.app-frame');
    if (frame && screen) frame.style.setProperty('--rap-sheet-s', screen.s.toFixed(3));
  }, [screen?.s]);

  // The lamps surge once when a reply or a background step finishes.
  const finished = latestCompletion(state.events);
  const lastFinishedId = useRef(null);
  useEffect(() => {
    if (finished && finished.id !== lastFinishedId.current) {
      lastFinishedId.current = finished.id;
      engineRef.current?.pulse(0.8);
    }
  }, [finished?.id]);

  const work = helioWork(rows, { working: mode === 'working' });
  const prose = rows.findLast(row => row.text || row.kind === 'plan');
  const liveRow = rows.findLast(row => row.live && !['note', 'status'].includes(row.kind));
  const usage = state.usage?.[0] || null;
  const done = finished && mode === 'idle' ? finished : null;

  const overline = waiting ? 'Your answer, please' : mode === 'working' ? 'Now showing' : done ? (done.status === 'error' ? 'Reel broke' : 'Fin') : 'Intermission';
  const heading = waiting ? 'A question is waiting' : mode === 'working' ? (work.doing || 'Working') : done ? (done.title || done.source || 'Finished') : selectedTitle || 'The house is quiet';
  const detail = waiting ? 'Lower the screen to reply'
    : mode === 'working' ? (prose ? helioLine(prose.text || prose.label, 120) : liveRow ? helioLine(liveRow.label || liveRow.text || '', 100) : 'The reel is running')
      : done ? (done.took != null ? `Ran ${duration(done.took)}` : 'The reel has ended')
        : offline ? 'Reconnecting…' : rows.length ? `Quiet since ${helioClock(rows.at(-1).at)}` : 'Type at the rail to begin';

  const k = geo?.railK || 0;
  const fittings = Boolean(geo?.caps) && Boolean(screen || bare);
  const needle = usage ? -118 + (Math.max(0, Math.min(100, usage.remaining)) / 100) * 236 : -118;
  const lamp = waiting ? 'waiting' : mode === 'working' ? 'working' : done?.status === 'error' ? 'failed' : done ? 'done' : 'idle';
  const screenDown = Boolean(screen) && (!bare || shownView === 'chat');

  return <div ref={rootRef} className="rapture" data-mode={mode} data-tier={geo?.tier || 'standard'} data-view={bare ? shownView : undefined} data-reduced={reduced ? 'true' : undefined}>
    <div ref={hostRef} className="rapture-stage-host">
      <div ref={sceneRef} className="rapture-scene">
        <img className="rapture-hall" src={urls.hall} alt="" aria-hidden="true" draggable={false} />
        {bare && shownView === 'hall' && (
          <button
            type="button"
            className="rapture-card"
            data-state={lamp}
            style={{ left: pct(HALL.arch.x), top: pct(HALL.arch.y), width: pct(HALL.arch.w), height: pct(HALL.arch.h), '--u': `${((geo?.sceneH || 1000) * HALL.arch.h / 100).toFixed(2)}px` }}
            onClick={() => setView('chat')}
            title="Lower the screen and read the conversation"
            aria-live="polite"
          >
            <span className="rapture-card-light" aria-hidden="true" />
            {mode === 'working' && <i className="rapture-leader" aria-hidden="true" />}
            <span className="rapture-card-over">{overline}</span>
            <strong>{heading}</strong>
            <span className="rapture-card-note">{detail}</span>
          </button>
        )}
      </div>
      <canvas ref={fxRef} className="rapture-fx" aria-hidden="true" />
      <div className="rapture-shade" aria-hidden="true" />
      {screen && (
        <div
          className="rapture-screen"
          aria-hidden="true"
          data-down={screenDown ? 'true' : 'false'}
          style={{ left: `${screen.left}px`, top: `${screen.top}px`, width: `${screen.width}px`, '--rap-screen-h': `${screen.height}px`, '--s': screen.s.toFixed(3) }}
        >
          <span className="rapture-beam" />
        </div>
      )}
    </div>

    <div ref={railLayerRef} className="rapture-rail" aria-hidden="true">
      <canvas ref={railRef} className="rapture-rail-canvas" />
    </div>

    <div ref={fittingsRef} className="rapture-fittings" style={{ height: geo ? `${geo.railH}px` : 0 }} hidden={!fittings}>
      {fittings && <>
        <button
          type="button"
          className="rapture-gauge"
          disabled={!program}
          onClick={onOpenRnd}
          title={program ? `R&D · ${program.task || program.name}${usage ? ` · ${usage.remaining}% left` : ''} · ${state.completed} closed` : 'R&D is idle'}
          aria-label={program ? `Open R&D${usage ? `, ${usage.remaining}% of the allowance left` : ''}` : 'R&D is idle'}
          style={{ left: `${(RAIL.gauge.x - RAIL.gauge.r) * k}px`, top: `${(RAIL.gauge.y - RAIL.gauge.r) * k}px`, width: `${RAIL.gauge.r * 2 * k}px`, height: `${RAIL.gauge.r * 2 * k}px` }}
        >
          <i className="rapture-needle" style={{ transform: `rotate(${needle}deg)` }} data-live={program ? 'true' : undefined} />
          <i className="rapture-gauge-cap" />
        </button>
        {RAIL.bulbs.map((bulb, index) => (
          <i
            key={index}
            className="rapture-bulb"
            data-state={lamp}
            style={{ right: `${(RAIL.width - bulb.x - 26) * k}px`, top: `${(bulb.y - 26) * k}px`, width: `${52 * k}px`, height: `${52 * k}px`, animationDelay: `${index * 0.28}s` }}
            aria-hidden="true"
          />
        ))}
        {bare && (
          <button
            type="button"
            className="rapture-intercom"
            disabled={privateChat || needsInput}
            onClick={() => setView(shownView === 'hall' ? 'chat' : 'hall')}
            title={shownView === 'hall' ? 'Lower the screen' : 'Raise the screen'}
            aria-label={shownView === 'hall' ? 'Lower the projection screen and show the conversation' : 'Raise the projection screen and show the hall'}
            style={{ right: `${(RAIL.width - RAIL.intercom.x - RAIL.intercom.w) * k}px`, top: `${RAIL.intercom.y * k}px`, width: `${RAIL.intercom.w * k}px`, height: `${RAIL.intercom.h * k}px` }}
          />
        )}
      </>}
    </div>

    <canvas ref={overRef} className="rapture-over" aria-hidden="true" />

    {bare && (
      <nav className="rapture-switch" aria-label="Rapture view">
        {waiting && <span className="rapture-alert-tag">Needs your answer</span>}
        <button type="button" aria-pressed={shownView === 'hall'} disabled={privateChat || needsInput} title={privateChat ? 'Temporary chats keep the screen down' : needsInput ? 'Answer the open question first' : 'Raise the screen and look at the hall'} onClick={() => setView('hall')}>Hall</button>
        <button type="button" aria-pressed={shownView === 'chat'} title="Lower the screen and read the conversation" onClick={() => setView('chat')}>Screen</button>
      </nav>
    )}
  </div>;
}

export default function Rapture(props) {
  const [dark, setDark] = useState(() => typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => setDark(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  const theme = resolveTheme(props.appearance, dark);
  return theme.effect === 'rapture' ? <RaptureStage {...props} theme={theme} /> : null;
}
