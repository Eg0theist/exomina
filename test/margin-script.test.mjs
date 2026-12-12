import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { CHAT_LAYOUTS, DEFAULT_APPEARANCE, READING_FONTS, THEMES, THEME_PROFILE, normalizeAppearance, validateAppearance } from '../desktop/themes.mjs';
import { prepareAppOperation } from '../desktop/app-control-contract.mjs';

test('Margin Script chat layout is normalized, validated, and exposed to app_control', () => {
  assert.deepEqual(CHAT_LAYOUTS.map(item => item.id), ['default', 'margin-script']);
  assert.equal(DEFAULT_APPEARANCE.chatLayout, 'margin-script');
  assert.equal(normalizeAppearance({ chatLayout: 'default' }).chatLayout, 'default');
  assert.equal(normalizeAppearance({ chatLayout: 'margin-script' }).chatLayout, 'margin-script');
  assert.equal(normalizeAppearance({ chatLayout: 'nope' }).chatLayout, 'margin-script');
  assert.equal(validateAppearance({ chatLayout: 'default' }, {}).chatLayout, 'default');
  assert.equal(validateAppearance({ chatLayout: 'margin-script' }, { chatLayout: 'default' }).chatLayout, 'margin-script');
  assert.throws(() => validateAppearance({ chatLayout: 'nope' }, {}), /chatLayout/);

  const op = prepareAppOperation('settings.patch', { appearance: { chatLayout: 'default', readingFont: 'serif' } }, { settings: { appearance: DEFAULT_APPEARANCE } });
  assert.equal(op.after.appearance.chatLayout, 'default');
  assert.equal(op.after.appearance.readingFont, 'serif');
  assert.throws(() => prepareAppOperation('settings.patch', { appearance: { chatLayout: 'invalid' } }, { settings: { appearance: DEFAULT_APPEARANCE } }), /chatLayout/);
});

test('bundled offline fonts exist as valid WOFF2 binaries and lead reading font stacks', () => {
  const fontsCss = readFileSync(new URL('../src/fonts.css', import.meta.url), 'utf8');
  const refs = [...fontsCss.matchAll(/url\(['"]?(\.\/assets\/fonts\/[^'")]+)['"]?\)/g)].map(m => m[1]);
  assert.ok(refs.length >= 12, 'expected Lora, IBM Plex Sans and IBM Plex Mono subsets');
  for (const rel of refs) {
    const fileUrl = new URL(`../src/${rel.replace(/^\.\//, '')}`, import.meta.url);
    const info = statSync(fileUrl);
    assert.ok(info.isFile() && info.size > 4000, `${rel} should be a non-empty font file`);
    const magic = readFileSync(fileUrl).subarray(0, 4).toString('ascii');
    assert.equal(magic, 'wOF2', `${rel} should be a valid WOFF2 font`);
  }
  assert.match(READING_FONTS.find(f => f.id === 'serif').stack, /Lora/);
  assert.match(READING_FONTS.find(f => f.id === 'sans').stack, /IBM Plex Sans/);
  assert.match(READING_FONTS.find(f => f.id === 'mono').stack, /IBM Plex Mono/);
});

test('Obsidian personal theme and Margin Script stylesheet keep clean token-based definitions', () => {
  if (THEME_PROFILE === 'personal') {
    const obsidian = THEMES.find(theme => theme.id === 'obsidian');
    assert.ok(obsidian, 'obsidian should exist in the personal catalog');
    assert.equal(obsidian.scheme, 'dark');
  }
  const css = readFileSync(new URL('../src/margin-script.css', import.meta.url), 'utf8');
  assert.match(css, /\[data-chat-layout="margin-script"\]/);
  assert.match(css, /\.message-gutter/);
  assert.match(css, /@container\s*\(max-width:640px\)/);
});
