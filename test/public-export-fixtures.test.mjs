import assert from 'node:assert/strict';
import fs, {mkdir, readFile, unlink, writeFile} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import path from 'node:path';
import test from 'node:test';
import {applyPublicFixtureReplacements} from '../scripts/public-export.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

const inputs = {
  'test/fixtures/protocol.cfg': Buffer.from('\uFEFFGreen Fox and green fox\r\n'),
  'test/fixtures/corpus.JSON': Buffer.from('{"keep":"🌱"}\n'),
  'test/fixtures/incomplete.txt': Buffer.from([0x61, 0xf0, 0x90]),
  'test/fixtures/recording.bin': Buffer.from('Green Fox'),
  'scripts/evaluate-dictation.mjs': Buffer.from('Green Fox and GREEN FOX\n'),
  'scripts/evaluate-dictation-local.mjs': Buffer.from('Indigo\n'),
  'src/theme-materials.css': Buffer.from('body { color: green; }\n'),
};

async function fixture(t) {
  const output = await temporaryDirectory(t, 'exomina-public-fixtures-');
  for (const [relative, bytes] of Object.entries(inputs)) {
    const target = path.join(output, relative);
    await mkdir(path.dirname(target), {recursive: true});
    await writeFile(target, bytes);
  }
  return output;
}

async function observeOperations(t, output, replacements) {
  const operations = Object.fromEntries(['readdir', 'readFile', 'writeFile'].map(name => {
    const original = fs[name];
    const mock = t.mock.method(fs, name, (...args) => original(...args));
    return [name, mock.mock];
  }));
  syncBuiltinESMExports();
  try {
    await applyPublicFixtureReplacements(output, replacements);
    return Object.fromEntries(Object.entries(operations).map(([name, mock]) => [
      name,
      mock.calls.map(({arguments: [target]}) =>
        path.relative(output, target).replaceAll(path.sep, '/')),
    ]));
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
}

async function equalBytes(output, expected) {
  for (const [relative, bytes] of Object.entries(expected)) {
    assert.deepEqual(await readFile(path.join(output, relative)), bytes, relative);
  }
}

test('public re-export skips fixture enumeration and content I/O without rules', async t => {
  const output = await fixture(t);

  const operations = await observeOperations(t, output, []);

  assert.deepEqual(operations, {readdir: [], readFile: [], writeFile: []});
  await equalBytes(output, inputs);
});

test('public re-export still requires companion files when there are no replacements', async t => {
  const output = await fixture(t);
  const target = path.join(output, 'scripts/evaluate-dictation-local.mjs');
  await unlink(target);

  await assert.rejects(applyPublicFixtureReplacements(output, []), {code: 'ENOENT', path: target});
});

test('public fixture replacement writes only substitutions and legacy UTF-8 repairs', async t => {
  const output = await fixture(t);
  const replacements = [['Green Fox', 'Silver Kite'], ['green fox', 'silver kite']];

  const operations = await observeOperations(t, output, replacements);

  const changed = {
    'test/fixtures/protocol.cfg': Buffer.from('\uFEFFSilver Kite and silver kite\r\n'),
    'test/fixtures/incomplete.txt': Buffer.from('a\uFFFD'),
    'scripts/evaluate-dictation.mjs': Buffer.from('Silver Kite and GREEN FOX\n'),
  };
  await equalBytes(output, {...inputs, ...changed});
  assert.deepEqual(operations.writeFile.sort(), Object.keys(changed).sort());
});
