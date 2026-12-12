import test from 'node:test';
import assert from 'node:assert/strict';
import {access, mkdir, symlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {applyPublicTemplate, inspectPublicTree} from '../scripts/public-export.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

const sourceRoot = fileURLToPath(new URL('../', import.meta.url));
const privateBeta = {privateBeta: true};
const localRuntimes = {withLocalRuntimeAssets: true};

async function write(root, relative) {
  const target = path.join(root, relative);
  await mkdir(path.dirname(target), {recursive: true});
  await writeFile(target, 'Synthetic export fixture.\n');
}

test('the maintained public template copies and passes final admission', async t => {
  const output = await temporaryDirectory(t, 'exomina-export-admission-');
  await applyPublicTemplate(sourceRoot, output);

  await assert.rejects(access(path.join(output, 'package-overlay.json')), {code: 'ENOENT'});
  const inspection = await inspectPublicTree(output);
  assert.ok(inspection.files > 0);
  assert.equal(inspection.contentScanRequired, true);
});

for (const relative of ['review-draft.txt', 'unlisted/tree.txt', 'package-overlay.json']) {
  test(`final admission refuses an extra entry at ${relative}`, async t => {
    const output = await temporaryDirectory(t, 'exomina-export-admission-');
    await write(output, 'README.md');
    await write(output, relative);

    const rootEntry = relative.split('/')[0];
    await assert.rejects(inspectPublicTree(output), error => error.message.endsWith(rootEntry));
  });
}

test('only private-source beta admits the private-beta root document', async t => {
  const output = await temporaryDirectory(t, 'exomina-export-admission-');
  await write(output, 'PRIVATE-BETA.md');

  assert.equal((await inspectPublicTree(output, privateBeta)).files, 1);
  await assert.rejects(inspectPublicTree(output), /PRIVATE-BETA\.md/);
  await assert.rejects(inspectPublicTree(output, localRuntimes), /PRIVATE-BETA\.md/);
});

test('the private-beta document cannot be a directory', async t => {
  const output = await temporaryDirectory(t, 'exomina-export-admission-');
  await mkdir(path.join(output, 'PRIVATE-BETA.md'));

  await assert.rejects(inspectPublicTree(output, privateBeta), /PRIVATE-BETA\.md/);
});

test('final admission accepts vendor notices and declared local assets in their modes', async t => {
  const output = await temporaryDirectory(t, 'exomina-export-admission-');
  for (const relative of [
    'vendor/cua-driver/LICENSE.md',
    'vendor/cua-driver/provenance.json',
    'vendor/cua-driver/skills/guide.md',
    'vendor/licenses/notice.txt',
  ]) {
    await write(output, relative);
  }

  assert.equal((await inspectPublicTree(output)).files, 4);
  await write(output, 'vendor/grok/runtime.bin');
  assert.equal((await inspectPublicTree(output, localRuntimes)).files, 5);
  await assert.rejects(inspectPublicTree(output), /vendor\/grok/);
});

for (const [relative, options, refused] of [
  ['vendor/cua-driver/local.txt', {}, 'vendor/cua-driver/local.txt'],
  ['vendor/cua-driver/skills-old/guide.md', {}, 'vendor/cua-driver/skills-old'],
  ['vendor/unlisted/extra.txt', localRuntimes, 'vendor/unlisted'],
  ['vendor/licenses/local.env', localRuntimes, 'vendor/licenses/local.env'],
]) {
  test(`vendor admission refuses ${relative}`, async t => {
    const output = await temporaryDirectory(t, 'exomina-export-admission-');
    await write(output, 'vendor/licenses/notice.txt');
    await write(output, relative);

    await assert.rejects(
      inspectPublicTree(output, options),
      error => error.message.endsWith(refused),
    );
  });
}

test('an otherwise admitted vendor path cannot be a junction or symlink', async t => {
  const root = await temporaryDirectory(t, 'exomina-export-admission-');
  const output = path.join(root, 'output');
  const target = path.join(root, 'target');
  await mkdir(path.join(output, 'vendor'), {recursive: true});
  await mkdir(target);
  await symlink(target, path.join(output, 'vendor', 'licenses'),
    process.platform === 'win32' ? 'junction' : 'dir');

  await assert.rejects(inspectPublicTree(output), /Private or linked file.*vendor\/licenses/);
});
