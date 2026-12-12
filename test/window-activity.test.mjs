import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {trackWindowActivity} from '../src/window-activity.js';

test('the document is marked while Exomina is not the active window', () => {
  const target = new EventTarget();
  const root = {dataset: {}, ownerDocument: {hasFocus: () => false}};
  const stop = trackWindowActivity(target, root);
  assert.equal(root.dataset.windowInactive, '', 'a window that opens unfocused starts at rest');
  target.dispatchEvent(new Event('focus'));
  assert.equal('windowInactive' in root.dataset, false);
  target.dispatchEvent(new Event('blur'));
  assert.equal(root.dataset.windowInactive, '');
  stop();
  assert.equal('windowInactive' in root.dataset, false, 'stopping clears the mark');
  target.dispatchEvent(new Event('blur'));
  assert.equal('windowInactive' in root.dataset, false, 'no listener remains after stopping');
});

test('a focused window starts active, and missing browser globals are tolerated', () => {
  const root = {dataset: {}, ownerDocument: {hasFocus: () => true}};
  trackWindowActivity(new EventTarget(), root);
  assert.equal('windowInactive' in root.dataset, false);
  assert.equal(typeof trackWindowActivity(undefined, undefined), 'function');
});

test('the renderer entry starts tracking and loads the resting styles', async () => {
  const entry = await readFile(new URL('../src/main.jsx', import.meta.url), 'utf8');
  assert.match(entry, /import '\.\/window-activity\.css';/);
  assert.match(entry, /\ntrackWindowActivity\(\);/);
  const css = await readFile(new URL('../src/window-activity.css', import.meta.url), 'utf8');
  for (const selector of ['.chat-state.replying::after', '.activity-pulse::after', '.send-button.stop::after', '.message.assistant.is-streaming::after'])
    assert.ok(css.includes('html[data-window-inactive] ' + selector) || css.includes('html[data-window-inactive] .chat-page ' + selector), selector);
  assert.doesNotMatch(css, /scene-|meter-|signal-|video/, 'theme films and scene displays keep running');
});
