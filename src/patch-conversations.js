/** Pure reducer behind App's patchChat. Returns `previous` itself when no chat object changed,
 * so React skips the re-render. `finish(next)` post-processes a changed chat (e.g. compaction). */
export function patchConversations(previous, id, update, finish = chat => chat) {
  const list = previous.conversations;
  let changed = false;
  const conversations = list.map(item => {
    if (item.id !== id) return item;
    const base = update(item);
    const finished = finish(base);
    // A chat kept only as a summary gets an identical summary back for every streamed chunk. Keep the one already held.
    const next = finished !== item && sameSummary(item, finished) ? item : finished;
    if (next !== item) changed = true;
    return next;
  });
  return changed ? { ...previous, conversations } : previous;
}

/** Two unloaded chat summaries that say the same thing: identical fields, and no messages held by either. */
export function sameSummary(a, b) {
  if (!a || !b || a.messagesLoaded !== false || b.messagesLoaded !== false) return false;
  if (!Array.isArray(a.messages) || !Array.isArray(b.messages) || a.messages.length || b.messages.length) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => key === 'messages' || Object.is(a[key], b[key]));
}

/** Same own keys with identical values (Object.is). */
export function shallowSame(a, b) {
  if (a === b) return true;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.is(a[key], b[key]));
}
