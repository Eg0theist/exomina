import {createHash} from 'node:crypto';
import {cp, mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {AssetStore} from '../../desktop/assets.mjs';
import {ArchiveStore} from '../../desktop/archive.mjs';
import {ChatMemoryTree} from '../../desktop/chat-memory-tree.mjs';
import {ChatUploads} from '../../desktop/chat-uploads.mjs';
import {createLibraryBackup} from '../../desktop/library-backup.mjs';
import {MemoryStore} from '../../desktop/note-store.mjs';
import {SkillLibrary} from '../../desktop/skill-library.mjs';
import {Store} from '../../desktop/store.mjs';

export const example = Object.freeze({
  chatId: 'recovery-chat',
  chatTitle: 'Recovered field report',
  messageId: 'recovery-message',
  message: 'Field report from the old device. Café 茶 🌙.',
  noteId: 'recovery-note',
  note: 'Field report reference: specimen 42.',
  projectId: 'recovery-project',
  uploadId: 'recovery-upload',
  skillName: 'Field report review',
  skillFirst: 'Check source dates.',
  skillSecond: 'Check source dates and preserve the units.',
  scheduleId: 'recovery-schedule',
  originalSession: 'synthetic-old-session',
  existingText: 'This separate destination already contains a file.'
});

export const attachmentBytes = Buffer.from('Field report data\narea=42 m²\n', 'utf8');
export const inventorySize = 8;
export const exactCounts = Object.freeze({chats: 1, messages: 2, attachments: 1, skills: 1});
export const staleCounts = Object.freeze({chats: 4, messages: 9, attachments: 2, skills: 3});
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const fileDigest = async file => sha256(await readFile(file));
export const readJson = async file => JSON.parse(await readFile(file, 'utf8'));

function openSkills(profile, store, approve) {
  return new SkillLibrary({
    dir: path.join(profile, 'shared-skills'),
    getChat: id => store.conversation(id),
    getSettings: () => store.state.settings,
    approve
  }).init();
}

export async function prepareRecoveryFixture(root, {imageBase64} = {}) {
  const profile = path.join(root, 'old profile');
  const workspace = path.join(root, 'old workspace');
  const backupFolder = path.join(root, 'original backup output');
  const destination = path.join(root, 'new library destination');
  const copied = path.join(root, 'copied backup 茶');
  for (const dir of [backupFolder, destination]) await mkdir(dir);

  const preexisting = path.join(destination, 'destination-original.txt');
  await writeFile(preexisting, example.existingText);
  const store = new Store(profile, {workspace});
  await store.init();

  const attachment = {
    id: sha256(attachmentBytes),
    uploadId: example.uploadId,
    kind: 'file',
    name: 'observation.txt',
    mimeType: 'text/plain',
    bytes: attachmentBytes.length,
    sha256: sha256(attachmentBytes),
    relativePath: '.exomina-attachments/recovery/observation.txt'
  };
  const uploadPath = path.join(workspace, attachment.relativePath);
  await mkdir(path.dirname(uploadPath), {recursive: true});
  await writeFile(uploadPath, attachmentBytes);

  const date = '2026-02-03T04:05:06.000Z';
  const firstMessage = {id: example.messageId, role: 'user', content: example.message, createdAt: date, attachments: [attachment]};
  const secondMessage = {id: 'recovery-reply', role: 'assistant', content: 'The report is ready.', createdAt: date};
  const assets = imageBase64 ? new AssetStore(profile) : null;
  let image;
  if (assets) {
    try { image = {kind: 'image', ...await assets.put(imageBase64)}; }
    finally { assets.close(); }
    firstMessage.attachments.push(image);
    secondMessage.attachments = [image];
  }
  const chat = {
    id: example.chatId, title: example.chatTitle, titleSource: 'manual', provider: 'codex',
    projectId: example.projectId, createdAt: date, updatedAt: date, permissionMode: 'full',
    sessions: {codex: example.originalSession}, messages: [firstMessage, secondMessage]
  };
  const project = {id: example.projectId, name: 'Survey', folder: workspace, instructions: 'Preserve units.'};
  const schedule = {id: example.scheduleId, name: 'Field report reminder', enabled: true};
  Object.assign(store.state.settings, {permissionMode: 'full', interfaceView: 'advanced', memoryEnabled: true});
  Object.assign(store.state, {conversations: [chat], projects: [project], schedules: [schedule]});
  await store.save();

  const notes = new MemoryStore(profile);
  try { await notes.note(example.note, {id: example.noteId, conversationId: chat.id, createdAt: date}); }
  finally { notes.close(); }
  const tree = new ChatMemoryTree(profile);
  try { await tree.init(); }
  finally { await tree.close(); }
  const archive = new ArchiveStore(profile);
  try { await archive.init(); }
  finally { archive.close(); }

  const skills = await openSkills(profile, store, async () => true);
  const {skill} = await skills.call({
    action: 'create', scope: 'project', name: example.skillName,
    description: 'Review a completed field report.', instructions: example.skillFirst
  }, chat.id);
  await skills.call({action: 'revise', id: skill.id, baseRevision: 1, instructions: example.skillSecond}, chat.id);
  await skills.queue;
  const uploads = {[attachment.uploadId]: {attachment, workspace, text: attachmentBytes.toString('utf8')}};
  const sourcePaths = [
    path.join(profile, 'state.json'), path.join(profile, 'memory/notes.sqlite'),
    path.join(profile, 'shared-skills/library.json'), uploadPath
  ];
  async function saveBackup() {
    try {
      return await createLibraryBackup({
        dataDir: profile, state: store.state, uploads, assets, skills: skills.state,
        folder: backupFolder, version: 'synthetic-recovery'
      });
    } finally {
      assets?.close();
    }
  }
  return {profile, workspace, destination, preexisting, copied, sourcePaths, skillId: skill.id, image, saveBackup};
}

export async function copyBackup(saved, target, {counts} = {}) {
  await cp(saved.path, target, {recursive: true, errorOnExist: true, force: false});
  if (counts) {
    const file = path.join(target, 'manifest.json');
    const manifest = await readJson(file);
    await writeFile(file, JSON.stringify({...manifest, counts}), 'utf8');
  }
  return target;
}

export async function reopenRecoveryFixture(restored, skillId) {
  const store = new Store(restored.profile, {workspace: restored.workspace, journal: true});
  await store.init();
  const chat = store.conversation(example.chatId);
  const notes = new MemoryStore(restored.profile);
  let note;
  try { [note] = await notes.list('Field report reference'); }
  finally { notes.close(); }
  const skills = await openSkills(restored.profile, store);
  let catalog, first, second;
  try {
    catalog = (await skills.call({action: 'catalog'}, chat.id)).skills;
    first = await skills.call({action: 'read', id: skillId, revision: 1}, chat.id);
    second = await skills.call({action: 'read', id: skillId, revision: 2}, chat.id);
  } finally {
    await skills.queue;
  }
  const uploads = new ChatUploads({dataDir: restored.profile});
  await uploads.init();
  const upload = uploads.records[example.uploadId];
  const bytes = await readFile(path.join(upload.workspace, upload.attachment.relativePath));
  return {state: store.state, chat, note, catalog, first, second, upload, bytes};
}
