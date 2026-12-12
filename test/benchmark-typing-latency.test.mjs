import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {mkdtemp, readFile, readdir, rm, writeFile, mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {
  LIMITS, judge, parseArgs, percentile, prepareTheme, summarize, validAttempt
} from '../scripts/benchmark-typing-latency.mjs';
import {validateLiveTheme} from '../desktop/live-themes.mjs';
import {mediaFrame, wantsWideFilm, wideFilmFrame} from '../src/scene-video.js';
import {meridianBayGeometry, meridianKeydeckGeometry} from '../src/meridian-signal.js';

const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/typing-latency-theme');
const typing = (value, extra = {}) => ({value, p95Ms: value, keys: 120, measured: 120, ...extra});
const check = (id, limit, attempts) => ({id, limit, attempts});

test('the limits change only with the owner\'s approval', () => {
  assert.deepEqual(
    {keypressP95Ms: LIMITS.keypressP95Ms, hiddenWorkMsPerS: LIMITS.hiddenWorkMsPerS},
    {keypressP95Ms: 33, hiddenWorkMsPerS: 30}
  );
});

test('percentiles use the nearest rank and ignore missing samples', () => {
  const samples = Array.from({length: 100}, (_, i) => i + 1);
  assert.equal(percentile(samples, 50), 50);
  assert.equal(percentile(samples, 95), 95);
  assert.equal(percentile(samples, 100), 100);
  assert.equal(percentile([7], 95), 7);
  assert.equal(percentile([], 95), null);
  assert.equal(percentile([NaN, 3, Infinity], 50), 3);
  assert.deepEqual(summarize([10.04, 20.06, 30], 3), {keys: 3, measured: 3, p50Ms: 20.1, p95Ms: 30, maxMs: 30});
});

test('an attempt counts only with a value, no setup problem and enough keys', () => {
  assert.equal(validAttempt(typing(20)), true);
  assert.equal(validAttempt(typing(20, {measured: 107})), false, 'under 90% of the keys measured');
  assert.equal(validAttempt(typing(20, {measured: 108})), true);
  assert.equal(validAttempt(typing(20, {problems: ['the theme keyboard did not light up']})), false);
  assert.equal(validAttempt(typing(null)), false);
  assert.equal(validAttempt({value: 12.5}), true, 'hidden work has no keys');
});

test('a check passes on its best attempt, because noise only adds time', () => {
  const verdict = judge([check('quiet', 33, [typing(41), typing(30)])]);
  assert.equal(verdict.status, 'pass');
  assert.equal(verdict.checks[0].value, 30);
  assert.equal(verdict.checks[0].attempts, 2);
});

test('one check over its limit fails the run, even beside an unmeasured one', () => {
  const verdict = judge([
    check('quiet', 33, [typing(20)]),
    check('hidden-work', 30, [{value: 62.3}, {value: 64.7}]),
    check('foreground', 33, [typing(null, {problems: ['the replies did not stream']})])
  ]);
  assert.equal(verdict.status, 'fail');
  assert.deepEqual(verdict.checks.map(item => item.status), ['pass', 'fail', 'unmeasured']);
  assert.equal(verdict.checks[1].value, 62.3);
});

test('a check without a valid attempt leaves the run unmeasured, never passed', () => {
  assert.equal(judge([check('quiet', 33, [typing(20)]), check('background', 33, [])]).status, 'unmeasured');
  assert.equal(judge([check('quiet', 33, [typing(20, {measured: 3})])]).status, 'unmeasured');
  assert.equal(judge([]).status, 'unmeasured');
});

test('options are checked before anything starts', () => {
  assert.deepEqual(parseArgs(['--keys', '80', '--size', '1920x1080']), {keys: 80, size: '1920x1080'});
  assert.throws(() => parseArgs(['--limit', '50']), /Unknown or incomplete option/);
  assert.throws(() => parseArgs(['--out']), /Unknown or incomplete option/);
  assert.throws(() => parseArgs(['--size', 'large']), /WIDTHxHEIGHT/);
  assert.throws(() => parseArgs(['--keys', '5']), /40 to 400/);
});

test('the fixture theme is a valid Meridian theme whose keyboard docks at the default size', async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), 'typing-bench-test-'));
  try {
    const dir = await prepareTheme(fixture, out);
    assert.equal(dir, path.join(out, 'theme'));
    const manifest = JSON.parse(await readFile(path.join(dir, 'exomina-feature.json'), 'utf8'));
    const theme = validateLiveTheme(manifest.theme);
    assert.equal(theme.chrome, 'meridian');
    assert.equal(theme.signal, 'meridian');
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);
    for (const name of [theme.video.poster, theme.video.wide.poster, theme.meter.keyboard.sprite])
      assert.deepEqual((await readFile(path.join(dir, name))).subarray(0, 4), png, name);
    for (const name of [theme.video.file, theme.video.wide.file])
      assert.deepEqual((await readFile(path.join(dir, name))).subarray(0, 4), webm, name);
    // The same film placement SceneVideo uses: the wide film for very wide windows.
    for (const [width, height] of [[2926, 823], [1920, 1080]]) {
      const {position} = theme.video;
      const frame = wantsWideFilm(width, height, 16 / 9)
        ? wideFilmFrame({W: width, H: height, aspect: 16 / 9, wideAspect: 32 / 9, ax: position.x,
          ay: position.y, focus: theme.meter.glass}).frame
        : mediaFrame(width, height, 16 / 9, true, position, theme.meter.glass);
      const geometry = {frame, viewport: {left: 0, top: 0, right: width, bottom: height}};
      const win = {width, height};
      assert.equal(meridianBayGeometry(geometry, theme.meter, win).detached, false, `${width}x${height} glass`);
      assert.ok(meridianKeydeckGeometry(geometry, theme.meter, win)?.keyboard, `${width}x${height} keyboard`);
    }
  } finally {
    await rm(out, {recursive: true, force: true, maxRetries: 3});
  }
});

test('a ready theme package is used as it is, and media names cannot leave the theme folder', async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), 'typing-bench-test-'));
  try {
    const ready = path.join(out, 'ready');
    await mkdir(ready);
    assert.equal(await prepareTheme(ready, out), ready);
    const hostile = path.join(out, 'hostile');
    await mkdir(hostile);
    await writeFile(path.join(hostile, 'media.json'), JSON.stringify({files: {'../escape.png': 'AA=='}}));
    const scratch = path.join(out, 'run');
    await mkdir(scratch);
    await assert.rejects(prepareTheme(hostile, scratch), /names a path/);
    assert.deepEqual((await readdir(out)).sort(), ['hostile', 'ready', 'run']);
    assert.deepEqual(await readdir(path.join(scratch, 'theme')), []);
  } finally {
    await rm(out, {recursive: true, force: true, maxRetries: 3});
  }
});


test('failed benchmark launches keep separate evidence and preserve caller files', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'typing-bench-test-'));
  t.after(() => rm(root, {recursive: true, force: true, maxRetries: 3}));
  const out = path.join(root, 'reports');
  const theme = path.join(root, 'invalid-theme');
  const callerFolders = ['dist', 'features', 'profile', 'theme'];
  await mkdir(out);
  await mkdir(theme);
  for (const folder of callerFolders) {
    const dir = path.join(out, folder);
    await mkdir(dir);
    await writeFile(path.join(dir, 'caller-marker.txt'), folder);
  }
  await writeFile(path.join(out, 'result.json'), '{"verdict":{"status":"pass"}}');
  await writeFile(path.join(theme, 'media.json'), JSON.stringify({files: {'../escape.png': 'AA=='}}));

  const launcher = fileURLToPath(new URL('../scripts/benchmark-typing-latency.mjs', import.meta.url));
  const run = () => assert.rejects(promisify(execFile)(process.execPath, [
    launcher, '--out', out, '--theme', theme, '--dist', path.join(out, 'dist')
  ], {timeout: 15_000}), {code: 2});
  await Promise.all([run(), run()]);

  const readReport = async dir =>
    JSON.parse(await readFile(path.join(dir, 'result.json'), 'utf8'));
  const latest = await readReport(out);
  assert.equal(latest.verdict.status, 'unmeasured', 'replace the previous run’s success report');
  assert.match(latest.error, /media\.json names a path/);
  for (const folder of callerFolders) {
    assert.equal(await readFile(path.join(out, folder, 'caller-marker.txt'), 'utf8'), folder);
  }
  const runs = (await readdir(out)).filter(name => name.startsWith('qa-typing-'));
  assert.equal(runs.length, 2);
  for (const name of runs) {
    const dir = path.join(out, name);
    const report = await readReport(dir);
    assert.equal(report.scratchDirectory, dir);
    assert.equal(report.verdict.status, 'unmeasured');
    assert.match(report.error, /media\.json names a path/);
    assert.ok((await readdir(dir)).includes('theme'));
  }
  assert.ok(runs.includes(path.basename(latest.scratchDirectory)));
});
