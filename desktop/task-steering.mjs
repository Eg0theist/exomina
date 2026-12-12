// Follow-up steering: live status of the main task, narrowing guards the host
// enforces, delivery acknowledgement and file ownership for lane-scoped writes.
// Guards only ever remove abilities. Nothing here can grant one.
import path from 'node:path';
import { open, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

export const GUARD_KINDS = {
  no_push: 'No pushing or publishing to remote repositories',
  no_install: 'No Exomina installs or restarts to update',
  read_only: 'Read only: no edits, commands or outside actions',
  deny_command: 'Blocked command',
};
const MAX_GUARDS = 20, MAX_TOUCHED = 400, MAX_COMMANDS = 200;

// Over-matching is acceptable for a guard: a false block is visible and the
// user can lift it, a missed push cannot be taken back.
const PUSH = [
  /\bgit(?:\.exe)?\b[^\n;&|]*?\bpush\b/i,
  /\bgh(?:\.exe)?\s+(?:pr\s+(?:create|merge|ready)|release\s+(?:create|upload|edit)|repo\s+(?:create|sync|edit))\b/i,
  /\bgh(?:\.exe)?\s+api\b[^\n;&|]*(?:-X|--method)\s*(?:POST|PUT|PATCH|DELETE)\b/i,
];
const INSTALL = [/install-windows\.ps1/i, /\bExomina[- _]?Setup\b/i, /\bmsiexec\b/i];
const READ_ONLY_BROWSER = new Set(['browser_snapshot', 'browser_inspect', 'browser_tabs']);
const READ_ONLY_KINDS = new Set(['read', 'memory']);

const flat = value => String(value || '').toLowerCase().replace(/[‘’‚‛]/g, "'").replace(/[“”„]/g, '"').replace(/\s+/g, ' ').trim();
const hostTool = tool => String(tool || '').replace(/^claude\.mcp__exomina__/, '');

/** Why a guard blocks this permission subject, or null. Subjects come from
 * hostAction, claudeAction, acpAction or the Codex approval mapping. */
export function guardBlocks(guard, action = {}) {
  const kind = action.kind || 'other', tool = hostTool(action.tool), target = String(action.target || '');
  switch (guard?.kind) {
    case 'no_push':
      if (tool === 'github_write') return true;
      return kind === 'execute' && PUSH.some(pattern => pattern.test(target));
    case 'no_install':
      if (kind === 'restart' || tool === 'app_restart_to_update') return true;
      return kind === 'execute' && INSTALL.some(pattern => pattern.test(target));
    case 'read_only':
      if (READ_ONLY_KINDS.has(kind) || READ_ONLY_BROWSER.has(tool)) return false;
      return true;
    case 'deny_command': {
      const command = flat(guard.command);
      return !!command && kind === 'execute' && flat(target).includes(command);
    }
    default: return false;
  }
}

/** The first active guard that denies the action, as a policy verdict. */
export function guardVerdict(guards, action) {
  const guard = (guards || []).find(item => guardBlocks(item, action));
  if (!guard) return null;
  const what = guard.kind === 'deny_command' ? `${GUARD_KINDS.deny_command}: ${guard.command}` : GUARD_KINDS[guard.kind];
  return { decision: 'deny', guard, reason: `Blocked by your instruction in this chat (${what}): "${String(guard.quote).slice(0, 160)}". Only you can lift it, from the chat's guard list.` };
}

// A follow-up steers only on the user's own words. The intent check is a floor
// against misuse, not a classifier: the quote must plausibly ask for this.
const INTENT = {
  no_push: /push|github|\bgit\b|remote|upload|publish|release|veröffentlich|hochlad/i,
  no_install: /install|restart|update|neustart|neu starten|aktualisier/i,
  read_only: /read[- ]?only|don'?t (?:change|edit|touch|modify|write)|do not (?:change|edit|touch|modify|write)|only (?:look|read|check|inspect)|no (?:changes|edits)|nichts (?:ändern|anfassen)|nur (?:lesen|schauen|ansehen)/i,
  stop: /\b(?:stop|halt|cancel|abort|kill|quit|end it|enough)\b|aufhören|abbrechen|stopp|anhalten/i,
};
export function checkQuote(userText, quote, intent, command) {
  const text = flat(userText), said = flat(quote).replace(/^["']|["']$/g, '');
  if (said.length < 4) throw Error('Quote the user\'s exact words that ask for this.');
  if (!text.includes(said)) throw Error('The quote must be the user\'s exact words from this follow-up. Steering acts only on what the user said.');
  if (intent === 'deny_command') {
    if (!command || flat(command).length < 2) throw Error('Name the command to block.');
    if (!said.includes(flat(command))) throw Error('The quoted words must contain the command being blocked.');
    return said;
  }
  if (!INTENT[intent]?.test(said)) throw Error('Those words do not ask for this. Steer only on an explicit instruction, and otherwise tell the user what you would change.');
  return said;
}

export function normalizeGuards(value) {
  return (Array.isArray(value) ? value : []).filter(item => item && GUARD_KINDS[item.kind] && typeof item.id === 'string').slice(-MAX_GUARDS);
}

/** Adds a guard to a chat. Duplicates collapse onto the existing guard. */
export function addGuard(chat, { kind, command, quote, followupId, now = new Date() }) {
  if (!GUARD_KINDS[kind]) throw Error('Choose no_push, no_install, read_only or deny_command.');
  chat.guards = normalizeGuards(chat.guards);
  const key = kind + '\0' + flat(command || '');
  const existing = chat.guards.find(item => item.kind + '\0' + flat(item.command || '') === key);
  if (existing) return { guard: existing, added: false };
  if (chat.guards.length >= MAX_GUARDS) throw Error('This chat already has the maximum number of guards.');
  const guard = { id: randomUUID(), kind, ...(kind === 'deny_command' ? { command: String(command).trim().slice(0, 200) } : {}), quote: String(quote).trim().slice(0, 500), ...(followupId ? { followupId } : {}), createdAt: now.toISOString() };
  chat.guards.push(guard);
  return { guard, added: true };
}
export function removeGuard(chat, id) {
  const before = normalizeGuards(chat.guards);
  chat.guards = before.filter(item => item.id !== id);
  return chat.guards.length !== before.length;
}

const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'workspace_write', 'workspace_edit', 'mcp__exomina__workspace_write', 'mcp__exomina__workspace_edit']);
const COMMAND_TOOLS = new Set(['Bash', 'PowerShell', 'commandExecution', 'workspace_shell', 'mcp__exomina__workspace_shell', 'terminal_input', 'mcp__exomina__terminal_input']);
const key = file => process.platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file);

function eventPaths(name, input) {
  if (!input || typeof input !== 'object') return [];
  if (name === 'fileChange') return (input.changes || []).map(change => change?.path).filter(item => typeof item === 'string');
  if (WRITE_TOOLS.has(name)) return [input.file_path || input.notebook_path || input.path].filter(item => typeof item === 'string' && item);
  return [];
}
function eventCommand(name, input) {
  if (!COMMAND_TOOLS.has(name) || !input || typeof input !== 'object') return '';
  const command = input.command ?? input.input ?? input.text;
  return Array.isArray(command) ? command.join(' ') : String(command || '');
}

/** Per-run record of what the main task is doing, kept beside the run. */
export function steeringState(run) {
  return run.steering ??= { touched: new Map(), followupFiles: new Map(), commands: [], violations: [] };
}

/** Observe a main-task tool event. Returns a guard violation for a command that
 * started without asking (Codex at Full access), or null. */
export function observeMainTool(run, event, { resolve, guards = [] }) {
  const state = steeringState(run), name = String(event.name || ''), at = new Date().toISOString();
  for (const file of eventPaths(name, event.input)) {
    const absolute = resolve(file);
    if (!absolute) continue;
    state.touched.delete(key(absolute)); state.touched.set(key(absolute), { path: absolute, tool: name, at });
    if (state.touched.size > MAX_TOUCHED) state.touched.delete(state.touched.keys().next().value);
  }
  const command = eventCommand(name, event.input);
  if (command && (!event.status || event.status === 'running')) {
    state.commands.push(command.slice(0, 4000)); if (state.commands.length > MAX_COMMANDS) state.commands.shift();
    if (name === 'commandExecution') {
      const verdict = guardVerdict(guards, { kind: 'execute', tool: 'codex.command', target: command });
      if (verdict) { const violation = { command: command.slice(0, 500), reason: verdict.reason, at }; state.violations.push(violation); return violation; }
    }
  }
  return null;
}

/** Whether the main task has written this file or named it in a command this run.
 * Commands are a heuristic for shell edits Exomina cannot attribute exactly. */
export function ownedByMain(run, absolute) {
  const state = steeringState(run), id = key(absolute);
  if (state.touched.has(id)) return { owned: true, reason: 'the main task has edited it' };
  const base = path.basename(absolute).toLowerCase();
  if (base.length >= 3 && state.commands.some(command => command.toLowerCase().includes(base))) return { owned: true, reason: 'the main task has used it in a command' };
  return { owned: false };
}
export function recordFollowupWrite(run, absolute, followupId) {
  steeringState(run).followupFiles.set(key(absolute), { path: absolute, followupId, at: new Date().toISOString() });
}

const BACKGROUND = /Output is being written to:\s*(\S[^\r\n]*?\.output)\b/g;
async function tail(file, bytes) {
  const info = await stat(file);
  const handle = await open(file, 'r');
  try {
    const length = Math.min(bytes, info.size), buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, info.size - length);
    let text = buffer.toString('utf8');
    if (info.size > length) text = text.replace(/^[^\n]*\n/, ''); // drop the cut-off first line
    return { size: info.size, modifiedAt: info.mtime.toISOString(), text };
  } finally { await handle.close(); }
}
const ago = (iso, now) => iso ? Math.max(0, Math.round((now - Date.parse(iso)) / 1000)) : null;
const tailText = (value, limit) => { const text = String(value || ''); return text.length > limit ? '…' + text.slice(-limit) : text; };

/** Structured status of the main task, read at call time. */
export async function liveStatus({ run, chat, now = Date.now(), backgroundRoot }) {
  if (!run) return { running: false, note: 'No main task is running in this chat.' };
  const message = run.message, steps = message.activity || [], state = steeringState(run);
  const toolSteps = steps.filter(step => step.kind === 'tool');
  const summary = step => ({ step: step.title || step.name, tool: step.name, target: step.target, status: step.status,
    ...(step.status === 'running' ? { runningForSec: ago(step.startedAt, now) } : { endedSecAgo: ago(step.endedAt, now) }),
    ...(step.permission ? { permission: step.permission } : {}), ...(step.output ? { outputTail: tailText(step.output, step.status === 'running' ? 1500 : 600) } : {}) });
  const background = [];
  if (backgroundRoot) {
    const seen = new Set(), root = key(backgroundRoot) + path.sep;
    for (const step of toolSteps.slice(-60).reverse()) {
      for (const match of String(step.output || '').matchAll(BACKGROUND)) {
        const file = path.resolve(match[1].trim());
        if (seen.has(key(file)) || !(key(file).startsWith(root)) || background.length >= 4) continue;
        seen.add(key(file));
        try { const read = await tail(file, 2000); background.push({ startedBy: step.target || step.name, file: path.basename(file), size: read.size, lastWriteSecAgo: ago(read.modifiedAt, now), outputTail: read.text }); }
        catch { background.push({ startedBy: step.target || step.name, file: path.basename(file), unavailable: true }); }
      }
    }
  }
  const followups = (message.followups || []).map(item => ({ id: item.id, request: String(item.text || '').slice(0, 300), answer: item.status, task: item.taskStatus,
    deliveredToMain: item.deliveredToMain ?? null, ...(item.deliveredAt ? { deliveredSecAgo: ago(item.deliveredAt, now), mainStepsSinceDelivery: toolSteps.filter(step => step.startedAt > item.deliveredAt).length } : {}),
    acknowledged: !!item.acknowledgedAt || (!!item.taskStatus && item.taskStatus !== 'pending'),...(item.remindedAt ? { reminded: true } : {}), ...(item.summary ? { summary: item.summary.slice(0, 500) } : {}) }));
  return {
    running: !run.cancelled, provider: message.provider, startedSecAgo: ago(message.startedAt, now), acceptingFollowups: run.acceptingFollowups !== false,
    now: toolSteps.filter(step => step.status === 'running').map(summary),
    background,
    recent: toolSteps.filter(step => step.status !== 'running').slice(-8).map(summary),
    latestText: tailText(message.content, 1200) || tailText([...steps].reverse().find(step => step.kind === 'note')?.text, 1200),
    followups,
    guards: normalizeGuards(chat?.guards).map(({ id, kind, command, quote, createdAt }) => ({ id, kind, ...(command ? { command } : {}), quote, createdAt })),
    guardStops: state.violations.slice(-5),
    files: { mainTask: [...state.touched.values()].slice(-40).map(item => item.path), followups: [...state.followupFiles.values()].map(item => item.path) },
  };
}

/** Delivered follow-ups the main task has not acknowledged after several of its own steps. */
export function unacknowledged(run, { steps = 3 } = {}) {
  const tools = (run.message.activity || []).filter(step => step.kind === 'tool');
  return (run.message.followups || []).filter(item => item.deliveredToMain && item.deliveredAt && !item.remindedAt && item.taskStatus === 'pending'
    && tools.filter(step => step.startedAt > item.deliveredAt).length >= steps);
}
