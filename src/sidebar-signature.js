/** Fields ChatSidebar reads from a chat to sort, scope, pin, window and render rows:
 * id, title, archived, pinned, pinnedOrder, updatedAt (compareChats), startedBy.name (icon),
 * private (library revision). Message text is deliberately excluded: streaming changes it constantly. */
export function chatSidebarSignature(chat) {
  return JSON.stringify([chat.id, chat.title ?? null, !!chat.archived, !!chat.pinned, chat.pinnedOrder ?? null, chat.updatedAt ?? null, chat.startedBy?.name ?? null, chat.private ?? null]);
}

/** Signature of the whole list, order-sensitive. */
export function sidebarSignature(conversations) {
  let out = '';
  for (const chat of conversations) out += chatSidebarSignature(chat) + '\n';
  return out;
}
