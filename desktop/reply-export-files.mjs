import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { createReplyExport } from './reply-export.mjs';
import { publishReplyExport } from './reply-export-publication.mjs';

/** Invoked by the user's Save reply control, with a native file chooser. */
export async function saveReplyExport(input, { chooseFile, excludePrivate, publishFile = publishReplyExport }) {
  const value = createReplyExport(input), extension = input.format;
  const result = await chooseFile({ title: 'Save reply', defaultPath: value.filename, properties: ['showOverwriteConfirmation'], filters: [{ name: { docx: 'Word document', xlsx: 'Excel workbook', md: 'Markdown', txt: 'Plain text' }[extension], extensions: [extension] }] });
  if (result.canceled) return { path: null };
  if (typeof result.filePath !== 'string' || !path.isAbsolute(result.filePath)) throw Error('Choose an absolute destination for the file.');
  const appended = path.extname(result.filePath).toLowerCase() !== '.' + extension;
  const requested = appended ? result.filePath + '.' + extension : result.filePath;
  if (/[<>:"|?*\u0000-\u001f]/.test(path.basename(requested))) throw Error('Choose a regular filename without reserved characters.');
  const parent = await realpath(path.dirname(requested)), target = path.join(parent, path.basename(requested));
  await excludePrivate(parent); await excludePrivate(target);
  const existing = await lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
  if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw Error('Choose a regular file destination, not a link or folder.');
  if (existing && appended) throw Error('The completed filename already exists. Choose that full filename in Save reply so the file chooser can confirm its replacement.');
  // Keep this classification through publication: a name created after an
  // absent check must not silently turn a new save into a replacement.
  return publishFile({target,bytes:value.bytes,replace:Boolean(existing)});
}
