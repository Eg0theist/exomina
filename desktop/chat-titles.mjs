import { randomUUID } from 'node:crypto';
import { normalizeChatTitle } from './chat-management.mjs';
import { getProvider } from './provider-catalog.mjs';
import { backgroundApiModel } from './model-tiers.mjs';

const MAX_WORDS = 8;
const MAX_LENGTH = 60;
// Conversational openers that never describe a topic (English and German).
const FILLER = /^(?:(?:hey|hi|hello|hallo|moin|servus|ok(?:ay)?|so|also|yo)\b[\s,!.:-]*)+|^(?:(?:can|could|would|will) you(?: please)?|please|pls|bitte|kannst du(?: bitte)?|könntest du(?: bitte)?|würdest du(?: bitte)?|i (?:want|need|would like) (?:you )?to|i'd like (?:you )?to|ich (?:will|möchte|hätte gern|brauche),? dass du|ich (?:will|möchte)|help me(?: to)?|hilf mir(?: bei| dabei)?|let's|lass uns)\b[\s,]*/iu;

function stripMarkup(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/([^/\s]+)\S*/gi, '$1')
    .replace(/[A-Za-z]:\\(?:[^\\\s]+\\)*([^\\\s]+)/g, '$1')
    .replace(/[#>*_~|]/g, ' ');
}

/** Offline fallback: a topic-like phrase from the first request. */
export function heuristicTitle(text) {
  let value = stripMarkup(text).replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 3; i++) { const next = value.replace(FILLER, '').trim(); if (next === value) break; value = next; }
  const sentence = value.split(/(?<=[.!?])\s|\n/)[0] || value;
  const words = sentence.replace(/[.!?,;:]+$/u, '').split(' ').filter(Boolean).slice(0, MAX_WORDS);
  let title = words.join(' ');
  if (Array.from(title).length > MAX_LENGTH) title = Array.from(title).slice(0, MAX_LENGTH - 1).join('').replace(/\s+\S*$/, '') + '…';
  if (!title) return 'New chat';
  return title.charAt(0).toLocaleUpperCase() + title.slice(1);
}

/** Model output → a clean single-line title, or null when unusable. */
export function cleanTitle(raw) {
  let value = String(raw || '').split('\n').map(line => line.trim()).find(Boolean) || '';
  value = value.replace(/^(?:title|titel|chat title)\s*[:：-]\s*/i, '');
  for (let i = 0; i < 2; i++) value = value.replace(/^["'“”„«»*#`\s]+|["'“”„«»*`.。\s]+$/gu, '');
  value = value.replace(/\s+/g, ' ').trim();
  if (!value || /^new chat$/i.test(value)) return null;
  if (Array.from(value).length > MAX_LENGTH) value = Array.from(value).slice(0, MAX_LENGTH - 1).join('').replace(/\s+\S*$/, '') + '…';
  try { return normalizeChatTitle(value); } catch { return null; }
}

export function titlePrompt(chat) {
  const messages = (chat.messages || []).filter(message => !message.error && typeof message.content === 'string' && message.content.trim());
  const user = messages.find(message => message.role === 'user')?.content || '';
  const reply = messages.find(message => message.role === 'assistant')?.content || '';
  return 'You name chats in a sidebar. Write a concise title of 2 to 6 words that describes the topic of this conversation. '
    + 'Use the same language as the user. Do not answer the request, do not use quotes, emoji or a trailing period, and leave out secrets and personal details. Reply with the title only.\n\n'
    + `<user_message>\n${user.slice(0, 2500)}\n</user_message>\n`
    + (reply ? `<assistant_reply_excerpt>\n${reply.slice(0, 1200)}\n</assistant_reply_excerpt>\n` : '');
}

/** True while a chat still carries the placeholder title from its creation. */
export function canGenerateTitle(chat) {
  return !!chat && chat.archived !== true && chat.titleSource === 'pending' && (chat.messages || []).some(message => message.role === 'user');
}

/** Names new chats from their first exchange using a quick, tool-less request to
 * a connected account; falls back to an offline heuristic. Never blocks a reply.
 */
export class TitleService {
  constructor({ getProviders, getApiAgent, getConnections, getChosenModel = () => '', timeout = 45000 }) {
    Object.assign(this, { getProviders, getApiAgent, getConnections, getChosenModel, timeout });
    this.pending = new Map();
    // Light API models an account refused this session; later requests go straight to the chosen model.
    this.lightRefused = new Set();
  }
  candidates(preferred) {
    const connected = (this.getConnections() || []).filter(item => item.connected || item.configured);
    const ids = connected.map(item => item.id);
    // Subscriptions first: naming a chat should not spend paid API credit when avoidable.
    const subscriptions = ['claude', 'codex'];
    const order = subscriptions.includes(preferred) ? [preferred, ...subscriptions] : [...subscriptions, preferred];
    order.push(...ids.filter(id => !order.includes(id)));
    return [...new Set(order)].filter(id => ids.includes(id) && this.supports(id));
  }
  supports(id) { return id === 'claude' || id === 'codex' || getProvider(id)?.mode === 'api'; }
  async ask(provider, prompt, canSend) {
    if (provider === 'claude' || provider === 'codex') return this.getProviders().oneShot(provider, prompt, { timeout: this.timeout });
    const agent = this.getApiAgent();
    if (!agent) throw new Error('No API runner.');
    // Background work runs on the provider's light model; the chat's own model is the fallback.
    const light = backgroundApiModel(provider, this.getChosenModel(provider)), key = provider + '\n' + light;
    let lightFailed = false;
    if (light && !this.lightRefused.has(key)) {
      try {
        const result = await agent.run({ provider, conversationId: `title-${randomUUID()}`, prompt, model: light, ephemeral: true });
        if (result?.text?.trim()) return result.text;
      } catch { lightFailed = true; }
    }
    if (canSend && !canSend()) {
      return '';
    }
    const result = await agent.run({ provider, conversationId: `title-${randomUUID()}`, prompt, ephemeral: true });
    // Only a working fallback shows the light model itself was the problem, not the network.
    if (lightFailed) this.lightRefused.add(key);
    return result?.text || '';
  }
  /** Any short tool-less request, with the same provider order (style guides). */
  async askAny(prompt, { preferred, canSend } = {}) {
    for (const provider of this.candidates(preferred)) {
      if (canSend && !canSend()) {
        return '';
      }
      try {
        const text = await this.ask(provider, prompt, canSend);
        if (text && text.trim()) {
          return text.trim();
        }
      } catch { /* try the next connected account */ }
    }
    return '';
  }
  /** @returns {Promise<{title:string, source:'model'|'heuristic'}|null>} */
  async generate(chat, { preferred, canSend, force = false } = {}) {
    const pending = this.pending.get(chat.id);
    if (pending) {
      // Explicit naming can keep the shared request relevant after a rename.
      if (force) {
        pending.canSend = canSend;
      }
      return pending.result;
    }
    const request = {canSend};
    const canContinue = () => request.canSend?.() !== false;
    request.result = Promise.resolve().then(async () => {
      if (!canContinue()) {
        return null;
      }
      const prompt = titlePrompt(chat);
      for (const provider of this.candidates(preferred ?? chat.provider)) {
        if (!canContinue()) {
          return null;
        }
        try {
          const reply = await this.ask(provider, prompt, canContinue);
          if (!canContinue()) {
            return null;
          }
          const title = cleanTitle(reply);
          if (title) {
            return { title, source: 'model' };
          }
        } catch { /* try the next connected account */ }
      }
      if (!canContinue()) {
        return null;
      }
      const first = (chat.messages || []).find(message => message.role === 'user')?.content || '';
      return { title: heuristicTitle(first), source: 'heuristic' };
    });
    this.pending.set(chat.id, request);
    try {
      return await request.result;
    } finally {
      this.pending.delete(chat.id);
    }
  }
}
