import { extractNextPrompt } from './next-prompt.mjs';

// Streamed blocks and a provider's final text can differ only in paragraph spacing.
const flat = value => value.replace(/\s+/g, ' ').trim();

/** The model's own part of a completed result, without its next-prompt record. */
const latestPart = (result, notices) => extractNextPrompt(notices.length ? String(result.modelText ?? '') : String(result.text || '')).text.trim();

/** The sealed reply, plus the latest completed part unless it was streamed last into it. */
function sealedReply(sealed, latest, notices) {
  const body = !latest || flat(sealed).endsWith(flat(latest)) ? sealed : sealed + '\n\n' + latest;
  return [body, ...notices].join('\n\n');
}

/** Keep the provider's final answer before starting another turn. */
export function sealCompletedReply({message, activity, completedResult}) {
  // The live stream may contain only part of the final answer.
  const text = completedResult.modelText ?? completedResult.text;
  if (typeof text === 'string' && text.trim()) {
    const sealed = message.content.slice(0, activity.kept);
    message.content = sealed ? sealed + '\n\n' + text.trimStart() : text;
  }
  activity.seal();
}

/** A failed later continuation must not replace a successfully completed reply. */
export function finishRunFailure(run, error) {
  const { message, activity, completedResult } = run;
  if (completedResult) {
    const notices = Array.isArray(completedResult.hostNotices) ? completedResult.hostNotices.filter(Boolean) : [];
    const clean = notices.length ? String(completedResult.text || '') : extractNextPrompt(completedResult.text || '').text;
    const latest = latestPart(completedResult, notices);
    // Unsealed text is the failed continuation's narration, unless it is the completed
    // answer itself: the failure then came before Exomina sealed it into the reply.
    const open = extractNextPrompt(message.content.slice(activity.kept)).text;
    if (!latest || flat(open) !== flat(latest)) activity.cut();
    // A host continuation sealed the finished answer, and any continuation completed
    // before it, into the reply. The completed result holds only the latest part.
    const sealed = activity.sealed ? message.content.slice(0, activity.kept).trim() : '';
    activity.finish(clean, { failed: true });
    message.content = sealed ? sealedReply(sealed, latest, notices) : clean;
    message.continuationError = error;
    delete message.error;
  } else {
    activity.finish(null, { failed: true });
    message.error = error;
    if (!message.content) message.content = error;
  }
}
