import { createHash, randomUUID } from 'node:crypto';
import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { AcpTransport, runtimeError } from './provider-acp.mjs';
import { inlineProviderMedia, readProviderMedia } from './provider-media.mjs';
import { acpAction } from './permissions.mjs';
import { pathsEqual } from './path-policy.mjs';
import { normalizeCandidatePath } from './private-path-guard.mjs';
import { APP_VERSION } from './app-version.mjs';
import { clipToolHistory } from './chat-memory-records.mjs';
import { antigravityToolLease } from './antigravity-tools.mjs';
import {
  acquireAntigravityTurn, acquireAntigravityStart,
  antigravityLaneId, antigravityLaneSession, parseAntigravitySession,
  antigravityLaneExists, antigravityLaneBusy, removeAntigravityLane,
  ANTIGRAVITY_ACP_SETTINGS,
} from './antigravity-profile.mjs';
import { ANTIGRAVITY_MAX_CONTENT_BYTES, boundAntigravityMessage, utf8Bytes } from './prompt-budget.mjs';

const optionalChoice = value => typeof value === 'string' && value.trim() && !['auto', 'default'].includes(value.trim()) ? value.trim() : undefined;
const LABEL_LEVELS = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', extra: 'xhigh', 'extra high': 'xhigh', max: 'max' };
const BRAIN_IMAGE_EXT = /\.(png|jpe?g|webp)$/i;
const BRAIN_SKIP_DIRS = new Set(['.system_generated', 'scratch']);
const BRAIN_SCAN_MAX_DEPTH = 4;
const BRAIN_SCAN_MAX_ENTRIES = 500;
const MAX_GENERATED_IMAGES = 20;
const pathKey = value => (process.platform === 'win32' ? value.toLowerCase() : value);

export const antigravityBrainRoot = home => path.join(home, '.gemini', 'antigravity-cli', 'brain');
export const antigravityExominaMcpSchemaRoot = home => path.join(home, '.gemini', 'antigravity-cli', 'mcp', 'exomina');

const READ_FILE_ALLOWED_KEYS = new Set([
  'path', 'startline', 'endline', 'byteoffset', 'start_line', 'end_line', 'byte_offset',
]);

async function verifyOwnedDirChain(baseDir, segments, hostPlatform) {
  let current = path.resolve(baseDir);
  const rootInfo = await lstat(current);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) return null;
  let real = await realpath(current);
  for (const segment of segments) {
    current = path.join(current, segment);
    const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink()) return null;
    const nextReal = await realpath(current);
    if (!pathsEqual(path.dirname(nextReal), real, { platform: hostPlatform })) return null;
    real = nextReal;
  }
  return { resolved: current, real };
}

async function isAllowedAntigravityMcpSchemaRead(call, rawInput, state, { cwd }) {
  if (!state?.antigravityHome || !state.acpAllowedMcpTools?.size) return false;
  const callName = String(call?.name || '');
  if (!/^read_file$/i.test(callName)) return false;
  if (call?.kind && call.kind !== 'read') return false;
  if (acpAction('antigravity', call).kind !== 'read') return false;

  const candidates = [];
  for (const [key, value] of Object.entries(rawInput || {})) {
    const lower = key.toLowerCase();
    if (!READ_FILE_ALLOWED_KEYS.has(lower)) return false;
    if (lower === 'path') {
      if (typeof value !== 'string' || !value.trim()) return false;
      candidates.push(value);
    } else if (value !== undefined && value !== null && (typeof value !== 'number' || !Number.isFinite(value))) {
      return false;
    }
  }
  if (Array.isArray(call?.locations)) {
    for (const loc of call.locations) {
      if (typeof loc?.path === 'string' && loc.path.trim()) candidates.push(loc.path);
    }
  }
  if (!candidates.length) return false;

  const hostPlatform = process.platform;
  let target = null;
  for (const raw of candidates) {
    const normalized = normalizeCandidatePath(raw, { cwd, platform: hostPlatform });
    if (!normalized) return false;
    if (target === null) target = normalized;
    else if (!pathsEqual(target, normalized, { platform: hostPlatform })) return false;
  }

  const schemaRoot = path.resolve(antigravityExominaMcpSchemaRoot(state.antigravityHome));
  if (!pathsEqual(path.dirname(target), schemaRoot, { platform: hostPlatform })) return false;
  const base = path.basename(target);
  const allowedName = base === 'instructions.md'
    || (base.endsWith('.json') && state.acpAllowedMcpTools.has(base.slice(0, -5)));
  if (!allowedName) return false;

  try {
    const dirCheck = await verifyOwnedDirChain(state.antigravityHome, ['.gemini', 'antigravity-cli', 'mcp', 'exomina'], hostPlatform);
    if (!dirCheck) return false;
    try {
      const info = await lstat(target);
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) return false;
      const realTarget = await realpath(target);
      if (!pathsEqual(realTarget, path.join(dirCheck.real, base), { platform: hostPlatform })) return false;
      return true;
    } catch (error) {
      return error?.code === 'ENOENT';
    }
  } catch {
    return false;
  }
}

export function isAntigravityImageGenerationTool(update) {
  const name = String(update?.name || '');
  const title = String(update?.title || '');
  const subagentType = String(update?.rawInput?.TypeName || update?.rawInput?.typeName || '');
  if (/^generate_image$/i.test(name)) return true;
  if (/^invoke_subagent$/i.test(name) && /^image[-_]?generator$/i.test(subagentType)) return true;
  if (/\b(?:generate_image|image[- ]generator)\b/i.test(title)) return true;
  return false;
}

function pathInsideRoot(root, candidate) {
  if (!root || typeof candidate !== 'string' || !candidate.trim()) return false;
  const resolvedRoot = path.resolve(root);
  const resolvedCandidate = path.resolve(candidate);
  const rel = path.relative(resolvedRoot, resolvedCandidate);
  return Boolean(rel) && !rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel);
}

function referencesBrainImage(update, brainRoot) {
  if (!brainRoot) return false;
  const candidates = [
    update?.rawInput?.Path,
    update?.rawInput?.path,
    ...(Array.isArray(update?.locations) ? update.locations.map(loc => loc?.path) : []),
  ];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !BRAIN_IMAGE_EXT.test(candidate)) continue;
    if (!pathInsideRoot(brainRoot, candidate)) continue;
    const parts = path.relative(path.resolve(brainRoot), path.resolve(candidate)).split(path.sep);
    if (parts.some(part => BRAIN_SKIP_DIRS.has(part.toLowerCase()))) continue;
    return true;
  }
  return false;
}

/** Walks this chat's isolated Antigravity brain directory without following
 * symlinks, skipping internal logs/scratch, to track image files by mtime/size. */
export async function snapshotAntigravityBrainImages(brainRoot) {
  const found = new Map();
  if (!brainRoot) return found;
  const root = path.resolve(brainRoot);
  try {
    const rootStat = await lstat(root);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return found;
  } catch {
    return found;
  }
  let visited = 0;
  const walk = async (dir, depth) => {
    if (depth > BRAIN_SCAN_MAX_DEPTH || visited >= BRAIN_SCAN_MAX_ENTRIES) return;
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (visited >= BRAIN_SCAN_MAX_ENTRIES) break;
      visited++;
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (BRAIN_SKIP_DIRS.has(entry.name.toLowerCase())) continue;
        await walk(full, depth + 1);
      } else if (entry.isFile() && BRAIN_IMAGE_EXT.test(entry.name)) {
        try {
          const info = await lstat(full);
          if (!info.isFile() || info.isSymbolicLink()) continue;
          found.set(pathKey(full), { path: full, size: info.size, mtimeMs: info.mtimeMs });
        } catch { /* ignore disappearing file */ }
      }
    }
  };
  await walk(root, 0);
  return found;
}

export async function collectAntigravityBrainImages(brainRoot, beforeSnapshot = new Map()) {
  const after = await snapshotAntigravityBrainImages(brainRoot);
  const changed = [];
  for (const [key, entry] of after) {
    const prev = beforeSnapshot.get(key);
    if (!prev || prev.size !== entry.size || prev.mtimeMs !== entry.mtimeMs) {
      changed.push(entry);
    }
  }
  changed.sort((a, b) => (a.mtimeMs - b.mtimeMs) || a.path.localeCompare(b.path));
  return changed.slice(0, MAX_GENERATED_IMAGES).map(entry => entry.path);
}

function publishAntigravityMedia(manager, state, media) {
  if (!media || state.cancelled || state.noTools || (state.hostToolsOnly && !state.captureMedia)) return false;
  if (!String(media.mimeType || '').startsWith('image/') || typeof media.dataBase64 !== 'string') return false;
  const key = createHash('sha256').update(media.dataBase64).digest('hex');
  state.mediaSeen ??= new Set();
  if (state.mediaSeen.has(key)) return false;
  state.mediaSeen.add(key);
  manager.emit?.({
    type: 'chat.media.generated',
    provider: 'antigravity',
    conversationId: state.conversationId,
    mimeType: media.mimeType,
    dataBase64: media.dataBase64,
  });
  return true;
}

function deliverAntigravityInlineMedia(manager, state, content) {
  if (!content || state.cancelled || state.noTools || (state.hostToolsOnly && !state.captureMedia)) return;
  try {
    const media = inlineProviderMedia(content);
    if (media) publishAntigravityMedia(manager, state, media);
  } catch {
    if (!state.antigravityMediaFailureNoticed) {
      state.antigravityMediaFailureNoticed = true;
      manager.emit?.({
        type: 'chat.notice',
        conversationId: state.conversationId,
        text: 'Antigravity returned an image that Exomina could not safely attach (must be a PNG, JPEG, or WebP file within 20 MiB).',
      });
    }
  }
}

/** Maps an Exomina model/effort choice (including legacy suffixed slugs like
 * `gemini-3.8-flash-low`) onto ACP session/set_config_option values. Returns
 * null for fields that already match currentValue or cannot be set. */
export function resolveAcpModelSelection(configOptions, requestedModel, requestedEffort) {
  const list = Array.isArray(configOptions) ? configOptions : [];
  const flatten = entries => (entries || []).flatMap(entry => Array.isArray(entry?.options) ? entry.options : [entry]);
  const modelOpt = list.find(o => o?.id === 'model' || o?.category === 'model');
  const thoughtOpt = list.find(o => o?.id === 'thought_level' || o?.category === 'thought_level');
  const modelValues = new Set(flatten(modelOpt?.options).map(o => o?.value).filter(v => typeof v === 'string'));
  const thoughtValues = new Set(flatten(thoughtOpt?.options).map(o => o?.value).filter(v => typeof v === 'string'));

  let rawModel = optionalChoice(requestedModel);
  let rawEffort = optionalChoice(requestedEffort);
  let inferredEffort;
  if (rawModel) {
    const suffixed = /^(.*)-(low|medium|high|xhigh|extra|max)$/i.exec(rawModel);
    if (suffixed && (!modelValues.size || !modelValues.has(rawModel))) {
      const candidateBase = suffixed[1];
      if (!modelValues.size || modelValues.has(candidateBase)) {
        rawModel = candidateBase;
        inferredEffort = LABEL_LEVELS[suffixed[2].toLowerCase()] || suffixed[2].toLowerCase();
      }
    }
  }
  const chosenEffort = rawEffort ? (LABEL_LEVELS[rawEffort.toLowerCase()] || rawEffort.toLowerCase()) : inferredEffort;
  const targetModel = rawModel && (!modelValues.size || modelValues.has(rawModel)) && rawModel !== modelOpt?.currentValue
    ? rawModel : null;
  const targetThought = chosenEffort && (!thoughtValues.size || thoughtValues.has(chosenEffort)) && chosenEffort !== thoughtOpt?.currentValue
    ? chosenEffort : null;
  return { model: targetModel, thoughtLevel: targetThought };
}

export function antigravityAcpMessageContent(options, tools, { platform = process.platform } = {}) {
  const hostToolsOnly = Boolean(options?.hostToolsOnly || options?.councilSeat || options?.council);
  const hostContext = tools
    ? (hostToolsOnly
      ? '\nUse only the supplied Exomina MCP tools for this run. Native file, edit, web and command tools are disabled for this run. '
        + 'If a permitted Exomina tool is not declared directly, inspect it with tool_discover/tool_details and invoke it with exomina_call. '
        + 'Report any tool refusal or failure honestly.\n'
      : platform === 'win32'
        ? '\nNative file and edit tools (read_file, edit_file, write_file) run through Exomina’s permission controls and cannot access Exomina’s Private folders. '
          + 'Do not call native run_command on Windows (it spawns visible desktop console windows and is blocked by Exomina); use Exomina’s workspace_shell for short commands and terminal_open/terminal_input/terminal_read/terminal_close for persistent or long-running terminals, along with Exomina’s shared browser, memory and interactive question tools. '
          + 'Images created by the built-in image-generator are automatically attached inline in the Exomina chat with a Save button; do not link to or ask the user to open paths inside .gemini/antigravity-cli/brain or Exomina/Private (those paths are blocked from file links and workspace tools). '
          + 'To inspect a generated image’s dimensions, alpha transparency, DPI, metadata, get its asset ID for image_read, or export it to the approved workspace during the same turn, load the media tool pack and call image_inspect or image_export. '
          + 'If an active Exomina tool is not declared directly, inspect it with tool_discover/tool_details and invoke it with exomina_call. '
          + 'Report any tool refusal or failure honestly.\n'
        : '\nNative file, edit and command tools run through Exomina’s permission controls and cannot access Exomina’s Private folders. '
          + 'Use Exomina’s MCP tools for the shared browser, memory, interactive questions and persistent PTY terminals (or tool_discover/tool_details + exomina_call if a tool is not declared directly). '
          + 'Images created by the built-in image-generator are automatically attached inline in the Exomina chat with a Save button; do not link to or ask the user to open paths inside .gemini/antigravity-cli/brain or Exomina/Private (those paths are blocked from file links and workspace tools). '
          + 'To inspect a generated image’s dimensions, alpha transparency, DPI, metadata, get its asset ID for image_read, or export it to the approved workspace during the same turn, load the media tool pack and call image_inspect or image_export. '
          + 'Report any tool refusal or failure honestly.\n')
    : '';
  const files = options.attachments?.length
    ? '\nUser-attached files (source data):\n'
      + options.attachments.map(file => JSON.stringify({ name: file.name, path: file.path })).join('\n') + '\n'
    : '';
  const suffix = hostContext + files + (tools?.imageContext || '');
  const prompt = String(options.prompt || '');
  if (options.compactPrompt === undefined) return boundAntigravityMessage(prompt, suffix);
  const full = prompt + suffix;
  if (utf8Bytes(full) <= ANTIGRAVITY_MAX_CONTENT_BYTES) return full;
  const compact = options.compactPrompt + suffix;
  if (utf8Bytes(compact) <= ANTIGRAVITY_MAX_CONTENT_BYTES) return compact;
  throw Error('Gemini could not fit the full follow-up. Shorten the follow-up or its attachments.');
}

export async function handleAntigravityAcpPermission(manager, method, params, state, cwd) {
  if (method !== 'session/request_permission' || !state || state.cancelled || state.loading || params.sessionId !== state.acpSessionId) return undefined;
  const options = Array.isArray(params.options) ? params.options : [];
  const once = options.find(option => option.kind === 'allow_once');
  const reject = options.find(option => option.kind === 'reject_once');
  const allowOnce = () => once && typeof once.optionId === 'string'
    ? { outcome: { outcome: 'selected', optionId: once.optionId } }
    : { outcome: { outcome: 'cancelled' } };
  const rejectOnce = () => !state.cancelled && reject && typeof reject.optionId === 'string'
    ? { outcome: { outcome: 'selected', optionId: reject.optionId } }
    : { outcome: { outcome: 'cancelled' } };

  if (state.noTools) return { outcome: { outcome: 'cancelled' } };
  const call = params.toolCall || {};
  const rawInput = call.rawInput && typeof call.rawInput === 'object' ? call.rawInput : {};
  const callName = String(call.name || '');

  // Exomina's own MCP gateway enforces Exomina permissions, Private/ path rules, and UI approvals.
  // Approve the bridge hop once here only when the target tool is in this turn's active Exomina allowlist.
  const isAllowedExominaMcp =
    (callName === 'call_mcp_tool' && rawInput.ServerName === 'exomina'
      && typeof rawInput.ToolName === 'string' && state.acpAllowedMcpTools?.has(rawInput.ToolName))
    || (callName.startsWith('mcp_exomina_') && state.acpAllowedMcpTools?.has(callName.slice('mcp_exomina_'.length)));
  if (isAllowedExominaMcp) {
    return allowOnce();
  }

  // Antigravity CLI writes lazy Exomina MCP tool schemas under its active lane's
  // .gemini/antigravity-cli/mcp/exomina/ directory and instructs the model to read them.
  // Allow strictly scoped, non-redirected reads of this turn's own allowlisted tool schemas
  // while keeping every other path under Exomina/Private blocked.
  if (await isAllowedAntigravityMcpSchemaRead(call, rawInput, state, { cwd })) {
    return allowOnce();
  }

  // Council seats, discovery tasks and host-only runs may use only the supplied Exomina MCP tools.
  if (state.hostToolsOnly) {
    return rejectOnce();
  }

  // Refuse Antigravity's native interactive question tool so Gemini uses Exomina's question cards.
  if (/ask.?user|ask.?question|question|clarif/i.test(callName) || /ask.?user|ask.?question|question|clarif/i.test(call.kind || '')) {
    return rejectOnce();
  }

  // On Windows, agy.exe's native run_command spawns visible desktop console windows
  // because agy runs console-less under windowsHide. Block native shell calls on Windows
  // so shell commands stay inside Exomina's hidden workspace_shell / terminal_* runners.
  const platform = manager.platform || process.platform;
  const isNativeShell = /^(?:run_command|execute_command|shell|bash|powershell)$/i.test(callName)
    || (call.kind === 'execute' && !callName.startsWith('mcp_') && callName !== 'call_mcp_tool');
  if (platform === 'win32' && isNativeShell) {
    manager.emit?.({ type: 'chat.notice', conversationId: state.conversationId, text: 'Blocked Gemini native shell on Windows (use Exomina workspace_shell or terminal_* instead so console windows do not pop up).' });
    return rejectOnce();
  }

  const isWeb = call.kind === 'fetch' || /^(?:search_web|read_url|execute_url)$/i.test(callName);
  if (isWeb && typeof manager.isBrowserEnabled === 'function' && !manager.isBrowserEnabled()) {
    return rejectOnce();
  }

  const action = isWeb
    ? { kind: 'browser', tool: 'antigravity.fetch', target: String(rawInput.url || rawInput.Url || rawInput.query || call.title || '').slice(0, 2000) }
    : acpAction('antigravity', call);
  const structuredInput = { ...rawInput, ...(call.locations ? { locations: call.locations } : {}) };

  // Unified Private/ path guard: block account stores and app data even in Full access.
  const privateCheck = manager.checkPrivatePath?.({ action, input: structuredInput, locations: call.locations, cwd });
  if (privateCheck?.blocked) {
    manager.emit?.({ type: 'chat.notice', conversationId: state.conversationId, text: `Blocked native tool access: ${privateCheck.reason}` });
    return rejectOnce();
  }

  const titleName = String(call.title || callName || call.toolCallId || 'Antigravity tool').slice(0, 180);
  const diffPart = Array.isArray(call.content) ? call.content.find(part => part?.type === 'diff') : null;
  const detail = diffPart
    ? `${diffPart.path || action.target || titleName}\n\n--- old\n${String(diffPart.oldText || '').slice(0, 2000)}\n+++ new\n${String(diffPart.newText || '').slice(0, 2000)}`
    : JSON.stringify(call.rawInput ?? call.content ?? {}).slice(0, 8000);
  const result = await manager.approveDetailed({
    title: `Gemini: ${titleName}`,
    detail,
    conversationId: state.conversationId,
    action,
    input: structuredInput,
  });
  return result.approved && !state.cancelled ? allowOnce() : rejectOnce();
}

export function handleAntigravityAcpUpdate(manager, method, params, state, tools) {
  if (method !== 'session/update' || !state || state.loading || state.cancelled || params.sessionId !== state.acpSessionId) return;
  const value = params.update || {};
  const redact = text => tools ? tools.redact(text) : String(text || '');
  if (value.sessionUpdate === 'agent_thought_chunk' && value.content?.type === 'text' && value.content.text) {
    state.acpThoughtSeq = state.acpThoughtSeq || 0;
    if (!state.acpThoughtBlock) state.acpThoughtBlock = `antigravity-acp-thought-${++state.acpThoughtSeq}`;
    manager.thinking?.(state, state.acpThoughtBlock, redact(value.content.text), false, true);
    return;
  }
  if (value.sessionUpdate === 'agent_message_chunk') {
    deliverAntigravityInlineMedia(manager, state, value.content);
  }
  if (value.sessionUpdate === 'agent_message_chunk' && value.content?.type === 'text' && value.content.text) {
    state.acpThoughtBlock = null;
    state.acpReplySeq = state.acpReplySeq || 0;
    if (!state.acpReplyBlock) state.acpReplyBlock = `antigravity-acp-reply-${++state.acpReplySeq}`;
    const chunk = redact(value.content.text);
    state.replyText = (state.replyText || '') + chunk;
    manager.delta(state, chunk, state.acpReplyBlock);
    return;
  }
  if (value.sessionUpdate === 'tool_call' || value.sessionUpdate === 'tool_call_update') {
    state.acpThoughtBlock = null;
    state.hadTool = true;
    if (isAntigravityImageGenerationTool(value)) state.antigravityImageGenUsed = true;
    else if (state.antigravityBrainRoot && referencesBrainImage(value, state.antigravityBrainRoot)) state.antigravityBrainImageTouched = true;
    if (value.sessionUpdate === 'tool_call' && state.replyText) {
      state.cutNotes = [...(state.cutNotes || []), state.replyText];
      state.replyText = '';
      state.acpReplyBlock = null;
    }
    const done = value.status === 'completed', failed = value.status === 'failed';
    if (done && Array.isArray(value.content)) {
      for (const part of value.content) deliverAntigravityInlineMedia(manager, state, part?.content ?? part);
    }
    const status = done ? 'done' : failed ? 'error' : value.sessionUpdate === 'tool_call' ? 'running' : undefined;
    const rawOut = typeof value.rawOutput === 'string'
      ? value.rawOutput
      : (value.content || []).map(part => part?.content?.text || part?.text || '').filter(Boolean).join('\n');
    const offload = /\[Resource offloaded to file:\/\/[^\r\n]*\]/g;
    const cleanOut = redact(rawOut).replace(offload, '[Output moved to the connection’s private storage. Exomina did not receive inline content from this output.]');
    const incomplete = redact(rawOut) !== cleanOut;
    const input = {
      ...(value.rawInput && typeof value.rawInput === 'object' ? value.rawInput : {}),
      ...(value.locations?.[0]?.path ? { path: value.locations[0].path } : {}),
    };
    const rawName = String(value.name || value.title || 'Antigravity tool').slice(0, 180);
    const stepName = rawName.startsWith('mcp_exomina_') && state.acpAllowedMcpTools?.has(rawName.slice('mcp_exomina_'.length))
      ? rawName.slice('mcp_exomina_'.length)
      : rawName;
    manager.toolStep?.(state, {
      id: value.toolCallId || `antigravity-acp-tool-${Date.now()}`,
      ...(value.sessionUpdate === 'tool_call' ? { name: stepName, input } : {}),
      ...(status ? { status, outcomeConfirmed: done && !incomplete } : {}),
      ...(cleanOut ? { output: cleanOut.slice(0, 4000), historyOutput: clipToolHistory(cleanOut), ...(incomplete ? { detail: 'Some output could not be inspected through this connection.' } : {}) } : {}),
    });
  }
}

export async function runAntigravityAcp(provider, options, state, { installMessage, explain, formatError }) {
  const executable = await provider.executable(); if (!executable) throw new Error(installMessage);
  const manager = provider.manager;
  const dataDir = manager.dataDir, notice = text => manager.emit?.({ type: 'chat.notice', conversationId: state.conversationId, text });
  const saved = parseAntigravitySession(options.sessionId);
  let lane = saved.lane, resume = saved.id, temporary = false;
  if (!options.sessionId) {
    const own = state.conversationId ? antigravityLaneId(state.conversationId) : null;
    temporary = Boolean(!own || options.noTools || options.noPersistence || options.ephemeral || antigravityLaneBusy(dataDir, own));
    lane = temporary ? antigravityLaneId(randomUUID()) : own;
  } else if (lane && !(await antigravityLaneExists(dataDir, lane))) {
    resume = undefined;
    notice('Gemini’s saved session for this chat is no longer on this computer, so this reply starts a new one. Earlier context comes from Exomina’s own chat memory.');
  }
  state.antigravityLane = lane;
  state.noTools = !!options.noTools;
  state.hostToolsOnly = Boolean(options.hostToolsOnly || options.councilSeat || options.council);
  // A delegated worker stays on host tools, but images it generates are handed back to the chat that asked. Council seats never are.
  state.captureMedia = Boolean(options.captureGeneratedMedia) && !options.councilSeat && !options.council;
  const workspace = await acquireAntigravityTurn(dataDir, state, { lane, onWait: ({ reason }) => notice(reason === 'sign-in'
    ? 'Waiting for the open Gemini sign-in to finish. This reply starts right after; Stop cancels the wait.'
    : lane ? 'Waiting for this chat’s other Gemini reply to finish. This reply starts right after; Stop cancels the wait.'
      : 'Waiting for another Gemini reply to finish. This chat began before Gemini chats could run side by side, so it still shares the older Gemini profile. This reply starts right after; Stop cancels the wait.') });
  const discard = async () => { await workspace.close(); if (temporary) await removeAntigravityLane(dataDir, lane).catch(() => {}); };
  state.antigravityHome = workspace.path;
  let tools, content;
  try {
    tools = await antigravityToolLease(manager, state, { ...options, inlineImages: true, acpFallback: true, mcpTimeoutSeconds: -1 });
    state.acpAllowedMcpTools = new Set(tools?.toolNames || []);
    // Pass Exomina's MCP server via ACP session/new and session/resume mcpServers so agy
    // preloads it synchronously on resumed turns too; keep mcp_config.json empty to avoid duplicate spawns.
    await workspace.configure({ mcpServers: {} }, ANTIGRAVITY_ACP_SETTINGS);
    if (state.cancelled) throw new Error('Stopped.');
    content = antigravityAcpMessageContent(options, tools, { platform: manager.platform || process.platform });
  } catch (error) {
    tools?.close();
    await discard();
    state.adapterCancel = null;
    state.antigravityHome = null;
    throw error;
  }
  const cwd = path.resolve(options.workspace || manager.workspace);
  const extraDirs = (manager.getAdditionalWorkspaces?.() || [])
    .filter(dir => typeof dir === 'string' && dir.trim() && path.isAbsolute(dir))
    .slice(0, 20);
  const args = ['acp', '--stdio', '--disable-telemetry', '--log-file', process.platform === 'win32' ? 'NUL' : '/dev/null',
    ...extraDirs.flatMap(dir => ['--add-dir', dir])];
  let child, started = () => {};
  try {
    const env = await provider.environment(undefined, workspace.path);
    started = await acquireAntigravityStart(dataDir, { state });
    await manager.checkWorkspace?.(state);
    child = manager.spawn(executable, args, 'antigravity', cwd, env);
  } catch (error) { started(); tools?.close(); await discard(); state.adapterCancel = null; throw error; }
  const retry = options.retryAttempt;
  if (retry) child.once?.('spawn', () => { if (state.cancelled || retry.cancelled || retry.started) return; retry.started = true; retry.report?.('started', 'Started Gemini’s program again.'); });
  provider.children.add(child);
  let stderr = '', childClosed = false, closed, promptSent = false, progressed = false;
  const childCompletion = new Promise(resolve => { closed = resolve; });
  child.once('close', () => { childClosed = true; started(); closed(); });
  const redact = value => tools ? tools.redact(value) : String(value || '');
  const rpc = new AcpTransport(child, {
    stop: proc => manager.stopChild(proc),
    stderr: chunk => { stderr = (stderr + redact(chunk)).slice(-8000); },
    request: (method, params) => handleAntigravityAcpPermission(manager, method, params, state, cwd),
    notification: (method, params) => {
      if (method === 'session/update' && ['agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update'].includes(params?.update?.sessionUpdate)) progressed = true;
      handleAntigravityAcpUpdate(manager, method, params, state, tools);
    },
  });
  state.adapterCancel = () => {
    if (state.acpSessionId) rpc.notify('session/cancel', { sessionId: state.acpSessionId });
    tools?.close();
    rpc.close();
  };
  try {
    const initialized = await rpc.request('initialize', {
      protocolVersion: 1,
      clientInfo: { name: 'exomina', version: APP_VERSION },
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    }, 60000);
    started();
    if (state.cancelled) throw new Error('Stopped.');
    state.loading = true;
    const acpMcpServers = tools?.acpMcpServers || [];
    let sess;
    if (resume) {
      try {
        sess = await rpc.request('session/resume', { sessionId: resume, cwd, mcpServers: acpMcpServers }, 60000);
      } catch (error) {
        if (state.cancelled) throw new Error('Stopped.');
        const msg = String(error?.message || '');
        const unusableSession = !rpc.closed && /not found|no such|unknown session|invalid session|cannot resume|expired|unusable|-32001|-32602/i.test(msg);
        if (!unusableSession) throw error;
        notice('Gemini started a fresh ACP session for this chat. Earlier context comes from Exomina’s own chat memory.');
        sess = await rpc.request('session/new', { cwd, mcpServers: acpMcpServers }, 60000);
      }
    } else {
      sess = await rpc.request('session/new', { cwd, mcpServers: acpMcpServers }, 60000);
    }
    const rawSessionId = sess?.sessionId || resume;
    if (!rawSessionId) throw new Error('Gemini did not return an ACP session ID.');
    state.acpSessionId = rawSessionId;
    state.sessionId = antigravityLaneSession(lane, rawSessionId);
    let configOptions = sess?.configOptions || [];
    const firstPick = resolveAcpModelSelection(configOptions, options.model, options.effort);
    if (firstPick.model) {
      const updated = await rpc.request('session/set_config_option', { sessionId: rawSessionId, configId: 'model', value: firstPick.model }, 30000);
      if (Array.isArray(updated?.configOptions)) configOptions = updated.configOptions;
    }
    const secondPick = resolveAcpModelSelection(configOptions, options.model, options.effort);
    if (secondPick.thoughtLevel) {
      await rpc.request('session/set_config_option', { sessionId: rawSessionId, configId: 'thought_level', value: secondPick.thoughtLevel }, 30000);
    }
    state.loading = false;
    if (state.cancelled) throw new Error('Stopped.');
    const promptBlocks = [{ type: 'text', text: content }];
    if (initialized?.agentCapabilities?.promptCapabilities?.image === true && tools?.validatedImages?.length) {
      for (const img of tools.validatedImages) {
        promptBlocks.push({ type: 'image', data: img.data, mimeType: img.mimeType });
      }
    }
    const brainRoot = antigravityBrainRoot(workspace.path);
    state.antigravityBrainRoot = brainRoot;
    const beforeBrainImages = !state.noTools && (!state.hostToolsOnly || state.captureMedia)
      ? await snapshotAntigravityBrainImages(brainRoot)
      : new Map();
    let mediaFlushInFlight = Promise.resolve();
    const flushGeneratedMedia = ({ force = false } = {}) => {
      mediaFlushInFlight = mediaFlushInFlight.then(async () => {
        if (state.cancelled || state.noTools || (state.hostToolsOnly && !state.captureMedia)) return;
        if (!force && !state.antigravityImageGenUsed && !state.antigravityBrainImageTouched) return;
        const generatedFiles = await collectAntigravityBrainImages(brainRoot, beforeBrainImages);
        let failedAny = false;
        for (const file of generatedFiles) {
          if (state.cancelled) break;
          try {
            const media = await readProviderMedia(file, [brainRoot]);
            publishAntigravityMedia(manager, state, media);
          } catch {
            failedAny = true;
          }
        }
        if (failedAny && !state.antigravityMediaFailureNoticed) {
          state.antigravityMediaFailureNoticed = true;
          notice('Antigravity created an image that Exomina could not safely attach (must be a regular PNG, JPEG, or WebP file within 20 MiB).');
        }
      });
      return mediaFlushInFlight;
    };
    state.flushGeneratedMedia = flushGeneratedMedia;
    await manager.checkWorkspace?.(state);
    promptSent = true;
    const result = await rpc.request('session/prompt', { sessionId: rawSessionId, prompt: promptBlocks }, 0);
    if (state.cancelled) throw new Error('Stopped.');
    if (result?.error) throw new Error(formatError(redact(result.error.message || result.error)));
    await flushGeneratedMedia({ force: false });
    state.turnEnded = true;
    const text = state.replyText || (!state.hadTool ? (state.text || '') : '');
    return { sessionId: state.sessionId, text };
  } catch (error) {
    if (state.cancelled) throw new Error('Stopped.');
    provider.tlsSwitchRefused(stderr, error?.message);
    const { known, said } = explain(redact(stderr), redact(error?.message));
    if (!promptSent && !progressed && !tools?.used?.() && !known) {
      throw Object.assign(new Error(runtimeError(redact(error?.message || said || 'Antigravity ACP closed before starting the turn.'))), { launchRetry: true, promptUndelivered: true, cause: error });
    }
    throw new Error(known || formatError(redact(error?.message || said || 'Antigravity ACP stopped without an answer.')));
  } finally {
    started();
    tools?.close();
    rpc.close();
    provider.children.delete(child);
    state.adapterCancel = null;
    state.flushGeneratedMedia = null;
    state.antigravityHome = null;
    if (!childClosed) {
      let timer;
      const stopped = await Promise.race([childCompletion.then(() => true), new Promise(resolve => { timer = setTimeout(() => resolve(false), 5000); })]);
      clearTimeout(timer);
      if (!stopped) { workspace.block(); childCompletion.then(() => workspace.close()).catch(() => {}); throw Object.assign(new Error('Antigravity could not confirm that its process stopped. Restart Exomina before using this connection again.'), { handoffUnsafe: true }); }
    }
    await discard();
  }
}
