export const WORKSPACE_SELECTION_BYTES = 64 * 1024;
// In-process transport metadata, absent from the model's JSON arguments.
export const WORKSPACE_INLINE_BYTES = Symbol('workspaceInlineBytes');

export function workspaceTextResult(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return {content: [{type: 'text', text}]};
}

// Page builders must count the same escaping and envelope as the dispatcher.
export function workspaceTextResultBytes(value) {
  return Buffer.byteLength(JSON.stringify(workspaceTextResult(value)));
}

export function workspaceTextResultFits(value, inlineBytes) {
  if (inlineBytes === undefined) {
    return workspaceTextResultBytes(value) <= WORKSPACE_SELECTION_BYTES;
  }
  // Gemini counts the delivered text, including its JSON escapes and cursor.
  return Buffer.byteLength(workspaceTextResult(value).content[0].text) <= inlineBytes;
}

export function fitWorkspaceTextPage(text, offset, limit, page, {fail = Error, inlineBytes} = {}) {
  const splitsPair = at => {
    const before = text.charCodeAt(at - 1);
    const after = text.charCodeAt(at);
    return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
  };
  if (splitsPair(offset)) {
    throw fail('The text offset splits a Unicode character. Use nextOffset.');
  }

  const setEnd = candidate => {
    const end = splitsPair(candidate) ? candidate - 1 : candidate;
    page.text = text.slice(offset, end);
    page.nextOffset = end < text.length ? end : null;
  };
  const maxEnd = Math.min(text.length, offset + limit);
  setEnd(maxEnd);
  if (page.nextOffset === offset) {
    throw fail('Use a limit of at least 2 UTF-16 units to read this character.');
  }
  if (workspaceTextResultFits(page, inlineBytes)) {
    return page;
  }

  // The EOF candidate was checked above. Shorter prefixes have a numeric
  // cursor and their serialized sizes grow only at whole-character boundaries.
  let left = offset, right = maxEnd - 1;
  while (left < right) {
    const middle = Math.ceil((left + right) / 2);
    setEnd(middle);
    if (workspaceTextResultFits(page, inlineBytes)) {
      left = middle;
    } else {
      right = middle - 1;
    }
  }
  setEnd(left);
  if (!page.text) {
    const limitLabel = inlineBytes === undefined ? '64 KiB' : inlineBytes + '-byte inline';
    throw fail('Text metadata leaves no room to read within the ' + limitLabel + ' response limit.');
  }
  return page;
}
