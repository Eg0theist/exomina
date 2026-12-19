import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Code2, Eye, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { api, isDesktop } from './transport.js';
import { CopyButton } from './Markdown.jsx';
import SelectableText from './SelectableText.jsx';
import {
  INLINE_WIDGET_MAX_BYTES,
  INLINE_WIDGET_MAX_HEIGHT,
  INLINE_WIDGET_MIN_HEIGHT,
} from '../desktop/inline-widgets.mjs';
import './inline-widget.css';

const COLOR_TOKEN_MAP = [
  ['--bg', '--bg'],
  ['--surface', '--surface'],
  ['--surface-2', '--surface-2'],
  ['--surface-3', '--surface-3'],
  ['--line', '--line'],
  ['--line-strong', '--line-strong'],
  ['--text', '--text'],
  ['--text-2', '--text-2'],
  ['--text-3', '--text-3'],
  ['--accent', '--accent'],
  ['--accent-strong', '--accent-strong'],
  ['--accent-ink', '--accent-ink'],
  ['--accent-soft', '--accent-soft'],
  ['--warn', '--warn'],
  ['--warn-soft', '--warn-soft'],
  ['--danger', '--danger'],
  ['--danger-soft', '--danger-soft'],
  ['--info', '--info'],
  ['--info-soft', '--info-soft'],
  ['--leaf', '--t-leaf'],
  ['--lilac', '--t-lilac'],
  ['--warm', '--t-warm'],
];

const LENGTH_TOKENS = ['--radius-s', '--radius', '--radius-l'];

const errorText = error => (error?.message || String(error))
  .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');

/**
 * Resolves Exomina's live OKLab/color-mix theme variables into concrete CSS colors
 * so the opaque-origin widget iframe matches the active theme with zero flash.
 */
export function readWidgetThemeSnapshot() {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return { scheme: 'dark', motion: 'system', vars: {} };
  }
  const root = document.documentElement;
  const rootStyle = window.getComputedStyle(root);
  const vars = {};

  if (document.body) {
    const probe = document.createElement('span');
    probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;width:0;height:0;overflow:hidden;';
    document.body.appendChild(probe);
    try {
      for (const [targetVar, sourceVar] of COLOR_TOKEN_MAP) {
        probe.style.color = '';
        probe.style.color = `var(${sourceVar})`;
        const resolved = window.getComputedStyle(probe).color;
        if (resolved) vars[targetVar] = resolved;
      }
    } finally {
      probe.remove();
    }
  }

  for (const name of LENGTH_TOKENS) {
    const value = rootStyle.getPropertyValue(name).trim();
    if (value) vars[name] = value;
  }
  const font = rootStyle.getPropertyValue('--reading-font').trim();
  if (font) vars['--font'] = font;
  const fontSize = rootStyle.getPropertyValue('--reading-size').trim();
  if (fontSize) vars['--font-size'] = fontSize;
  vars['--font-mono'] = "'Cascadia Code', 'Cascadia Mono', Consolas, monospace";

  return {
    scheme: root.dataset.scheme === 'light' ? 'light' : 'dark',
    motion: root.dataset.motion || 'system',
    vars,
  };
}

/**
 * Renders one lightweight, theme-matched inline interactive widget inside an
 * assistant reply. Memoized on the closed widget source so subsequent streaming
 * text in the same reply never resets user interactions inside the widget.
 */
const InlineWidget = memo(function InlineWidget({
  code,
  codeStart = 0,
  title = '',
  closed = true,
  oversized = false,
  streaming = false,
  mark = value => value,
}) {
  const [mount, setMount] = useState(null);
  const [error, setError] = useState('');
  const [height, setHeight] = useState(180);
  const [showSource, setShowSource] = useState(false);
  const [generation, setGeneration] = useState(0);
  const frameRef = useRef(null);
  const mountRef = useRef(null);
  mountRef.current = mount;

  const canMount = isDesktop && closed && !oversized && code.trim().length > 0;

  useEffect(() => {
    if (!canMount) {
      setMount(null);
      setError('');
      return;
    }
    let live = true;
    let activeToken = null;
    setError('');
    const theme = readWidgetThemeSnapshot();
    api.invoke('widgets.mount', { html: code, theme }).then(value => {
      if (!live) {
        if (value?.token) api.invoke('widgets.unmount', { token: value.token }).catch(() => {});
        return;
      }
      activeToken = value.token;
      setMount(value);
    }).catch(problem => {
      if (live) setError(errorText(problem));
    });
    return () => {
      live = false;
      if (activeToken) api.invoke('widgets.unmount', { token: activeToken }).catch(() => {});
    };
  }, [canMount, code, generation]);

  const pushTheme = useCallback(() => {
    const active = mountRef.current;
    const target = frameRef.current?.contentWindow;
    if (!active || !target) return;
    const snapshot = readWidgetThemeSnapshot();
    target.postMessage({
      t: 'exomina-widget:theme',
      token: active.token,
      scheme: snapshot.scheme,
      motion: snapshot.motion,
      vars: snapshot.vars,
    }, '*');
  }, []);

  // Keep widget colors/fonts synced live whenever the user switches Exomina themes.
  useEffect(() => {
    if (!mount || typeof MutationObserver !== 'function') return;
    const observer = new MutationObserver(() => pushTheme());
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style', 'data-theme', 'data-scheme', 'data-motion', 'data-reading-font'],
    });
    return () => observer.disconnect();
  }, [mount, pushTheme]);

  // Accept bounded auto-height messages strictly from this iframe's window + token.
  useEffect(() => {
    if (!mount) return;
    const onMessage = event => {
      if (event.source !== frameRef.current?.contentWindow) return;
      const data = event.data;
      if (!data || data.t !== 'exomina-widget:resize' || data.token !== mount.token) return;
      const next = Number(data.height);
      if (!Number.isFinite(next) || next <= 0) return;
      const clamped = Math.max(INLINE_WIDGET_MIN_HEIGHT, Math.min(INLINE_WIDGET_MAX_HEIGHT, Math.ceil(next)));
      setHeight(prev => (Math.abs(prev - clamped) >= 2 ? clamped : prev));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [mount]);

  const label = title || 'Interactive widget';
  const building = !closed && streaming;

  return (
    <section className="inline-widget" aria-label={label}>
      <div className="inline-widget-header">
        <div className="inline-widget-title-wrap">
          <SlidersHorizontal size={13} className="inline-widget-icon" aria-hidden="true" />
          <span className="inline-widget-title">{label}</span>
          <span className="inline-widget-pill">{building ? 'Building' : 'Interactive'}</span>
        </div>
        <div className="inline-widget-actions">
          {canMount && !showSource && (
            <button
              type="button"
              className="inline-widget-action"
              title="Reset widget state"
              onClick={() => setGeneration(value => value + 1)}
            >
              <RotateCcw size={12} aria-hidden="true" />
              <span>Reset</span>
            </button>
          )}
          <button
            type="button"
            className={`inline-widget-action ${showSource ? 'active' : ''}`}
            title={showSource ? 'Show interactive widget' : 'View widget source'}
            onClick={() => setShowSource(value => !value)}
          >
            {showSource ? <Eye size={12} aria-hidden="true" /> : <Code2 size={12} aria-hidden="true" />}
            <span>{showSource ? 'Widget' : 'Source'}</span>
          </button>
          <CopyButton text={code} label="Copy widget" />
        </div>
      </div>

      <div className={`inline-widget-stage ${showSource ? 'hidden' : ''}`}>
        {building ? (
          <div className="inline-widget-building" role="status" aria-live="polite">
            <span className="inline-widget-building-dot" aria-hidden="true" />
            <span>Building interactive widget…</span>
          </div>
        ) : oversized ? (
          <div className="inline-widget-status" role="status">
            This widget exceeds the {Math.round(INLINE_WIDGET_MAX_BYTES / 1024)} KiB inline limit. Open Source to inspect it.
          </div>
        ) : !isDesktop ? (
          <div className="inline-widget-status" role="status">
            Interactive widgets run in the Exomina desktop app. Open Source to view the markup.
          </div>
        ) : error ? (
          <div className="inline-widget-error" role="alert">
            <span>Could not display widget: {error}</span>
            <button type="button" className="inline-widget-action" onClick={() => setGeneration(value => value + 1)}>Retry</button>
          </div>
        ) : mount ? (
          <iframe
            ref={frameRef}
            key={mount.token}
            className="inline-widget-frame"
            title={label}
            src={mount.url}
            sandbox="allow-scripts"
            allow=""
            referrerPolicy="no-referrer"
            style={{ height: `${height}px` }}
            onLoad={pushTheme}
          />
        ) : (
          <div className="inline-widget-building" aria-busy="true">
            <span className="inline-widget-building-dot" aria-hidden="true" />
            <span>Loading widget…</span>
          </div>
        )}
      </div>

      {showSource && (
        <div className="inline-widget-source">
          <SelectableText><code>{mark(code, codeStart)}</code></SelectableText>
        </div>
      )}
    </section>
  );
});

export default InlineWidget;
