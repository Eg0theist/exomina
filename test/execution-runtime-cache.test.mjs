import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {lstat, mkdir, readFile, readdir, rename, symlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {stageExecutionRuntime} from '../desktop/execution-runtime.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

async function runtimeFixture(t) {
  const fixture = await temporaryDirectory(t, 'exomina-runtime-cache-');
  const root = path.join(fixture, 'host');
  const cache = path.join(root, 'runtime');
  const executable = path.join(fixture, 'node-input');
  const daemon = path.join(fixture, 'daemon-input');
  const entries = [
    {source: executable, target: 'node.exe'},
    {source: daemon, target: path.join('desktop', 'execution-daemon.mjs')},
  ];
  await writeFile(executable, 'synthetic executable');
  async function stage(text, keep = []) {
    await writeFile(daemon, text);
    return stageExecutionRuntime({root, entries, keep});
  }
  return {fixture, root, cache, stage};
}

function linkDirectory(target, link) {
  return symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir');
}

test('runtime cleanup preserves unrelated entries and removes recognizable old copies', async t => {
  const {cache, stage} = await runtimeFixture(t);
  const stranded = await stage('stranded daemon');
  const trash = '.trash-' + randomUUID();
  await rename(path.join(cache, stranded.runtime), path.join(cache, trash));
  const retired = await stage('retired daemon', [trash]);
  const previous = await stage('previous daemon', [retired.runtime, trash]);

  const abandonedStage = '.staging-' + randomUUID();
  const foreignTrash = '.trash-' + randomUUID();
  const files = new Map([
    ['operator-note.txt', 'operator note'],
    [randomUUID().replaceAll('-', '').slice(0, 24), 'ordinary file with a slot name'],
    ['diagnostic-evidence/marker.txt', 'diagnostic evidence'],
    ['.trash-report/marker.txt', 'unrelated trash-like name'],
    [path.join(foreignTrash, 'marker.txt'), 'foreign content at an exact trash name'],
    [path.join(abandonedStage, 'desktop', 'execution-daemon.mjs'), 'unclaimed stage'],
  ]);
  for (const [relative, text] of files) {
    const file = path.join(cache, relative);
    await mkdir(path.dirname(file), {recursive: true});
    await writeFile(file, text);
  }

  const active = await stage('active daemon', [previous.runtime]);
  const names = await readdir(cache);
  const leftovers = await Promise.all([...files].map(async ([relative, expected]) => {
    const actual = await readFile(path.join(cache, relative), 'utf8').catch(error => {
      if (error.code === 'ENOENT') {
        return null;
      }
      throw error;
    });
    return [relative, actual, expected];
  }));
  assert.deepEqual(leftovers.filter(([, actual, expected]) => actual !== expected), []);
  assert.equal(names.includes(retired.runtime), false);
  assert.equal(names.includes(trash), false);
  for (const [record, text] of [[previous, 'previous daemon'], [active, 'active daemon']]) {
    assert.equal(await readFile(record.command, 'utf8'), 'synthetic executable');
    assert.equal(await readFile(record.daemon, 'utf8'), text);
  }
});

test('runtime cleanup preserves slot-shaped directories with foreign contents', async t => {
  const {cache, stage} = await runtimeFixture(t);
  const previous = await stage('previous daemon');
  const foreign = path.join(cache, previous.runtime);
  const evidence = path.join(foreign, 'desktop', 'diagnostic.txt');
  await writeFile(evidence, 'diagnostics alongside a retired copy');

  await stage('active daemon');
  assert.equal(await readFile(evidence, 'utf8'), 'diagnostics alongside a retired copy');
  assert.equal(await readFile(previous.daemon, 'utf8'), 'previous daemon');
});

test('runtime cleanup preserves junctions beside and inside older runtimes', async t => {
  const {fixture, cache, stage} = await runtimeFixture(t);
  const previous = await stage('previous daemon');
  const target = path.join(fixture, 'evidence');
  await mkdir(target);
  await writeFile(path.join(target, 'marker.txt'), 'untouched evidence');
  const topLevel = path.join(cache, '.trash-' + randomUUID());
  const nested = path.join(cache, previous.runtime, 'node_modules');
  await linkDirectory(target, topLevel);
  await linkDirectory(target, nested);

  await stage('active daemon');
  assert.equal((await lstat(topLevel)).isSymbolicLink(), true);
  assert.equal((await lstat(nested)).isSymbolicLink(), true);
  assert.equal(await readFile(path.join(target, 'marker.txt'), 'utf8'), 'untouched evidence');
});

test('runtime staging refuses a junction at either cache boundary', async t => {
  for (const boundary of ['root', 'cache']) {
    await t.test(boundary, async t => {
      const {fixture, root, cache, stage} = await runtimeFixture(t);
      const target = path.join(fixture, 'evidence');
      await mkdir(target);
      await writeFile(path.join(target, 'marker.txt'), 'untouched evidence');
      if (boundary === 'cache') {
        await mkdir(root);
      }
      await linkDirectory(target, boundary === 'root' ? root : cache);

      await assert.rejects(stage('active daemon'), /ordinary terminal runtime directory/i);
      assert.deepEqual(await readdir(target), ['marker.txt']);
      assert.equal(await readFile(path.join(target, 'marker.txt'), 'utf8'), 'untouched evidence');
    });
  }
});

test('runtime staging refuses to reuse a linked desktop inside the selected slot', async t => {
  const {fixture, cache, stage} = await runtimeFixture(t);
  const active = await stage('active daemon');
  const desktop = path.join(cache, active.runtime, 'desktop');
  const original = path.join(fixture, 'original-desktop');
  await rename(desktop, original);
  await linkDirectory(original, desktop);

  await assert.rejects(stage('active daemon'), /unsafe terminal runtime layout/i);
  assert.equal((await lstat(desktop)).isSymbolicLink(), true);
  const originalDaemon = path.join(original, 'execution-daemon.mjs');
  assert.equal(await readFile(originalDaemon, 'utf8'), 'active daemon');
});

test('runtime staging preserves a modified selected slot with extra evidence', async t => {
  const {cache, stage} = await runtimeFixture(t);
  const active = await stage('active daemon');
  const evidence = path.join(cache, active.runtime, 'diagnostic.txt');
  await writeFile(active.daemon, 'modified daemon');
  await writeFile(evidence, 'diagnostic evidence');

  await assert.rejects(stage('active daemon'), /unsafe terminal runtime layout/i);
  assert.equal(await readFile(evidence, 'utf8'), 'diagnostic evidence');
  assert.equal(await readFile(active.daemon, 'utf8'), 'modified daemon');
});
