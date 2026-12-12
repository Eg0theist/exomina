import test from 'node:test';
import assert from 'node:assert/strict';
import {FeaturePackages, validateFeatureManifest} from '../desktop/feature-packages.mjs';

const OWNER = 'inventory-reader';
const MAX_BYTES = 8192;
const multilingual = '項目😀"\\';

function fixture(count, {wide = false, ...access} = {}) {
  const packages = new FeaturePackages({approve: async () => true, ...access});
  for (let i = 0; i < count; i++) {
    const id = 'sample-' + i;
    const manifest = validateFeatureManifest({
      id, name: 'Sample ' + i, version: '1.0.0', apiVersion: 2,
      description: wide ? multilingual.repeat(70) : 'Synthetic catalog entry',
      app: {
        script: 'logic.js',
        page: {file: 'index.html'},
        tools: Array.from({length: wide ? 12 : 2}, (_, j) => ({
          name: 'sample_' + j,
          description: wide ? multilingual.repeat(75) : 'Read a synthetic item',
        })),
      },
    });
    packages.records[id] = {manifest, enabled: true, generation: '0'.repeat(36)};
  }
  return packages;
}

function list(packages, args = {}, owner = OWNER) {
  return packages.call({action: 'list', ...args}, owner);
}

async function legacyText(packages) {
  const rows = await packages.view({content: false});
  return JSON.stringify(rows.map(({panel, values, ...metadata}) => metadata));
}

async function readInventory(packages) {
  let args = {};
  const chunks = [];
  let largest = 0;
  do {
    assert.ok(chunks.length < 30, 'The fixture must complete within 30 pages');
    const result = await list(packages, args);
    const bytes = Buffer.byteLength(JSON.stringify(result));
    assert.ok(bytes <= MAX_BYTES, 'Serialized inventory response is ' + bytes + ' bytes');
    largest = Math.max(largest, bytes);
    const page = JSON.parse(result.content[0].text);
    assert.match(page.snapshot, /^[a-f0-9]{64}$/);
    assert.equal(page.offset, args.offset ?? 0);
    assert.ok(page.text.length && page.text.isWellFormed());
    chunks.push(page.text);
    if (page.nextOffset === null) {
      break;
    }
    assert.equal(page.nextOffset, page.offset + page.text.length);
    if (args.snapshot) {
      assert.equal(page.snapshot, args.snapshot);
    }
    args = {snapshot: page.snapshot, offset: page.nextOffset};
  } while (true);
  return {text: chunks.join(''), largest, pages: chunks.length};
}

test('empty and small inventories preserve the existing array response', async () => {
  for (const count of [0, 2]) {
    const packages = fixture(count);
    const {content: [{text}]} = await list(packages);
    assert.equal(text, await legacyText(packages));
    assert.equal(JSON.parse(text).length, count);
  }
});

test('a large ordinary inventory recovers every row in its original order', async t => {
  const packages = fixture(14);
  const {text, largest, pages} = await readInventory(packages);
  assert.ok(pages > 1);
  assert.equal(text, await legacyText(packages));
  assert.equal(JSON.parse(text).length, 14);
  t.diagnostic(pages + ' pages, largest serialized response ' + largest + ' bytes');
});

test('a single large feature recovers its complete escaped and multilingual metadata', async t => {
  const packages = fixture(1, {wide: true});
  const {text, largest, pages} = await readInventory(packages);
  assert.ok(pages > 1);
  assert.equal(text, await legacyText(packages));
  const [row] = JSON.parse(text);
  assert.equal(row.description, multilingual.repeat(70));
  assert.equal(row.app.tools.length, 12);
  assert.ok(row.app.tools.every(tool => tool.description === multilingual.repeat(75)));
  assert.equal(Object.hasOwn(row, 'panel'), false);
  assert.equal(Object.hasOwn(row, 'values'), false);
  t.diagnostic(pages + ' pages, largest serialized response ' + largest + ' bytes');
});

async function firstContinuation(packages) {
  const {content: [{text}]} = await list(packages);
  const {snapshot, nextOffset} = JSON.parse(text);
  return {snapshot, offset: nextOffset};
}

test('a continuation is tied to the original chat and current inventory', async () => {
  const packages = fixture(14);
  const args = await firstContinuation(packages);
  await list(packages, args);
  await assert.rejects(list(packages, args, 'another-reader'), /start again/i);
  packages.records['sample-0'].enabled = false;
  await assert.rejects(list(packages, args), /start again/i);
});

test('paging refuses malformed, out-of-range and misaligned continuation arguments', async () => {
  const packages = fixture(1, {wide: true});
  for (const args of [
    {offset: 1},
    {snapshot: '0'.repeat(64)},
    {snapshot: 'wrong', offset: 1},
    {snapshot: '0'.repeat(64), offset: -1},
    {snapshot: '0'.repeat(64), offset: 1.5},
    {snapshot: '0'.repeat(64), offset: '1'},
  ]) {
    await assert.rejects(list(packages, args), /snapshot and offset/i);
  }
  await assert.rejects(
    packages.call({action: 'discard', snapshot: '0'.repeat(64), offset: 1}, OWNER),
    /only.*list/i,
  );
  const {content: [{text}]} = await list(packages);
  const first = JSON.parse(text);
  const offset = first.text.indexOf('😀') + 1;
  assert.ok(offset > 1);
  await assert.rejects(list(packages, {snapshot: first.snapshot, offset}), /offset/i);
  await assert.rejects(
    list(packages, {snapshot: first.snapshot, offset: Number.MAX_SAFE_INTEGER}),
    /offset/i,
  );
});

test('every continuation runs the existing read approval and scope checks', async () => {
  const checks = [];
  let allow = true, accessible = true, revokeAfterApproval = false;
  const packages = fixture(14, {
    check(action, owner) {
      checks.push('check');
      assert.equal(action, 'list');
      assert.equal(owner, OWNER);
      if (!accessible) {
        throw Error('Synthetic read scope revoked');
      }
    },
    async approve({action, conversationId}) {
      checks.push('approve');
      assert.deepEqual(action, {
        kind: 'read', tool: 'feature_package', target: 'installed packages',
      });
      assert.equal(conversationId, OWNER);
      if (revokeAfterApproval) {
        accessible = false;
      }
      return allow;
    },
  });
  const args = await firstContinuation(packages);
  assert.ok(args.snapshot);
  checks.length = 0;
  await list(packages, args);
  assert.deepEqual(checks, ['check', 'approve', 'check']);
  allow = false;
  await assert.rejects(list(packages, args), /access declined/i);
  allow = true;
  revokeAfterApproval = true;
  await assert.rejects(list(packages, args), /scope revoked/i);
});
