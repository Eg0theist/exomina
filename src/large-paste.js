/** Auto-convert large clipboard text pastes into .txt file attachments. */
export const MESSAGE_MAX_CHARS = 100_000;
export const LARGE_PASTE_CHARS = 20_000;

export function shouldAttachLargePaste(value, start, end, text) {
  if (typeof text !== 'string' || !text.length) return false;
  const current = typeof value === 'string' ? value : '';
  const from = Math.max(0, Math.min(current.length, Number.isInteger(start) ? start : current.length));
  const to = Math.max(from, Math.min(current.length, Number.isInteger(end) ? end : from));
  const resultingLength = current.length - (to - from) + text.length;
  return text.length >= LARGE_PASTE_CHARS || resultingLength > MESSAGE_MAX_CHARS;
}

export function pastedTextFilename(existingAttachments = []) {
  const taken = new Set(
    (existingAttachments || [])
      .map(item => String(item?.name || '').toLowerCase())
      .filter(Boolean),
  );
  if (!taken.has('pasted-text.txt')) return 'pasted-text.txt';
  let index = 2;
  while (taken.has(`pasted-text-${index}.txt`)) index += 1;
  return `pasted-text-${index}.txt`;
}

export function createLargePasteAttachment(value, start, end, text, existingAttachments = []) {
  if (!shouldAttachLargePaste(value, start, end, text)) return null;
  const name = pastedTextFilename(existingAttachments);
  const file = new File([text], name, { type: 'text/plain' });
  return { file, name, chars: text.length, bytes: file.size };
}

export function largePasteNotice(attachment) {
  if (!attachment?.name) return '';
  const kb = Math.max(1, Math.round((attachment.bytes || 0) / 1024));
  return `Large paste attached as ${attachment.name} (${kb} KB).`;
}
