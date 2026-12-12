/** Priority-ordered prompt budgeting for providers with hard per-message byte limits.
 * Antigravity CLI (1.5.12) silently truncates the tail of a stream-json user message
 * past ~191,581 bytes, which cuts off the current user request appended at the end.
 * Keeping prompts within budget while protecting the tail ensures the user request,
 * attachments, update checkpoints and host tool instructions always arrive intact.
 */
export const ANTIGRAVITY_MAX_CONTENT_BYTES = 160_000;
export const ANTIGRAVITY_PROMPT_BUDGET_BYTES = 156_000;

export function providerPromptByteLimit(provider) {
  return provider === 'antigravity' ? ANTIGRAVITY_PROMPT_BUDGET_BYTES : null;
}

export function utf8Bytes(text) {
  return Buffer.byteLength(String(text || ''), 'utf8');
}

export function sliceUtf8Start(text, maxBytes) {
  const value = String(text || '');
  if (maxBytes <= 0) return '';
  const buf = Buffer.from(value, 'utf8');
  if (buf.length <= maxBytes) return value;
  let end = maxBytes;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString('utf8');
}

export function sliceUtf8End(text, maxBytes) {
  const value = String(text || '');
  if (maxBytes <= 0) return '';
  const buf = Buffer.from(value, 'utf8');
  if (buf.length <= maxBytes) return value;
  let start = buf.length - maxBytes;
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++;
  return buf.subarray(start).toString('utf8');
}

const DATE_PREFIX = /^(\d+\+\d+\|)\((\d{4}-\d{2}-\d{2})\) /;
const PIPE_PREFIX = /^(\d+\+\d+\|)/;

function trimChatTree(prefix, neededBytes, { minTreeBytes = 24_000 } = {}) {
  const open = '<chat>\n', close = '\n</chat>\n';
  const start = prefix.indexOf(open);
  if (start < 0) return null;
  const end = prefix.indexOf(close, start + open.length);
  if (end < 0) return null;
  const body = prefix.slice(start + open.length, end);
  if (!body) return null;
  const lines = body.split('\n');
  if (!lines.length) return null;
  const currentTreeBytes = utf8Bytes(open + body + close);
  const targetTreeBytes = Math.max(minTreeBytes, currentTreeBytes - neededBytes);
  if (targetTreeBytes >= currentTreeBytes) return null;

  let dropped = 0, lastDate = null, keptBytes = currentTreeBytes;
  while (dropped < lines.length && keptBytes > targetTreeBytes) {
    const line = lines[dropped];
    const match = DATE_PREFIX.exec(line);
    if (match) lastDate = match[2];
    keptBytes -= utf8Bytes(line) + 1;
    dropped++;
  }
  if (dropped === 0) return null;

  const retained = lines.slice(dropped);
  if (retained.length && lastDate && !DATE_PREFIX.test(retained[0]) && PIPE_PREFIX.test(retained[0])) {
    retained[0] = retained[0].replace(PIPE_PREFIX, '$1(' + lastDate + ') ');
  }
  const notice = retained.length
    ? '(omitted ' + dropped + ' older <chat> lines to fit provider message limit; use conversation_find or conversation_zoom to inspect them)'
    : '(omitted all ' + dropped + ' <chat> lines to fit provider message limit; use conversation_find or conversation_zoom to inspect them)';
  const nextTree = open + [notice, ...retained].join('\n') + close;
  const nextTreeBytes = utf8Bytes(nextTree);
  if (nextTreeBytes >= currentTreeBytes) return null;
  return {start, end: end + close.length, text: nextTree};
}

function replaceSection(text, startMarker, endMarker, replacement, { keepEndMarker = false } = {}) {
  const start = text.indexOf(startMarker);
  if (start < 0) return null;
  const end = text.indexOf(endMarker, start + startMarker.length);
  if (end < 0) return null;
  const cutEnd = keepEndMarker ? end : end + endMarker.length;
  const removedBytes = utf8Bytes(text.slice(start, cutEnd));
  const nextBytes = utf8Bytes(replacement);
  if (nextBytes >= removedBytes) return null;
  return {start, end: cutEnd, text: replacement};
}

export function boundPromptPreservingTail(head, tail, maxBytes) {
  const headText = String(head || ''), tailText = String(tail || '');
  const combined = headText + tailText;
  if (!maxBytes || utf8Bytes(combined) <= maxBytes) return combined;
  const notice = '\n[Earlier context omitted to stay within the provider message size limit; use conversation_read, conversation_zoom and memory_recall for details.]\n';
  const tailBytes = utf8Bytes(tailText), noticeBytes = utf8Bytes(notice);
  if (tailBytes + noticeBytes >= maxBytes) {
    if (tailBytes <= maxBytes) return tailText;
    const marker = '\nCurrent user request:\n';
    const reqIdx = tailText.lastIndexOf(marker);
    if (reqIdx >= 0) {
      const reqPart = tailText.slice(reqIdx);
      if (utf8Bytes(reqPart) + noticeBytes <= maxBytes) {
        const room = maxBytes - utf8Bytes(reqPart) - noticeBytes;
        return sliceUtf8Start(tailText.slice(0, reqIdx), room) + notice + reqPart;
      }
      return sliceUtf8Start(reqPart, maxBytes);
    }
    return sliceUtf8End(tailText, maxBytes);
  }
  const headRoom = maxBytes - tailBytes - noticeBytes;
  return sliceUtf8Start(headText, headRoom) + notice + tailText;
}

export function boundAntigravityMessage(prompt, suffix = '', maxBytes = ANTIGRAVITY_MAX_CONTENT_BYTES) {
  const promptText = String(prompt || ''), suffixText = String(suffix || '');
  const full = promptText + suffixText;
  if (!maxBytes || utf8Bytes(full) <= maxBytes) return full;
  const marker = '\nCurrent user request:\n';
  const reqIdx = promptText.lastIndexOf(marker);
  if (reqIdx >= 0) {
    const head = promptText.slice(0, reqIdx);
    const tail = promptText.slice(reqIdx) + suffixText;
    return boundPromptPreservingTail(head, tail, maxBytes);
  }
  return boundPromptPreservingTail(promptText, suffixText, maxBytes);
}

// Preserve the span of a measured section across an edit to the prefix.
// A notice inside that section counts with it. An edit that crosses its edge
// attributes the notice to the rest of the prompt.
function moveRange([from, to], {start, end, text}) {
  const offset = text.length - (end - start);
  if (end <= from) {
    return [from + offset, to + offset];
  }
  if (start >= to) {
    return [from, to];
  }
  const nextStart = start < from ? start + text.length : from;
  const nextEnd = end <= to ? to + offset : start;
  return [nextStart, Math.max(nextStart, nextEnd)];
}

/** Fit an assembled turn prompt within the host's provider budget. */
export function fitPromptToBudget({
  prefix = '', recentText = '', rebuildRecent = null, tail = '', maxBytes,
  treeRange = null, sharedRange = null,
} = {}) {
  let currentPrefix = String(prefix || '');
  let currentRecent = String(recentText || '');
  const protectedTail = String(tail || '');
  const tailBytes = utf8Bytes(protectedTail);
  let prefixBytes = utf8Bytes(currentPrefix);
  let recentBytes = utf8Bytes(currentRecent);
  const initialBytes = prefixBytes + recentBytes + tailBytes;
  const trimmedSections = [];
  const excess = () => prefixBytes + recentBytes + tailBytes - maxBytes;
  const finish = (prompt, trimmed, savedBytes) => ({
    prompt, trimmed, trimmedSections, savedBytes,
    retained: {
      treeViewBytes: treeRange ? utf8Bytes(currentPrefix.slice(...treeRange)) : null,
      memoryBytes: sharedRange ? utf8Bytes(currentPrefix.slice(...sharedRange)) : 0,
      recentBytes: trimmedSections.includes('recent-messages-omitted') ? 0 : recentBytes,
    },
  });
  const applyTrim = (edit, section) => {
    if (!edit) {
      return;
    }
    const {start, end, text} = edit;
    currentPrefix = currentPrefix.slice(0, start) + text + currentPrefix.slice(end);
    prefixBytes = utf8Bytes(currentPrefix);
    if (treeRange) {
      treeRange = moveRange(treeRange, edit);
    }
    if (sharedRange) {
      sharedRange = moveRange(sharedRange, edit);
    }
    if (!trimmedSections.includes(section)) {
      trimmedSections.push(section);
    }
  };

  if (!maxBytes || initialBytes <= maxBytes) {
    return finish(currentPrefix + currentRecent + protectedTail, false, 0);
  }

  // Shrink the recent preview first, then trim the oldest tree lines.
  if (excess() > 0 && currentRecent && typeof rebuildRecent === 'function') {
    const targetRecent = Math.max(6000, recentBytes - excess() - 512);
    if (targetRecent < recentBytes) {
      const rebuilt = String(rebuildRecent(targetRecent) || '');
      const rebuiltBytes = utf8Bytes(rebuilt);
      if (rebuiltBytes < recentBytes) {
        currentRecent = rebuilt;
        recentBytes = rebuiltBytes;
        trimmedSections.push('recent-messages');
      }
    }
  }
  if (excess() > 0) {
    applyTrim(trimChatTree(currentPrefix, excess() + 512), 'chat-tree');
  }

  // Shed recoverable archive, ranked notes, keyword recall and the skill catalog.
  if (excess() > 0) {
    applyTrim(replaceSection(
      currentPrefix,
      'Imported saved context.',
      'Full imported conversations are not included in this context.\n',
      'Imported saved context omitted to fit provider message limit; '
        + 'use archive_search and archive_read when relevant.\n',
    ), 'archive-context');
  }
  if (excess() > 0) {
    applyTrim(replaceSection(
      currentPrefix,
      'Shared memory notes matching this request',
      ']\n',
      'Matching shared memory notes omitted to fit provider message limit; '
        + 'use memory_recall when needed.\n',
    ), 'memory-relevant');
  }
  if (excess() > 0) {
    applyTrim(replaceSection(
      currentPrefix,
      'Earlier passages from this chat that mention ',
      '\nWhen useful for the current user task,',
      'Earlier keyword-matched passages omitted to fit provider message limit; '
        + 'use conversation_find when needed.',
      {keepEndMarker: true},
    ), 'chat-recall');
  }
  if (excess() > 0) {
    applyTrim(replaceSection(
      currentPrefix,
      'Exomina skill catalog (',
      ']\n',
      'Exomina skill catalog omitted to fit provider message limit; '
        + 'use skill_library catalog when needed.\n',
    ), 'skill-catalog');
  }

  // Drop the preview and relax the tree's floor if still over budget.
  if (excess() > 0 && currentRecent) {
    currentRecent = 'Recent chat preview omitted to fit provider message limit; '
      + 'use conversation_read for recent messages.\n';
    recentBytes = utf8Bytes(currentRecent);
    trimmedSections.push('recent-messages-omitted');
  }
  if (excess() > 0) {
    applyTrim(trimChatTree(currentPrefix, excess() + 512, {minTreeBytes: 0}), 'chat-tree');
  }

  const prompt = currentPrefix + currentRecent + protectedTail;
  const finalBytes = utf8Bytes(prompt);
  if (finalBytes <= maxBytes) {
    return finish(prompt, true, Math.max(0, initialBytes - finalBytes));
  }

  // The final guard can cut across sections, so this receipt carries only the total.
  const bounded = boundPromptPreservingTail(currentPrefix + currentRecent, protectedTail, maxBytes);
  trimmedSections.push('head-fallback');
  return {
    prompt: bounded, trimmed: true, trimmedSections,
    savedBytes: Math.max(0, initialBytes - utf8Bytes(bounded)),
    retained: null,
  };
}

/** Assemble the text and byte receipt for one provider attempt. */
export function assembleReplyPrompt({
  provider, prefix, recentText, rebuildRecent, statusTail, requestTail,
  promptBlocks, treeViewBytes, treeRange, sharedText, sharedStart,
  attachmentText, originalAttachmentText, tools,
}) {
  const maxBytes = providerPromptByteLimit(provider);
  const tail = statusTail + requestTail;
  const budgeted = maxBytes ? fitPromptToBudget({
    prefix, recentText, rebuildRecent, tail, maxBytes, treeRange,
    sharedRange: sharedText ? [sharedStart, sharedStart + sharedText.length] : null,
  }) : null;
  const prompt = budgeted ? budgeted.prompt : prefix + recentText + tail;
  const blocks = !budgeted?.trimmed && promptBlocks ? [
    ...promptBlocks,
    {
      text: prompt.slice(promptBlocks.reduce((size, block) => size + block.text.length, 0)),
      cache: true,
    },
  ] : undefined;
  const promptBytes = utf8Bytes(prompt);
  const limits = {
    toolsBytes: utf8Bytes(JSON.stringify(tools)),
    ...(maxBytes ? {maxBytes} : {}),
  };
  if (budgeted?.retained === null) {
    return {
      prompt, promptBlocks: blocks, treeViewBytes: null,
      breakdown: {
        ...limits, chatBytes: 0, memoryBytes: 0, attachmentsBytes: 0, systemBytes: 0,
        unclassifiedBytes: promptBytes,
      },
    };
  }
  const retained = budgeted?.retained;
  const effectiveTreeBytes = retained?.treeViewBytes ?? treeViewBytes;
  const chatBytes = (effectiveTreeBytes || 0) + (retained?.recentBytes ?? utf8Bytes(recentText));
  const memoryBytes = retained?.memoryBytes ?? utf8Bytes(sharedText);
  const attachmentsBytes = utf8Bytes(attachmentText) + utf8Bytes(originalAttachmentText);
  const systemBytes = promptBytes - chatBytes - memoryBytes - attachmentsBytes;
  return {
    prompt, promptBlocks: blocks, treeViewBytes: effectiveTreeBytes,
    breakdown: {chatBytes, memoryBytes, attachmentsBytes, systemBytes, ...limits},
  };
}
