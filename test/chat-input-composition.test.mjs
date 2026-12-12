import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Execute the real JSX handlers and QuickAsk's send body with controlled hooks/API.
// This is not a React render, native keyboard/IME test or provider request.
const sources = Object.fromEntries(['App', 'QuickAsk'].map(name => [
  name, readFileSync(new URL('../src/' + name + '.jsx', import.meta.url), 'utf8')
]));
const bindings = {};
for (const source of Object.values(sources)) {
  const imported = source.match(/import\s*\{\s*isComposingKey\s*\}\s*from\s*['"]([^'"]+)['"]/);
  if (imported) {
    const module = await import(new URL('../src/' + imported[1], import.meta.url));
    assert.equal(typeof module.isComposingKey, 'function', 'use the actual imported keyboard guard');
    bindings.isComposingKey = module.isComposingKey;
  }
}

function expression(source, attribute) {
  const marker = attribute + '={', from = source.indexOf(marker);
  assert.ok(from >= 0, 'actual JSX property exists: ' + attribute);
  const first = from + marker.length;
  let depth = 1, quote = '', escaped = false;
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
  assert.fail('unclosed JSX property: ' + attribute);
}
function region(source, from, to) {
  const start = source.indexOf(from), end = source.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, 'actual JSX region exists: ' + from);
  return source.slice(start, end);
}
function keyboard(key, { shiftKey = false, composing = false, imeCode = false } = {}) {
  let prevented = 0;
  return {
    key, shiftKey, keyCode: imeCode ? 229 : key === 'Enter' ? 13 : 0,
    nativeEvent: { key, isComposing: composing, keyCode: imeCode ? 229 : key === 'Enter' ? 13 : 0 },
    preventDefault() { prevented++; },
    get prevented() { return prevented; }
  };
}
function mainFixture(suggestion = '') {
  const calls = [], context = {
    ...bindings, suggestion, lastReply: { id: 'reply' },
    setDraft: text => calls.push(['draft', text]),
    setDismissedPrompt: id => calls.push(['dismissSuggestion', id]),
    sendMessage: () => calls.push(['send'])
  };
  const textarea = region(sources.App, '<textarea ref={composerRef}', ' />');
  const keydown = vm.runInNewContext('(' + expression(textarea, 'onKeyDown') + ')', context);
  return { calls, key(key, options) { const event = keyboard(key, options); keydown(event); return event; } };
}
function quickFixture() {
  const calls = [], pending = [];
  // State order: text, quick state, provider, error, busy.
  const slots = ['Draft under composition', {connections:[{id:'synthetic',name:'Test AI'}]}, 'synthetic', '', false];
  let cursor = 0, output;
  const context = {
    ...bindings,
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = initial;
      return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
    },
    useRef: () => ({current:null}),
    useEffect() {},
    api: {
      invoke(method, payload) {
        calls.push({method, payload});
        const promise = Promise.resolve({conversationId:'synthetic-chat'});
        pending.push(promise);
        return promise;
      }
    }
  };
  const component = sources.QuickAsk.slice(sources.QuickAsk.indexOf('export default function QuickAsk('));
  const at = component.indexOf('  return <');
  assert.ok(at > 0, 'actual QuickAsk body exists');
  const markup = component.slice(at);
  const root = region(markup, '<div className="quick-ask"', '<div className="quick-heading"');
  const textarea = region(markup, '<textarea ', '/>');
  const form = region(markup, '<form ', '<textarea ');
  const script = component.slice(0, at).replace('export default function', 'function') +
    '\nreturn { keydown: (' + expression(textarea, 'onKeyDown') + '), rootKeydown: (' +
    expression(root, 'onKeyDown') + '), submit: (' + expression(form, 'onSubmit') +
    ') }; }\nglobalThis.renderQuickAsk = QuickAsk;';
  vm.createContext(context);
  vm.runInContext(script, context);
  function render() { cursor = 0; output = context.renderQuickAsk(); }
  render();
  async function settle() { await Promise.all(pending); render(); }
  return {
    calls, text: () => slots[0],
    async key(key, options) {
      const event = keyboard(key, options);
      output.keydown(event);
      output.rootKeydown(event); // React keydown bubbles from textarea to the root.
      await settle();
      return event;
    },
    async submit() { await output.submit(keyboard('')); await settle(); }
  };
}

for (const [label, signal] of [
  ['active composition', {composing:true}],
  ['IME boundary (isComposing false, keyCode229)', {imeCode:true}]
]) {
  test('Quick Ask does not send or clear on Enter during ' + label, async () => {
    const f = quickFixture(), event = await f.key('Enter', signal);
    assert.deepEqual(f.calls, [], 'no quick.submit or quick.dismiss call');
    assert.equal(f.text(), 'Draft under composition');
    assert.equal(event.prevented, 0, 'the input method owns this key');
  });
  test('Quick Ask stays open on Escape during ' + label, async () => {
    const f = quickFixture(), event = await f.key('Escape', signal);
    assert.deepEqual(f.calls, [], 'no quick.dismiss call');
    assert.equal(f.text(), 'Draft under composition');
    assert.equal(event.prevented, 0);
  });
  for (const key of ['Enter', 'Tab', 'ArrowRight', 'Escape']) {
    test('main composer leaves ' + key + ' to ' + label, () => {
      for (const suggestion of ['', 'Suggested follow-up']) {
        const f = mainFixture(suggestion), event = f.key(key, signal);
        assert.deepEqual(f.calls, [], 'no send, replacement or suggestion dismissal');
        assert.equal(event.prevented, 0, 'the input method owns this key');
      }
    });
  }
}

test('ordinary Quick Ask Enter sends its complete draft once and clears it', async () => {
  const f = quickFixture(), event = await f.key('Enter');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].method, 'quick.submit');
  assert.equal(f.calls[0].payload.text, 'Draft under composition');
  assert.equal(f.calls[0].payload.provider, 'synthetic');
  assert.equal(f.text(), '');
  assert.ok(event.prevented > 0);
});
test('Quick Ask Shift+Enter keeps the native newline and draft', async () => {
  const f = quickFixture(), event = await f.key('Enter', {shiftKey:true});
  assert.deepEqual(f.calls, []);
  assert.equal(event.prevented, 0);
  assert.equal(f.text(), 'Draft under composition');
});
test('ordinary Quick Ask Escape dismisses once without clearing its draft', async () => {
  const f = quickFixture(), event = await f.key('Escape');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].method, 'quick.dismiss');
  assert.equal(f.text(), 'Draft under composition');
  assert.equal(event.prevented, 0);
});
test('explicit Quick Ask form submission still sends once', async () => {
  const f = quickFixture();
  await f.submit();
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].method, 'quick.submit');
  assert.equal(f.text(), '');
});
test('main composer normal Enter sends once and Shift+Enter stays native', () => {
  const f = mainFixture();
  assert.ok(f.key('Enter').prevented > 0);
  assert.deepEqual(f.calls, [['send']]);
  assert.equal(f.key('Enter', {shiftKey:true}).prevented, 0);
  assert.deepEqual(f.calls, [['send']]);
});
test('main composer ordinary suggestion keys retain their current behavior', () => {
  for (const key of ['Tab', 'ArrowRight']) {
    const f = mainFixture('Suggested follow-up');
    assert.equal(f.key(key).prevented, 1);
    assert.deepEqual(f.calls, [['draft', 'Suggested follow-up']]);
    const shifted = mainFixture('Suggested follow-up');
    assert.equal(shifted.key(key, {shiftKey:true}).prevented, 0);
    assert.deepEqual(shifted.calls, []);
  }
  const f = mainFixture('Suggested follow-up');
  assert.equal(f.key('Escape').prevented, 1);
  assert.deepEqual(f.calls, [['dismissSuggestion', 'reply']]);
});
test('composition handling adds no delay to the next intentional Enter', async () => {
  for (const signal of [{composing:true}, {imeCode:true}]) {
    const quick = quickFixture();
    await quick.key('Enter', signal);
    await quick.key('Enter');
    assert.equal(quick.calls.length, 1);
    assert.equal(quick.calls[0].method, 'quick.submit');
    assert.equal(quick.calls[0].payload.text, 'Draft under composition');
    const main = mainFixture();
    main.key('Enter', signal);
    main.key('Enter');
    assert.deepEqual(main.calls, [['send']]);
  }
});
test('unrelated keys and keys without a suggestion keep their native behavior', async () => {
  const quick = quickFixture(), main = mainFixture();
  for (const key of ['a', ' ', 'ArrowLeft', 'ArrowDown', 'Tab', 'Escape']) {
    if (key !== 'Escape') assert.equal((await quick.key(key)).prevented, 0);
    assert.equal(main.key(key).prevented, 0);
  }
  assert.deepEqual(quick.calls, []);
  assert.deepEqual(main.calls, []);
});
