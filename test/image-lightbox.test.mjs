import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('MessageImages wires full-size clickable image lightbox with keyboard, zoom, save, and gallery controls', () => {
  const jsx = readFileSync(new URL('../src/MessageImages.jsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/message-images.css', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  const attachments = readFileSync(new URL('../src/ChatAttachments.jsx', import.meta.url), 'utf8');

  assert.match(jsx, /createPortal\(/);
  assert.match(jsx, /className="message-image-trigger"/);
  assert.match(jsx, /className="image-lightbox"/);
  assert.match(jsx, /showModal/);
  assert.match(jsx, /Actual size/);
  assert.match(jsx, /Fit to screen/);
  assert.match(jsx, /ArrowLeft/);
  assert.match(jsx, /ArrowRight/);
  assert.match(jsx, /Close full-size image/);
  assert.match(jsx, /onLightboxChange/);

  assert.match(css, /\.message-image-trigger\{/);
  assert.match(css, /\.image-lightbox\{/);
  assert.match(css, /\.image-lightbox:not\(\[open\]\)\{display:none\}/);
  assert.match(css, /\.image-lightbox-stage\.is-actual/);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css), false, 'message-images.css must stay free of hex color literals');

  assert.match(app, /imageLightboxOpen/);
  assert.match(app, /onLightboxChange=\{setImageLightboxOpen\}/);
  assert.match(attachments, /onLightboxChange=\{onLightboxChange\}/);
});

test('generated reply images render alongside task activity in a compact rail instead of pinned to the bottom of the chat', () => {
  const jsx = readFileSync(new URL('../src/MessageImages.jsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/message-images.css', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');

  assert.match(app, /message-task-stage/);
  assert.match(app, /layout="rail"/);
  assert.match(jsx, /message-media-rail/);
  assert.match(jsx, /is-rail/);
  assert.match(css, /\.message-task-stage\.has-media/);
  assert.match(css, /\.message-media-rail/);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css), false, 'message-images.css must stay free of hex color literals');
});
