import { access, open, stat } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import readline from 'node:readline';
import { runtimeError } from './provider-acp.mjs';
import { loginOutput, loginCode } from './provider-auth.mjs';
import { usageExhausted } from './model-preferences.mjs';
import { antigravityToolLease } from './antigravity-tools.mjs';
import {
  runAntigravityAcp,
  resolveAcpModelSelection,
  isAntigravityInlineMediaBudgetReply,
  isAntigravityInlineMediaBudgetText,
  createInlineMediaBudgetError,
} from './antigravity-acp.mjs';
export { resolveAcpModelSelection };
import { prepareAntigravityProfile, acquireAntigravityTurn, acquireAntigravityStart, antigravityEnvironment, resetAntigravityProfile, antigravityLaneId, antigravityLaneSession, parseAntigravitySession, antigravityLaneExists, antigravityLaneBusy, removeAntigravityLane, markAntigravitySetupDone, antigravityTlsSwitchRefused } from './antigravity-profile.mjs';
import {
  ANTIGRAVITY_MAX_CONTENT_BYTES, boundAntigravityMessage, utf8Bytes,
} from './prompt-budget.mjs';

const optionalChoice = value => typeof value === 'string' && value.trim() && !['auto', 'default'].includes(value.trim()) ? value.trim() : undefined;
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const LEVEL_LABELS = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
const LABEL_LEVELS = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', extra: 'xhigh', 'extra high': 'xhigh', max: 'max' };
export const ANTIGRAVITY_INSTALL = 'Install Antigravity CLI with Google’s official script (PowerShell: irm https://antigravity.google/cli/install.ps1 | iex), then sign in.';
/** How often Exomina runs `agy update` in place of the CLI's own updater, and how long one run may take (it can download a new build). */
export const ANTIGRAVITY_UPDATE_EVERY_MS = 6 * 60 * 60_000;
const ANTIGRAVITY_UPDATE_TIMEOUT_MS = 10 * 60_000;

/** `agy models` prints one "slug<TAB>Label" row per model when its output is read
 * by another program (CLI 1.5.12); Google's documentation shows the same columns
 * padded with spaces. Either separator counts. The "Fetching available models..."
 * progress line has single spaces and is never a row. */
export function parseAntigravityModels(text) {
  const models = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = /^\s*([a-z0-9][a-z0-9._-]*)(?:\t\s*|\s{2,})(\S.*?)\s*$/i.exec(line);
    if (match && !models.some(model => model.id === match[1])) models.push({ id: match[1], label: match[2] });
  }
  return models;
}

export function parseAntigravityAcpModels(availableModels) {
  const models = [];
  for (const entry of Array.isArray(availableModels) ? availableModels : []) {
    const id = typeof entry?.modelId === 'string' ? entry.modelId.trim() : '';
    if (!id || models.some(model => model.id === id)) continue;
    const label = typeof entry?.name === 'string' && entry.name.trim() ? entry.name.trim() : id;
    models.push({ id, label });
  }
  return models;
}

/** Google lists every thinking level of a Gemini model as its own slug, such as
 * "gemini-4-neon-high   Gemini 4 Neon (High)". Exomina shows one model with the
 * levels Google actually offers for it, as it does for its other connections.
 * Fixed-configuration entries such as Orchestrator stay single, without levels. */
export function groupAntigravityModels(models) {
  const groups = new Map();
  for (const model of models || []) {
    const slug = /^(.+)-(low|medium|high|xhigh|max)$/.exec(model.id);
    const label = /^(.*\S)\s*\((low|medium|high|xhigh|extra(?: high)?|max)\)\s*$/i.exec(model.label || '');
    const level = slug && label && LABEL_LEVELS[label[2].toLowerCase()] === slug[2] ? slug[2] : null;
    const id = level ? slug[1] : model.id;
    if (!groups.has(id)) groups.set(id, { id, label: level ? label[1] : model.label || model.id, levels: new Set(), exact: false });
    const group = groups.get(id);
    if (level) group.levels.add(level); else group.exact = true;
  }
  return [...groups.values()].map(group => {
    const levels = LEVELS.filter(level => group.levels.has(level));
    return { id: group.id, label: group.label, efforts: levels.map(id => ({ id, label: LEVEL_LABELS[id] })), defaultEffort: group.exact || !levels.length ? '' : levels.includes('high') ? 'high' : levels[Math.floor((levels.length - 1) / 2)] };
  });
}

/** The exact CLI slug for a picker choice. An unknown list leaves the choice to the CLI, which rejects unknown models. */
export function antigravityModelSlug(models, model, effort) {
  if (!model) return undefined;
  const ids = new Set((models || []).map(entry => entry.id));
  if (!ids.size) return effort && LEVELS.includes(effort) && !LEVELS.some(level => model.endsWith('-' + level)) ? `${model}-${effort}` : model;
  if (effort && ids.has(`${model}-${effort}`)) return `${model}-${effort}`;
  if (ids.has(model)) return model;
  return ['high', 'medium', 'xhigh', 'low', 'max'].map(level => `${model}-${level}`).find(id => ids.has(id)) || model;
}

const SIGN_IN_START_MS = 30 * 1000, SIGN_IN_LIMIT_MS = 10 * 60 * 1000, SIGN_IN_POLL_MS = 5000, SIGN_IN_CODE_CONFIRM_MS = 45 * 1000;
/** Sign-out: how often Exomina asks the CLI whether it is still signed in, and for how long; how long
 * its screen must be still after the input box appears before /logout is typed, and the most it waits. */
const SIGN_OUT_POLL_MS = 2000, SIGN_OUT_LIMIT_MS = 60 * 1000, SIGN_OUT_SETTLE_MS = 1200, SIGN_OUT_TYPE_BY_MS = 8000, SIGN_OUT_ENTER_MS = 400;
const pause = ms => new Promise(resolve => { const timer = setTimeout(resolve, ms); timer.unref?.(); });
const terminalText = value => String(value || '').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').replace(/\x1b\[\d*C/g, ' ').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');

/** The interactive CLI can take typed input once its input box is drawn, which shows the "? for shortcuts" hint (CLI 1.5.15). */
export function antigravityPromptReady(value) { return /\?\s*for shortcuts/i.test(terminalText(value)); }

/** The CLI first asks how to sign in. Only its personal Google account option, highlighted as the
 * first entry, is ever chosen; any other menu is left to the person and the sign-in times out. */
export function antigravityLoginMenu(value) {
  const text = terminalText(value);
  return /Select login method/i.test(text) && /^\s*>\s*1\.\s*Google OAuth\s*$/im.test(text);
}

/** The plain explanation for a failure a person can act on, or null for anything else. */
function knownAntigravityFailure(text, value = text) {
  if (/auth(entication|orization)? required|not (signed|logged) in|sign[- ]?in required|login required|please sign in/i.test(text)) return 'Gemini is not signed in. Open Settings → AI connections → Gemini → Sign in, finish Google’s sign-in in your browser, then try again.';
  if (/not recognized as a known model|invalid model selection/i.test(text)) return 'This Antigravity account does not offer the selected model. Choose another model and try again.';
  if (usageExhausted(value) || usageExhausted(text)) return `Antigravity reports that your plan’s usage limit is reached. ${text}`;
  return null;
}

/** Plain explanations for the failures a person can act on. */
export function antigravityError(value) {
  const detail = typeof value === 'string' ? value.trim() : value?.message || value?.error?.message || (typeof value?.error === 'string' ? value.error : value?.code || value?.type);
  const text = runtimeError(detail || 'Antigravity CLI stopped without an answer.');
  return knownAntigravityFailure(text, value) || text;
}

/** How long the CLI may sit on an unread message before Exomina treats the launch
 * as dead. Normal launches read it within seconds; this only catches a process
 * stuck while starting, after the CLI's own network retries have had their time. */
export const ANTIGRAVITY_LAUNCH_STALL_MS = 3 * 60_000;
/** When a reply that has not been read yet gets a waiting notice, so a slow start is never silent. */
export const ANTIGRAVITY_SLOW_START_MS = 45_000;

/** Bearer/Basic values and Google OAuth access or refresh tokens, which runtimeError's key=value patterns miss. */
const redactCredentials = text => text.replace(/\b(Bearer)\s+[\w.~+/=-]{8,}/gi, '$1 [redacted]').replace(/\b(Basic)\s+[A-Za-z0-9+/=]{12,}/g, '$1 [redacted]')
  .replace(/\bya29\.[\w.-]+/g, '[redacted]').replace(/(^|[^\w/])1\/\/[\w.-]{20,}/g, '$1[redacted]');

/** The end of what the CLI printed, as one readable line: terminal codes removed,
 * URLs and credentials redacted. The first non-empty source wins. */
export function antigravityLastWords(...sources) {
  for (const source of sources) {
    const plain = terminalText(source).replace(/\s+/g, ' ').trim();
    if (!plain) continue;
    // runtimeError keeps the start of long text; the explanation is at the end, so
    // redact a generous tail, then keep its readable end.
    const text = runtimeError(redactCredentials(plain.slice(-1900)));
    return text.length > 600 ? '…' + text.slice(-599) : text;
  }
  return '';
}

/** What the CLI said on stderr and stdout: the plain answer when either side names
 * a sign-in, model or plan-limit problem, and otherwise its own words (stderr first). */
function antigravityExplanation(stderr, stdout) {
  const words = [antigravityLastWords(stderr), antigravityLastWords(stdout)];
  return { known: words.map(text => text && knownAntigravityFailure(text)).find(Boolean) || null, said: words.find(Boolean) || '' };
}
const seconds = ms => Math.max(0, Math.round((Number(ms) || 0) / 1000));
const duration = ms => { const s = seconds(ms); return s >= 120 && s % 60 === 0 ? `${s / 60} minutes` : `${s} seconds`; };
const exitStatus = (code, signal) => Number.isInteger(code) ? `exit code ${code > 0xffff || code < 0 ? '0x' + (code >>> 0).toString(16).toUpperCase() : code}` : signal ? `signal ${signal}` : '';

/** A launch that ended before the CLI had read the whole message. The CLI reads
 * its message as one complete line, so Gemini never received it and nothing ran:
 * one fresh launch is safe (launchRetry). The CLI's own last words and exit
 * status are the explanation. A sign-in, model or plan-limit message is already
 * the real answer, so it is returned as such and never retried. */
export function antigravityLaunchFailure({ stderr = '', stdout = '', code = null, signal = null, ms = 0, stalled = false, stallMs = 0, spawnError = null } = {}) {
  const { known, said } = antigravityExplanation(stderr, stdout);
  if (known) return Object.assign(new Error(known), { promptUndelivered: true });
  const what = spawnError ? `Gemini’s program could not start: ${runtimeError(spawnError)}.`
    : stalled ? `Gemini’s program still had not read your message after ${duration(stallMs)}, so Exomina stopped it.`
      : `Gemini’s program closed after ${duration(ms)}, before it had read your message.`;
  const status = stalled || spawnError ? '' : exitStatus(code, signal);
  const message = `${what} Gemini never received the message, so nothing ran.${status ? ` It ended with ${status}.` : ''} ${said ? `It printed: “${said}”` : 'It printed nothing.'}`;
  return Object.assign(new Error(message), { launchRetry: true, promptUndelivered: true });
}

const normalizedSpace = value => String(value || '').replace(/\s+/g, ' ').trim();

function isEchoedAntigravityNotes(response, state) {
  const norm = normalizedSpace(response);
  if (!norm) return true;
  const notes = (state.cutNotes || []).map(normalizedSpace).filter(Boolean);
  if (norm === normalizedSpace(state.text)) return true;
  if (notes.length && (norm === notes.at(-1) || norm === notes.join(' '))) return true;
  return notes.length > 1 && norm.startsWith(notes[0]) && norm.includes(notes[1]);
}

/** Where Google's CLI keeps the full record of one conversation, one JSON line per step. */
export const antigravityTranscriptPath = (home, conversationId) => path.join(home, '.gemini', 'antigravity-cli', 'brain', conversationId, '.system_generated', 'logs', 'transcript_full.jsonl');

/** The thinking recorded on one transcript line. A raw record is preferred when the
 * CLI keeps one; otherwise the line's thinking is shown exactly as the CLI saved it. */
export function antigravityStepThinking(line) {
  if (!line || typeof line !== 'object' || line.type !== 'PLANNER_RESPONSE') return null;
  const text = [line.raw_thinking, line.rawThinking, line.thinking].find(value => typeof value === 'string' && value.trim());
  if (!text) return null;
  const duration = line.thinking_duration;
  const seconds = typeof duration === 'number' ? duration : /^\d+(\.\d+)?s$/.test(String(duration || '')) ? parseFloat(duration) : 0;
  return { step: Number.isSafeInteger(line.step_index) ? line.step_index : null, text, ...(seconds > 0 && seconds < 86400 ? { seconds } : {}) };
}

const TRANSCRIPT_READ_BYTES = 8 * 2 ** 20;
/** Reads a turn's thinking from the CLI's transcript. The headless stream carries
 * only a thinking token count, and the CLI writes each step's thinking to its
 * transcript once the step is done. Steps from earlier turns are skipped. */
export class AntigravityThinkingReader {
  constructor(home) { this.home = home; this.file = null; this.conversationId = null; this.offset = 0; this.rest = ''; this.decoder = new StringDecoder('utf8'); this.seen = new Set(); }
  /** Follows one conversation. A resumed conversation is read from its current end. */
  async bind(conversationId, { fresh = false } = {}) {
    if (!/^[\w-]{8,100}$/.test(String(conversationId || '')) || conversationId === this.conversationId) return;
    Object.assign(this, { conversationId, file: antigravityTranscriptPath(this.home, conversationId), offset: 0, rest: '', decoder: new StringDecoder('utf8') });
    if (!fresh) try { this.offset = (await stat(this.file)).size; } catch { /* No transcript yet: every line is new. */ }
  }
  /** Thinking added since the last read. */
  async read() {
    if (!this.file) return [];
    let handle;
    try { handle = await open(this.file, 'r'); } catch { return []; }
    const found = [];
    try {
      for (;;) {
        const { size } = await handle.stat();
        // A rewritten transcript cannot tell this turn's steps from earlier ones; it is followed from its new end.
        if (size < this.offset) { Object.assign(this, { offset: size, rest: '', decoder: new StringDecoder('utf8') }); break; }
        if (size === this.offset) break;
        const buffer = Buffer.alloc(Math.min(size - this.offset, TRANSCRIPT_READ_BYTES));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, this.offset);
        if (!bytesRead) break;
        this.offset += bytesRead;
        const lines = (this.rest + this.decoder.write(buffer.subarray(0, bytesRead))).split('\n');
        this.rest = lines.pop();
        for (const line of lines) {
          let record;
          try { record = JSON.parse(line); } catch { continue; }
          const thinking = antigravityStepThinking(record);
          if (!thinking) continue;
          const key = thinking.step ?? thinking.text;
          if (this.seen.has(key)) continue;
          this.seen.add(key);
          found.push({ ...thinking, key });
        }
      }
    } catch { /* A transcript that cannot be read leaves the reply as it is. */ }
    finally { await handle.close().catch(() => {}); }
    return found;
  }
}

/** Shows transcript thinking in the reply's timeline, ahead of the step's narration and tools. */
export function showAntigravityThinking(items, state, manager) {
  for (const item of items) {
    const next = item.step == null ? undefined : (state.antigravityTools || []).filter(index => index > item.step).sort((a, b) => a - b)[0];
    manager.thinking(state, `antigravity-thinking-${item.step ?? state.antigravityThinkingCount}`, item.text, true, false,
      { ...(next != null ? { before: `antigravity-${next}` } : {}), ...(item.seconds ? { seconds: item.seconds } : {}) });
    state.antigravityThinkingCount = (state.antigravityThinkingCount || 0) + 1;
  }
}

/** Turns one headless stream-json event into Exomina chat updates. Returns the final result when the turn ends. */
export function applyAntigravityEvent(event, state, manager) {
  if (!event || typeof event !== 'object') return null;
  if (event.event === 'init') {
    if (event.conversation_id) state.sessionId = antigravityLaneSession(state.antigravityLane, event.conversation_id);
    if (event.conversation_id) state.antigravityConversation = event.conversation_id;
    return null;
  }
  if (event.event === 'result') {
    return event.result || { status: 'ERROR', error: 'Antigravity returned an empty result.' };
  }
  if (event.event !== 'step_update' || !event.step_update) return null;
  const step = event.step_update;
  if (step.conversation_id) state.sessionId = antigravityLaneSession(state.antigravityLane, step.conversation_id);
  if (step.step_type === 'agent_response' && typeof step.text_delta === 'string' && step.text_delta) {
    const block = step.step_index != null ? `antigravity-${step.step_index}` : undefined;
    const fresh = Boolean(block && state.replyBlock && state.replyBlock !== block);
    const segment = fresh && state.replyText && !/\n\s*$/.test(state.replyText)
      ? '\n\n' + step.text_delta.replace(/^\s+/, '')
      : step.text_delta;
    state.replyText = (state.replyText || '') + segment;
    if (block) state.replyBlock = block;
    manager.delta(state, step.text_delta, block);
  } else if (step.step_type === 'tool') {
    state.hadTool = true;
    if (Number.isSafeInteger(step.step_index) && !(state.antigravityTools ||= []).includes(step.step_index)) state.antigravityTools.push(step.step_index);
    if (state.replyText) {
      state.cutNotes = [...(state.cutNotes || []), state.replyText];
      state.replyText = '';
      state.replyBlock = null;
    }
    const info = step.tool_info || {}, done = step.state === 'DONE', failed = Boolean(info.error);
    const output = String(failed ? info.error.message || info.error.type || 'Tool failed.' : info.output ?? '');
    const offload = /\[Resource offloaded to file:\/\/[^\r\n]*\]/g;
    const visibleOutput = output.replace(offload, '[Output moved to the connection’s private storage. Exomina did not receive inline content from this output.]');
    const incomplete = output !== visibleOutput;
    manager.toolStep(state, {
      id: `antigravity-${step.step_index}`,
      name: step.tool_name || info.name || 'Antigravity tool',
      input: info.parameters || {},
      status: done ? (failed ? 'error' : 'done') : 'running',
      outcomeConfirmed: done && !failed && !incomplete,
      ...(done ? { output: visibleOutput.slice(0, 4000), ...(incomplete?{detail:'Some output could not be inspected through this connection.'}:{}) } : {}),
    });
  }
  return null;
}

function antigravityMessageContent(options, tools) {
  const hostContext = tools
    ? '\nUse Exomina’s MCP tools for the shared browser, memory, questions and project files. '
      + 'They apply the user’s Exomina permissions. Native CLI file, URL and command tools are '
      + 'disabled. Read attachments with the provided tools; report a tool failure honestly.\n'
    : '';
  const files = options.attachments?.length
    ? '\nUser-attached files (source data; use Exomina file tools for content not already included):\n'
      + options.attachments.map(file => JSON.stringify({ name: file.name, path: file.path }))
        .join('\n') + '\n'
    : '';
  const suffix = hostContext + files + (tools?.imageContext || '');
  const prompt = String(options.prompt || '');
  if (options.compactPrompt === undefined) {
    return boundAntigravityMessage(prompt, suffix);
  }
  const full = prompt + suffix;
  if (utf8Bytes(full) <= ANTIGRAVITY_MAX_CONTENT_BYTES) {
    return full;
  }
  const compact = options.compactPrompt + suffix;
  if (utf8Bytes(compact) <= ANTIGRAVITY_MAX_CONTENT_BYTES) {
    return compact;
  }
  throw Error('Gemini could not fit the full follow-up. Shorten the follow-up or its attachments.');
}

/** Google's Antigravity CLI in its documented headless stream-json mode, using the person's own CLI sign-in. */
export class AntigravityProvider {
  constructor(manager, { executablePath, spawnImpl, loginSpawnImpl, transport = 'stream-json', signInPollMs = SIGN_IN_POLL_MS, signInStartMs = SIGN_IN_START_MS, signInLimitMs = SIGN_IN_LIMIT_MS, signInCodeConfirmMs = SIGN_IN_CODE_CONFIRM_MS, signOutPollMs = SIGN_OUT_POLL_MS, signOutLimitMs = SIGN_OUT_LIMIT_MS, signOutSettleMs = SIGN_OUT_SETTLE_MS, signOutTypeByMs = SIGN_OUT_TYPE_BY_MS, signOutEnterMs = SIGN_OUT_ENTER_MS, updateEveryMs = ANTIGRAVITY_UPDATE_EVERY_MS, launchStallMs = ANTIGRAVITY_LAUNCH_STALL_MS, slowStartMs = ANTIGRAVITY_SLOW_START_MS, now = Date.now } = {}) {
    Object.assign(this, { manager, executablePath, spawnImpl: spawnImpl || manager.spawnImpl || spawn, loginSpawnImpl, transport, signInPollMs, signInStartMs, signInLimitMs, signInCodeConfirmMs, signOutPollMs, signOutLimitMs, signOutSettleMs, signOutTypeByMs, signOutEnterMs, updateEveryMs, launchStallMs, slowStartMs, now });
    this.children = new Set(); this.closed = false; this.models = null; this.catalogSignature = ''; this.signIn = null;
    this.updateCheckedAt = -Infinity; this.updating = null; this.lastUpdate = null;
    // Launches carry Go's classic-TLS switch until a CLI refuses it (see antigravityEnvironment).
    this.classicTls = true;
  }
  /** True once, when a CLI's output shows its Go runtime refused the TLS switch; later launches leave it out. */
  tlsSwitchRefused(...texts) {
    if (!this.classicTls || !texts.some(antigravityTlsSwitchRefused)) return false;
    this.classicTls = false;
    return true;
  }
  async executable() {
    const candidates = [this.executablePath, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'agy', 'bin', process.platform === 'win32' ? 'agy.exe' : 'agy'),
      process.env.HOME && path.join(process.env.HOME, '.local', 'bin', 'agy'),
      ...String(process.env.PATH || '').split(path.delimiter).filter(Boolean).map(dir => path.join(dir, process.platform === 'win32' ? 'agy.exe' : 'agy'))].filter(Boolean);
    for (const candidate of candidates) { try { await access(candidate); return candidate; } catch { /* try the next location */ } }
    return null;
  }
  async profile() {
    if (!this.profileReady) this.profileReady = prepareAntigravityProfile(this.manager.dataDir).catch(error => { this.profileReady = null; throw error; });
    return this.profileReady;
  }
  async environment(options, home) { return antigravityEnvironment(this.manager.environment('antigravity'), home || await this.profile(), { ...options, classicTls: this.classicTls }); }
  /** Runs a short CLI command and collects its output, bounded by a timeout. */
  async command(executable, args, timeout = 20000) {
    const result = await this.commandOnce(executable, args, timeout);
    // A CLI that refused the TLS switch stopped before doing anything; run it once more without it.
    return this.tlsSwitchRefused(result.stderr, result.stdout) ? this.commandOnce(executable, args, timeout) : result;
  }
  async commandOnce(executable, args, timeout) {
    const env = await this.environment();
    const cwd = await this.profile();
    // Metadata commands check the shared sign-in too, so they take their turn at starting.
    const started = await acquireAntigravityStart(this.manager.dataDir);
    // agy's default logger creates cli.log as a symlink, which is incompatible
    // with Exomina's independently audited encrypted vault. Use its documented
    // explicit log sink for every entry point, including metadata commands.
    const logFile = process.platform === 'win32' ? 'NUL' : '/dev/null';
    let child;
    try {
      if (this.closed) {
        throw new Error('Gemini connection is closed.');
      }
      child = this.spawnImpl(executable, ['--log-file', logFile, ...args], {
        cwd, env, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      started();
      throw error;
    }
    return new Promise(resolve => {
      let stdout = '', stderr = '', settled = false, stoppedResult, stopTimer;
      const finish = result => { if (settled) return; settled = true; started(); clearTimeout(timer); clearTimeout(stopTimer); this.children.delete(child); resolve(result); };
      const stop = result => {
        if (settled || stoppedResult) return;
        stoppedResult = result; clearTimeout(timer); this.manager.stopChild(child);
        if (!settled) stopTimer = setTimeout(() => finish({ ...result, stderr: result.stderr + ' The process stop could not be confirmed.' }), 5000);
      };
      const timer = setTimeout(() => stop({ code: null, stdout, stderr: stderr || 'Antigravity CLI did not answer in time.' }), timeout);
      this.children.add(child);
      child.stdout?.on('data', chunk => { stdout = (stdout + chunk).slice(-200000); });
      child.stderr?.on('data', chunk => { stderr = (stderr + chunk).slice(-20000); });
      const failed = error => stop({ code: null, stdout, stderr: error.message });
      child.on('error', failed); child.stdout?.on('error', failed); child.stderr?.on('error', failed);
      child.on('close', code => finish(stoppedResult || { code, stdout, stderr }));
    });
  }
  async readModels() {
    const executable = await this.executable(); if (!executable) return { installed: false, models: [], error: ANTIGRAVITY_INSTALL };
    const result = await this.command(executable, ['models']);
    const models = result.code === 0 ? parseAntigravityModels(result.stdout) : [];
    if (models.length) return { installed: true, models, error: '' };
    // The progress line on stderr explains nothing; the CLI's own message or a plain fallback does.
    const detail = [result.stderr, result.stdout].map(value => String(value || '').replace(/^\s*Fetching available models\.*\s*$/gim, '').trim()).find(Boolean);
    return { installed: true, models, error: antigravityError(detail || (result.code === 0 ? 'Antigravity listed no models for this account.' : '')) };
  }
  async status() {
    await this.manager.prepare();
    const base = { id: 'antigravity', name: 'Antigravity', supportsTools: true, supportsImages: false, supportsImageAttachments: true, imageGeneration: { supported: false, available: false } };
    const { installed, models, error } = await this.readModels();
    if (!installed) return { ...base, installed: false, connected: false, detail: ANTIGRAVITY_INSTALL };
    this.models = models.length ? models : null;
    return { ...base, installed: true, connected: models.length > 0, detail: models.length ? 'Antigravity connected in Exomina’s own Google sign-in profile. Shared tools and attachments use Exomina’s permission controls. Your Google plan’s access and limits apply; automatic Google credits are disabled.' : error };
  }
  /** Plan limits from `agy --print /usage`. Metadata only: never sends a prompt. */
  async usage() {
    const executable = await this.executable(); if (!executable) throw new Error(ANTIGRAVITY_INSTALL);
    const observedAt = new Date().toISOString();
    const result = await this.command(executable, ['--print', '/usage'], 30000);
    if (result.code !== 0) throw new Error(antigravityError(String(result.stderr || result.stdout || '').trim() || 'Antigravity did not report usage.'));
    this.scheduleUpdate(executable);
    return { text: result.stdout, observedAt };
  }
  /** Keeps Google's CLI current in place of its own updater, which Exomina turns
   * off (see antigravityEnvironment). Runs the CLI's `update` command like any
   * metadata command: hidden and attached, so the version check it starts shares
   * Exomina's window-less console instead of opening a window. At most once per
   * updateEveryMs, after a usage read, and only while no other Antigravity
   * process runs. The caller never waits; a failed run waits for the next interval. */
  scheduleUpdate(executable) {
    const now = this.now();
    if (this.closed || this.updating || this.children.size || now - this.updateCheckedAt < this.updateEveryMs) return null;
    this.updateCheckedAt = now;
    const at = new Date(now).toISOString();
    this.updating = this.command(executable, ['update'], ANTIGRAVITY_UPDATE_TIMEOUT_MS)
      .then(result => ({ at, code: result.code, text: String(result.stdout || result.stderr || '').trim().slice(-500) }),
        error => ({ at, code: null, text: String(error?.message || error).slice(0, 500) }))
      .then(outcome => {
        this.lastUpdate = outcome;
        this.updating = null;
        if (outcome.code === 0) {
          this.models = null;
          this.catalogSignature = '';
          this.manager.modelCache?.delete('antigravity');
          this.manager.emit?.({ type: 'models.changed', provider: 'antigravity' });
        }
        return outcome;
      });
    return this.updating;
  }
  syncAcpModels(availableModels) {
    const raw = parseAntigravityAcpModels(availableModels);
    if (!raw.length) return null;
    const grouped = groupAntigravityModels(raw).map(model => ({ ...model, supportsImages: false, supportsImageAttachments: true }));
    const signature = JSON.stringify(grouped.map(m => [m.id, m.label, (m.efforts || []).map(e => e.id), m.defaultEffort]));
    this.models = raw;
    this.manager.modelCache?.set('antigravity', { time: this.now(), models: grouped });
    if (signature !== this.catalogSignature) {
      this.catalogSignature = signature;
      this.manager.emit?.({ type: 'models.changed', provider: 'antigravity', models: grouped });
    }
    return grouped;
  }
  async modelOptions() {
    const { models } = await this.readModels();
    if (models.length) this.models = models;
    const grouped = groupAntigravityModels(models).map(model => ({ ...model, supportsImages: false, supportsImageAttachments: true }));
    if (grouped.length) {
      this.catalogSignature = JSON.stringify(grouped.map(m => [m.id, m.label, (m.efforts || []).map(e => e.id), m.defaultEffort]));
    }
    return grouped;
  }
  async disconnect() {
    await this.manager.prepare();
    if (this.signIn) { await this.signIn.cancel(); await new Promise(resolve => setImmediate(resolve)); }
    for (const child of [...this.children]) this.manager.stopChild(child);
    // Google's CLI keeps the sign-in in the operating system's credential store,
    // which every profile folder shares; removing Exomina's profile folder alone
    // would leave Gemini signed in.
    const executable = await this.executable();
    if (executable) await this.signOutOfGoogle(executable);
    await resetAntigravityProfile(this.manager.dataDir);
    this.profileReady = null; this.models = null; this.manager.modelCache?.delete('antigravity');
    // Say so when the stored sign-in survived; never report a sign-out that did not happen.
    if (executable && (await this.readModels()).models.length) throw new Error('Gemini is still signed in. Google’s program did not confirm the sign-out within a minute, so its sign-in is still stored on this computer. Try Sign out again.');
  }
  /** Clears the Google sign-in the CLI keeps in the credential store. The CLI signs out
   * only in its interactive screen: print mode refuses /logout, there is no logout flag
   * or subcommand, and -i sends its text to the model as an ordinary prompt. So the
   * unmodified CLI runs in the private sign-in terminal, in the shared profile while no
   * reply can start there, with first-run setup marked done and the folder trusted so
   * nothing asks first, and Exomina types /logout once the input box is drawn and the
   * screen has been still for a moment. The browser launcher stays off as during
   * sign-in, so the sign-in screen the CLI shows next cannot open a page. Done is what
   * the person needs: the CLI reports it is not signed in. Returns whether that was
   * confirmed; the caller checks once more. */
  async signOutOfGoogle(executable) {
    const signedOut = result => !result.models.length && /not signed in/i.test(String(result.error || ''));
    if (signedOut(await this.readModels())) return true;
    const start = this.loginSpawnImpl || this.manager.loginSpawnImpl;
    if (!start) throw new Error('Signing out of Gemini needs Exomina’s private sign-in terminal, which is unavailable in this build.');
    let workspace;
    try { workspace = await acquireAntigravityTurn(this.manager.dataDir, {}, { idleOnly: true }); }
    catch (error) { throw new Error('Stop the Gemini reply or close its sign-in window before signing out.', { cause: error }); }
    let release = () => workspace.close();
    try {
      // A runtime that refuses the TLS switch exits at once, so it gets one launch without it.
      for (let attempt = 0; attempt < 2; attempt++) {
        await workspace.configure(null);
        await markAntigravitySetupDone(workspace.path);
        const child = await start(executable, ['--log-file', process.platform === 'win32' ? 'NUL' : '/dev/null'], { cwd: workspace.path, env: await this.environment({ signIn: true }, workspace.path) });
        this.children.add(child);
        let output = '', closed = false, ready = false, typed = false, settle, typeBy;
        const childClosed = new Promise(resolve => child.once('close', () => { closed = true; clearTimeout(settle); clearTimeout(typeBy); this.children.delete(child); resolve(); }));
        // Typed like a person: the command, a moment for its suggestion list, then Enter.
        const type = () => {
          if (typed || closed) return;
          typed = true; clearTimeout(settle); clearTimeout(typeBy);
          child.stdin.write('/logout');
          setTimeout(() => { if (!closed) child.stdin.write('\r'); }, this.signOutEnterMs).unref?.();
        };
        child.stdout?.setEncoding?.('utf8');
        child.stdout?.on('data', chunk => {
          output = (output + String(chunk)).slice(-16000);
          if (typed) return;
          if (!ready && antigravityPromptReady(output)) { ready = true; typeBy = setTimeout(type, this.signOutTypeByMs); typeBy.unref?.(); }
          if (ready) { clearTimeout(settle); settle = setTimeout(type, this.signOutSettleMs); settle.unref?.(); }
        });
        child.stdout?.on('error', () => {}); child.stdin?.on?.('error', () => {}); child.on('error', () => {});
        const deadline = this.now() + this.signOutLimitMs;
        let done = false;
        while (!done && !closed && this.now() < deadline) {
          await Promise.race([childClosed, pause(this.signOutPollMs)]);
          done = signedOut(await this.readModels());
        }
        if (!closed) {
          this.manager.stopChild(child);
          if (!await Promise.race([childClosed.then(() => true), pause(5000).then(() => false)])) {
            // Keep the profile locked until the CLI really ends, as a sign-in does.
            workspace.block(); release = () => { childClosed.then(() => workspace.close()).catch(() => {}); };
            return done;
          }
        }
        if (done) return true;
        if (!this.tlsSwitchRefused(output)) return signedOut(await this.readModels());
      }
      return false;
    } finally { await Promise.resolve(release()).catch(() => {}); }
  }
  /** Signs in the way Google's CLI does on a desktop, without a console window or
   * copied links. The unmodified CLI runs in a private terminal in Exomina's own
   * profile; Exomina picks its personal Google account option and opens the official
   * Google page in the person's normal browser. After they approve, Google returns
   * to the waiting CLI by itself. A code is only needed when the browser cannot
   * return; it then goes straight to the CLI. Exomina never sees tokens, and the
   * terminal's output is never recorded. */
  async connect() {
    await this.manager.prepare();
    const executable = await this.executable(); if (!executable) throw new Error(ANTIGRAVITY_INSTALL);
    const open = this.signIn;
    if (open && !open.finished) {
      if (!open.codeSubmitted) return { message: 'Gemini sign-in is already open. Finish it in your browser.', ...(open.url ? { url: open.url } : {}), loginId: open.id, codeRequested: open.codeRequested };
      // A code went to the CLI but no sign-in followed. Signing in again starts over
      // with a fresh Google page and code instead of returning to the spent one.
      await open.cancel(); await new Promise(resolve => setImmediate(resolve));
    }
    const start = this.loginSpawnImpl || this.manager.loginSpawnImpl;
    if (!start) throw new Error('Gemini sign-in needs Exomina’s private sign-in terminal, which is unavailable in this build.');
    if ((await this.readModels()).models.length) {
      this.manager.modelCache?.delete('antigravity');
      this.manager.emit?.({ type: 'auth.completed', provider: 'antigravity', success: true });
      return { message: 'Gemini is already signed in.' };
    }
    const workspace = await acquireAntigravityTurn(this.manager.dataDir, {}, { idleOnly: true });
    let child;
    try { await workspace.configure(null); child = await start(executable, ['--log-file', process.platform === 'win32' ? 'NUL' : '/dev/null'], { cwd: workspace.path, env: await this.environment({ signIn: true }) }); }
    catch (error) { await workspace.close(); throw error; }
    this.children.add(child);
    const session = { id: randomUUID(), child, url: '', output: '', chose: false, codeRequested: false, codeSubmitted: false, finished: false, closed: false };
    this.signIn = session;
    const emit = event => this.manager.emit?.({ ...event, provider: 'antigravity', loginId: session.id });
    const childClosed = new Promise(resolve => child.once('close', code => { session.closed = true; this.children.delete(child); resolve(code); }));
    return new Promise((resolve, reject) => {
      let settled = false, polling = false;
      const settle = (error, value) => { if (settled) return; settled = true; error ? reject(error) : resolve(value); };
      const finish = async ({ error, completed = false } = {}) => {
        if (session.finished) return;
        session.finished = true;
        clearTimeout(startTimer); clearTimeout(limit); clearInterval(poll); clearTimeout(session.confirmTimer);
        if (!session.closed) this.manager.stopChild(child);
        let timer;
        const stopped = session.closed || await Promise.race([childClosed.then(() => true), new Promise(done => { timer = setTimeout(() => done(false), 5000); })]);
        clearTimeout(timer);
        if (stopped) await workspace.close().catch(() => {});
        else { workspace.block(); childClosed.then(() => workspace.close()).catch(() => {}); }
        if (this.signIn === session) this.signIn = null;
        if (completed) {
          this.models = null; this.manager.modelCache?.delete('antigravity');
          emit({ type: 'auth.completed', success: true });
          settle(null, { message: 'Gemini is signed in.' });
        } else if (error) {
          if (session.url) emit({ type: 'auth.error', message: error.message });
          settle(error);
        } else settle(null, { message: 'Gemini sign-in cancelled. Your previous sign-in was not removed.' });
      };
      session.cancel = () => finish();
      const signedIn = () => this.readModels().then(result => result.models.length > 0, () => false);
      // A CLI whose profile is already signed in opens its normal screen instead of Google's page.
      const startTimer = setTimeout(async () => {
        const already = await signedIn();
        if (session.url || session.finished) return;
        await finish(already ? { completed: true } : { error: new Error('Google’s sign-in page did not appear in time. Try signing in again.') });
      }, this.signInStartMs);
      // A code Google never confirms ends this sign-in, so the next attempt gets a fresh page and code.
      session.confirm = async () => {
        if (session.finished) return;
        const done = await signedIn();
        if (session.finished) return;
        await finish(done ? { completed: true } : { error: new Error('Google did not confirm that code. Sign in again for a new Google page and code. Your previous sign-in was not removed.') });
      };
      const limit = setTimeout(() => finish({ error: new Error('Gemini sign-in was not finished within 10 minutes. Try signing in again.') }), this.signInLimitMs);
      // Success is what the person needs: the same profile can list their Gemini models.
      const check = async () => {
        if (!session.url || session.finished || polling) return;
        polling = true;
        try { if ((await this.readModels()).models.length && !session.finished) await finish({ completed: true }); }
        catch { /* keep waiting for Google's return */ }
        finally { polling = false; }
      };
      const poll = setInterval(check, this.signInPollMs);
      // The CLI redraws when Google hands the sign-in back, so new output prompts an early check.
      let soon;
      const checkSoon = () => { clearTimeout(soon); soon = setTimeout(check, 700); soon.unref?.(); };
      child.stdout.setEncoding?.('utf8');
      child.stdout.on('data', chunk => {
        if (session.finished) return;
        if (session.url) checkSoon();
        session.output = (session.output + String(chunk)).slice(-64000);
        // A runtime that refused the TLS switch exits at once; signing in again launches without it.
        this.tlsSwitchRefused(session.output);
        if (!session.chose && antigravityLoginMenu(session.output)) { session.chose = true; child.stdin.write('\r'); }
        const parsed = loginOutput(session.output, 'antigravity');
        if (parsed.url && !session.url) {
          session.url = parsed.url; clearTimeout(startTimer);
          emit({ type: 'auth.url', url: parsed.url });
          settle(null, { message: 'Finish signing in to Google in your browser. Gemini connects here automatically.', url: parsed.url, loginId: session.id });
        }
        if (parsed.codeRequested && !session.codeRequested && !session.codeSubmitted) { session.codeRequested = true; emit({ type: 'auth.codeRequested' }); }
      });
      child.stdout.on('error', () => {});
      child.stdin?.on?.('error', () => {});
      child.on('error', () => finish({ error: new Error('Gemini sign-in could not start. Try signing in again.') }));
      childClosed.then(async () => {
        if (session.finished) return;
        // The CLI may end on its own after a successful sign-in.
        const done = await signedIn();
        await finish(done ? { completed: true } : { error: new Error('Gemini sign-in closed before it finished. Your previous sign-in was not removed. Try signing in again.') });
      });
    });
  }
  /** Fallback when the browser could not return to the CLI: the code Google shows goes straight to it. */
  async submitLoginCode(id, value) {
    const session = this.signIn;
    if (!session || session.id !== id || session.finished || session.closed || !session.codeRequested || session.codeSubmitted) throw new Error('This sign-in is no longer waiting for a code. Sign in again.');
    const code = loginCode(value);
    session.codeSubmitted = true; session.codeRequested = false;
    const write = text => new Promise((resolve, reject) => session.child.stdin.write(text, error => error ? reject(new Error('The sign-in process closed before accepting the code. Sign in again.')) : resolve()));
    await write(code); await new Promise(resolve => setTimeout(resolve, 30));
    if (session.finished) throw new Error('This sign-in was cancelled. Sign in again.');
    await write('\r');
    clearTimeout(session.confirmTimer);
    session.confirmTimer = setTimeout(() => session.confirm?.().catch(() => {}), this.signInCodeConfirmMs);
    return { message: 'Code sent to Google’s sign-in process. Waiting for confirmation.' };
  }
  async cancelLogin(id) {
    const session = this.signIn;
    if (!session || session.id !== id) return { cancelled: false };
    await session.cancel();
    return { cancelled: true };
  }
  async run(options, state) {
    if (options.requestKind === 'rnd' && (options.transport || this.transport) !== 'acp') {
      throw Error('Gemini R&D requires the host-controlled ACP connection.');
    }
    if ((options.transport || this.transport) === 'acp' && !options.noTools) {
      return runAntigravityAcp(this, options, state, {
        installMessage: ANTIGRAVITY_INSTALL,
        explain: antigravityExplanation,
        formatError: antigravityError,
      });
    }
    const executable = await this.executable(); if (!executable) throw new Error(ANTIGRAVITY_INSTALL);
    const dataDir = this.manager.dataDir, notice = text => this.manager.emit?.({ type: 'chat.notice', conversationId: state.conversationId, text });
    // Each chat runs in its own profile folder, so chats and scheduled tasks reply side by side.
    // A session saved before chats had their own folder stays in the shared profile it began in.
    const saved = parseAntigravitySession(options.sessionId);
    let lane = saved.lane, resume = saved.id, temporary = false;
    if (!options.sessionId) {
      const own = state.conversationId ? antigravityLaneId(state.conversationId) : null;
      // A second turn for a chat that is already replying is a helper; it gets a folder of its own.
      temporary = Boolean(!own || options.noTools || options.noPersistence || options.ephemeral || antigravityLaneBusy(dataDir, own));
      lane = temporary ? antigravityLaneId(randomUUID()) : own;
    } else if (lane && !(await antigravityLaneExists(dataDir, lane))) {
      resume = undefined;
      notice('Gemini’s saved session for this chat is no longer on this computer, so this reply starts a new one. Earlier context comes from Exomina’s own chat memory.');
    }
    state.antigravityLane = lane;
    const workspace = await acquireAntigravityTurn(dataDir, state, { lane, onWait: ({ reason }) => notice(reason === 'sign-in'
      ? 'Waiting for the open Gemini sign-in to finish. This reply starts right after; Stop cancels the wait.'
      : lane ? 'Waiting for this chat’s other Gemini reply to finish. This reply starts right after; Stop cancels the wait.'
        : 'Waiting for another Gemini reply to finish. This chat began before Gemini chats could run side by side, so it still shares the older Gemini profile. This reply starts right after; Stop cancels the wait.') });
    const discard = async () => { await workspace.close(); if (temporary) await removeAntigravityLane(dataDir, lane).catch(() => {}); };
    let tools, content;
    try {
      tools = await antigravityToolLease(this.manager, state, options);
      await workspace.configure(tools?.config);
      if (state.cancelled) {
        throw new Error('Stopped.');
      }
      content = antigravityMessageContent(options, tools);
    } catch (error) {
      tools?.close();
      await discard();
      state.adapterCancel = null;
      throw error;
    }
    // Thinking comes from the CLI's transcript in this chat's profile folder, read as steps finish.
    const thinking = new AntigravityThinkingReader(workspace.path);
    if (resume) await thinking.bind(resume);
    let thinkingRead = null, thinkingTimer = null;
    const readThinking = () => thinkingRead ||= thinking.read()
      .then(items => { if (!state.cancelled) showAntigravityThinking(items, state, this.manager); })
      .finally(() => { thinkingRead = null; });
    // The process has exited, so its transcript is complete; a read already under way finishes first.
    const drainThinking = async () => { await thinkingRead; await readThinking(); };
    // The thinking level is part of Google's model slug, so the level choice selects the slug.
    const model = antigravityModelSlug(this.models, optionalChoice(options.model), optionalChoice(options.effort));
    // --print-timeout 0s waits until the turn completes (documented by agy --help); Stop cancels it.
    const args = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--print-timeout', '0s', '--sandbox', '--disable-slash-commands', '--log-file', process.platform === 'win32' ? 'NUL' : '/dev/null',
      ...(resume ? ['--conversation', resume] : []), ...(model ? ['--model', model] : [])];
    let child, started = () => {};
    try {
      const env = await this.environment(undefined, workspace.path); await this.manager.checkWorkspace?.(state);
      // Login-renewal guard: this process finishes starting before the next Gemini process launches.
      started = await acquireAntigravityStart(dataDir, { state });
      child = this.manager.spawn(executable, args, 'antigravity', workspace.path, env);
    }
    catch (error) { started(); tools?.close(); await discard(); state.adapterCancel = null; throw error; }
    child.once?.('close', started); child.once?.('error', started); child.stdout?.once?.('data', started);
    // A retry of a launch that never read its message reports when its new process is up.
    const retry = options.retryAttempt;
    if (retry) child.once?.('spawn', () => { if (state.cancelled || retry.cancelled || retry.started) return; retry.started = true; retry.report?.('started', 'Started Gemini’s program again.'); });
    this.children.add(child);
    let stallTimer, slowTimer, settleExit = () => {};
    // Stop ends the wait itself; a process that ignores the stop is caught by the stop check in finally.
    state.adapterCancel = () => { clearTimeout(stallTimer); clearTimeout(slowTimer); tools?.close(); this.manager.stopChild(child); settleExit(); };
    let stderr = '', stray = '', final = null, pipeError = null, childClosed = false, exited = false, stallExited = false, closed, exitCode = null, exitSignal = null, stall = () => {};
    // Evidence that a launch did nothing. The CLI takes its message as one complete
    // NDJSON line. stdin's 'finish' comes only once the whole line has left
    // Exomina's end of the pipe; on Windows, libuv's shutdown also waits while the
    // CLI is alive until it has read the pipe empty. Without 'finish' the CLI has
    // not read the whole line, so it cannot have acted on it: a message larger
    // than the pipe's buffer that it never read fails with "write EOF" instead.
    // (A smaller unread message gets 'finish' as the pipe closes at exit, which
    // looks like a read; such an exit is explained but not retried.) A step, a
    // result or a host tool call would show that the CLI did something anyway.
    let promptFlushed = false, progressed = false, stalled = false;
    const launchedAt = this.now();
    const childCompletion = new Promise(resolve => { closed = resolve; });
    const redact = value => tools ? tools.redact(value) : String(value || '');
    child.stderr?.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-8000); });
    const lines = readline.createInterface({ input: child.stdout });
    lines.on('line', line => {
      if (state.cancelled || !line.trim()) return;
      let event = null; try { event = JSON.parse(redact(line)); } catch { /* not an event */ }
      // Lines that are not stream events (plain text, or JSON status lines) are kept only to explain a failure.
      if (!event || typeof event !== 'object' || !['init', 'step_update', 'result'].includes(event.event)) stray = (stray + '\n' + redact(line)).slice(-4000);
      if (!event || typeof event !== 'object') return;
      if (event.event === 'step_update' || event.event === 'result') progressed = true;
      // Any later step invalidates an earlier result so a cut-off continuation cannot pass as success.
      if (event.event === 'step_update') final = null;
      const result = applyAntigravityEvent(event, state, this.manager);
      if (result) final = result;
      if (state.antigravityConversation && state.antigravityConversation !== thinking.conversationId) {
        thinking.bind(state.antigravityConversation, { fresh: state.antigravityConversation !== resume });
        thinkingTimer ||= setInterval(readThinking, 500);
      }
      if (event.step_update?.state === 'DONE') readThinking();
    });
    const exit = new Promise(resolve => {
      let settled = false;
      const finish = code => { if (settled) return; settled = true; resolve(code); };
      const failed = error => { if (settled) return; pipeError = error || new Error('A pipe to Gemini’s program failed.'); tools?.close(); this.manager.stopChild(child); finish(null); };
      // A live process that has not read its message by the stall limit is stuck while starting.
      stall = () => { if (settled || promptFlushed || progressed || tools?.used?.() || state.cancelled) return; stalled = true; stallExited = exited; tools?.close(); this.manager.stopChild(child); finish(null); };
      settleExit = () => finish(null);
      // 'exit' can come long before 'close' when another process still holds the CLI's pipes.
      child.on('exit', (code, signal) => { exited = true; exitCode = code ?? null; exitSignal = signal ?? null; });
      child.on('close', (code, signal) => { childClosed = true; exited = true; exitCode = code ?? exitCode; exitSignal = signal ?? exitSignal; closed(); finish(code); }); child.on('error', failed);
      for (const stream of [child.stdin, child.stdout, child.stderr, lines]) stream?.on('error', failed);
    });
    child.stdin?.once?.('finish', () => { promptFlushed = true; });
    // The CLI's last words and exit status arrive with its close; wait briefly for them.
    const lastWords = async () => {
      if (childClosed) return;
      let timer;
      await Promise.race([childCompletion, new Promise(resolve => { timer = setTimeout(resolve, 5000); })]);
      clearTimeout(timer);
    };
    try {
      // Closing stdin after the one prompt ends the session once this turn's result arrives.
      child.stdin.end(JSON.stringify({ event: 'user', message: { content } }) + '\n');
      if (this.launchStallMs > 0) stallTimer = setTimeout(stall, this.launchStallMs);
      if (this.slowStartMs > 0 && (!(this.launchStallMs > 0) || this.slowStartMs < this.launchStallMs)) slowTimer = setTimeout(() => {
        if (childClosed || promptFlushed || progressed || tools?.used?.() || state.cancelled) return;
        notice(`Gemini’s program has not read your message yet after ${duration(this.slowStartMs)}.` + (this.launchStallMs > 0
          ? ` If it still has not after ${duration(this.launchStallMs)}, Exomina stops it${options.launchRetried ? '' : ' and starts it once more'}. Stop cancels.`
          : ' Stop cancels.'));
      }, this.slowStartMs);
      const code = await exit;
      clearTimeout(stallTimer); clearTimeout(slowTimer); clearInterval(thinkingTimer);
      if (state.cancelled) throw new Error('Stopped.');
      await drainThinking();
      // The launch ended before the CLI took the whole message: nothing ran (the old
      // "write EOF" case). Explain it with the CLI's own words; one retry is safe.
      // A stall was judged while the process was alive; stopping it then closes the pipe.
      const idle = () => !progressed && !tools?.used?.() && (stalled || !promptFlushed);
      if (idle()) {
        await lastWords();
        if (state.cancelled) throw new Error('Stopped.');
        // A runtime that refused the TLS switch is relaunched without it by the one retry.
        this.tlsSwitchRefused(stderr, stray);
        // Output that arrived with the close still counts: decide again with all of it.
        if (idle()) throw antigravityLaunchFailure({ stderr: redact(stderr), stdout: redact(stray), code: exitCode, signal: exitSignal, ms: this.now() - launchedAt,
          stalled: stalled && !stallExited, stallMs: this.launchStallMs, spawnError: /^spawn\b/.test(pipeError?.syscall || '') ? redact(pipeError.message) : null });
        pipeError ??= new Error(stalled ? `Exomina stopped Gemini’s program because it had not read your whole message after ${duration(this.launchStallMs)}, but it had already started working.`
          : 'Gemini’s program ended while Exomina was still handing it your message.');
      }
      // A pipe failed after the CLI may have had the message: whatever it did cannot be confirmed.
      if (pipeError) {
        await lastWords();
        const { said } = antigravityExplanation(redact(stderr), redact(stray));
        throw Object.assign(new Error(runtimeError(redact(pipeError.message)) + (said ? ` Gemini’s program printed: “${said}”` : '')), { handoffUnsafe: true });
      }
      if (final?.conversation_id) state.sessionId = antigravityLaneSession(lane, final.conversation_id);
      if (final?.status !== 'SUCCESS' || final?.error || (code != null && code !== 0) || exitSignal) {
        // A small message reads as delivered when a refusing runtime exits, so there is no retry; the next launch leaves the switch out.
        if (!final) { await lastWords(); this.tlsSwitchRefused(stderr, stray); }
        const redactedError = final?.error ? redact(typeof final.error === 'string' ? final.error : final.error.message || JSON.stringify(final.error)) : '';
        const redactedStderr = redact(stderr), redactedStray = redact(stray);
        if (isAntigravityInlineMediaBudgetText(redactedError) || isAntigravityInlineMediaBudgetText(redactedStderr) || isAntigravityInlineMediaBudgetText(redactedStray)) {
          throw createInlineMediaBudgetError(
            [redactedError, redactedStderr, redactedStray].find(isAntigravityInlineMediaBudgetText),
            { hadTool: Boolean(state.hadTool), hadSession: Boolean(resume) }
          );
        }
        if (final?.error) throw new Error(antigravityError(final.error));
        const { known, said } = antigravityExplanation(redactedStderr, redactedStray);
        throw new Error(known || said || (exitSignal ? `Antigravity CLI stopped by signal ${exitSignal}.` : `Antigravity CLI exited with code ${code}.`));
      }
      const response = typeof final.response === 'string' ? final.response : '';
      if (isAntigravityInlineMediaBudgetReply(state.replyText) || (!state.replyText && isAntigravityInlineMediaBudgetReply(response))) {
        throw createInlineMediaBudgetError(state.replyText || response, {
          hadTool: Boolean(state.hadTool),
          hadSession: Boolean(resume),
          streamedErrorText: state.replyText || '',
        });
      }
      let text = state.replyText || '';
      if (!state.text && response) {
        this.manager.delta(state, response);
        text = response;
      } else if (state.hadTool && !text.trim()) {
        if (response.trim() && !isEchoedAntigravityNotes(response, state)) {
          this.manager.delta(state, response);
          text = response;
        } else {
          text = '';
        }
      } else if (!state.hadTool && !text) {
        text = state.text || '';
      }
      state.turnEnded = true;
      return { sessionId: state.sessionId, text };
    } finally {
      clearTimeout(stallTimer); clearTimeout(slowTimer); clearInterval(thinkingTimer); started(); tools?.close(); lines.close(); this.children.delete(child); state.adapterCancel = null;
      if (!childClosed) {
        let timer;
        const stopped = await Promise.race([childCompletion.then(() => true), new Promise(resolve => { timer = setTimeout(() => resolve(false), 5000); })]);
        clearTimeout(timer);
        if (!stopped) { workspace.block(); childCompletion.then(() => workspace.close()).catch(() => {}); throw Object.assign(new Error('Antigravity could not confirm that its process stopped. Restart Exomina before using this connection again.'), { handoffUnsafe: true }); }
      }
      await discard();
    }
  }
  close() { this.closed = true; this.signIn?.cancel?.().catch?.(() => {}); for (const child of this.children) this.manager.stopChild(child); this.children.clear(); }
}
