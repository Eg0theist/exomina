import test from 'node:test';
import assert from 'node:assert/strict';
import {readdir, readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// LOOP_CHECK_DIR lets the same check run against another copy of the style sheets.
const src = process.env.LOOP_CHECK_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
// Properties Chromium animates on the compositor thread, without repainting or re-layering the page.
const COMPOSITED = new Set(['transform', 'opacity', 'translate', 'rotate', 'scale', 'filter']);

const splitTopLevel = value => {
  const parts = []; let depth = 0, start = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '(') depth++; else if (value[i] === ')') depth--;
    else if (value[i] === ',' && !depth) { parts.push(value.slice(start, i)); start = i + 1; }
  }
  return [...parts, value.slice(start)];
};

export function loopingPaintAnimations(sheets) {
  const keyframes = new Map();
  for (const [, css] of sheets) {
    const pattern = /@keyframes\s+([\w-]+)\s*\{/g; let match;
    while ((match = pattern.exec(css))) {
      let depth = 1, i = pattern.lastIndex;
      while (depth && i < css.length) { if (css[i] === '{') depth++; else if (css[i] === '}') depth--; i++; }
      const props = [...css.slice(pattern.lastIndex, i - 1).matchAll(/(?:^|[{;])\s*([a-z-]+)\s*:/g)].map(found => found[1]);
      keyframes.set(match[1], new Set([...(keyframes.get(match[1]) || []), ...props]));
    }
  }
  const offenders = new Set();
  for (const [file, css] of sheets) {
    for (const [, value] of css.matchAll(/(?:^|[{;\s])animation\s*:\s*([^;}]+)/g)) {
      for (const part of splitTopLevel(value)) {
        if (!/\binfinite\b/.test(part)) continue;
        for (const token of part.trim().split(/\s+/)) {
          const bad = [...(keyframes.get(token) || [])].filter(prop => !COMPOSITED.has(prop));
          if (bad.length) offenders.add(`${file}: ${token} animates ${bad.join(', ')}`);
        }
      }
    }
  }
  return [...offenders].sort();
}

test('looping CSS animations change only compositor properties', async () => {
  const files = (await readdir(src)).filter(name => name.endsWith('.css'));
  const sheets = await Promise.all(files.map(async name => [name, (await readFile(path.join(src, name), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '')]));
  assert.ok(sheets.length > 10, 'the style sheets were found');
  assert.deepEqual(loopingPaintAnimations(sheets), [],
    'A looping animation of a paint property (box-shadow, background-position, colours) repaints the window every frame at the display refresh rate. Animate transform or opacity on a separate layer instead.');
});

test('the check reports a looping box-shadow pulse and accepts its compositor version', () => {
  const old = '.dot{animation:pulse 1.6s ease-out infinite}@keyframes pulse{0%{box-shadow:0 0 0 0 red}70%{box-shadow:0 0 0 7px transparent}}';
  const fixed = '.dot::after{animation:pulse 1.6s cubic-bezier(.4,0,.2,1) infinite}@keyframes pulse{0%{transform:scale(1);opacity:1}70%,100%{transform:scale(2.75);opacity:0}}';
  assert.deepEqual(loopingPaintAnimations([['old.css', old]]), ['old.css: pulse animates box-shadow']);
  assert.deepEqual(loopingPaintAnimations([['fixed.css', fixed]]), []);
  assert.deepEqual(loopingPaintAnimations([['once.css', '.x{animation:pulse 1s 1}@keyframes pulse{to{box-shadow:none}}']]), [], 'one-shot animations are allowed');
});
