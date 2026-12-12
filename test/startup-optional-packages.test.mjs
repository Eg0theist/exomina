import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const child = fileURLToPath(new URL('./support/optional-packages-child.mjs', import.meta.url));
const optional = ['qrcode', 'htmlparser2', '@muse-code/sdk'];

async function run(mode) {
  const {stdout} = await promisify(execFile)(process.execPath, [child, mode], {timeout: 60000});
  return JSON.parse(stdout.trim().split('\n').at(-1));
}

test('main process startup graph does not link optional packages', async () => {
  const report = await run('graph');
  // Linking stops before any desktop module evaluates.
  assert.equal(report.linked.ok, false);
  assert.ok(report.localModules > 150, `walked ${report.localModules} desktop modules`);
  assert.ok(report.packages.length > 0);
  assert.deepEqual(optional.filter(name => report.packages.includes(name)), []);
});

test('a missing optional package fails only the feature that needs it', async () => {
  const report = await run('fail');
  assert.equal(report.imported.ok, true, JSON.stringify(report.imported));
  const failures = [...report.archiveText, report.panel, ...report.pairing, ...report.muse];
  for (const failure of failures) {
    assert.equal(failure.ok, false);
    assert.equal(failure.code, 'EXO_SYNTHETIC_MISSING', failure.message);
  }
  assert.deepEqual(report.archiveText.map(failure => failure.packageName),
    ['htmlparser2', 'htmlparser2']);
  assert.equal(report.panel.packageName, 'htmlparser2');
  assert.deepEqual(report.pairing.map(failure => failure.packageName), ['qrcode', 'qrcode']);
  assert.deepEqual(report.muse.map(failure => failure.packageName),
    ['@muse-code/sdk', '@muse-code/sdk']);
  // No relay pairing ticket is spent on a pairing that cannot show its code.
  assert.equal(report.tickets, 0);
  assert.equal(report.pairStored, false);
});

test('first feature uses load each optional package once', async () => {
  const report = await run('count');
  assert.equal(report.imported.ok, true, JSON.stringify(report.imported));
  assert.deepEqual(report.afterImport, {qrcode: 0, htmlparser2: 0, '@muse-code/sdk': 0});
  assert.deepEqual(report.archiveText, [{ok: true, value: 'first'}, {ok: true, value: 'second'}]);
  assert.deepEqual(report.panel, {ok: true, value: true});
  assert.deepEqual(report.pairing, [
    {ok: true, value: 'data:image/png;base64,'},
    {ok: true, value: 'data:image/png;base64,'}
  ]);
  // Two concurrent Muse connections share one SDK load and both reach spawn.
  assert.deepEqual(report.muse.map(outcome => outcome.code),
    ['EXO_SYNTHETIC_SPAWN', 'EXO_SYNTHETIC_SPAWN']);
  assert.deepEqual(report.afterUse, {qrcode: 1, htmlparser2: 1, '@muse-code/sdk': 1});
  assert.equal(report.tickets, 2);
});
