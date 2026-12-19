// Lightweight, theme-matched inline interactive widgets for Exomina chat replies.
// Shared between the desktop main process (protocol + registry) and the renderer (parser + theme keys).
// Security model: opaque-origin iframe served from exomina-feature://w<token>/widget.html
// with strict CSP (no network, no frames, no forms, no host bridge) and sandbox="allow-scripts".

export const INLINE_WIDGET_SCHEME = 'exomina-feature';
export const INLINE_WIDGET_MAX_BYTES = 64 * 1024;
export const INLINE_WIDGET_MAX_PER_MESSAGE = 6;
export const INLINE_WIDGET_MIN_HEIGHT = 64;
export const INLINE_WIDGET_MAX_HEIGHT = 720;

export const WIDGET_THEME_VARS = Object.freeze([
  '--bg',
  '--surface',
  '--surface-2',
  '--surface-3',
  '--line',
  '--line-strong',
  '--text',
  '--text-2',
  '--text-3',
  '--accent',
  '--accent-strong',
  '--accent-ink',
  '--accent-soft',
  '--warn',
  '--warn-soft',
  '--danger',
  '--danger-soft',
  '--info',
  '--info-soft',
  '--leaf',
  '--lilac',
  '--warm',
  '--radius-s',
  '--radius',
  '--radius-l',
  '--font',
  '--font-mono',
  '--font-size',
]);

const ALLOWED_THEME_VAR_SET = new Set(WIDGET_THEME_VARS);
const PERMISSIONS_POLICY = 'accelerometer=(), ambient-light-sensor=(), autoplay=(), bluetooth=(), camera=(), clipboard-read=(), clipboard-write=(), display-capture=(), encrypted-media=(), fullscreen=(), gamepad=(), geolocation=(), gyroscope=(), hid=(), idle-detection=(), local-fonts=(), magnetometer=(), microphone=(), midi=(), payment=(), publickey-credentials-get=(), screen-wake-lock=(), serial=(), usb=(), window-management=(), xr-spatial-tracking=()';
const encoder = new TextEncoder();

export const INLINE_WIDGET_INSTRUCTIONS =
  '\nInline interactive widgets: When a visual or interactive explanation genuinely beats plain prose (such as an interactive calculator, slider comparison, visual diagram/SVG chart, stepped walkthrough, or live filterable comparison), you may embed a compact self-contained widget using a fenced code block starting with ```exomina-widget title="Short Title" and ending with ```. '
  + 'Never wrap ordinary prose or simple tables in a widget. Keep widgets concise, self-contained HTML with optional inline <style> and <script>, and no external URLs, CDN scripts, or network calls (widgets run in a zero-network opaque sandbox with auto-height). '
  + 'Exomina automatically injects its active theme tokens (--bg, --surface, --surface-2, --surface-3, --line, --line-strong, --text, --text-2, --text-3, --accent, --accent-ink, --accent-soft, --warn, --danger, --info) and lightweight classes (.w-stack, .w-row, .w-between, .w-grid, .w-grid-2, .w-grid-3, .w-card, .w-kpi, .w-kpi-label, .w-kpi-value, .w-kpi-sub, .w-badge, .w-badge-accent, .w-badge-warn, .w-badge-danger, .w-badge-info, .w-tabs, .w-tab, .w-btn, .w-btn-primary, .w-bar, .w-bar-fill, .w-field, .w-muted, .w-mono, .w-divider) so native elements and utility classes match the user’s theme automatically.\n';

function utf8Bytes(value) {
  return encoder.encode(String(value ?? '')).length;
}

function randomHexToken() {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function escapeAttribute(value) {
  return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function parseWidgetTitle(rest) {
  const raw = String(rest || '').trim();
  if (!raw) return '';
  let title = '';
  const quoted = raw.match(/(?:^|\s)title=(?:"([^"]*)"|'([^']*)')/i);
  if (quoted) {
    title = quoted[1] ?? quoted[2] ?? '';
  } else {
    const bareAttr = raw.match(/(?:^|\s)title=(\S+)/i);
    if (bareAttr) title = bareAttr[1];
    else title = raw;
  }
  return title.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80);
}

/**
 * Finds top-level ```exomina-widget (or ~~~exomina-widget) fenced blocks in assistant prose.
 * Respects outer fences so examples nested inside ````markdown blocks stay plain code.
 */
export function findInlineWidgets(value) {
  if (typeof value !== 'string' || !value.includes('exomina-widget')) return [];
  const rawLines = value.split('\n');
  const lines = [];
  let offset = 0;
  for (const raw of rawLines) {
    lines.push({ raw, text: raw.replace(/\r$/, ''), start: offset, end: offset + raw.length });
    offset += raw.length + 1;
  }

  const widgets = [];
  for (let i = 0; i < lines.length && widgets.length < INLINE_WIDGET_MAX_PER_MESSAGE;) {
    const line = lines[i];
    const fence = line.text.match(/^ {0,3}(`{3,}|~{3,})([\s\S]*)$/);
    if (!fence || (fence[1][0] === '`' && fence[2].includes('`'))) {
      i++;
      continue;
    }
    const markerChar = fence[1][0];
    const markerLen = fence[1].length;
    const info = fence[2].trim();
    const langMatch = info.match(/^(\S+)([\s\S]*)$/);
    const language = (langMatch?.[1] || '').toLowerCase();
    const closeRe = new RegExp(`^ {0,3}${markerChar === '`' ? '`' : '~'}{${markerLen},}\\s*$`);

    let j = i + 1;
    while (j < lines.length && !closeRe.test(lines[j].text)) j++;
    const closed = j < lines.length;

    if (language === 'exomina-widget') {
      const bodyLines = lines.slice(i + 1, j);
      const code = bodyLines.map(item => item.text).join('\n');
      const codeStart = bodyLines[0]?.start ?? (line.end + 1);
      const blockEnd = closed
        ? (j + 1 < lines.length ? lines[j + 1].start : value.length)
        : value.length;
      const bytes = utf8Bytes(code);
      widgets.push({
        start: line.start,
        end: blockEnd,
        codeStart,
        code,
        title: parseWidgetTitle(langMatch?.[2] || ''),
        closed,
        bytes,
        oversized: bytes > INLINE_WIDGET_MAX_BYTES,
      });
    }
    i = closed ? j + 1 : lines.length;
  }
  return widgets;
}

/** Strict zero-network, opaque-origin Content Security Policy for inline widgets. */
export function inlineWidgetPolicy({ header = true } = {}) {
  return [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    'img-src data:',
    'font-src data:',
    "connect-src 'none'",
    "worker-src 'none'",
    "frame-src 'none'",
    "child-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "manifest-src 'none'",
    ...(header ? ['sandbox allow-scripts'] : []),
  ].join('; ');
}

function isSafeCssValue(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 220) return false;
  if (/[;<>{}\\]/.test(trimmed)) return false;
  if (/\b(?:url|expression|import|javascript)\s*\(/i.test(trimmed)) return false;
  if (/\/\*|\*\//.test(trimmed)) return false;
  return /^[\w\s.,()%#'"+/-]+$/.test(trimmed);
}

/** Filters a renderer-supplied theme snapshot to strictly safe Exomina token values. */
export function sanitizeWidgetTheme(theme) {
  const scheme = theme?.scheme === 'light' ? 'light' : 'dark';
  const motion = ['system', 'reduced', 'normal'].includes(theme?.motion) ? theme.motion : 'system';
  const vars = {};
  if (theme?.vars && typeof theme.vars === 'object') {
    for (const [key, value] of Object.entries(theme.vars)) {
      if (ALLOWED_THEME_VAR_SET.has(key) && isSafeCssValue(value)) {
        vars[key] = value.trim();
      }
    }
  }
  return { scheme, motion, vars };
}

const DEFAULT_WIDGET_VARS = Object.freeze({
  '--bg': 'rgb(18, 22, 20)',
  '--surface': 'rgb(24, 29, 26)',
  '--surface-2': 'rgb(30, 36, 33)',
  '--surface-3': 'rgb(38, 46, 42)',
  '--line': 'rgba(255, 255, 255, 0.09)',
  '--line-strong': 'rgba(255, 255, 255, 0.16)',
  '--text': 'rgb(238, 241, 234)',
  '--text-2': 'rgb(188, 198, 191)',
  '--text-3': 'rgb(138, 150, 142)',
  '--accent': 'rgb(184, 233, 203)',
  '--accent-strong': 'rgb(168, 224, 190)',
  '--accent-ink': 'rgb(16, 26, 20)',
  '--accent-soft': 'rgba(184, 233, 203, 0.12)',
  '--warn': 'rgb(233, 196, 124)',
  '--warn-soft': 'rgba(233, 196, 124, 0.13)',
  '--danger': 'rgb(239, 159, 149)',
  '--danger-soft': 'rgba(239, 159, 149, 0.13)',
  '--info': 'rgb(168, 196, 240)',
  '--info-soft': 'rgba(168, 196, 240, 0.13)',
  '--leaf': 'rgb(169, 212, 138)',
  '--lilac': 'rgb(184, 167, 196)',
  '--warm': 'rgb(215, 176, 149)',
  '--radius-s': '7px',
  '--radius': '10px',
  '--radius-l': '14px',
  '--font': "'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif",
  '--font-mono': "'Cascadia Code', 'Cascadia Mono', Consolas, monospace",
  '--font-size': '14px',
});

const WIDGET_BASE_CSS = [
  '*,*::before,*::after{box-sizing:border-box}',
  'html,body{margin:0;padding:0;background:transparent;color:var(--text);font-family:var(--font);font-size:var(--font-size);line-height:1.5;-webkit-font-smoothing:antialiased;overflow-x:hidden}',
  ':root[data-scheme="dark"]{color-scheme:dark}',
  ':root[data-scheme="light"]{color-scheme:light}',
  '.w-root{padding:14px 16px;display:flow-root;width:100%}',
  'h1,h2,h3,h4{margin:0 0 8px;font-weight:650;line-height:1.25;color:var(--text)}',
  'h1{font-size:1.25em}h2{font-size:1.12em}h3{font-size:1.02em}h4{font-size:.95em}',
  'p{margin:0 0 8px;color:var(--text-2)}p:last-child{margin-bottom:0}',
  'code,pre,.w-mono{font-family:var(--font-mono);font-variant-numeric:tabular-nums}',
  'svg{max-width:100%;height:auto;display:block}',
  'button,.w-btn{appearance:none;font:inherit;font-size:.88em;font-weight:550;color:var(--text);background:var(--surface-2);border:1px solid var(--line-strong);border-radius:var(--radius-s);padding:6px 11px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;transition:background .15s ease,border-color .15s ease,color .15s ease}',
  'button:hover:not(:disabled),.w-btn:hover:not(:disabled){background:var(--surface-3);border-color:var(--accent)}',
  'button:focus-visible,.w-btn:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid var(--accent);outline-offset:2px}',
  'button:disabled,.w-btn:disabled{opacity:.5;cursor:not-allowed}',
  '.w-btn-primary{background:var(--accent);color:var(--accent-ink);border-color:transparent;font-weight:600}',
  '.w-btn-primary:hover:not(:disabled){background:var(--accent-strong);border-color:transparent}',
  'input[type="text"],input[type="number"],input[type="search"],select,textarea{font:inherit;font-size:.92em;color:var(--text);background:var(--surface-2);border:1px solid var(--line-strong);border-radius:var(--radius-s);padding:6px 9px;min-width:0}',
  'input[type="range"]{width:100%;accent-color:var(--accent);cursor:pointer;margin:4px 0}',
  'input[type="checkbox"],input[type="radio"]{accent-color:var(--accent);cursor:pointer}',
  'table{width:100%;border-collapse:collapse;font-size:.9em}',
  'th,td{padding:7px 10px;text-align:left;border-bottom:1px solid var(--line)}',
  'th{background:var(--surface-2);color:var(--text-2);font-weight:600}',
  'tr:last-child td{border-bottom:0}',
  'hr,.w-divider{border:0;border-top:1px solid var(--line);margin:10px 0}',
  '.w-stack{display:flex;flex-direction:column;gap:12px}',
  '.w-row{display:flex;flex-wrap:wrap;align-items:center;gap:10px}',
  '.w-between{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px}',
  '.w-grid{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(160px,1fr))}',
  '.w-grid-2{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(220px,1fr))}',
  '.w-grid-3{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(150px,1fr))}',
  '.w-card{background:var(--surface-2);border:1px solid var(--line);border-radius:var(--radius);padding:12px 14px}',
  '.w-kpi{background:var(--surface-2);border:1px solid var(--line);border-radius:var(--radius);padding:10px 12px;display:flex;flex-direction:column;gap:2px}',
  '.w-kpi-label{font-size:.78em;color:var(--text-3);font-weight:550;letter-spacing:.02em}',
  '.w-kpi-value{font-size:1.35em;font-weight:650;color:var(--text);font-variant-numeric:tabular-nums;line-height:1.2}',
  '.w-kpi-sub{font-size:.8em;color:var(--text-2)}',
  '.w-badge{display:inline-flex;align-items:center;gap:4px;font-size:.76em;font-weight:600;padding:2px 8px;border-radius:999px;background:var(--surface-3);color:var(--text-2);border:1px solid var(--line)}',
  '.w-badge-accent{background:var(--accent-soft);color:var(--accent);border-color:transparent}',
  '.w-badge-warn{background:var(--warn-soft);color:var(--warn);border-color:transparent}',
  '.w-badge-danger{background:var(--danger-soft);color:var(--danger);border-color:transparent}',
  '.w-badge-info{background:var(--info-soft);color:var(--info);border-color:transparent}',
  '.w-tabs{display:inline-flex;flex-wrap:wrap;gap:4px;padding:3px;border-radius:var(--radius-s);background:var(--surface-2);border:1px solid var(--line)}',
  '.w-tab{background:transparent;border:1px solid transparent;color:var(--text-2);padding:5px 10px;font-size:.86em;border-radius:calc(var(--radius-s) - 2px)}',
  '.w-tab:hover:not(:disabled){background:var(--surface-3);border-color:transparent;color:var(--text)}',
  '.w-tab.active,.w-tab[aria-selected="true"]{background:var(--accent);color:var(--accent-ink);border-color:transparent;font-weight:600}',
  '.w-bar{width:100%;height:8px;border-radius:999px;background:var(--surface-3);overflow:hidden}',
  '.w-bar-fill{height:100%;border-radius:999px;background:var(--accent);transition:width .2s ease}',
  '.w-field{display:flex;flex-direction:column;gap:5px}',
  '.w-field label{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:.86em;color:var(--text-2);font-weight:500}',
  '.w-muted{color:var(--text-3);font-size:.86em}',
  '.w-runtime-error{margin-top:10px;padding:8px 10px;border-radius:var(--radius-s);border:1px solid var(--danger);background:var(--danger-soft);color:var(--text);font-size:.84em}',
  ':root[data-motion="reduced"] *{animation-duration:.001ms!important;animation-iteration-count:1!important;transition-duration:.001ms!important}',
].join('\n');

function widgetBootstrapScript(token) {
  const safeToken = /^[a-f0-9]{32}$/.test(token) ? token : '';
  return `(function(){
const TOKEN=${JSON.stringify(safeToken)};
const ALLOWED=new Set(${JSON.stringify(WIDGET_THEME_VARS)});
let lastHeight=0,raf=0;
function measure(){
  raf=0;
  const root=document.querySelector('.w-root');
  if(!root&&!document.body)return;
  const h=root?Math.ceil(Math.max(root.getBoundingClientRect().height,root.scrollHeight)):Math.ceil(Math.max(document.body.scrollHeight,document.documentElement?document.documentElement.scrollHeight:0));
  if(h>0&&Math.abs(h-lastHeight)>=2){
    lastHeight=h;
    try{window.parent.postMessage({t:'exomina-widget:resize',token:TOKEN,height:h},'*');}catch{}
  }
}
function schedule(){if(!raf)raf=requestAnimationFrame(measure);}
function showError(msg){
  if(!document.body)return;
  let box=document.querySelector('.w-runtime-error');
  if(!box){box=document.createElement('div');box.className='w-runtime-error';box.setAttribute('role','alert');(document.querySelector('.w-root')||document.body).appendChild(box);}
  box.textContent='Widget error: '+String(msg||'Unexpected script error');
  schedule();
}
window.addEventListener('error',e=>showError(e.message||'Script error'));
window.addEventListener('unhandledrejection',e=>showError(e.reason?.message||e.reason||'Unhandled promise rejection'));
window.addEventListener('click',e=>{const link=e.target&&e.target.closest?e.target.closest('a[href]'):null;if(link){e.preventDefault();}},true);
window.addEventListener('message',e=>{
  if(e.source!==window.parent)return;
  const d=e.data;
  if(!d||d.t!=='exomina-widget:theme'||d.token!==TOKEN)return;
  const root=document.documentElement;
  if(d.scheme==='light'||d.scheme==='dark')root.dataset.scheme=d.scheme;
  if(d.motion==='reduced'||d.motion==='system'||d.motion==='normal')root.dataset.motion=d.motion;
  if(d.vars&&typeof d.vars==='object'){
    for(const [k,v] of Object.entries(d.vars)){
      if(ALLOWED.has(k)&&typeof v==='string'&&v.length<=220&&!/[;<>{}\\\\]/.test(v))root.style.setProperty(k,v);
    }
  }
  window.dispatchEvent(new CustomEvent('exomina-theme-change',{detail:{scheme:root.dataset.scheme,vars:d.vars||{}}}));
  schedule();
});
function start(){
  schedule();
  if(typeof ResizeObserver==='function'){
    const ro=new ResizeObserver(schedule);
    ro.observe(document.querySelector('.w-root')||document.body);
  }
  if(typeof MutationObserver==='function'&&document.body){
    new MutationObserver(schedule).observe(document.body,{childList:true,subtree:true,attributes:true,characterData:true});
  }
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start,{once:true});
else start();
window.addEventListener('load',schedule,{once:true});
})();`;
}

/** Builds a self-contained HTML document with strict CSP, theme tokens, utility kit, and live bridge. */
export function buildInlineWidgetDocument({ html, token, theme }) {
  const source = typeof html === 'string' ? html : '';
  const cleanTheme = sanitizeWidgetTheme(theme);
  const mergedVars = { ...DEFAULT_WIDGET_VARS, ...cleanTheme.vars };
  const varCss = Object.entries(mergedVars).map(([key, value]) => `${key}:${value}`).join(';');
  const headInject =
    `<meta charset="utf-8">`
    + `<meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(inlineWidgetPolicy({ header: false }))}">`
    + `<meta http-equiv="x-dns-prefetch-control" content="off">`
    + `<style>:root{${varCss}}\n${WIDGET_BASE_CSS}</style>`
    + `<script>${widgetBootstrapScript(token)}</script>`;

  const fullDoc = /^\s*(?:<!doctype\b|<html\b)/i.test(source);
  if (fullDoc) {
    const headOpen = /<head\b[^>]*>/i.exec(source);
    if (headOpen) {
      const idx = headOpen.index + headOpen[0].length;
      return source.slice(0, idx) + headInject + source.slice(idx);
    }
    const doctype = /^\s*<!doctype[^>]*>/i.exec(source);
    if (doctype) {
      return doctype[0] + headInject + source.slice(doctype[0].length);
    }
    return `<!doctype html>${headInject}${source}`;
  }
  return `<!doctype html><html lang="en" data-scheme="${cleanTheme.scheme}" data-motion="${cleanTheme.motion}"><head>${headInject}</head><body><main class="w-root">${source}</main></body></html>`;
}

/**
 * In-memory ephemeral registry for inline chat widgets served over exomina-feature://w<token>/widget.html.
 * Bounded by LRU eviction and strict size caps; zero disk I/O and zero host-API access.
 */
export class InlineWidgetRegistry {
  constructor({ maxMounts = 256, maxBytes = INLINE_WIDGET_MAX_BYTES } = {}) {
    this.maxMounts = maxMounts;
    this.maxBytes = maxBytes;
    this.widgets = new Map();
  }

  headers(type) {
    return {
      'Content-Type': type,
      'Content-Security-Policy': inlineWidgetPolicy({ header: true }),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-DNS-Prefetch-Control': 'off',
      'Permissions-Policy': PERMISSIONS_POLICY,
      'Cross-Origin-Resource-Policy': 'same-origin',
    };
  }

  mount({ html, theme } = {}) {
    if (typeof html !== 'string') throw Error('Inline widget source must be text.');
    const bytes = utf8Bytes(html);
    if (bytes > this.maxBytes) {
      throw Error(`Inline widgets must fit within ${Math.round(this.maxBytes / 1024)} KiB.`);
    }
    while (this.widgets.size >= this.maxMounts) {
      const oldest = this.widgets.keys().next().value;
      if (oldest === undefined) break;
      this.widgets.delete(oldest);
    }
    const token = randomHexToken();
    const document = buildInlineWidgetDocument({ html, token, theme });
    this.widgets.set(token, { token, document, created: Date.now() });
    return {
      token,
      url: `${INLINE_WIDGET_SCHEME}://w${token}/widget.html`,
    };
  }

  unmount(token) {
    return typeof token === 'string' ? this.widgets.delete(token) : false;
  }

  async serve(request) {
    let url;
    try { url = new URL(request.url); } catch { return new Response('Not found', { status: 404 }); }
    const missing = () => new Response('Not found', { status: 404, headers: this.headers('text/plain; charset=utf-8') });
    if (!['GET', 'HEAD'].includes(request.method)) return missing();
    if (!/^w[a-f0-9]{32}$/.test(url.hostname) || url.pathname !== '/widget.html') return missing();
    const entry = this.widgets.get(url.hostname.slice(1));
    if (!entry) return missing();
    return new Response(request.method === 'HEAD' ? null : entry.document, {
      headers: this.headers('text/html; charset=utf-8'),
    });
  }
}
