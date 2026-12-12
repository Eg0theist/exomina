// Topics for a long chat: an AI splits the chat into stretches of consecutive requests, names each
// stretch and files it under a recurring topic. The user can rename, move, merge and pin; those
// edits are kept, and later AI passes only title requests that came after the last covered one.
//
// Stored on the chat as `outline`:
//   {v, sections:[{id,start,title,topic,edited?}], topics:[{id,label,pinned?,edited?}], through, updatedAt}
// `start` and `through` are message ids of the user's requests, so they survive display changes.
import {randomUUID} from 'node:crypto';

export const OUTLINE_VERSION = 1;
export const BATCH = 40;
const PROMPT_LIMIT = 19000;
const TITLE_MAX = 60, TOPIC_MAX = 32, MAX_TOPICS = 24;

const oneLine = (value, max) => {
  let text = String(value || '').replace(/```[\s\S]*?```/g, ' ').replace(/`([^`\n]*)`/g, '$1').replace(/https?:\/\/\S+/g, '[link]')
    .replace(/^\s*>.*$/gm, ' ').replace(/[#*_]+/g, '').replace(/\s+/g, ' ').trim();
  if (text.length > max) text = text.slice(0, max - 1).replace(/\s+\S*$/, '') + '…';
  return text;
};
const clip = (value, max) => { const text = String(value || '').replace(/\s+/g, ' ').trim(); return text.length > max ? text.slice(0, max - 1).replace(/\s+\S*$/, '') + '…' : text; };
const cleanLabel = (value, max) => clip(String(value || '').replace(/^["'“”„«»*#`\s]+|["'“”„«»*`.。\s]+$/gu, '').replace(/[\r\n\t]/g, ' '), max);
const day = value => { const date = value ? new Date(value) : null; return date && !Number.isNaN(date.getTime()) ? date.toISOString().slice(0, 10) : ''; };

/** The user's requests in order, each with a hint of what the reply was about. */
export function requestsOf(chat) {
  const messages = Array.isArray(chat?.messages) ? chat.messages : [], out = [];
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (message?.role !== 'user' || typeof message.id !== 'string') continue;
    let reply = '';
    for (let next = index + 1; next < messages.length && messages[next]?.role !== 'user'; next++) {
      const content = String(messages[next]?.content || '');
      if (messages[next]?.role !== 'assistant' || !content.trim()) continue;
      const heads = [...content.replace(/```[\s\S]*?```/g, ' ').matchAll(/^\s{0,3}#{1,4}\s+(.+?)\s*$/gm)].map(match => match[1].replace(/[*_`]/g, '').trim());
      // Report scaffolding ("Verified", "Not tested") names the report, not its subject.
      const named = heads.filter(head => !/^(?:not\s+)?(?:verified|tested|checked|covered|built|done)\b|^(?:what changed|status|summary|next steps?|to use (?:it|them)|why)$/i.test(head));
      reply = named.length ? named.slice(0, 4).join(' · ') : oneLine(content, 120);
      break;
    }
    const text = message.scheduled ? `[scheduled task: ${message.scheduled.name || 'task'}] ${message.content || ''}` : message.content;
    out.push({n: out.length + 1, id: message.id, at: message.createdAt || '', text: oneLine(text, 170) || '(attachment only)', reply: clip(reply, 120)});
  }
  return out;
}

export function emptyOutline() { return {v: OUTLINE_VERSION, sections: [], topics: [], through: null, updatedAt: null}; }

/** A stored outline reduced to what is valid for this chat; unknown requests and topics are dropped. */
export function normalizeOutline(raw, requests) {
  const outline = emptyOutline();
  if (!raw || typeof raw !== 'object' || raw.v !== OUTLINE_VERSION) return outline;
  const order = new Map(requests.map((request, index) => [request.id, index]));
  const topics = Array.isArray(raw.topics) ? raw.topics : [];
  const seen = new Set();
  for (const topic of topics) {
    if (!topic || typeof topic.id !== 'string' || seen.has(topic.id)) continue;
    const label = cleanLabel(topic.label, TOPIC_MAX);
    if (!label) continue;
    seen.add(topic.id);
    outline.topics.push({id: topic.id, label, ...(topic.pinned ? {pinned: true} : {}), ...(topic.edited ? {edited: true} : {})});
  }
  const used = new Set();
  outline.sections = (Array.isArray(raw.sections) ? raw.sections : [])
    .filter(section => section && order.has(section.start) && typeof section.id === 'string')
    .sort((a, b) => order.get(a.start) - order.get(b.start))
    .filter(section => { if (used.has(section.start)) return false; used.add(section.start); return true; })
    .map(section => ({id: section.id, start: section.start, title: cleanLabel(section.title, TITLE_MAX) || 'Untitled', topic: seen.has(section.topic) ? section.topic : null, ...(section.edited ? {edited: true} : {})}));
  // The first covered request always opens a section.
  if (outline.sections.length && order.get(outline.sections[0].start) !== 0) outline.sections[0].start = requests[0].id;
  outline.through = order.has(raw.through) ? raw.through : outline.sections.length ? outline.sections.at(-1).start : null;
  if (outline.through && outline.sections.length && order.get(outline.through) < order.get(outline.sections.at(-1).start)) outline.through = outline.sections.at(-1).start;
  outline.updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : null;
  // Topics no section uses stay only when the user named or pinned them.
  const inUse = new Set(outline.sections.map(section => section.topic));
  outline.topics = outline.topics.filter(topic => inUse.has(topic.id) || topic.pinned || topic.edited);
  return outline;
}

/** Requests after the last one the outline covers. */
export function pendingRequests(outline, requests) {
  if (!outline.through) return requests;
  const at = requests.findIndex(request => request.id === outline.through);
  return at < 0 ? requests : requests.slice(at + 1);
}

/** Summaries overlapping the batch, as "R4–R19: text". Anchors map request ids to chat-memory positions. */
export function batchSummaries(batch, {entries = [], anchors = new Map(), requests = []} = {}, budget = 6000) {
  if (!entries.length || !anchors.size) return [];
  const positions = requests.map(request => anchors.get(request.id)).map((value, index) => ({value, n: requests[index].n})).filter(item => Number.isSafeInteger(item.value));
  if (!positions.length) return [];
  const first = anchors.get(batch[0].id), lastIndex = requests.findIndex(request => request.id === batch.at(-1).id);
  const after = requests.slice(lastIndex + 1).map(request => anchors.get(request.id)).find(Number.isSafeInteger);
  if (!Number.isSafeInteger(first)) return [];
  const end = Number.isSafeInteger(after) ? after : Infinity;
  const label = (from, to) => {
    const inside = positions.filter(item => item.value >= from && item.value < to);
    if (!inside.length) return '';
    const a = inside[0].n, b = inside.at(-1).n;
    return a === b ? `R${a}` : `R${a}–R${b}`;
  };
  const out = [];
  let used = 0;
  for (const entry of entries) {
    if (!(entry.count > 1) || typeof entry.text !== 'string' || /^\[Summary pending/.test(entry.text)) continue;
    if (entry.id + entry.count <= first || entry.id >= end) continue;
    const span = label(entry.id, entry.id + entry.count);
    if (!span) continue;
    const line = `${span}: ${clip(entry.text.replace(/\[\+\d[\d,]* tool steps\]/g, ''), 520)}`;
    if (used + line.length > budget) break;
    out.push(line); used += line.length + 1;
  }
  return out;
}

function topicContext(topics, budget) {
  const heading = 'Existing topics:\n';
  if (!topics.length) {
    return heading + '(none yet)\n\n';
  }

  const omitted = '(Additional topics omitted to fit the prompt.)\n';
  const lines = [];
  let remaining = budget - heading.length - 1;
  for (const topic of topics) {
    const annotation = topic.pinned ? ' (pinned by the user)'
      : topic.edited ? ' (named by the user)' : '';
    const line = '- ' + topic.label + annotation + '\n';
    if (line.length > remaining) {
      break;
    }
    lines.push(line);
    remaining -= line.length;
  }
  if (lines.length < topics.length) {
    while (lines.length && remaining < omitted.length) {
      remaining += lines.pop().length;
    }
    lines.push(omitted);
  }
  return heading + lines.join('') + '\n';
}

export function batchPrompt({
  title = '', batch, summaries = [], topics = [], previous = null, final = true,
}) {
  const head = `You are building a table of contents for one long chat between a user and an AI assistant${title ? `, titled "${clip(title, 80)}"` : ''}.\n`
    + 'Split the numbered user requests below into sections: runs of consecutive requests about the same piece of work. '
    + 'A section usually spans 2 to 12 requests; start a new section only when the subject clearly changes. '
    + 'Give each section a specific title of 2 to 6 words naming the thing worked on (for example "Sidebar search merge", "Updater during R&D runs"), '
    + 'not the activity alone ("Fixes", "More changes", "Follow-up"). Write titles in the language the user writes in.\n'
    + 'File each section under one topic: a recurring area of the chat, 1 to 3 words, that a reader would look for (for example "Sidebar", "Updater", "Themes", "Sign-in"). '
    + 'The topic must plainly describe the section: reuse an existing topic, spelled exactly as listed, only when it is a true fit, and never stretch one to cover a different area '
    + '(sidebar work is not "Themes"; an updater bug is not "Features"). Topics named or pinned by the user are theirs: use them, exactly as written, wherever they fit. '
    + (topics.length >= 14 ? 'There are already many topics, so add a new one only for an area clearly unlike all of them.\n' : 'Create a new topic whenever none truly fits; a whole chat usually ends up with 6 to 14.\n')
    + 'Short replies such as "go on" or "yes, do that" belong to the section they continue. Leave out secrets and personal details.\n'
    + 'Reply with JSON only, no prose: {"sections":[{"start":<request number>,"title":"…","topic":"…"}]}. '
    + `The first section must start at R${batch[0].n} unless those requests continue the previous section, in which case start your first section later`
    + (previous ? '; if every request continues the previous section, reply {"sections":[]}.\n\n' : '.\n\n');
  const prior = previous ? `Previous section (before R${batch[0].n}): "${previous.title}" under topic "${previous.topic || 'none'}".\n\n` : '';
  const lines = batch.map(({n, at, text}) => (
    'R' + n + ' [' + (day(at) || 'undated') + '] ' + text
  ));
  const tail = final ? '' : '\n(More requests follow after these.)';
  const requestBlock = rows => 'Requests:\n' + rows.join('\n') + tail + '\n';
  const body = requestBlock(lines);
  const room = PROMPT_LIMIT - head.length - prior.length - body.length;
  const context = head + prior + topicContext(topics, room);
  if (context.length + body.length > PROMPT_LIMIT) {
    throw Error('The numbered requests cannot fit in one Topics prompt.');
  }

  // Reply hints and summaries use space left after the numbered requests.
  const withReplies = requestBlock(lines.map((line, index) => {
    const reply = batch[index].reply;
    return reply ? line + '\n   reply covered: ' + reply : line;
  }));
  const used = context.length + withReplies.length;
  if (used > PROMPT_LIMIT) {
    return context + body;
  }
  const summaryBlock = summaries.length
    ? 'Saved summaries of this stretch of the chat (context; requests are what you title):\n'
      + summaries.join('\n') + '\n\n'
    : '';
  if (used + summaryBlock.length <= PROMPT_LIMIT) {
    return context + summaryBlock + withReplies;
  }
  return context + withReplies;
}

/** Model output → sections with request numbers inside the batch, or null when unusable. */
export function parseBatch(text, batch, {continues = false} = {}) {
  const raw = String(text || '');
  const start = raw.indexOf('{'), end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let data;
  try { data = JSON.parse(raw.slice(start, end + 1)); } catch { return null; }
  const list = Array.isArray(data?.sections) ? data.sections : Array.isArray(data) ? data : null;
  if (!list) return null;
  // Only an explicitly empty list means this batch continues a previous section.
  if (!list.length) {
    return continues ? [] : null;
  }
  const low = batch[0].n, high = batch.at(-1).n, seen = new Set();
  const sections = list.map(item => ({start: Number(String(item?.start ?? '').replace(/^R/i, '')), title: cleanLabel(item?.title, TITLE_MAX), topic: cleanLabel(item?.topic, TOPIC_MAX)}))
    .filter(item => Number.isInteger(item.start) && item.start >= low && item.start <= high && item.title && !seen.has(item.start) && seen.add(item.start))
    .sort((a, b) => a.start - b.start);
  return sections.length ? sections : null;
}

const key = label => label.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Adds one parsed batch to the outline. Existing sections and every user edit stay as they are. */
export function applyBatch(outline, parsed, batch, {newId = randomUUID} = {}) {
  const next = structuredClone(outline);
  const byNumber = new Map(batch.map(request => [request.n, request.id]));
  const topicFor = label => {
    if (!label) return next.topics.find(topic => topic.id === next.sections.at(-1)?.topic)?.id || null;
    const found = next.topics.find(topic => key(topic.label) === key(label));
    if (found) return found.id;
    if (next.topics.length >= MAX_TOPICS) return next.sections.at(-1)?.topic || next.topics[0]?.id || null;
    const topic = {id: newId(), label};
    next.topics.push(topic);
    return topic.id;
  };
  let sections = parsed;
  // With nothing before it, the batch's first request must open a section.
  if (!next.sections.length && sections.length && sections[0].start !== batch[0].n) sections = [{...sections[0], start: batch[0].n}, ...sections.slice(1)];
  for (const section of sections) next.sections.push({id: newId(), start: byNumber.get(section.start), title: section.title, topic: topicFor(section.topic)});
  next.through = batch.at(-1).id;
  return next;
}

const sameTopicLabel = (outline, label, except) => outline.topics.find(topic => topic.id !== except && key(topic.label) === key(label));

/** One user change. Throws a plain message when the change cannot apply. */
export function applyEdit(outline, edit, {newId = randomUUID} = {}) {
  const next = structuredClone(outline);
  const section = id => { const found = next.sections.find(item => item.id === id); if (!found) throw Error('That section no longer exists.'); return found; };
  const topic = id => { const found = next.topics.find(item => item.id === id); if (!found) throw Error('That topic no longer exists.'); return found; };
  switch (edit?.action) {
    case 'renameSection': {
      const title = cleanLabel(edit.title, TITLE_MAX);
      if (!title) throw Error('Give the section a title.');
      Object.assign(section(edit.id), {title, edited: true});
      break;
    }
    case 'setSectionTopic': {
      const target = section(edit.id);
      if (edit.topic) topic(edit.topic);
      target.topic = edit.topic || null; target.edited = true;
      break;
    }
    case 'newTopicForSection': {
      const label = cleanLabel(edit.label, TOPIC_MAX);
      if (!label) throw Error('Name the topic.');
      const existing = sameTopicLabel(next, label);
      const id = existing?.id || newId();
      if (!existing) next.topics.push({id, label, edited: true});
      Object.assign(section(edit.id), {topic: id, edited: true});
      break;
    }
    case 'renameTopic': {
      const label = cleanLabel(edit.label, TOPIC_MAX);
      if (!label) throw Error('Name the topic.');
      const target = topic(edit.id), clash = sameTopicLabel(next, label, edit.id);
      // Renaming onto an existing name is a merge, which is what the user means.
      if (clash) return applyEdit(outline, {action: 'mergeTopics', from: edit.id, into: clash.id}, {newId});
      Object.assign(target, {label, edited: true});
      break;
    }
    case 'pinTopic': { const target = topic(edit.id); if (edit.pinned === false) delete target.pinned; else target.pinned = true; break; }
    case 'removeTopic': {
      // The sections stay; they just lose the topic.
      const target = topic(edit.id);
      for (const item of next.sections) if (item.topic === target.id) item.topic = null;
      next.topics = next.topics.filter(item => item.id !== target.id);
      break;
    }
    case 'mergeTopics': {
      if (edit.from === edit.into) throw Error('Pick a different topic to merge into.');
      const from = topic(edit.from), into = topic(edit.into);
      for (const item of next.sections) if (item.topic === from.id) item.topic = into.id;
      if (from.pinned) into.pinned = true;
      into.edited = true;
      next.topics = next.topics.filter(item => item.id !== from.id);
      break;
    }
    case 'splitSection': {
      // A new section starting at a later request inside an existing one.
      const target = section(edit.id), title = cleanLabel(edit.title, TITLE_MAX) || 'Untitled';
      if (typeof edit.start !== 'string' || next.sections.some(item => item.start === edit.start)) throw Error('A section already starts there.');
      const at = next.sections.indexOf(target);
      next.sections.splice(at + 1, 0, {id: newId(), start: edit.start, title, topic: target.topic, edited: true});
      break;
    }
    case 'joinPrevious': {
      const at = next.sections.findIndex(item => item.id === edit.id);
      if (at <= 0) throw Error('The first section has nothing before it.');
      next.sections.splice(at, 1);
      break;
    }
    default: throw Error('Unknown change.');
  }
  const inUse = new Set(next.sections.map(item => item.topic));
  next.topics = next.topics.filter(item => inUse.has(item.id) || item.pinned || item.edited);
  next.updatedAt = new Date().toISOString();
  return next;
}

/**
 * Runs AI passes for a chat and stores the result on it.
 * ask(prompt, chat) returns the model's text ('' when no AI answered).
 * memory(chatId) returns {entries, anchors} from the saved chat summaries, or null.
 */
export class ChatOutlineService {
  constructor({getChat, save, ask, memory = async () => null, emit = () => {}, isPrivate = () => false}) {
    Object.assign(this, {getChat, save, ask, memory, emit, isPrivate});
    this.running = new Map();
  }
  view(chatId) {
    const chat = this.getChat(chatId);
    if (!chat) throw Error('Chat not found.');
    const requests = requestsOf(chat), outline = normalizeOutline(chat.outline, requests);
    return {conversationId: chatId, outline, pending: pendingRequests(outline, requests).length, requests: requests.length,
      running: this.running.has(chatId) ? this.running.get(chatId).progress : null, available: !this.isPrivate(chat)};
  }
  async edit(chatId, edit) {
    if (this.running.has(chatId)) await this.running.get(chatId).task.catch(() => {});
    const chat = this.getChat(chatId);
    if (!chat) throw Error('Chat not found.');
    const requests = requestsOf(chat);
    chat.outline = applyEdit(normalizeOutline(chat.outline, requests), edit);
    await this.save(chat);
    this.emit({type: 'chat.outline.changed', conversationId: chatId});
    return this.view(chatId);
  }
  /** Titles requests not covered yet; rebuild starts over but keeps the user's topic names and pins. */
  generate(chatId, {rebuild = false} = {}) {
    if (this.running.has(chatId)) return this.running.get(chatId).task;
    const job = {progress: {done: 0, total: 0}};
    job.task = this.#run(chatId, rebuild, job).finally(() => { this.running.delete(chatId); this.emit({type: 'chat.outline.changed', conversationId: chatId}); });
    this.running.set(chatId, job);
    return job.task;
  }
  async #run(chatId, rebuild, job) {
    const chat = this.getChat(chatId);
    if (!chat) throw Error('Chat not found.');
    if (this.isPrivate(chat)) throw Error('Temporary chats are not sent for AI titles.');
    const canSend = () => this.getChat(chatId) === chat && !this.isPrivate(chat);
    const assertCurrent = () => {
      if (!canSend()) {
        throw Error('This chat is no longer available for AI topics.');
      }
    };
    let requests = requestsOf(chat);
    let outline = normalizeOutline(chat.outline, requests);
    if (rebuild) {
      const kept = outline.topics.filter(topic => topic.edited || topic.pinned).map(topic => ({...topic}));
      outline = {...emptyOutline(), topics: kept};
    }
    const todo = pendingRequests(outline, requests);
    if (!todo.length) return {...this.view(chatId), added: 0};
    const batches = [];
    for (let at = 0; at < todo.length; at += BATCH) batches.push(todo.slice(at, at + BATCH));
    // A short tail joins the previous batch, so a lone request isn't sectioned without context.
    if (batches.length > 1 && batches.at(-1).length < 8) batches.at(-2).push(...batches.pop());
    job.progress = {done: 0, total: batches.length};
    this.emit({type: 'chat.outline.progress', conversationId: chatId, ...job.progress});
    const memory = await this.memory(chatId).catch(() => null);
    let added = 0, failed = 0;
    for (const [index, batch] of batches.entries()) {
      assertCurrent();
      const previous = outline.sections.at(-1);
      const prompt = batchPrompt({title: chat.title, batch, topics: outline.topics,
        previous: previous ? {title: previous.title, topic: outline.topics.find(topic => topic.id === previous.topic)?.label} : null,
        summaries: memory ? batchSummaries(batch, {...memory, requests}) : [], final: index === batches.length - 1});
      let parsed = null;
      for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
        const answer = await this.ask(prompt, chat, canSend).catch(() => '');
        assertCurrent();
        parsed = parseBatch(answer, batch, {continues: !!previous});
      }
      if (!parsed) { failed++; break; }
      // Merge only this batch into the still-current chat's outline.
      requests = requestsOf(chat);
      const current = rebuild && index === 0 ? outline : normalizeOutline(chat.outline, requests);
      outline = applyBatch(current, parsed, batch);
      outline.updatedAt = new Date().toISOString();
      chat.outline = outline;
      await this.save(chat);
      assertCurrent();
      added += parsed.length || 1;
      job.progress = {done: index + 1, total: batches.length};
      this.emit({type: 'chat.outline.progress', conversationId: chatId, ...job.progress});
      this.emit({type: 'chat.outline.changed', conversationId: chatId});
    }
    if (failed && !added) throw Error('No AI answered with usable titles. Check that an AI is connected, then try again.');
    return {...this.view(chatId), added, incomplete: failed > 0};
  }
}
