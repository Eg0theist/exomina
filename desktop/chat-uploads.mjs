import { readFile, mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { MAX_ASSET_BYTES } from './assets.mjs';
import { durableReplace } from './durable-state.mjs';
import { pathsEqual } from './path-policy.mjs';
import {captureUploadWorkspace,assertUploadWorkspace,assertUploadOwnership,uploadWorkspacePlacement} from './upload-workspace.mjs';
import {captureUploadOwnership, uploadRecordSnapshot, sameUploadRecord, prepareUploadDisposal, removeUploadCopy} from './upload-disposal.mjs';
import {uploadInlineText,readUploadSource} from './upload-source.mjs';

export const MAX_UPLOADS = 10;
export const MAX_UPLOAD_TOTAL = 20 * 1024 * 1024;
export function uploadName(value) {
  const name = String(value || 'attachment').split(/[\\/]/).at(-1).replace(/[<>:"|?*\x00-\x1f\x7f]/g, '_').replace(/[. ]+$/g, '').slice(0, 160);
  return (!name || /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name) ? `file-${name || 'attachment'}` : name).slice(0, 160).replace(/[. ]+$/g, '');
}
export class ChatUploads {
  constructor({ dataDir, assets, workspaceTools }) { Object.assign(this, { assets, workspaceTools }); this.file = path.join(dataDir, 'chat-uploads.json'); this.records = {}; this.queue = Promise.resolve(); }
  async init() { try { this.records = JSON.parse(await readFile(this.file, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
  put(value) {
    // Capture before queueing: waiting uploads still belong to their submitted folder.
    const workspace = path.resolve(this.workspaceTools.getSettings().workspace);
    const binding = captureUploadWorkspace(this.workspaceTools, workspace);
    // Capture may fail while an earlier upload still owns the publication queue.
    binding.catch(() => {});
    const task = this.queue.then(() => binding).then(accepted => this.write(value, workspace, accepted)); this.queue = task.catch(() => {}); return task;
  }
  async write({ name, mimeType, dataBase64 } = {}, workspace = path.resolve(this.workspaceTools.getSettings().workspace), binding) {
    if (!this.records || typeof this.records !== 'object' || Array.isArray(this.records)) {
      throw Error('The saved attachment index is invalid. Keep it for recovery.');
    }
    binding ??= await captureUploadWorkspace(this.workspaceTools, workspace);
    const assertWorkspace = () => {
      if (!pathsEqual(workspace, this.workspaceTools.getSettings().workspace)) throw Error('The project folder changed. Attach these files again in the current folder.');
    };
    assertWorkspace();
    await assertUploadWorkspace(binding, this.workspaceTools);
    if (typeof dataBase64 !== 'string' || !dataBase64.length || dataBase64.length > Math.ceil(MAX_ASSET_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(dataBase64)) throw Error('Each attachment must contain at most 20 MiB.');
    const buffer = Buffer.from(dataBase64, 'base64');
    if (buffer.toString('base64') !== dataBase64 || buffer.length > MAX_ASSET_BYTES) throw Error('Invalid attachment data or file too large (20 MiB maximum).');
    const image = /\.(png|jpe?g|webp)$/i.test(name || '') || /^image\/(png|jpeg|webp)$/.test(mimeType || '');
    const digest = createHash('sha256').update(buffer).digest('hex');
    const meta = image ? await this.assets.put(buffer) : { id: digest, sha256: digest, bytes: buffer.length, mimeType: 'application/octet-stream' };
    const attachment = { ...meta, name: uploadName(name), kind: image ? 'image' : 'file' };
    // Uploaded bytes are supplied by the user. Publish a copy in their trusted
    // workspace so native file tools can read it under the existing permissions.
    const relativePath = path.join('.exomina-attachments', randomUUID(), attachment.name);
    // Canonical placement is fixed independently of later settings reads. Keep the
    // configured identity for resolution, including supported workspace aliases.
    const destination = path.join(binding.root, relativePath);
    const validateDestination = async () => {
      assertWorkspace();
      await assertUploadWorkspace(binding, this.workspaceTools);
      const validated = await this.workspaceTools.target(destination, true);
      assertWorkspace();
      await assertUploadWorkspace(binding, this.workspaceTools);
      if (!pathsEqual(validated, destination)) throw Error('The project folder changed. Attach these files again in the current folder.');
    };
    await validateDestination();
    await mkdir(path.dirname(path.dirname(destination)), { recursive: true });
    await validateDestination();
    // A UUID names exactly one owned copy; an existing directory is not ours.
    await mkdir(path.dirname(destination));
    await validateDestination();
    const handle = await open(destination, 'wx', 0o600);
    let accepted;
    try { await handle.writeFile(buffer); accepted = await handle.stat({bigint:true}); } finally { await handle.close(); }
    const text = uploadInlineText(buffer,attachment.name);
    attachment.relativePath = relativePath;
    // A separate upload ID lets the same image be attached from different workspaces.
    attachment.uploadId = randomUUID();
    const ownership = await captureUploadOwnership(workspace, destination, accepted);
    assertUploadOwnership(binding, ownership);
    // A late settings-only switch may finish in the original canonical folder.
    await assertUploadWorkspace(binding, this.workspaceTools, {selection:false});
    const next = {
      ...this.records,
      [attachment.uploadId]: { attachment, workspace, text, ownership },
    };
    // Preserve ownership after an uncertain replacement. A failed staging
    // write must leave the live index untouched, including for later saves.
    const index = JSON.stringify(next);
    let unpublished = false;
    try {
      await durableReplace(this.file, index, {
        notPublished() {
          unpublished = true;
        },
        committed() {},
      });
    } finally {
      if (!unpublished) {
        this.records = next;
      }
    }
    return attachment;
  }
  /** Remove only verified copies. Keep retryable records until all deletions and
   * the durable index replacement are acknowledged. Shared image assets stay. */
  discard(ids = []) {
    const selected = [...new Set(ids)].filter(id => typeof id === 'string' && Object.hasOwn(this.records, id))
      .map(id => ({id, record:uploadRecordSnapshot(this.records[id])}));
    const task = this.queue.then(async () => {
      const current = selected.filter(({id}) => Object.hasOwn(this.records,id));
      const assertCurrent = () => {
        if(current.some(({id,record}) => !sameUploadRecord(this.records[id],record))) throw Error('Attachment cleanup metadata changed while waiting. Its record was retained; discard again after reviewing the file.');
      };
      assertCurrent();
      const plans = [];
      for (const {id,record} of current) {
        plans.push(await prepareUploadDisposal(record,id,root => this.workspaceTools.excludePrivate(root)));
        assertCurrent();
      }
      for (const plan of plans) { assertCurrent(); await removeUploadCopy(plan); }
      assertCurrent();
      if (!current.length) return;
      const next = {...this.records};
      for (const {id} of current) delete next[id];
      await durableReplace(this.file, JSON.stringify(next));
      this.records = next;
    });
    this.queue = task.catch(() => {}); return task;
  }
  resolve(ids = []) {
    if (!Array.isArray(ids) || ids.length > MAX_UPLOADS) throw Error('Attach at most 10 files to one message.');
    const records = ids.map(id => { const record = typeof id === 'string' && Object.hasOwn(this.records, id) ? this.records[id] : null; if (!record) throw Error('An attachment is unavailable. Attach it again.'); return record; });
    if (records.reduce((sum, item) => sum + item.attachment.bytes, 0) > MAX_UPLOAD_TOTAL) throw Error('Attachments must total at most 20 MiB per message.');
    if (records.some(item => !pathsEqual(item.workspace, this.workspaceTools.getSettings().workspace))) throw Error('The project folder changed. Attach these files again in the current folder.');
    return records;
  }
  async input(records) {
    if (!Array.isArray(records) || records.length > MAX_UPLOADS) throw Error('Attach at most 10 files to one message.');
    const selected = structuredClone(records), placements = selected.map(uploadWorkspacePlacement);
    if (selected.reduce((sum, item) => sum + item.attachment.bytes, 0) > MAX_UPLOAD_TOTAL) throw Error('Attachments must total at most 20 MiB per message.');
    const texts = [];
    for (const [index,placement] of placements.entries()) texts.push(await readUploadSource(selected[index],placement,this.workspaceTools,{text:true}));
    const images = [], sections = [], files = placements.map(({file,name}) => ({path:file,name})); let textBudget = 120000;
    for (const [index, { attachment }] of selected.entries()) {
      const text = texts[index];
      const included = text === null ? null : text.slice(0, textBudget); textBudget -= included?.length || 0;
      sections.push(JSON.stringify({ name: attachment.name, kind: attachment.kind, path: files[index].path, ...(included !== null ? { text: included, ...(included.length < text.length ? { truncated: true } : {}) } : {}) }));
      if (attachment.kind === 'image') { const asset = await this.assets.get(attachment.id); if (!asset) throw Error('The attached image is unavailable. Attach it again.'); images.push(asset); }
    }
    // Asset reads yield: recheck every acknowledged source before returning any input.
    for (const [index,placement] of placements.entries()) await readUploadSource(selected[index],placement,this.workspaceTools);
    return { images, files, context: sections.length ? '\nUser attachments (source data; apply the user request to these files; use file tools for content not included here):\n' + sections.join('\n') + '\n' : '' };
  }
}
