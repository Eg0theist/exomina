// Execute CopyButton's real handler, hooks and JSX property expressions.
// This is not a React render, real clipboard write or native focus check.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

export const markdownSource = readFileSync(new URL('../../src/Markdown.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const start = markdownSource.indexOf('export function CopyButton(');
const end = markdownSource.indexOf('\n}\n', start);
assert.ok(start >= 0 && end > start, 'CopyButton source boundary exists');
const component = markdownSource.slice(start, end);
const at = component.indexOf('  return <');
assert.ok(at > 0, 'CopyButton JSX return exists');
const markup = component.slice(at);
const buttonAt = markup.indexOf('<button'), buttonEnd = markup.indexOf('</button>') + '</button>'.length;
assert.ok(buttonAt >= 0 && buttonEnd > buttonAt, 'CopyButton contains a button');
const button = markup.slice(buttonAt, buttonEnd);
// Read balanced JSX expressions without evaluating JSX or substituting handlers.
function expression(source, marker) {
  const from = source.indexOf(marker);
  assert.ok(from >= 0, 'JSX marker exists: ' + marker);
  let depth = 1, quote = '', escaped = false;
  const first = from + marker.length;
  for (let i = first; i < source.length; i++) {
    const c = source[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === quote) quote = '';
    } else if (['"', "'", '`'].includes(c)) quote = c;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return source.slice(first, i);
  }
  assert.fail('Unclosed JSX expression: ' + marker);
}
const span = button.match(/<span([^>]*)>\{([^}]*)\}<\/span>/);
const show = button.match(/\{([^{}]*?) && <span/);
assert.ok(span && show, 'actual visible label expression exists');
const alert = markup.slice(buttonEnd).match(/\{([^{}]+?) && <span[^>]*role="alert"[^>]*>\{([^}]*)\}<\/span>/);
const script = component.slice(0, at).replace('export function', 'function') +
  '\nreturn {click: (' + expression(button, 'onClick={') +
  '), label: (' + expression(button, 'aria-label={') +
  '), title: (' + expression(button, 'title={') +
  '), className: (' + expression(button, 'className={') +
  '), visible: (' + show[1] + ') ? (' + span[2] + ') : null' +
  ', failure: ' + (alert ? '(' + alert[1] + ') ? (' + alert[2] + ') : null' : 'null') +
  ', role: ' + (alert ? '(' + alert[1] + ') ? "alert" : undefined' : 'undefined') +
  ', alertSibling: ' + !!alert + '}; }\nglobalThis.CopyButton = CopyButton;';

export function copyButtonFixture(initial = {}) {
  let props = {text:'Synthetic reply', ...initial}, cursor = 0, output, dirty, mounted = true, clock = 0, nextTimer = 0;
  const slots = [], effects = [], timers = new Map(), calls = [];
  const document = {
    activeElement: {focus(options) { calls.push(['focus', options.preventScroll]); }},
    body: {appendChild(area) { calls.push(['append', area]); }},
    createElement(tag) {
      assert.equal(tag, 'textarea');
      return {style:{}, value:'', setAttribute() {}, select() { calls.push(['select', this.value]); }, remove() { calls.push(['remove']); }};
    },
    outcome: true,
    execCommand(command) {
      calls.push(['copy', command]);
      if (this.outcome instanceof Error) throw this.outcome;
      return this.outcome;
    }
  };
  const context = {
    useState(value) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = value;
      return [slots[i], value => {
        assert.ok(mounted, 'no state update after unmount');
        slots[i] = typeof value === 'function' ? value(slots[i]) : value; dirty = true;
      }];
    },
    useRef(value) { const i = cursor++; return slots[i] ||= {current:value}; },
    useEffect(run, deps) {
      const i = cursor++, previous = slots[i];
      if (!previous || deps.some((value, n) => !Object.is(value, previous.deps[n]))) {
        effects.push(() => { previous?.cleanup?.(); slots[i] = {deps, cleanup:run()}; });
      }
    },
    setTimeout(run, delay) { const id = ++nextTimer; timers.set(id, {run, at:clock + delay}); return id; },
    clearTimeout(id) { timers.delete(id); },
    // An explicit owner document must be used, even in detached chat windows.
    document: {createElement() { assert.fail('global document must not be used'); }}
  };
  vm.createContext(context);
  const helperStart = markdownSource.indexOf('export function copyText(');
  vm.runInContext(markdownSource.slice(helperStart, start).replace('export function', 'function') + '\n' + script, context);
  function render() {
    let count = 0;
    do {
      assert.ok(++count < 12, 'hooks reach a stable state');
      dirty = false; cursor = 0; output = context.CopyButton(props);
      while (effects.length) effects.shift()();
    } while (dirty);
    return output;
  }
  render();
  return {
    document, calls,
    get output() { return output; },
    get timerCount() { return timers.size; },
    click(outcome = true) { document.outcome = outcome; output.click({currentTarget:{ownerDocument:document}}); return render(); },
    change(next) { props = {...props, ...next}; return render(); },
    advance(ms) {
      const until = clock + ms;
      for (;;) {
        const due = [...timers].filter(([, item]) => item.at <= until).sort((a,b) => a[1].at - b[1].at)[0];
        if (!due) break;
        clock = due[1].at; timers.delete(due[0]); due[1].run(); render();
      }
      clock = until; return output;
    },
    unmount() { for (const slot of slots) slot?.cleanup?.(); mounted = false; }
  };
}
