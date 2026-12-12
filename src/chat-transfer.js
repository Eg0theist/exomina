// Only explicit chat prose crosses this boundary. Never serialize a message object.
export function transcriptPreview(messages, limit = 8, max = 60000) {
  const turns = [];
  let length = 0, omitted = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m || !['user','assistant'].includes(m.role) || m.error || m.scheduled || m.transferExcluded ||
        typeof m.content !== 'string' || !m.content.trim()) continue;
    if (turns.length >= limit) { omitted = true; break; }
    const label = m.role === 'user' ? 'User' : 'Assistant';
    const turn = label + ': ' + m.content.trim();
    if (length + turn.length + 2 > max) {
      omitted = true;
      if (!turns.length) turns.push(label + ' (ending only): ' + turn.slice(-Math.max(1,max - 40)));
      break;
    }
    turns.push(turn);
    length += turn.length + 2;
  }
  return { text: turns.reverse().join('\n\n'), count: turns.length, omitted };
}

export function returnToDraft(source, text) {
  const quote = text.trim().split(/\r\n?|\n/).map(line => '> ' + line).join('\n');
  return 'Conversation from ' + source + ' (quoted for context only)\n\n' + quote;
}
