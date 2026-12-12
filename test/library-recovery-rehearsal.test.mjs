import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {inspectLibraryBackup, restoreLibraryBackup, verifyLibraryBackup} from '../desktop/library-backup.mjs';
import {AssetStore} from '../desktop/assets.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';
import {
  attachmentBytes, copyBackup, example, exactCounts, fileDigest, inventorySize,
  prepareRecoveryFixture, readJson, reopenRecoveryFixture, sha256, staleCounts
} from './support/library-recovery-fixture.mjs';

test('copied library recovery preserves verified contents and reports actual restored counts', async t => {
  const root = await temporaryDirectory(t, 'exomina-library-recovery-rehearsal-');
  const fixture = await prepareRecoveryFixture(root);
  const {copied, destination} = fixture;
  const originalDigests = await Promise.all(fixture.sourcePaths.map(fileDigest));
  const saved = await fixture.saveBackup();
  await copyBackup(saved, copied);
  const manifestPath = path.join(copied, 'manifest.json');
  const manifest = await readJson(manifestPath);
  const copiedPaths = [manifestPath, ...manifest.files.map(file => path.join(copied, file.path))];
  const copiedDigests = await Promise.all(copiedPaths.map(fileDigest));
  const checked = await verifyLibraryBackup(copied);

  await t.test('01 check reports exact inventoried file count', () => {
    assert.equal(checked.verifiedFiles, inventorySize);
  });
  await t.test('02 receipt identifies exact copied manifest bytes', () => {
    assert.equal(checked.receipt, copiedDigests[0]);
  });
  await t.test('03 check preserves every copied input byte', async () => {
    assert.deepEqual(await Promise.all(copiedPaths.map(fileDigest)), copiedDigests);
  });
  await t.test('04 check publishes no restored library', async () => {
    assert.deepEqual(await readdir(destination), ['destination-original.txt']);
  });

  const restored = await restoreLibraryBackup({folder: copied, destination, expectedReceipt: checked.receipt});
  const reopened = await reopenRecoveryFixture(restored, fixture.skillId);
  const {state, chat, note, catalog, first, second, upload, bytes} = reopened;
  await t.test('05 the exact chat, message identities and texts reopen', () => {
    assert.equal(chat.id, example.chatId);
    assert.equal(chat.title, example.chatTitle);
    assert.deepEqual(chat.messages.map(({id, content}) => [id, content]), [
      [example.messageId, example.message], ['recovery-reply', 'The report is ready.']
    ]);
  });
  await t.test('06 the exact saved note and its source link reopen', () => {
    assert.deepEqual([note.id, note.text, note.sourceChatIds], [example.noteId, example.note, [example.chatId]]);
  });
  await t.test('07 both skill revisions reopen with project scope', () => {
    assert.deepEqual(catalog.map(({id, name, scope, revision}) => [id, name, scope, revision]), [
      [fixture.skillId, example.skillName, 'project', 2]
    ]);
    assert.deepEqual([first.text, second.text], [example.skillFirst, example.skillSecond]);
  });
  await t.test('08 restore publishes a separate destination', () => {
    assert.equal(path.dirname(restored.path), destination);
    assert.equal(restored.profile, path.join(restored.path, 'Profile'));
    assert.notEqual(restored.profile, fixture.profile);
  });

  await t.test('09 the upload resolves in the new workspace', () => {
    assert.equal(upload.workspace, restored.workspace);
    assert.notEqual(upload.workspace, fixture.workspace);
  });
  await t.test('10 restored attachment bytes and digest agree', () => {
    assert.deepEqual(bytes, attachmentBytes);
    assert.equal(upload.attachment.sha256, sha256(attachmentBytes));
  });
  await t.test('11 attachment ownership stays with the original message', () => {
    assert.equal(chat.messages[0].attachments[0].uploadId, example.uploadId);
    assert.equal(chat.messages[1].attachments, undefined);
  });
  await t.test('12 project identity survives while its folder binding resets', () => {
    assert.equal(chat.projectId, example.projectId);
    assert.deepEqual(state.projects.map(({id, folder, instructions}) => [id, folder, instructions]), [
      [example.projectId, '', 'Preserve units.']
    ]);
  });

  await t.test('13 the original profile evidence remains byte-identical', async () => {
    assert.deepEqual(await Promise.all(fixture.sourcePaths.map(fileDigest)), originalDigests);
  });
  await t.test('14 default and chat permission modes reset to Ask', () => {
    assert.deepEqual([state.settings.permissionMode, chat.permissionMode], ['ask', 'ask']);
  });
  await t.test('15 provider sessions are never reopened', () => {
    assert.deepEqual(chat.sessions, {});
  });
  await t.test('16 scheduled work remains paused', () => {
    assert.deepEqual(state.schedules.map(({id, enabled, recipient}) => [id, enabled, recipient]), [
      [example.scheduleId, false, '']
    ]);
  });

  const beforeRefusals = (await readdir(destination)).sort();
  const corrupt = await copyBackup(saved, path.join(root, 'corrupted-copy'));
  await writeFile(path.join(corrupt, 'state.json'), 'truncated copy');
  await t.test('17 a damaged file is explicitly refused during check', async () => {
    await assert.rejects(verifyLibraryBackup(corrupt), /integrity check failed: state\.json/);
  });

  const historical = await copyBackup(saved, path.join(root, 'copy-with-old-counts'));
  const reviewed = await inspectLibraryBackup(historical);
  const historicalManifest = path.join(historical, 'manifest.json');
  const recorded = await readJson(historicalManifest);
  await writeFile(historicalManifest, JSON.stringify({...recorded, counts: staleCounts}));
  await t.test('18 a changed reviewed manifest refuses restore', async () => {
    await assert.rejects(
      restoreLibraryBackup({folder: historical, destination, expectedReceipt: reviewed.receipt}),
      /changed after you reviewed/
    );
  });

  const incomplete = await copyBackup(saved, path.join(root, 'incomplete-copy'));
  await rm(path.join(incomplete, 'uploads', example.uploadId));
  await t.test('19 a missing inventoried file refuses restore', async () => {
    await assert.rejects(
      restoreLibraryBackup({folder: incomplete, destination}),
      {code: 'ENOENT'}
    );
  });
  await t.test('20 refusals preserve the destination and publish no folder', async () => {
    assert.deepEqual((await readdir(destination)).sort(), beforeRefusals);
    assert.equal(await readFile(fixture.preexisting, 'utf8'), example.existingText);
  });

  await t.test('21 ordinary backup and check agree with exact recorded counts', () => {
    assert.deepEqual(saved.counts, exactCounts);
    assert.deepEqual(checked.recorded.counts, exactCounts);
    assert.deepEqual(restored.counts, exactCounts);
  });
  const historicalCheck = await verifyLibraryBackup(historical);
  await t.test('22 checking historical counts leaves them marked as recorded', () => {
    assert.deepEqual(historicalCheck.recorded.counts, staleCounts);
    assert.deepEqual(historicalCheck.checks, ['file-checksums', 'database-quick-check']);
    assert.match(historicalCheck.limitations, /Does not restore or open the library/);
    assert.match(historicalCheck.limitations, /manifest’s recorded counts/);
  });
  const historicalRestore = await restoreLibraryBackup({
    folder: historical, destination, expectedReceipt: historicalCheck.receipt
  });
  await t.test('23 restore counts reflect what the restore actually writes', () => {
    assert.deepEqual(historicalRestore.counts, exactCounts);
  });
  await t.test('24 reopened identities are independent of recorded counts', async () => {
    const result = await reopenRecoveryFixture(historicalRestore, fixture.skillId);
    assert.deepEqual(result.chat.messages, chat.messages);
    assert.equal(result.note.id, note.id);
    assert.equal(result.second.text, example.skillSecond);
    assert.deepEqual(result.bytes, attachmentBytes);
    assert.deepEqual((await readJson(historicalManifest)).counts, staleCounts);
    assert.deepEqual(await Promise.all(copiedPaths.map(fileDigest)), copiedDigests);
    assert.equal(await readFile(fixture.preexisting, 'utf8'), example.existingText);
  });
});

test('counts one shared media asset and one upload when a legacy backup has no skills', async t => {
  const root = await temporaryDirectory(t, 'exomina-library-recovery-legacy-');
  const imageBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Xc1sAAAAASUVORK5CYII=';
  const fixture = await prepareRecoveryFixture(root, {imageBase64});
  const saved = await fixture.saveBackup();
  assert.deepEqual(saved.counts, {...exactCounts, attachments: 2});

  await copyBackup(saved, fixture.copied);
  const manifestPath = path.join(fixture.copied, 'manifest.json');
  const manifest = await readJson(manifestPath);
  manifest.files = manifest.files.filter(file => file.path !== 'shared-skills/library.json');
  delete manifest.counts.skills;
  await rm(path.join(fixture.copied, 'shared-skills/library.json'));
  await writeFile(manifestPath, JSON.stringify(manifest));

  const restored = await restoreLibraryBackup({folder: fixture.copied, destination: fixture.destination});
  assert.deepEqual(restored.counts, {...exactCounts, attachments: 2, skills: 0});
  const assets = new AssetStore(restored.profile);
  try {
    const reopened = await assets.get(fixture.image.id);
    assert.equal(reopened.dataBase64, imageBase64);
  } finally {
    assets.close();
  }
});
