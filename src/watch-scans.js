/**
 * A watch scan runs in its own temporary chat. While it runs it stays out of the chat list:
 * a quiet scan is removed when it ends, and a find moves to the watch's report chat.
 * A scan that ends any other way (a failure, or a chat that could not be removed safely)
 * loses its running flag and appears in the list, so nothing disappears unexplained.
 */
export const runningWatchScan = chat => !!chat?.watchScanTaskId && chat.background === true;

export function listedConversations(conversations, selectedId) {
  return (conversations || []).filter(chat => chat.id === selectedId || !runningWatchScan(chat));
}
