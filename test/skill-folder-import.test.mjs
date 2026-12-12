import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { SKILL_LIMITS, SKILL_LIBRARY_TOOLS } from '../desktop/skill-library.mjs';
import { SkillFolderImports, scanSkillFolder, FOLDER_IMPORT_LIMITS } from '../desktop/skill-folder-import.mjs';
import { hostAction } from '../desktop/permissions.mjs';
import { skillLibraryFixture } from './support/skill-library-fixture.mjs';

const skillText = (name, description, body = 'Do the work carefully.') => `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\n${body}\n`;
async function tree(t, files) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'exomina-skill-folder-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) { const file = path.join(root, ...name.split('/')); await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, text); }
  return root;
}
async function fixture(t, options = {}) {
  const { dir, open } = await skillLibraryFixture(t, 'exomina-skill-lib-');
  const settings = { memoryEnabled: true }, chats = new Map([['a', { id: 'a', projectId: 'p' }], ['b', { id: 'b', projectId: 'p' }], ['private', { id: 'private', private: true }]]), requests = [], events = [];
  let clock = 1000;
  const library = await open({
    getChat: id => chats.get(id),
    getSettings: () => settings,
    approve: async request => {
      requests.push(request);
      return options.approve ? options.approve(request) : true;
    },
    emit: event => events.push(event),
  });
  const folders = new SkillFolderImports({ library, now: () => clock });
  return { library, folders, dir, requests, events, settings, advance: ms => { clock += ms; } };
}
const sample = {
  'LICENSE': 'MIT License\n\nCopyright (c) someone\n',
  'README.md': '# A skills repository\n',
  'seo/titles/SKILL.md': skillText('titles', 'Write search titles that earn the click.'),
  'seo/titles/examples.md': 'Example titles.\n',
  'seo/titles/references/patterns.md': 'Title patterns.\n',
  'seo/titles/scripts/run.sh': 'echo hi\n',
  'seo/titles/cover.jpg': 'not really an image',
  'content/intro/SKILL.md': '# Intro writer\n\nWrite a short opening paragraph for an article.\n\n## Steps\n',
  'content/huge/SKILL.md': skillText('huge', 'Too long.', 'x'.repeat(FOLDER_IMPORT_LIMITS.text)),
  '.git/hooks/SKILL.md': skillText('hidden', 'Must never be found.'),
  'node_modules/pkg/SKILL.md': skillText('dependency', 'Must never be found.'),
};

test('a scan lists every skill folder with its notes, left-out files and warnings, and reads no hidden folders', async t => {
  const root = await tree(t, sample), scan = await scanSkillFolder(root);
  assert.deepEqual(scan.skills.map(skill => skill.key), ['content/huge', 'content/intro', 'seo/titles']);
  assert.equal(scan.source.licence.firstLine, 'MIT License');
  const titles = scan.skills.find(skill => skill.key === 'seo/titles');
  assert.equal(titles.name, 'titles'); assert.equal(titles.description, 'Write search titles that earn the click.');
  assert.deepEqual(titles.references.map(ref => ref.name), ['LICENSE-inherited-LICENSE.md', 'examples.md', 'references-patterns.md']);
  assert.deepEqual(titles.omitted.map(item => item.name).sort(), ['cover.jpg', 'scripts/run.sh']);
  assert.ok(titles.flags.some(flag => /scripts or configuration/.test(flag)));
  const intro = scan.skills.find(skill => skill.key === 'content/intro');
  assert.equal(intro.name, 'intro'); assert.equal(intro.description, 'Write a short opening paragraph for an article.');
  assert.match(scan.skills.find(skill => skill.key === 'content/huge').blocked, /24,000/);
  assert.equal(scan.bodies.has('content/huge'), false);
  assert.match(scan.bodies.get('seo/titles').caveat, /no scripts, hooks or services were installed/);
});

test('a scan never follows links out of the chosen folder', async t => {
  const outside = await tree(t, { 'secret/SKILL.md': skillText('secret', 'Outside.'), 'secret.md': 'OUTSIDE_SECRET' });
  const root = await tree(t, { 'one/SKILL.md': skillText('one', 'Inside.') });
  try { await symlink(path.join(outside, 'secret'), path.join(root, 'linked'), 'junction'); await symlink(path.join(outside, 'secret.md'), path.join(root, 'one', 'leak.md'), 'file'); }
  catch (error) { if (error.code !== 'EPERM') throw error; }
  const scan = await scanSkillFolder(root);
  assert.deepEqual(scan.skills.map(skill => skill.key), ['one']);
  assert.doesNotMatch(JSON.stringify([...scan.bodies.values()]), /OUTSIDE_SECRET/);
});

test('chosen skills are saved together after one approval, with duplicates marked on the next scan', async t => {
  const f = await fixture(t), root = await tree(t, sample), scan = await f.folders.scan(root, 'a');
  assert.equal(scan.importable, 2); assert.equal('bodies' in scan, false);
  const result = await f.folders.import({ scanId: scan.scanId, keys: ['seo/titles', 'content/intro'] }, 'a');
  assert.equal(f.requests.length, 1);
  assert.match(f.requests[0].title, /Import 2 skills into this chat/);
  assert.equal(f.requests[0].requireConfirmation, false);
  assert.deepEqual(JSON.parse(f.requests[0].detail).skills.map(skill => skill.name), ['titles', 'intro']);
  assert.equal(result.imported.length, 2);
  assert.equal(f.events.filter(event => event.type === 'skills.changed').length, 1);
  const stored = JSON.parse(await readFile(path.join(f.dir, 'library.json'), 'utf8'));
  assert.equal(stored.skills.length, 2); assert.ok(stored.skills.every(skill => skill.scope.kind === 'chat' && skill.scope.id === 'a'));
  const read = await f.library.call({ action: 'read', id: result.imported[0].id }, 'a');
  assert.match(read.text, /# titles/); assert.deepEqual(read.references.map(ref => ref.name), ['examples.md', 'LICENSE-inherited-LICENSE.md', 'references-patterns.md']);
  assert.equal((await f.library.call({ action: 'catalog' }, 'b')).skills.length, 0);
  await assert.rejects(f.folders.import({ scanId: scan.scanId, keys: ['seo/titles'] }, 'a'), /Scan the folder again/);
  const again = await f.folders.scan(root, 'a');
  assert.equal(again.skills.find(skill => skill.key === 'seo/titles').duplicate, true);
});

test('an import is bound to its scan, its chat and what the scan allowed', async t => {
  const f = await fixture(t), root = await tree(t, sample), scan = await f.folders.scan(root, 'a');
  await assert.rejects(f.folders.import({ scanId: scan.scanId, keys: ['seo/titles'] }, 'b'), /Scan the folder again/);
  await assert.rejects(f.folders.import({ scanId: scan.scanId, keys: ['content/huge'] }, 'a'), /cannot be imported/);
  await assert.rejects(f.folders.import({ scanId: scan.scanId, keys: ['../elsewhere'] }, 'a'), /cannot be imported/);
  await assert.rejects(f.folders.import({ scanId: scan.scanId, keys: [] }, 'a'), /Choose the skills/);
  await assert.rejects(f.folders.import({ scanId: scan.scanId, keys: ['seo/titles', 'seo/titles'] }, 'a'), /Choose the skills/);
  await assert.rejects(f.folders.scan(root, 'private'), /saved, non-private chat/);
  f.advance((FOLDER_IMPORT_LIMITS.scanMinutes + 1) * 60000);
  await assert.rejects(f.folders.import({ scanId: scan.scanId, keys: ['seo/titles'] }, 'a'), /Scan the folder again/);
  assert.equal(f.requests.length, 0); assert.equal(f.library.state.skills.length, 0);
});

test('an AI imports into its own chat only; the owner may share after confirming', async t => {
  const f = await fixture(t), root = await tree(t, sample);
  let scan = await f.folders.scan(root, 'a');
  await assert.rejects(f.folders.import({ scanId: scan.scanId, keys: ['seo/titles'], scope: 'all' }, 'a'), /only by the owner/);
  assert.equal(f.requests.length, 0);
  scan = await f.folders.scan(root, 'a');
  const shared = await f.folders.import({ scanId: scan.scanId, keys: ['seo/titles'], scope: 'all' }, 'a', { userInitiated: true });
  assert.equal(f.requests.at(-1).requireConfirmation, true); assert.match(f.requests.at(-1).title, /share with all saved chats/);
  assert.equal(shared.imported[0].scope, 'all');
  assert.equal((await f.library.call({ action: 'catalog' }, 'b')).skills.length, 1);
  f.settings.memoryEnabled = false; scan = await f.folders.scan(root, 'a');
  await assert.rejects(f.folders.import({ scanId: scan.scanId, keys: ['content/intro'], scope: 'all' }, 'a', { userInitiated: true }), /requires shared memory/);
});

test('a declined or oversized import changes nothing', async t => {
  const f = await fixture(t, { approve: () => false }), root = await tree(t, sample), scan = await f.folders.scan(root, 'a');
  await assert.rejects(f.folders.import({ scanId: scan.scanId, keys: ['seo/titles', 'content/intro'] }, 'a'), /declined/);
  assert.equal(f.library.state.skills.length, 0); assert.equal(f.events.length, 0);
  const full = await fixture(t), many = {};
  for (let i = 0; i < 3; i++) many[`s${i}/SKILL.md`] = skillText('skill-' + i, 'Number ' + i);
  full.library.state = { version: 1, skills: Array.from({ length: SKILL_LIMITS.skills - 2 }, (_, i) => ({ id: 'x' + i })) };
  const rootMany = await tree(t, many), scanMany = await full.folders.scan(rootMany, 'a');
  await assert.rejects(full.folders.import({ scanId: scanMany.scanId, keys: ['s0', 's1', 's2'] }, 'a'), /2 places are free/);
});

test('the tool lists both folder actions and treats a scan as a read', () => {
  const schema = SKILL_LIBRARY_TOOLS[0].inputSchema.properties;
  assert.ok(schema.action.enum.includes('scan_folder') && schema.action.enum.includes('import_folder'));
  assert.ok(schema.path && schema.scanId && schema.keys);
  assert.equal(hostAction('skill_library', { action: 'scan_folder', path: 'x' }).kind, 'read');
  assert.equal(hostAction('skill_library', { action: 'import_folder', scanId: 'x', keys: ['a'] }).kind, 'write');
});

test('the full top-level licence notice travels with each imported skill unless the skill has its own', async t => {
  const notice = 'MIT License\n\nCopyright (c) 2026 Example Group\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software.\nThe above copyright notice and this permission notice shall be included in all copies.\n';
  const root = await tree(t, {
    'LICENSE.md': notice,
    'tutor/SKILL.md': skillText('tutor', 'Teach one concept at a time.'),
    'own/SKILL.md': skillText('own', 'Has its own notice.'),
    'own/LICENSE': 'Apache License 2.0\n',
  });
  const f = await fixture(t), scan = await f.folders.scan(root, 'a');
  const tutor = scan.skills.find(skill => skill.key === 'tutor'), own = scan.skills.find(skill => skill.key === 'own');
  assert.deepEqual(tutor.references.map(ref => ref.name), ['LICENSE-inherited-LICENSE.md']);
  assert.deepEqual(own.references.map(ref => ref.name), ['LICENSE'], 'a skill-local licence without an extension is kept, and no second notice is added');
  assert.deepEqual(own.omitted, []);
  await f.folders.import({ scanId: scan.scanId, keys: ['tutor', 'own'] }, 'a');
  const saved = f.library.state.skills.map(skill => skill.revisions.at(-1));
  const tutorRef = saved.find(body => body.name === 'tutor').references[0].text;
  assert.ok(tutorRef.includes(notice), 'the complete notice, not just its first line, is stored with the skill');
  assert.match(tutorRef, /inherited from the top of .*not verified/s);
  assert.equal(saved.find(body => body.name === 'own').references[0].text, 'Apache License 2.0\n');
});
