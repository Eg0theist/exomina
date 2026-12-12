// Next-prompt prediction without an extra request: the replying model appends one
// hidden line, the host strips it from the stored reply and the composer offers it.
const OPEN = '<next-prompt>', CLOSE = '</next-prompt>';
const MAX = 240;

export const nextPromptInstructions = `If, after your final answer, there is an obvious next request the user is likely to make, end the reply with one extra line exactly like ${OPEN}request${CLOSE}. Write the request as the user would type it: their language, their phrasing, imperative, under 120 characters, no quotes. Make it the single most likely next step and make it specific: name the actual thing it concerns (the feature, file, chapter, person or result), never a generic "continue", "improve it" or "what's next". Only suggest a step that is still outstanding after your reply: never one the user already asked for, approved or did earlier in this conversation, and never one your own reply just completed. Do not suggest installing, applying, restarting or retrying something unless the user has not yet been asked to and it is certain to be pending. Omit the line when the next step is unclear, when you asked the user a question, or when the task is finished with nothing natural to follow; no suggestion is better than a doubtful one. Exomina hides this line and offers it as an optional suggestion; never mention it.\n`;

const clean = value => {
  const line = String(value || '').replace(/\s+/g, ' ').trim().replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, '').trim();
  return line && line.length <= MAX && !line.includes(OPEN) ? line : '';
};

const WORDS = /[\p{L}\p{N}]{3,}/gu;

/** True when the suggestion mostly repeats something the user already said recently. */
export function repeatsUserRequest(suggestion, userTexts) {
  const words = String(suggestion || '').toLowerCase().match(WORDS);
  const wanted = [...new Set(words)];
  if (!wanted.length) {
    return false;
  }
  const required = Math.ceil(wanted.length * 0.75);
  return userTexts.some(text => {
    const comparable = String(text || '').toLowerCase();
    const possible = wanted.filter(word => comparable.includes(word));
    if (possible.length < required) {
      return false;
    }
    const said = new Set(comparable.match(WORDS));
    let shared = 0;
    for (const word of possible) {
      if (said.has(word) && ++shared >= required) {
        return true;
      }
    }
    return false;
  });
}

// Only a column-zero terminal record can be metadata. Be conservative around
// fenced examples, including unclosed fences. This is not a full Markdown parser.
function terminalLine(value) {
  const end = value.trimEnd().length;
  const start = value.lastIndexOf('\n', end - 1) + 1;
  const prefixEnd = Math.min(end, start + OPEN.length);
  if (value[start] !== '<' || !OPEN.startsWith(value.slice(start, prefixEnd))) {
    return null;
  }
  const line = value.slice(start, end);
  let fence = null;
  for (const previous of value.slice(0, start).split('\n')) {
    const match = previous.match(/^[ \t]*(`{3,}|~{3,})(.*)\r?$/);
    if (!match) continue;
    const delimiter = match[1];
    if (!fence) fence = { char: delimiter[0], length: delimiter.length };
    else if (delimiter[0] === fence.char && delimiter.length >= fence.length && !match[2].trim()) fence = null;
  }
  return fence ? null : { start, line };
}

function completeSuggestion(line) {
  if (!line.startsWith(OPEN) || !line.endsWith(CLOSE)) return '';
  const body = line.slice(OPEN.length, -CLOSE.length);
  // Angle brackets would admit nested/extra records or malformed closing tags.
  if (/[<>\r\n]/.test(body)) return '';
  return clean(body);
}

/** Hide plausible prefixes only for an actively streaming assistant reply. */
export function stripNextPrompt(text) {
  const value = String(text ?? '');
  const candidate = terminalLine(value);
  if (!candidate) return value;
  const { start, line } = candidate;
  if (completeSuggestion(line) || OPEN.startsWith(line)) {
    return value.slice(0, start).trimEnd();
  }
  const body = line.slice(OPEN.length);
  const closingAt = body.indexOf('<');
  const request = closingAt < 0 ? body : body.slice(0, closingAt);
  const closing = closingAt < 0 ? '' : body.slice(closingAt);
  // A finished but invalid record must reappear, even before the turn ends.
  if (/[>\r\n]/.test(request) || (closing && (!CLOSE.startsWith(closing) || closing === CLOSE))) return value;
  const normalized = request.replace(/\s+/g, ' ').trim().replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, '').trim();
  return normalized.length <= MAX ? value.slice(0, start).trimEnd() : value;
}

/** Finalization never removes an incomplete, invalid or nonterminal record. */
export function extractNextPrompt(text) {
  const value = String(text ?? '');
  const candidate = terminalLine(value);
  const suggestion = candidate ? completeSuggestion(candidate.line) : '';
  return suggestion ? { text: value.slice(0, candidate.start).trimEnd(), suggestion } : { text: value, suggestion: '' };
}

/** Appends a host-generated notice after a model reply without burying a
 * trailing <next-prompt> metadata line underneath it. */
export function appendHostNotice(result, notice) {
  const footer = String(notice || '').trim();
  if (!footer) return result;
  const existing = Array.isArray(result?.hostNotices) ? result.hostNotices : [];
  let modelText, nextPrompt;
  if (existing.length) {
    modelText = typeof result.modelText === 'string' ? result.modelText : '';
    nextPrompt = typeof result.nextPrompt === 'string' ? result.nextPrompt : '';
  } else {
    const split = extractNextPrompt(result?.text ?? '');
    modelText = split.text;
    nextPrompt = typeof result?.nextPrompt === 'string' && result.nextPrompt ? result.nextPrompt : split.suggestion;
  }
  const hostNotices = [...existing, footer];
  const body = modelText.trim() ? modelText : '';
  return {
    ...result,
    text: [body, ...hostNotices].filter(Boolean).join('\n\n'),
    modelText,
    hostNotices,
    ...(nextPrompt ? { nextPrompt } : {}),
  };
}

/** Finishes a run's timeline, strips a trailing <next-prompt> record once before
 * host notices are appended, and returns the extracted suggestion (if any). */
export function finalizeReply(activity, message, result) {
  const notices = Array.isArray(result?.hostNotices) ? result.hostNotices.filter(Boolean) : [];
  const modelText = notices.length ? String(result?.modelText ?? '') : result?.text;
  const alreadyExtracted = notices.length > 0 && Boolean(modelText.trim());
  activity.finish(modelText);
  const sealedOnly = Boolean(activity.sealed && message.content.length === activity.kept);
  let body = String(message.content ?? '');
  let suggestion = typeof result?.nextPrompt === 'string' ? result.nextPrompt : '';
  if (!alreadyExtracted && !sealedOnly) {
    const split = extractNextPrompt(body);
    body = split.text;
    if (split.suggestion) suggestion = split.suggestion;
  }
  message.content = notices.length ? [body.trim() ? body : '', ...notices].filter(Boolean).join('\n\n') : body;
  if (result && typeof result.text === 'string' && !notices.length) {
    result.text = extractNextPrompt(result.text).text;
  }
  return suggestion;
}
