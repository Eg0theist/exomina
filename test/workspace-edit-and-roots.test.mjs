import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import fs, { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { WorkspaceTools } from '../desktop/workspace-tools.mjs';
import { hostAction } from '../desktop/permissions.mjs';
import { encodedText } from './support/local-text-cases.mjs';

async function setup(t, { approve = async () => true, additionalWorkspaces = [] } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'exomina-wsedit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'Private', 'data');
  const accountsDir = path.join(root, 'Private', 'accounts');
  const workspace = path.join(root, 'Workspace');
  const extra = path.join(root, 'ExtraProject');
  const outside = path.join(root, 'Outside');
  for (const dir of [dataDir, accountsDir, workspace, extra, outside]) {
    await mkdir(dir, { recursive: true });
  }
  const settings = { workspace, additionalWorkspaces };
  const tools = new WorkspaceTools({
    dataDir,
    privateDirs: [accountsDir],
    getSettings: () => settings,
    approve,
  });
  return { root, dataDir, accountsDir, workspace, extra, outside, settings, tools };
}

test('workspace_edit replaces exact text, creates backup, and rejects missing or ambiguous matches', async t => {
  const { workspace, tools } = await setup(t);
  const file = path.join(workspace, 'app.js');
  await writeFile(file, 'const a = 1;\nconst b = 1;\n', 'utf8');

  // Missing text fails without modifying file
  await assert.rejects(
    tools.call('workspace_edit', { path: 'app.js', old_text: 'const z = 9;', new_text: 'const z = 10;' }, 'c1'),
    /not found/i
  );

  // Ambiguous text fails unless replace_all is true
  await assert.rejects(
    tools.call('workspace_edit', { path: 'app.js', old_text: '= 1;', new_text: '= 2;' }, 'c1'),
    /matched 2/i
  );

  // Unique exact replacement succeeds with backup
  const res = JSON.parse((await tools.call('workspace_edit', {
    path: 'app.js',
    old_text: 'const a = 1;',
    new_text: 'const a = 42;',
  }, 'c1')).content[0].text);
  assert.equal(res.replacements, 1);
  assert.equal(await readFile(file, 'utf8'), 'const a = 42;\nconst b = 1;\n');
  assert.equal(await readFile(res.backup, 'utf8'), 'const a = 1;\nconst b = 1;\n');

  // replace_all replaces all matches
  await writeFile(file, 'foo\nfoo\nbar\n', 'utf8');
  const res2 = JSON.parse((await tools.call('workspace_edit', {
    path: 'app.js',
    old_text: 'foo',
    new_text: 'baz',
    replace_all: true,
  }, 'c1')).content[0].text);
  assert.equal(res2.replacements, 2);
  assert.equal(await readFile(file, 'utf8'), 'baz\nbaz\nbar\n');
});

test('workspace_edit rejects concurrent modification during approval and honours expectedSha256', async t => {
  const { workspace, tools } = await setup(t, {
    approve: async () => {
      await writeFile(path.join(workspace, 'race.txt'), 'concurrent edit\n', 'utf8');
      return true;
    },
  });
  await writeFile(path.join(workspace, 'race.txt'), 'original\n', 'utf8');
  await assert.rejects(
    tools.call('workspace_edit', { path: 'race.txt', old_text: 'original', new_text: 'mine' }, 'c1'),
    /changed/i
  );
  assert.equal(await readFile(path.join(workspace, 'race.txt'), 'utf8'), 'concurrent edit\n');
});

test('approved additionalWorkspaces allow read, list, write and edit while blocking unapproved and Private dirs', async t => {
  const { extra, outside, accountsDir, settings, tools } = await setup(t);
  settings.additionalWorkspaces = [extra];
  const extraFile = path.join(extra, 'script.py');
  await writeFile(extraFile, 'print("v1")\n', 'utf8');
  await writeFile(path.join(outside, 'nope.txt'), 'nope', 'utf8');
  await writeFile(path.join(accountsDir, 'secret.json'), '{}', 'utf8');

  // List approved extra folder
  const listed = JSON.parse((await tools.call('workspace_list', { path: extra }, 'c1')).content[0].text);
  assert.ok(listed.some(entry => entry.name === 'script.py'));

  // Read & edit file inside approved extra folder
  const readRes = JSON.parse((await tools.call('workspace_read', { path: extraFile }, 'c1')).content[0].text);
  assert.equal(readRes.text, 'print("v1")\n');

  const editRes = JSON.parse((await tools.call('workspace_edit', { path: extraFile, old_text: 'v1', new_text: 'v2' }, 'c1')).content[0].text);
  assert.equal(editRes.replacements, 1);
  assert.equal(await readFile(extraFile, 'utf8'), 'print("v2")\n');

  // Unapproved outside folder stays refused
  await assert.rejects(tools.call('workspace_read', { path: path.join(outside, 'nope.txt') }, 'c1'), /outside/i);

  // Even if someone puts accountsDir into additionalWorkspaces, Private exclusion still refuses
  settings.additionalWorkspaces = [extra, accountsDir];
  await assert.rejects(tools.call('workspace_read', { path: path.join(accountsDir, 'secret.json') }, 'c1'), /account stores|outside/i);
});

test('hostAction classifies workspace_edit as write', () => {
  assert.deepEqual(hostAction('workspace_edit', { path: 'a.txt' }), { kind: 'write', tool: 'workspace_edit', target: 'a.txt' });
});
test('workspace_edit reports a specific line-ending mismatch error for CRLF vs LF', async t => {
  const { workspace, tools } = await setup(t);
  await writeFile(path.join(workspace, 'crlf.txt'), 'line1\r\nline2\r\n', 'utf8');
  await assert.rejects(
    tools.call('workspace_edit', { path: 'crlf.txt', old_text: 'line1\nline2', new_text: 'changed' }, 'c1'),
    /line-ending mismatch/i
  );
});

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

for (const encoding of ['utf8', 'utf8-bom']) {
  test('workspace_edit changes only the requested UTF-8 text: ' + encoding, async t => {
    const { workspace, tools } = await setup(t);
    const name = 'text.txt';
    const file = path.join(workspace, name);
    const oldText = 'old \u{1f9ea}';
    const newText = '\u4e16\u754c \u{1f642}';
    const before = encodedText('first ' + oldText + '\r\n' + oldText + ' \ufefftail\r\n', encoding);
    const after = encodedText('first ' + newText + '\r\n' + newText + ' \ufefftail\r\n', encoding);
    await writeFile(file, before);

    const result = await tools.call('workspace_edit', {
      path: name, old_text: oldText, new_text: newText,
      replace_all: true, expectedSha256: sha256(before),
    }, 'synthetic');
    const receipt = JSON.parse(result.content[0].text);
    assert.deepEqual(await readFile(file), after);
    assert.deepEqual(await readFile(receipt.backup), before);
    assert.equal(receipt.replacements, 2);
    assert.equal(receipt.sha256, sha256(after));
    assert.equal(receipt.bytes, after.length);
  });
}

for (const encoding of ['utf16le-bom', 'utf16be-bom']) {
  test('workspace_edit refuses to transcode readable ' + encoding + ' files', async t => {
    const approvals = [];
    const { workspace, dataDir, tools } = await setup(t, {
      approve: async ({title}) => { approvals.push(title); return true; },
    });
    const text = 'Synthetic \u{1f9ea}\r\n';
    const name = 'marked.txt';
    const file = path.join(workspace, name);
    const before = encodedText(text, encoding);
    await writeFile(file, before);

    const read = await tools.call('workspace_read', {path: name}, 'synthetic');
    const page = JSON.parse(read.content[0].text);
    assert.equal(page.text, text);
    assert.equal(page.sha256, sha256(before));
    await assert.rejects(tools.call('workspace_edit', {
      path: name, old_text: 'Synthetic', new_text: 'Edited', expectedSha256: page.sha256,
    }, 'synthetic'), {code: 'INVALID_UTF8'});
    assert.deepEqual(approvals, ['Allow file read?']);
    assert.deepEqual(await readFile(file), before);
    await assert.rejects(fs.readdir(path.join(dataDir, 'file-backups')), {code: 'ENOENT'});
  });
}

for (const field of ['old_text', 'new_text']) {
  test('workspace_edit declines ill-formed Unicode in ' + field, async t => {
    let approvals = 0;
    const { workspace, dataDir, tools } = await setup(t, {
      approve: async () => { approvals++; return true; },
    });
    const file = path.join(workspace, 'text.txt');
    const before = Buffer.from('old \u{1f9ea}\r\n');
    await writeFile(file, before);

    await assert.rejects(tools.call('workspace_edit', {
      path: 'text.txt', old_text: 'old', new_text: 'new', [field]: '\ud83e',
    }, 'synthetic'), /well-formed Unicode/);
    assert.equal(approvals, 0);
    assert.deepEqual(await readFile(file), before);
    await assert.rejects(fs.readdir(path.join(dataDir, 'file-backups')), {code: 'ENOENT'});
  });
}

for (const [label, replacement] of [
  ['same-size change', 'external'],
  ['larger change', 'new external contents'],
  ['removal', null],
]) {
  test('workspace_edit preserves an external ' + label + ' at the disk-space check', async t => {
    const { workspace, dataDir, tools } = await setup(t);
    const file = path.join(workspace, 'text.txt');
    const before = Buffer.from('original');
    await writeFile(file, before);
    const statfs = fs.statfs;
    let changes = 0;
    t.mock.method(fs, 'statfs', async (location, ...args) => {
      if (path.relative(workspace, location) === '' && changes++ === 0) {
        if (replacement === null) {
          await fs.unlink(file);
        } else {
          await writeFile(file, replacement);
        }
      }
      return statfs(location, ...args);
    });

    await assert.rejects(tools.call('workspace_edit', {
      path: 'text.txt', old_text: 'original', new_text: 'planned',
      expectedSha256: sha256(before),
    }, 'synthetic'), /changed/i);
    assert.equal(changes, 1);
    if (replacement === null) {
      await assert.rejects(readFile(file), {code: 'ENOENT'});
    } else {
      assert.equal(await readFile(file, 'utf8'), replacement);
    }
    const backups = await fs.readdir(path.join(dataDir, 'file-backups')).catch(error => {
      if (error.code === 'ENOENT') {
        return [];
      }
      throw error;
    });
    assert.deepEqual(backups, []);
  });
}
