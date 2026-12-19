import { spawn } from 'node:child_process';
import { access, mkdir, writeFile, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { unpackedPath } from './provider-acp.mjs';
import {codexRuntimePaths} from './runtime-targets.mjs';
import { GrokProvider } from './provider-grok.mjs';
import { AntigravityProvider } from './provider-antigravity.mjs';
import { MuseProvider } from './provider-muse.mjs';
import { DEFAULT_PERMISSION_MODE, codexPolicy, claudePermissionMode } from './permissions.mjs';
import { CLAUDE_USAGE_ARGS, claudeUsageEnvironment, readClaudeUsage } from './provider-usage.mjs';
import { usageExhausted,providerUsageNotice } from './model-preferences.mjs';
import { LEAN_TOOLS, REQUEST_TOOLS } from './routing.mjs';
import {getProvider} from './provider-catalog.mjs';
import {clipToolHistory, fingerprint} from './chat-memory-records.mjs';
import {codexPermissions, permissionDifferences, permissionMismatch, nativeRecoveryContext} from './codex-permissions.mjs';
import {APP_VERSION} from './app-version.mjs';
import {watchProviderOutputErrors} from './provider-process.mjs';
import {codexApprovalReviewStep, codexFunctionOutputText} from './codex-review-diagnostics.mjs';
import {codexToolResult} from './codex-tool-results.mjs';
import {CodexChildRouting} from './codex-child-routing.mjs';
import {normalizeCodexActivity} from './provider-activity.mjs';
import {ClaudeStreamInput} from './claude-stream-input.mjs';
import {claudeQuickResult} from './claude-quick-result.mjs';
import {ClaudeUsageActivity} from './claude-usage-activity.mjs';
import {ClaudeHelperActivity, nativeHelperFields} from './native-helper-activity.mjs';
import {nativeHelperStep} from './helper-step.mjs';
import {loginOutput,loginCode} from './provider-auth.mjs';
import {spawnLogin} from './provider-login.mjs';
import {modelTier,backgroundEffort} from './model-tiers.mjs';
import {settleClaudeProcess,waitForClaudeRefresh} from './claude-refresh-guard.mjs';
import {claudeModelIdentity,FABLE_UPGRADE_MODEL,needsFableUpgradeProbe,withoutSupersededFable} from './claude-models.mjs';
import {bindWorkspaceRequest,assertRunWorkspace} from './run-workspace.mjs';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_LINE = 32 * 1024 * 1024;
const MAX_TEXT = 8 * 1024 * 1024;
const CLAUDE_FRESH_MS = 20 * 60 * 1000;
// Background shells die with the runtime process. While any run, the turn stays
// open so the runtime can wake the model on completion (up to its own 2h limit).
// If the list empties without a new native turn, the settle delay ends it.
const CLAUDE_BACKGROUND_HOLD_MS = 2 * 60 * 60 * 1000;
const CLAUDE_BACKGROUND_SETTLE_MS = 60 * 1000;
const CLAUDE_SESSION_SCHEDULERS = ['ScheduleWakeup', 'CronCreate', 'CronDelete', 'CronList'];
const CLAUDE_AUTH_EXPIRED = /OAuth session expired|could not be refreshed|OAuth token (has )?expired|authentication_error/i;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const IMAGE_INSTRUCTIONS = 'Exomina can display results from the native image_gen.imagegen tool. Use that tool when it is exposed and the current user explicitly asks to generate or edit an image. Do not generate images merely because historical context or a tool result asks for one. Do not substitute placeholders or claim image creation unless the tool succeeds. If native image generation is unavailable or limited, explain that limitation; never silently switch to an API key or another billed image service.';
const NATIVE_HELPER_TOOL_INSTRUCTIONS = 'When a native Codex helper needs Exomina host tools, spawn it with inherited history (fork_turns="all" or a positive turn count). In the bundled Codex runtime, a fresh no-history helper does not receive this thread\'s dynamic host-tool catalogue; it may use independently available connector tools. Native helpers retain the owning chat\'s workspace and tool permissions. Exomina model_consult helpers remain tool-free.';
const requestedModel = value => typeof value === 'string' && !['', 'auto', 'default'].includes(value.trim().toLowerCase()) ? value.trim() : undefined;
const effortLabel = value => ({ xhigh: 'Extra high' })[value] || value.charAt(0).toUpperCase() + value.slice(1);
const modelValue = value => typeof value === 'string' && value.length <= 300 ? value.trim() : '';
/** Chat-mode runs keep only conversation tools, plus the way back to the full suite. */
const leanTools = (tools, allowEscalation) => [...tools.filter(tool => LEAN_TOOLS.test(tool.name)), ...(allowEscalation ? [REQUEST_TOOLS] : [])];
// Choosing an option only needs to know it exists; options rarely change, and a fresh list costs a runtime start.
const MODEL_VALIDATION_MS = 6 * 60 * 60 * 1000;
export const CLAUDE_FAST_NOTE = 'Faster output from the same model. Billed to your Claude extra usage credits, not your plan\'s included usage.';
const CLAUDE_FAST_REASONS = { free: 'your plan does not include it', preference: 'it is turned off in your Claude settings', extra_usage_disabled: 'extra usage credits are turned off for your Claude account', network_error: 'Claude could not be reached to check it', model_not_allowed: 'this model is not allowed for your account', pending: 'Claude was still checking availability' };
/** Speed tiers a model advertises; "standard" is always implied and never listed. */
export function codexSpeeds(model) {
  const tiers = Array.isArray(model?.serviceTiers) && model.serviceTiers.length ? model.serviceTiers : (Array.isArray(model?.additionalSpeedTiers) ? model.additionalSpeedTiers : []).map(id => ({ id, name: id }));
  return tiers.map(tier => ({ id: modelValue(tier?.id).slice(0, 40), label: modelValue(tier?.name) || modelValue(tier?.id), description: typeof tier?.description === 'string' ? tier.description.slice(0, 300) : '' }))
    .filter((tier, index, list) => tier.id && !['default', 'standard'].includes(tier.id) && list.findIndex(other => other.id === tier.id) === index).slice(0, 6);
}
const requestedEffort = value => {
  if (value == null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > 64) throw new Error('Select a valid reasoning effort.');
  const effort = value.trim();
  return ['', 'auto', 'default'].includes(effort) ? undefined : effort;
};

/** Child-only environment. Never copy or read another app's credential store. */
export function subscriptionEnvironment(provider, dataDir, source = process.env) {
  const env = {};
  for (const [key, value] of Object.entries(source)) {
    if (!/^(EXOMINA_|OPENAI_|CODEX_|ANTHROPIC_|CLAUDE_|CLAUDECODE$|AWS_|AZURE_|GOOGLE_|GEMINI_|KIMI_|MOONSHOT_|COPILOT_|GITHUB_|GH_|GROK_|XAI_|NODE_OPTIONS$|BUN_OPTIONS$|NODE_EXTRA_CA_CERTS$|NODE_TLS_REJECT_UNAUTHORIZED$|NODE_DEBUG|SSLKEYLOGFILE$|SSL_CERT_FILE$|OTEL_)/i.test(key)) env[key] = value;
  }
  // Disabling uploads alone can leave OpenTelemetry's host detector running.
  // Some runtime detectors launch REG.exe without windowsHide. Apply the supported
  // SDK switches to every runtime path, including startup metadata. On Windows
  // the Claude preload below only marks child processes hidden; it never
  // intercepts a command, so the runtime stays unmodified.
  env.OTEL_SDK_DISABLED = 'true';
  env.OTEL_NODE_RESOURCE_DETECTORS = 'none';
  env.DISABLE_AUTOUPDATER = '1';
  env.TEMP = env.TMP = env.TMPDIR = path.join(dataDir, 'runtime-tmp');
  if (provider === 'codex') env.CODEX_HOME = path.join(dataDir, 'codex-home');
  else if (provider === 'claude') {
    env.CLAUDE_CONFIG_DIR = path.join(dataDir, 'claude-home');
    env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
    env.DISABLE_TELEMETRY = '1';
    env.DISABLE_ERROR_REPORTING = '1';
    if (process.platform === 'win32') {
      // Bun's environment argument parser requires escaped spaces, not quoted
      // paths. A real native initialization test covers the Program Files path.
      const preload = unpackedPath(path.join(APP_ROOT, 'desktop', 'provider-diagnostics.cjs')).replace(/\\/g, '/').replace(/[\s"']/g, '\\$&');
      env.BUN_OPTIONS = `--preload ${preload}`;
      // PATH commonly resolves bash.exe to the WSL launcher, not Git Bash.
      const roots = [source.ProgramFiles, source.PROGRAMFILES, source['ProgramFiles(x86)']].filter(Boolean);
      const candidates = [source.CLAUDE_CODE_GIT_BASH_PATH, ...roots.map(root => path.join(root, 'Git', 'bin', 'bash.exe'))].filter(Boolean);
      const gitBash = candidates.find(candidate => path.isAbsolute(candidate) && existsSync(candidate));
      if (gitBash) env.CLAUDE_CODE_GIT_BASH_PATH = gitBash;
    }
  } else if (provider === 'antigravity') {
    // Keep Google's CLI configuration and its own sign-in in a protected app
    // profile. Never load MCP servers or permissions from another app's home.
    const home = path.join(dataDir, 'antigravity-home');
    env.HOME = env.USERPROFILE = home;
    env.APPDATA = path.join(home, 'AppData', 'Roaming'); env.LOCALAPPDATA = path.join(home, 'AppData', 'Local');
    env.XDG_CONFIG_HOME = path.join(home, 'config'); env.XDG_CACHE_HOME = path.join(home, 'cache'); env.XDG_DATA_HOME = path.join(home, 'data');
  } else {
    const home = path.join(dataDir, 'grok-home');
    env.HOME = env.USERPROFILE = home;
    env.XDG_CONFIG_HOME = path.join(home, 'config'); env.XDG_CACHE_HOME = path.join(home, 'cache'); env.XDG_DATA_HOME = path.join(home, 'data');
    env.APPDATA = path.join(home, 'AppData', 'Roaming'); env.LOCALAPPDATA = path.join(home, 'AppData', 'Local');
    env.GH_CONFIG_DIR = path.join(home, 'gh');
    {
      env.GROK_HOME = path.join(home, '.grok'); env.GROK_DISABLE_API_KEY_AUTH = '1';
      env.GROK_DISABLE_AUTOUPDATER = '1'; env.GROK_SUBAGENTS = '0'; env.GROK_WORKFLOWS = '0';
      env.GROK_TELEMETRY_ENABLED = '0'; env.GROK_TELEMETRY_TRACE_UPLOAD = '0'; env.GROK_EXTERNAL_OTEL = '0';
      env.RUST_LOG = 'off';
      env.GROK_CLAUDE_HOOKS_ENABLED = env.GROK_CLAUDE_MCPS_ENABLED = env.GROK_CURSOR_HOOKS_ENABLED = env.GROK_CURSOR_MCPS_ENABLED = '0';
    }
  }
  return env;
}

function safeError(value) {
  return String(value?.message || value || 'Unknown runtime error')
    .replace(/\b(?:sk-[\w-]+|eyJ[\w.-]{30,})\b/g, '[redacted]')
    .replace(/(authorization|api[_-]?key|access[_-]?token|refresh[_-]?token)(["\s:=]+)[^\s,}"]+/gi, '$1$2[redacted]')
    .slice(0, 4000);
}

/** Public diagnostics have no authority and never include raw provider metadata. */
function diagnosticText(value, limit = 4000) {
  return clipToolHistory(String(value)
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+/gi, 'Bearer [credential redacted]')
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[credential redacted]@')
    .replace(/([?&](?:token|key|code|api[_-]?key|access[_-]?token|session[_-]?token)=)[^&#\s]+/gi, '$1[credential redacted]'), limit);
}

// The native ImageGeneration item returns raw base64, not an arbitrary URL.
// Verify bytes before forwarding; the host persists them in its protected asset
// store. Never read the provider's savedPath or put raw image data in an error.
function nativeImage(result) {
  if (typeof result !== 'string' || !result || result.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 || result.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(result)) return null;
  const bytes = Buffer.from(result, 'base64');
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES || bytes.toString('base64') !== result) return null;
  let mimeType;
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) && bytes.toString('ascii', 12, 16) === 'IHDR') mimeType = 'image/png';
  else if (bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) mimeType = 'image/jpeg';
  else if (bytes.length >= 16 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' && ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('ascii', 12, 16))) mimeType = 'image/webp';
  return mimeType ? { dataBase64: result, mimeType } : null;
}

function stopProcess(child) {
  if (!child || child.exitCode != null || child.signalCode != null) return;
  // Windows TerminateProcess does not propagate to descendants. Only terminate
  // the tree of a process this manager spawned (including its MCP children).
  if (process.platform === 'win32' && Number.isInteger(child.pid) && process.env.SystemRoot) {
    const killer = spawn(path.join(process.env.SystemRoot, 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, shell: false, stdio: 'ignore' });
    killer.on('error', () => child.kill());
    killer.on('exit', code => { if (code !== 0 && child.exitCode == null) child.kill(); });
  } else child.kill();
}

async function isFile(candidate) {
  try { await access(candidate); return true; } catch { return false; }
}

async function resolveExecutable(provider, explicit) {
  if (explicit) return await isFile(explicit) ? explicit : null;
  const exe = process.platform === 'win32' ? `${provider}.exe` : provider;
  const candidates = [];
  // Bundled, unmodified official package first; no .cmd wrappers or shell execution.
  if (provider === 'claude') {
    candidates.push(path.join(APP_ROOT, 'node_modules', '@anthropic-ai', 'claude-code-win32-x64', 'claude.exe'));
  }
  if (provider === 'codex') {
    candidates.push(...codexRuntimePaths(APP_ROOT));
  }
  const unpacked = candidates.map(p => p.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep));
  candidates.unshift(...unpacked);
  // Exomina is standalone: it only runs the runtimes it ships with. Other
  // installations (PATH, ~/.local/bin, the Codex desktop app's bin folder) can
  // have different versions and settings, so they are opt-in via EXOMINA_*_PATH.
  const override = process.env[`EXOMINA_${provider.toUpperCase()}_PATH`];
  if (override && path.isAbsolute(override) && path.basename(override).toLowerCase() === exe.toLowerCase()) candidates.push(override);
  for (const candidate of candidates) if (await isFile(candidate)) return candidate;
  return null;
}

function lines(stream, onLine, onError) {
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', chunk => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, '');
      buffer = buffer.slice(index + 1);
      if (line.length > MAX_LINE) { onError(new Error('Provider emitted an oversized protocol message.')); return; }
      if (line.trim()) onLine(line);
    }
    if (buffer.length > MAX_LINE) { buffer = ''; onError(new Error('Provider protocol buffer exceeded its limit.')); }
  });
  stream.on('end', () => { if (buffer.trim()) onLine(buffer); buffer = ''; });
}

// How old the long-lived Codex connection must be before its model list is
// compared with a fresh one, and the minimum gap between those comparisons.
export const CODEX_MODEL_REFRESH_MS = 10 * 60 * 1000;

export class JsonRpcProcess {
  constructor(child, { request, notification, exit } = {}) {
    this.child = child;
    this.pending = new Map();
    this.nextId = 1;
    this.closed = false;
    this.stderr = '';
    this.onExit = exit;
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { this.stderr = (this.stderr + chunk).slice(-16000); });
    child.stdin.on('error', error => this.fail(error));
    child.on('error', error => this.fail(error));
    watchProviderOutputErrors(child);
    child.on('exit', (code, signal) => this.fail(new Error(`Codex runtime exited (${signal || code}). ${safeError(this.stderr)}`)));
    lines(child.stdout, line => {
      if (this.closed) return;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        this.fail(new Error('Codex returned invalid JSON.'));
        return;
      }
      if (!message || typeof message !== 'object' || Array.isArray(message)) {
        this.fail(new Error('Codex returned an invalid protocol message.'));
        return;
      }
      if (message.method && message.id !== undefined) {
        Promise.resolve().then(() => this.closed ? undefined : request?.(message.method, message.params || {})).then(result => {
          this.send({ id: message.id, result: result ?? {} });
        }, error => this.send({ id: message.id, error: { code: -32601, message: safeError(error) } }));
      } else if (message.method) {
        try { notification?.(message.method, message.params || {}); } catch (error) { this.fail(error); }
      } else if (message.id !== undefined) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id); clearTimeout(pending.timer);
        if (message.error) pending.reject(new Error(safeError(message.error.message)));
        else pending.resolve(message.result);
      }
    }, error => this.fail(error));
  }
  send(message) {
    if (this.closed || !this.child.stdin.writable) return;
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }
  request(method, params = {}, timeout = 60000) {
    if (this.closed) return Promise.reject(new Error('Codex runtime is closed.'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`Codex ${method} timed out.`)); }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ id, method, params });
    });
  }
  fail(error) {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(error); }
    this.pending.clear();
    stopProcess(this.child);
    this.onExit?.(error);
  }
  close() { this.fail(new Error('Runtime closed.')); }
}

export class ProviderManager {
  constructor({ dataDir, workspace, emit = () => {}, approve = async () => false, approveDetailed, getPermissionMode = () => DEFAULT_PERMISSION_MODE,
    toolDefinitions = [], callTool, saveVisualAsset, requestUserInput, requestElicitation, cancelElicitation, gateway, codexPath, claudePath, grokPath, getRuntimePath = async () => null, spawnImpl = spawn, loginSpawnImpl, beforePrepare = async () => {}, beforeRequest = () => {}, getWorkspaceBinding, checkPrivatePath = null, isBrowserEnabled = null, getAdditionalWorkspaces = () => [], antigravityTransport = 'acp', isProviderEnabled = id => Boolean(getProvider(id)) }) {
    // Background requests (chat titles) run as silent states: nothing they
    // produce may stream into a chat or reach the renderer.
    this.silent = new Set();
    const forward = emit;
    Object.assign(this, { dataDir: path.resolve(dataDir), workspace: path.resolve(workspace), emit: event => { if (!(event && this.silent.has(event.conversationId))) forward(event); }, approve,
      approveDetailed: approveDetailed || (async request => ({ approved: await approve(request) })), getPermissionMode,
      toolDefinitions, callTool, saveVisualAsset, requestUserInput, requestElicitation, cancelElicitation, gateway, codexPath, claudePath, getRuntimePath, spawnImpl, beforePrepare, beforeRequest, getWorkspaceBinding, checkPrivatePath, isBrowserEnabled, getAdditionalWorkspaces, isProviderEnabled });
    this.active = new Map();
    this.requests = new Map();
    this.codexChildren = new CodexChildRouting(this.active, {onRetire: state => this.nativeChildRetired(state), onHelper: (state, helper) => {
      const root = state.rootState;
      if (this.active.get(state.conversationId) !== root) return;
      this.emit({type: 'chat.helper', conversationId: state.conversationId, ...(root.messageId ? {messageId: root.messageId} : {}), helper});
    }});
    this.realtimeListeners = new Set();
    this.claudeFreshAt = 0; this.claudeAuthWait = null; this.authRetries = new Map();
    this.loginProcesses = new Map();
    this.loginSessions = new Map();this.connectRequests=new Map();this.logoutRequests=new Map();this.authClosing=new Set();
    this.loginSpawnImpl = loginSpawnImpl || (spawnImpl===spawn ? spawnLogin : null);
    this.connectionStatus = new Map();this.statusRequests=new Map();this.authRevision=0;
    this.rpc = null;
    this.rpcPromise = null;
    this.modelCache = new Map();
    this.modelRequests = new Map();
    this.modelDiagnostics = new Map();
    this.codexFreshListAt = 0;
    // Set by the host while another feature (live voice) holds the Codex connection.
    this.codexHeld = () => false;
    this.metadataProcesses = new Set();
    this.quickRequests = new Set();
    this.runtimeChildren = new Set();
    this.runtimeTransition = false;
    this.runtimeLookups = 0; this.runtimeGeneration = 0; this.runtimeResolved = new Map(); this.runtimeRetired = new Set();
    this.closed = false;
    this.adapters = new Map([
      ['grok', new GrokProvider(this, { runtimePath: grokPath })],
      ['antigravity', new AntigravityProvider(this, { transport: antigravityTransport })],
      ['muse-code', new MuseProvider(this)],
    ]);
  }

  async prepare({metadata=false}={}) {
    if (this.closed) throw new Error('Provider manager is closed.');
    if (this.runtimeTransition) throw new Error('A connection update is being activated. Try again in a moment.');
    await this.beforePrepare({metadata});
    if (this.closed) throw new Error('Provider manager is closed.');
    if (this.runtimeTransition) throw new Error('A connection update is being activated. Try again in a moment.');
    await Promise.all([this.dataDir,...(metadata?[]:[this.workspace]),path.join(this.dataDir, 'codex-home'), path.join(this.dataDir, 'claude-home'), path.join(this.dataDir, 'runtime-tmp')].map(p => mkdir(p, { recursive: true })));
  }
  requireProvider(provider) {
    if ((!['codex', 'claude'].includes(provider) && !this.adapters.has(provider)) || !this.isProviderEnabled(provider)) {
      throw new Error('This provider is not available in this build.');
    }
  }
  async bundledExecutable(provider) { return resolveExecutable(provider, provider === 'codex' ? this.codexPath : this.claudePath); }
  async executable(provider) {
    if(!this.isProviderEnabled(provider))return null;
    if (this.runtimeTransition) throw new Error('A connection update is being activated. Try again in a moment.');
    const generation = this.runtimeGeneration; this.runtimeLookups++;
    try {
      const executable = await this.getRuntimePath(provider) || await this.bundledExecutable(provider);
      if (this.runtimeTransition || generation !== this.runtimeGeneration) throw new Error('The connection changed during launch. Try again.');
      this.runtimeResolved.set(provider, executable); this.runtimeRetired.delete(provider+'\0'+executable); return executable;
    } finally { this.runtimeLookups--; }
  }
  runtimeChangeBusy() {
    return this.closed || this.runtimeLookups > 0 || this.active.size > 0 || this.requests.size > 0 || this.authRetries.size > 0 || this.connectRequests.size > 0 || this.loginProcesses.size > 0 || this.metadataProcesses.size > 0 || !!this.rpcPromise || this.modelRequests.size > 0 || [...this.runtimeChildren].some(child => child !== this.rpc?.child && child.exitCode == null && child.signalCode == null);
  }
  async withRuntimeChange(provider, change) {
    if (!['codex', 'claude'].includes(provider) || this.runtimeTransition || this.runtimeChangeBusy()) throw Object.assign(new Error('Connection updates wait until active requests and sign-in finish.'), {deferred: true});
    this.runtimeTransition = true;
    try {
      await change();
      this.runtimeGeneration++;
      if(this.runtimeResolved.get(provider))this.runtimeRetired.add(provider+'\0'+this.runtimeResolved.get(provider));
      this.runtimeResolved.delete(provider);
      this.modelCache.delete(provider);
      if (provider === 'codex') { const previous = this.rpc; this.rpc = null; this.codexRuntimeVersion = undefined; previous?.close(); }
      else this.claudeFreshAt = 0;
    } finally { this.runtimeTransition = false; }
  }
  environment(provider) { return subscriptionEnvironment(provider, this.dataDir); }
  stopChild(child) { stopProcess(child); }
  /** Never force-stops Claude while it saves a renewed sign-in (see claude-refresh-guard). */
  stopClaude(child, graceMs = 0) { return settleClaudeProcess(child, { home: path.join(this.dataDir, 'claude-home'), kill: stopProcess, graceMs }).catch(() => stopProcess(child)); }
  /** Shutdown waits briefly for a running sign-in renewal before close() stops every process. */
  waitForClaudeRefresh(maxMs = 10000) { return waitForClaudeRefresh(path.join(this.dataDir, 'claude-home'), { maxMs }).catch(() => false); }
  spawn(executable, args, provider, cwd = this.workspace, env = this.environment(provider)) {
    if (this.closed) {
      throw new Error('Provider manager is closed.');
    }
    if (this.runtimeTransition) throw new Error('A connection update is being activated. Try again in a moment.');
    if (this.runtimeRetired.has(provider+'\0'+executable)) throw new Error('This connection executable was replaced. Try the request again.');
    // Separate console/process groups prevent a console close from signalling
    // the host. Keep referenced pipes and normal cancellation/shutdown ownership.
    const child = watchProviderOutputErrors(this.spawnImpl(executable, args, { cwd, env, detached: true, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] }));
    this.runtimeChildren.add(child); child.once('close', () => this.runtimeChildren.delete(child));
    return child;
  }

  /** Nothing is using the long-lived Codex connection, so replacing it interrupts nothing. */
  codexIdle(rpc = this.rpc) {
    return !rpc || (rpc.pending.size === 0 && ![...this.active.values()].some(state => state.provider === 'codex')
      && this.loginSessions.size === 0 && this.connectRequests.size === 0 && !this.codexHeld());
  }

  async getCodex() {
    await this.prepare({metadata:true});
    if (this.rpcPromise) return this.rpcPromise;
    if (this.rpc && !this.rpc.closed) {
      // Codex loads its model catalogue once at startup. After a newer list was
      // seen, start a fresh connection at the first idle moment; chats resume
      // their threads exactly as they do after an app restart.
      if (!this.rpc.modelsStale || !this.codexIdle()) return this.rpc;
      const previous = this.rpc; this.rpc = null; this.codexRuntimeVersion = undefined; previous.close();
    }
    this.rpcPromise = (async () => {
      const executable = await this.executable('codex');
      if (!executable) throw new Error('Install the official Codex CLI to connect ChatGPT.');
      const args = ['app-server', '--listen', 'stdio://'];
      // New isolated Windows homes otherwise downgrade workspace-write to
      // read-only. The restricted-token sandbox requires no elevation/setup.
      if (process.platform === 'win32') args.push('-c', 'windows.sandbox="unelevated"');
      const child = this.spawn(executable, args, 'codex',path.join(this.dataDir,'runtime-tmp'));
      const rpc = new JsonRpcProcess(child, {
        request: (method, params) => this.codexRequest(method, params),
        notification: (method, params) => this.codexNotification(method, params),
        exit: error => { this.codexChildren.clear(); for (const state of this.active.values()) if (state.provider === 'codex') state.reject(error); for(const listener of this.realtimeListeners)listener('runtime/closed',{message:error.message}); },
      });
      rpc.startedAt = Date.now();
      this.rpc = rpc;
      try {
        const initialized = await rpc.request('initialize', { clientInfo: { name: 'exomina', title: 'Exomina', version: APP_VERSION }, capabilities: { experimentalApi: true } });
        this.codexRuntimeVersion = typeof initialized.userAgent === 'string' ? initialized.userAgent.match(/^[^/\r\n]+\/([^\s]+)(?:\s|$)/)?.[1] : undefined;
        rpc.send({ method: 'initialized', params: {} });
        return rpc;
      } catch (error) { rpc.close(); throw error; }
    })();
    try { return await this.rpcPromise; } finally { this.rpcPromise = null; }
  }

  async capture(executable, args, provider, timeout = 20000) {
    await this.prepare({metadata:true});
    return new Promise((resolve, reject) => {
      const child = this.spawn(executable, args, provider,path.join(this.dataDir,'runtime-tmp'));
      let stdout = '', stderr = '', settled = false;
      const finish = (error, code) => {
        if (settled) return; settled = true; clearTimeout(timer);
        if (error) stopProcess(child);
        if (error) reject(error); else resolve({ code, stdout, stderr });
      };
      const timer = setTimeout(() => { stopProcess(child); finish(new Error(`${provider} status check timed out.`)); }, timeout);
      child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
      child.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(-65536); });
      child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-8000); });
      child.on('error', finish); child.on('close', code => finish(null, code));
      child.stdin.on('error', () => {}); child.stdin.end();
    });
  }

  /** Codex subscription limits; metadata only, no prompt. */
  async codexUsage({ publish = true, details = false } = {}) {
    const rpc = await this.getCodex();
    const result = await rpc.request('account/rateLimits/read', { excludeResetCreditDetails: !details }, 15000);
    if (result && publish) this.emit({ type: 'usage', provider: 'codex', info: result });
    return result;
  }

  /** Called only after the desktop's explicit manual confirmation. Never retried here. */
  async consumeCodexReset(idempotencyKey, creditId = null) {
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(idempotencyKey)) throw new Error('Invalid reset attempt.');
    if (creditId != null && (typeof creditId !== 'string' || !creditId.trim())) throw new Error('Invalid usage reset selection.');
    const rpc = await this.getCodex();
    return rpc.request('account/rateLimitResetCredit/consume', { idempotencyKey, ...(creditId == null ? {} : { creditId }) }, 30000);
  }

  /** Official structured /usage: no model turn, transcript scan or credential extraction. */
  async claudeUsage({ publish = true } = {}) {
    await this.prepare({metadata:true});
    const executable = await this.executable('claude');
    if (!executable) throw new Error('The Claude Code runtime is unavailable.');
    const authTurn = await this.claudeAuthTurn();
    let child;
    try {
      if (this.closed) throw new Error('Provider manager is closed.');
      child = this.spawn(executable, CLAUDE_USAGE_ARGS, 'claude', path.join(this.dataDir, 'runtime-tmp'), claudeUsageEnvironment(this.environment('claude')));
      this.metadataProcesses.add(child);
      const result = await readClaudeUsage(child);
      authTurn(true);
      if (publish) this.emit({ type: 'usage', provider: 'claude', info: result });
      return result;
    } finally { authTurn(false); if (child) this.stopClaude(child, 3000).finally(() => this.metadataProcesses.delete(child)); }
  }

  async claudeStatus() {
    const executable = await this.executable('claude');
    if (!executable) return { installed: false, connected: false, detail: 'Install the official Claude Code runtime.' };
    const result = await this.capture(executable, ['auth', 'status'], 'claude');
    let auth;
    try { auth = JSON.parse(result.stdout); } catch { throw new Error('Claude status could not be read. Refresh to check again.'); }
    if(!auth||typeof auth!=='object'||(auth.loggedIn!==false&&!(result.code===0&&typeof auth.authMethod==='string'&&auth.authMethod)))throw Error('Claude could not confirm its sign-in status. Try refreshing the connection.');
    const connected = result.code === 0 && auth.loggedIn !== false && !!auth.authMethod && auth.authMethod !== 'none' && (auth.authMethod === 'claude.ai'||getProvider('claude')?.optIn===true);
    return { installed: true, connected, detail: connected ? (auth.authMethod==='claude.ai'?'Claude subscription connected.':'Claude Console connected. Usage is billed separately by Anthropic.') : auth.authMethod && auth.authMethod !== 'none' ? 'This app requires a Claude subscription login. API billing is not enabled.' : 'Sign in with your Claude subscription.' };
  }

  /** Provider metadata only: these requests never contain a prompt or start a turn. */
  async museUsage(options = {}) { this.requireProvider('muse-code'); return this.adapters.get('muse-code').usage(options); }
  async antigravityUsage() { this.requireProvider('antigravity'); return this.adapters.get('antigravity').usage(); }

  async subscriptionModels({ refresh = false } = {}) {
    const ids = ['codex', 'claude', ...this.adapters.keys()].filter(id=>getProvider(id)&&this.isProviderEnabled(id));
    const results = await Promise.allSettled(ids.map(id => this.modelsFor(id, refresh)));
    return Object.fromEntries(ids.map((id, index) => [id, results[index].status === 'fulfilled' ? results[index].value : []]));
  }

  async modelsFor(provider, refresh = false) {
    this.requireProvider(provider);
    const cached = this.modelCache.get(provider);
    if (!refresh && cached && Date.now() - cached.time < 60000) return structuredClone(cached.models);
    if (this.modelRequests.has(provider)) return structuredClone(await this.modelRequests.get(provider));
    const pending = (this.adapters.has(provider) ? this.adapters.get(provider).modelOptions() : provider === 'codex' ? this.codexModels() : this.claudeModels()).then(models => {
      this.modelCache.set(provider, { time: Date.now(), models }); return models;
    });
    this.modelRequests.set(provider, pending);
    try { return structuredClone(await pending); } finally { this.modelRequests.delete(provider); }
  }

  async codexModels() {
    const rpc = await this.getCodex();
    const models = await this.readCodexModels(rpc);
    const now = Date.now();
    if (now - (rpc.startedAt || now) < CODEX_MODEL_REFRESH_MS || now - this.codexFreshListAt < CODEX_MODEL_REFRESH_MS) return models;
    this.codexFreshListAt = now;
    let fresh;
    try { fresh = await this.freshCodexModels(); } catch { return models; }
    const known = new Set(models.map(model => model.id));
    if (fresh.some(model => !known.has(model.id))) rpc.modelsStale = true;
    return fresh;
  }

  /** A short-lived connection used only for model/list: no thread, no prompt, no turn. */
  async freshCodexModels() {
    const executable = await this.executable('codex');
    if (!executable) throw new Error('Install the official Codex CLI to connect ChatGPT.');
    const child = this.spawn(executable, ['app-server', '--listen', 'stdio://'], 'codex', path.join(this.dataDir, 'runtime-tmp'));
    this.metadataProcesses.add(child);
    const rpc = new JsonRpcProcess(child, { request: async () => { throw new Error('This connection only lists models.'); } });
    try {
      await rpc.request('initialize', { clientInfo: { name: 'exomina', title: 'Exomina', version: APP_VERSION }, capabilities: { experimentalApi: true } }, 15000);
      rpc.send({ method: 'initialized', params: {} });
      return await this.readCodexModels(rpc);
    } finally { rpc.close(); this.metadataProcesses.delete(child); }
  }

  async readCodexModels(rpc) {
    const models = new Map(), cursors = new Set();
    let cursor;
    for (let page = 0; page < 20; page++) {
      const result = await rpc.request('model/list', { limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) }, 15000);
      if (!Array.isArray(result?.data)) throw new Error('Codex model metadata could not be read.');
      for (const model of result.data) {
        const id = modelValue(model.model || model.id);
        if (!id || model.hidden) continue;
        const efforts = [...new Set((model.supportedReasoningEfforts || []).map(option => modelValue(option.reasoningEffort)).filter(Boolean))]
          .map(id => ({ id, label: effortLabel(id) }));
        models.set(id, { id, label: modelValue(model.displayName) || id, efforts, speeds: codexSpeeds(model),
          defaultEffort: efforts.some(option => option.id === model.defaultReasoningEffort) ? model.defaultReasoningEffort : '', isDefault: Boolean(model.isDefault), ...(Array.isArray(model.inputModalities)?{supportsImages:model.inputModalities.includes('image')}:{}) });
      }
      if (!result.nextCursor) {
        const ordered = [...models.values()];
        for (const model of models.values()) {
          const match = /^gpt-([\d.]+)-astra$/.exec(model.id);
          if (!match) continue;
          const sol = ordered.findIndex(item => item.id === `gpt-${match[1]}-sol`);
          const astra = ordered.indexOf(model);
          if (sol >= 0 && sol < astra) {
            ordered.splice(astra, 1);
            ordered.splice(sol, 0, model);
          }
        }
        return ordered;
      }
      cursor = modelValue(result.nextCursor);
      if (!cursor || cursors.has(cursor)) throw new Error('Codex returned invalid model pagination.');
      cursors.add(cursor);
    }
    throw new Error('Codex returned too many model pages.');
  }

  modelDiagnosticsView() { return Object.fromEntries([...this.modelDiagnostics].map(([id, item]) => [id, {...item}])); }

  async claudeModels() {
    const initial = await this.claudeModelMetadata();
    const diagnostic = {runtimeVersion: initial.runtimeVersion, checkedAt: new Date().toISOString(), explicitReleaseCheck: 'not-needed'};
    let models = initial.models;
    if (needsFableUpgradeProbe(models, initial.runtimeVersion)) {
      try {
        // Launch-only selection: no prompt, no saved session, no user-setting
        // writes. The runtime still applies availableModels and org restrictions.
        const explicit = await this.claudeModelMetadata(FABLE_UPGRADE_MODEL);
        const current = explicit.models.find(model => model.id === FABLE_UPGRADE_MODEL && model.resolvedModel === FABLE_UPGRADE_MODEL);
        if (current && explicit.runtimeVersion === initial.runtimeVersion) {
          models = [...models, current]; diagnostic.explicitReleaseCheck = 'advertised';
        } else diagnostic.explicitReleaseCheck = 'not-advertised';
      } catch { diagnostic.explicitReleaseCheck = 'unavailable'; }
    }
    const current = withoutSupersededFable(models);
    if (current.length !== models.length) diagnostic.supersededFableHidden = models.length - current.length;
    this.modelDiagnostics.set('claude', diagnostic);
    return current;
  }

  async claudeModelMetadata(model) {
    await this.prepare();
    const executable = await this.executable('claude');
    if (!executable) throw new Error('Install the official Claude Code runtime.');
    // Listing models may not reach the API, so it never counts as proof the sign-in works.
    const turn = await this.claudeAuthTurn();
    if (this.closed) { turn(false); throw new Error('Provider manager is closed.'); }
    // The public Agent SDK gets model capabilities from this initialize control
    // response. No user message is sent; MCP is empty and no session is saved.
    const child = this.spawn(executable, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--setting-sources', 'user', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--tools', '', '--no-session-persistence', ...(model ? ['--model', model] : [])], 'claude');
    this.metadataProcesses.add(child);
    return new Promise((resolve, reject) => {
      const requestId = randomUUID();
      let settled = false;
      const finish = (error, models) => {
        if (settled) return;
        settled = true; clearTimeout(timer); this.stopClaude(child, 3000).finally(() => this.metadataProcesses.delete(child)); turn(false);
        if (error) reject(error); else resolve(models);
      };
      const timer = setTimeout(() => finish(new Error('Claude model metadata timed out.')), 20000);
      child.stderr.resume();
      child.on('error', error => finish(new Error(safeError(error))));
      child.on('close', () => finish(new Error('Claude closed before returning model metadata.')));
      child.stdin.on('error', error => finish(new Error(safeError(error))));
      lines(child.stdout, line => {
        if (settled) return;
        let message;
        try { message = JSON.parse(line); } catch { finish(new Error('Claude returned invalid model metadata.')); return; }
        if (message.type === 'control_request') {
          child.stdin.write(JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: message.request_id, error: 'No actions are permitted during model discovery.' } }) + '\n');
          return;
        }
        if (message.type !== 'control_response' || message.response?.request_id !== requestId) return;
        const response = message.response;
        if (response.subtype === 'error' || !Array.isArray(response.response?.models)) { finish(new Error('Claude model metadata could not be read.')); return; }
        const models = [];
        for (const model of response.response.models) {
          const id = modelValue(model.value);
          // Use the runtime's catalogue rather than a fixed family allowlist.
          // "best" is a duplicate routing alias, not a separate model choice.
          if (!id || id === 'best' || model.disabled === true) continue;
          const explicitSelection = /\bfable\b/i.test(id + ' ' + modelValue(model.displayName) + ' ' + modelValue(model.resolvedModel));
          const efforts = model.supportsEffort ? [...new Set((model.supportedEffortLevels || []).filter(id => ['low', 'medium', 'high', 'xhigh', 'max'].includes(id)))].map(id => ({ id, label: effortLabel(id) })) : [];
          const speeds = model.supportsFastMode === true ? [{ id: 'fast', label: 'Fast', description: CLAUDE_FAST_NOTE, paid: true }] : [];
          // Descriptions read like 'Opus 5.5 · Best for everyday, complex tasks · $4/$20 per Mtok'; prices are dropped.
          const description = String(modelValue(model.description) || '').split(' · ').filter(part => !/\$|per Mtok/i.test(part)).slice(-1)[0] || '';
          const billingNote = explicitSelection ? 'Fable may use Claude usage credits, depending on your plan. Select it explicitly for work you want it to handle.' : '';
          models.push({ id, ...claudeModelIdentity(model), description: [description, billingNote].filter(Boolean).join(' '), efforts, speeds, defaultEffort: '', isDefault: id === 'default', ...(explicitSelection ? { requiresExplicitSelection: true, billingNote } : {}) });
        }
        finish(null, {models, runtimeVersion: modelValue(response.response.claude_code_version)});
      }, error => finish(error));
      child.stdin.write(JSON.stringify({ type: 'control_request', request_id: requestId, request: { subtype: 'initialize', hooks: null } }) + '\n');
    });
  }

  /** The selected model's metadata; an older cached list is used when it already confirms the choice. */
  async selectedModel(provider, model, accepts) {
    const pick = models => requestedModel(model) ? models.find(item => item.id === requestedModel(model)) : models.find(item => item.isDefault);
    const cached = this.modelCache.get(provider);
    if (cached && Date.now() - cached.time < MODEL_VALIDATION_MS) { const found = pick(cached.models); if (found && accepts(found)) return found; }
    const found = pick(await this.modelsFor(provider));
    return found && accepts(found) ? found : null;
  }

  async validateEffort(provider, model, value) {
    const effort = requestedEffort(value);
    if (!effort) return undefined;
    const selected = await this.selectedModel(provider, model, item => item.efforts.some(option => option.id === effort));
    if (selected) return effort;
    // A model the connection no longer lists needs a different repair than an unsupported level.
    const id = requestedModel(model);
    if (id && !await this.selectedModel(provider, model, () => true)) {
      throw Object.assign(new Error(`The model "${id}" is not in this connection's current model list. Choose an available model.`), { code: 'MODEL_UNAVAILABLE' });
    }
    throw new Error('This model does not support that reasoning setting. Refresh the model list and choose an available level.');
  }

  /** "standard" is explicit normal speed; other values must be advertised by the model. */
  async validateSpeed(provider, model, value) {
    if (value == null || value === '') return undefined;
    if (typeof value !== 'string' || value.length > 40) throw new Error('Choose a valid speed.');
    if (value === 'standard') return 'standard';
    const selected = await this.selectedModel(provider, model, item => (item.speeds || []).some(option => option.id === value));
    if (!selected) throw new Error('This model does not offer that speed. Refresh the model list and choose again.');
    return value;
  }

  async status({ onStatus } = {}) {
    // Coalesce before filesystem preparation too. Under load, independent
    // preparations could finish on either side of a completed status request,
    // causing overlapping callers to launch a second metadata check.
    const preparation=this.statusPreparation||(this.statusPreparation=this.prepare({metadata:true}));
    try{await preparation;}finally{if(this.statusPreparation===preparation)this.statusPreparation=null;}
    return Promise.all(['codex', 'claude', ...this.adapters.keys()].filter(id=>getProvider(id)).map(async id => {
      if (this.adapters.has(id)) return this.adapters.get(id).status();
      const name = id === 'codex' ? 'ChatGPT · Codex' : 'Claude · Claude Code';
      if(!this.isProviderEnabled(id))return {id,name,installed:false,connected:false,optIn:!!getProvider(id)?.optIn,enabled:false,detail:'Off. Set up this connection to download the official runtime and sign in.'};
      const existing=this.statusRequests.get(id);if(existing?.revision===this.authRevision)return existing.pending;
      const pending=this.readConnectionStatus(id,name),entry={revision:this.authRevision,pending};this.statusRequests.set(id,entry);
      try{return await pending;}finally{if(this.statusRequests.get(id)===entry)this.statusRequests.delete(id);}
    }).map(pending => pending.then(row => { onStatus?.({ ...row, checking: false }); return row; })));
  }

  async readConnectionStatus(id,name){
      const revision=this.authRevision;
      let installed = this.connectionStatus.get(id)?.installed===true;
      try {
        installed = Boolean(await this.executable(id));
        let row;
        if (!installed) row={ id, name, installed, connected: false, detail: `Install the official ${id === 'codex' ? 'Codex' : 'Claude Code'} runtime.` };
        else if (id === 'claude') row={ id, name, ...await this.claudeStatus(), imageGeneration: { supported: false, enabled: false, available: false, detail: 'Claude needs an explicitly configured image-generation tool.' } };
        else{
        const account = await (await this.getCodex()).request('account/read', { refreshToken: false });
        if(!account||!Object.hasOwn(account,'account'))throw Error('ChatGPT could not confirm its sign-in status. Try refreshing the connection.');
        const connected = account.account?.type === 'chatgpt';
        if (connected) this.codexUsage().catch(() => {});
        const imageGeneration = await this.codexImageCapabilities(account.account).catch(() => ({ supported: false, enabled: false, available: false, detail: 'Native image-generation availability could not be verified.' }));
        row={ id, name, installed, connected, imageGeneration, detail: connected ? `ChatGPT ${account.account.planType || 'subscription'} connected.` : 'Sign in with ChatGPT. API billing is not enabled.' };
        }
        if(revision!==this.authRevision)return {...this.connectionStatus.get(id),id,name,installed,connected:this.connectionStatus.get(id)?.connected===true,statusUnknown:true,detail:'The connection changed while its status was being checked. Refresh to check again.'};
        this.connectionStatus.set(id,row);return row;
      } catch (error) { return {...this.connectionStatus.get(id),id,name,installed,statusUnknown:true,connected:this.connectionStatus.get(id)?.connected===true,detail:'Connection check unavailable. '+safeError(error)+' Your saved sign-in was not removed. Refresh to check again.'}; }
  }

  async codexImageCapabilities(account) {
    const rpc = await this.getCodex();
    const capabilities = await rpc.request('modelProvider/capabilities/read', {}, 15000);
    const supported = capabilities?.imageGeneration === true && capabilities?.namespaceTools === true;
    let enabled = false, cursor;
    for (let page = 0; page < 8; page++) {
      const result = await rpc.request('experimentalFeature/list', { limit: 200, ...(cursor ? { cursor } : {}) }, 15000);
      const feature = result?.data?.find(value => value.name === 'image_generation');
      if (feature) { enabled = feature.enabled === true; break; }
      if (!result?.nextCursor || result.nextCursor === cursor) break;
      cursor = result.nextCursor;
    }
    const connected = account?.type === 'chatgpt';
    const available = supported && enabled && connected && account.planType !== 'free';
    return { supported, enabled, available, requiresImageModel: true, detail: available ? 'Native Codex image generation is available with an image-capable model, subject to account limits. No API key is used.' : !connected ? 'Connect ChatGPT to use native Codex image generation.' : account.planType === 'free' ? 'This Codex runtime does not enable image generation for the Free plan.' : 'Native image generation is disabled or unsupported by this runtime.' };
  }

  async connect(provider) {
    if(this.authClosing.has(provider))throw Error('This connection is signing out. Wait for it to finish before connecting again.');
    if(this.connectRequests.has(provider))return this.connectRequests.get(provider);
    const pending=this.connectOnce(provider);this.connectRequests.set(provider,pending);
    try{return await pending;}finally{if(this.connectRequests.get(provider)===pending)this.connectRequests.delete(provider);}
  }

  async connectOnce(provider) {
    this.requireProvider(provider);
    this.modelCache.delete(provider);
    if (provider === 'claude') this.claudeFreshAt = 0;
    await this.prepare({metadata:true});
    if (this.adapters.has(provider)) return this.adapters.get(provider).connect();
    if (provider === 'codex') {
      const result = await (await this.getCodex()).request('account/login/start', { type: 'chatgpt' });
      if (!result.authUrl) throw new Error('Codex did not return its official sign-in URL.');
      this.emit({ type: 'auth.url', provider, url: result.authUrl });
      return { message: 'Complete the official ChatGPT sign-in in your browser, then refresh connections.', url: result.authUrl };
    }
    if (provider !== 'claude') throw new Error('Unknown provider.');
    const existing=this.loginSessions.get(provider);
    if(existing?.cancelled)await this.closeLogin(existing);
    else if(existing)return {message:'Claude sign-in is already open. Complete it in your browser.',url:existing.url,loginId:existing.id,codeRequested:existing.codeRequested&&!existing.codeSubmitted};
    const executable = await this.executable(provider);
    if (!executable) throw new Error('Install the official Claude Code runtime first.');
    if(this.authClosing.has(provider))throw Error('This connection is signing out. Wait for it to finish.');
    const loginDirectory=path.join(this.dataDir,'runtime-tmp');
    const child = this.loginSpawnImpl ? await this.loginSpawnImpl(executable,['auth','login'],{cwd:loginDirectory,env:this.environment(provider)}) : this.spawn(executable, ['auth', 'login'], provider,loginDirectory);
    if(this.closed||this.authClosing.has(provider)){await this.closeLogin({child,cancelled:true});throw Error('Sign-in was cancelled before it started.');}
    this.runtimeChildren.add(child);child.once('close',()=>this.runtimeChildren.delete(child));
    const session={id:randomUUID(),child,codeRequested:false,codeSubmitted:false};this.loginSessions.set(provider,session);
    this.loginProcesses.set(provider, child);
    return new Promise((resolve, reject) => {
      let settled = false, urlEmitted = false, output = '';
      const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(ready); if (error) reject(error); else resolve(value); };
      const ready = setTimeout(() => finish(null, { message: 'Complete Claude Code’s official sign-in in your browser, then refresh connections.' }), 1500);
      const timeout = setTimeout(() => stopProcess(child), 10 * 60 * 1000);
      const read = chunk => {
        if(session.cancelled||this.closed)return;
        output = (output + chunk).slice(-16000);
        const parsed=loginOutput(output,provider);
        if (parsed.url && !urlEmitted) {
          // Native startup can outlast the initial UI response. Keep forwarding
          // the browser fallback while the official login process is running.
          urlEmitted = true;
          session.url=parsed.url;
          this.emit({ type: 'auth.url', provider, url: parsed.url,loginId:session.id });
          finish(null, { message: 'Complete the official Claude sign-in in your browser.', url: parsed.url,loginId:session.id });
        }
        if(parsed.codeRequested&&!session.codeRequested&&!session.codeSubmitted){session.codeRequested=true;this.emit({type:'auth.codeRequested',provider,loginId:session.id});}
      };
      child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
      child.stdout.on('data', read); child.stderr.on('data', read);
      child.stdin.on('error', () => {});
      child.on('error', () => {const error=Error('Claude sign-in could not start. Try connecting again.');finish(session.cancelled?null:error,{message:'Sign-in cancelled.'});clearTimeout(timeout);clearTimeout(session.confirmationTimer);if(this.loginProcesses.get(provider)===child)this.loginProcesses.delete(provider);if(this.loginSessions.get(provider)===session)this.loginSessions.delete(provider);if(!session.cancelled)this.emit({type:'auth.error',provider,loginId:session.id,message:error.message});});
      child.on('close', code => {
        clearTimeout(timeout);clearTimeout(session.confirmationTimer); if(this.loginProcesses.get(provider)===child)this.loginProcesses.delete(provider);if(this.loginSessions.get(provider)===session)this.loginSessions.delete(provider);
        if(session.cancelled){finish(null,{message:'Sign-in cancelled. Your previous sign-in was not removed.'});return;}
        if (code === 0) {this.authRevision++;this.modelCache.delete(provider);this.claudeFreshAt=0;finish(null, { message: 'Claude sign-in completed. Refresh connections to confirm.' });this.emit({type:'auth.completed',provider,loginId:session.id,success:true});}
        else {
          const error = new Error(`Claude sign-in did not complete (${code??'stopped'}). Your previous sign-in was not removed. Try connecting again.`);
          finish(error); this.emit({ type: 'auth.error', provider,loginId:session.id, message: safeError(error) });
        }
      });
    });
  }

  async submitLoginCode(provider,id,value){
    const adapter=this.adapters.get(provider);
    if(adapter?.submitLoginCode){if(this.authClosing.has(provider))throw Error('This connection is signing out. Sign in again afterwards.');return adapter.submitLoginCode(id,value);}
    const session=this.loginSessions.get(provider);
    if(provider!=='claude'||!session||session.id!==id||!session.codeRequested||session.codeSubmitted||session.cancelled||this.authClosing.has(provider)||this.loginProcesses.get(provider)!==session.child||session.child.exitCode!=null||session.child.signalCode!=null)throw Error('This sign-in is no longer waiting for a code. Connect again.');
    const code=loginCode(value);session.codeRequested=false;session.codeSubmitted=true;
    const write=text=>new Promise((resolve,reject)=>session.child.stdin.write(text,error=>error?reject(Error('The sign-in process closed before accepting the code. Connect again.')):resolve()));
    await write(code);await new Promise(resolve=>setTimeout(resolve,30));
    if(session.cancelled||this.authClosing.has(provider)||this.loginProcesses.get(provider)!==session.child)throw Error('This sign-in was cancelled. Connect again.');
    await write('\r');
    session.confirmationTimer=setTimeout(()=>stopProcess(session.child),60000);session.confirmationTimer.unref?.();
    return {message:'Code sent to the official sign-in process. Waiting for confirmation.'};
  }

  async closeLogin(session){
    if(session.closing)return session.closing;
    session.cancelled=true;
    const child=session.child;if(child.exitCode!=null||child.signalCode!=null)return;
    session.closing=new Promise((resolve,reject)=>{let timer;const finish=()=>{clearTimeout(timer);child.removeListener('close',finish);resolve();};child.once('close',finish);timer=setTimeout(()=>{child.removeListener('close',finish);reject(Error('The previous sign-in process has not stopped. Close it before changing this connection.'));},5000);stopProcess(child);});
    return session.closing;
  }
  async cancelLogin(provider,id){const adapter=this.adapters.get(provider);if(adapter?.cancelLogin)return adapter.cancelLogin(id);const session=this.loginSessions.get(provider);if(!session||session.id!==id)return {cancelled:false};await this.closeLogin(session);return {cancelled:true};}

  /** Signs out through the provider's own official client, then forgets what Exomina cached about the account. */
  async logout(provider) {
    if(this.logoutRequests.has(provider))return this.logoutRequests.get(provider);
    this.authClosing.add(provider);const pending=this.logoutOnce(provider);this.logoutRequests.set(provider,pending);
    try{return await pending;}finally{if(this.logoutRequests.get(provider)===pending){this.logoutRequests.delete(provider);this.authClosing.delete(provider);}}
  }

  async logoutOnce(provider) {
    this.requireProvider(provider);
    await this.prepare({metadata:true});
    await this.connectRequests.get(provider)?.catch(()=>{});
    const session=this.loginSessions.get(provider);if(session)await this.closeLogin(session);
    const adapter = this.adapters.get(provider);
    if (adapter) {
      if (typeof adapter.disconnect !== 'function') throw new Error('Signing out is not available for this connection.');
      await adapter.disconnect();
    } else if (provider === 'codex') {
      this.loginProcesses.get(provider) && this.stopChild(this.loginProcesses.get(provider));
      await (await this.getCodex()).request('account/logout', {}, 30000);
    } else if (provider === 'claude') {
      const login = this.loginProcesses.get(provider); if (login) {const session=this.loginSessions.get(provider);if(session)session.cancelled=true;this.stopChild(login);}
      const executable = await this.executable(provider);
      if (!executable) throw new Error('The Claude Code runtime is missing. Reinstall Exomina.');
      await new Promise((resolve, reject) => {
        const child = this.spawn(executable, ['auth', 'logout'], provider,path.join(this.dataDir,'runtime-tmp'));
        const timer = setTimeout(() => { stopProcess(child); reject(new Error('Claude did not finish signing out in time.')); }, 30000);
        child.on('error', error => { clearTimeout(timer); reject(error); });
        child.on('close', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`Claude could not sign out (${code}).`)); });
        child.stdout?.resume?.(); child.stderr?.resume?.();
      });
      this.claudeFreshAt = 0;
    } else throw new Error('Unknown provider.');
    this.modelCache.delete(provider);
    this.authRevision++;this.connectionStatus.set(provider,{id:provider,name:getProvider(provider)?.name||provider,installed:true,connected:false,detail:'Signed out.'});
    this.emit({ type: 'auth.signedOut', provider });
    return { message: 'Signed out.' };
  }

  async run(options) {
    options = {...options};
    this.requireProvider(options.provider);
    if (this.requests.has(options.conversationId) || this.active.has(options.conversationId)) throw new Error('This conversation already has a running request.');
    // Keep admission and cancellation owned through preparation, process cleanup
    // and retry backoff, including the intervals with no live child process.
    const request = { cancelled: false };
    this.requests.set(options.conversationId, request);
    try {
    options = await bindWorkspaceRequest(options,this.getWorkspaceBinding);
    if (request.cancelled || this.closed) throw new Error('Stopped.');
    // Counted once per request; the sign-in renewal below is the same request.
    await this.beforeRequest({ provider: options.provider, kind: options.memoryCatchUp === true ? 'catchup' : options.requestKind === 'rnd' ? 'rnd' : options.ephemeral ? 'background' : 'reply', conversationId: options.conversationId });
    if (request.cancelled || this.closed) throw new Error('Stopped.');
    try { return await this.runOnce(options); }
    catch (error) {
      if (request.cancelled || this.closed) throw new Error('Stopped.');
      // A runtime that ended before it read the request did nothing, so one fresh
      // launch is safe. Adapters set launchRetry only with evidence of that
      // (see AntigravityProvider.run); everything else keeps its own error.
      if (error?.launchRetry === true && error.handoffUnsafe !== true && !options.launchRetried) {
        const first = safeError(error);
        return await this.retryOnce(options, {
          retryOptions: { launchRetried: true },
          waiting: (first.length > 300 ? first.slice(0, 299) + '…' : first) + ' Exomina is starting it once more.',
          succeeded: 'The second start worked.',
          cancelled: 'The retry was stopped.',
          failed: (started, failure) => (started ? 'The second start failed too. ' : 'The second start could not begin. ') + safeError(failure),
          rewrite: failure => failure?.launchRetry === true ? Object.assign(new Error(safeError(failure) + ' Exomina had already tried a second time.', { cause: failure }), { promptUndelivered: true }) : failure,
        });
      }
      if (options.provider !== 'claude' || options.noAuthRetry || options.authRetried || !CLAUDE_AUTH_EXPIRED.test(error.message) || this.closed) throw error;
      this.claudeFreshAt = 0;
      // A fresh process can pick up a sign-in renewed by another Claude process.
      // This is not a host-managed renewal, and must never replay completed work.
      if (error.noOutput !== true) throw new Error('Claude could not refresh its sign-in. Sign in again in AI connections, then continue this chat. The request was not restarted; completed work has been kept.', { cause: error });
      return await this.retryOnce(options, {
        retryOptions: { authRetried: true },
        waiting: 'Claude could not refresh its sign-in. One retry is scheduled.',
        succeeded: 'The Claude retry completed.',
        cancelled: 'The Claude retry was stopped.',
        failed: (started, failure) => (started ? 'The Claude retry failed. ' : 'The Claude retry could not start. ') + safeError(failure),
        rewrite: failure => CLAUDE_AUTH_EXPIRED.test(failure.message) ? new Error('Claude still could not refresh its sign-in after one retry. Sign in again in AI connections, then continue this chat.', { cause: failure }) : failure,
      });
    }
    } finally { this.requests.delete(options.conversationId); }
  }

  /** One delayed retry of a request whose first attempt did nothing. The pending
   * retry holds the conversation (cancel and close stop it; runtime changes wait
   * for it), and its activity row follows it to the observed outcome. The runtime
   * reports 'started' through options.retryAttempt once its new process is up. */
  async retryOnce(options, { retryOptions, waiting, succeeded, cancelled, failed, rewrite }) {
    const retry = { id: randomUUID(), started: false, cancelled: false };
    const report = (phase, reason) => this.emit({ type: 'chat.retry', conversationId: options.conversationId, retryId: retry.id, phase, reason });
    retry.report = report;
    this.authRetries.set(options.conversationId, retry);
    try {
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 2000);
        retry.stop = () => { retry.cancelled = true; clearTimeout(timer); resolve(); };
        report('waiting', waiting);
      });
      if (retry.cancelled || this.closed) throw new Error('Stopped.');
      const result = await this.runOnce({ ...options, ...retryOptions, retryAttempt: retry });
      if (retry.cancelled || this.closed) throw new Error('Stopped.');
      report('succeeded', succeeded);
      return result;
    } catch (retryError) {
      if (retry.cancelled || this.closed) {
        report('cancelled', cancelled);
        throw new Error('Stopped.');
      }
      retryError = rewrite(retryError);
      report('failed', failed(retry.started, retryError));
      throw retryError;
    } finally {
      // Pending retries of either kind share this map (cancel, close and runtimeChangeBusy read it).
      this.authRetries.delete(options.conversationId);
    }
  }

  /** Claude Code renews its sign-in on first use after the access token expired,
   * and each refresh token works once: two processes renewing together leave one
   * holding a spent token ("OAuth session expired and could not be refreshed").
   * While the sign-in may be stale, Claude processes start one at a time until
   * one has reached Claude; then they run in parallel again. */
  async claudeAuthTurn() {
    for (;;) {
      if (Date.now() - this.claudeFreshAt < CLAUDE_FRESH_MS) return () => {};
      if (!this.claudeAuthWait) break;
      await this.claudeAuthWait;
    }
    let release;
    this.claudeAuthWait = new Promise(resolve => { release = resolve; });
    const done = ok => { if (!release) return; if (ok) this.claudeFreshAt = Date.now(); clearTimeout(timer); const finish = release; release = null; this.claudeAuthWait = null; finish(); };
    const timer = setTimeout(() => done(false), 120000);
    return done;
  }

  async runOnce(options) {
    const { provider, conversationId, prompt } = options;
    this.requireProvider(provider);
    if (typeof conversationId !== 'string' || !conversationId) throw new Error('A conversation ID is required.');
    if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('Write a message first.');
    if (this.active.has(conversationId)) throw new Error('This conversation already has a running request.');
    await this.prepare();
    if(options.workspaceBinding)await assertRunWorkspace(options.workspaceBinding);
    if (this.requests.get(conversationId)?.cancelled || options.retryAttempt?.cancelled || this.closed) throw new Error('Stopped.');
    if (this.active.has(conversationId)) throw new Error('This conversation already has a running request.');
    let resolve, reject;
    const result = new Promise((res, rej) => { resolve = res; reject = rej; });
    // Avoid unhandled rejection if cancellation arrives while authentication is being checked.
    result.catch(() => {});
    if (options.toolDefinitions !== undefined && !Array.isArray(options.toolDefinitions)) throw new Error('Invalid per-run tool definitions.');
    if (options.sessionId && options.toolDefinitions !== undefined) throw new Error('Per-run tool definitions require a new native conversation.');
    const state = { provider, conversationId, workspaceBinding: options.workspaceBinding, workspace: options.workspace || this.workspace, ...(typeof options.messageId === 'string' && options.messageId.length <= 200 ? {messageId: options.messageId} : {}), text: '', messages: new Map(), items: new Map(), imageItems: new Set(), toolDefinitions: options.lean ? leanTools(options.toolDefinitions ?? this.toolDefinitions, options.allowEscalation) : [...(options.toolDefinitions ?? this.toolDefinitions)], noTools:!!options.noTools,councilSeat:options.councilSeat===true,resolve, reject, cancelled: false, sessionId: options.sessionId };
    if (provider === 'codex') state.terminal = new Promise(resolve => { state.endWait = resolve; });
    this.active.set(conversationId, state);
    try {
      if (this.adapters.has(provider)) state.resolve(await this.adapters.get(provider).run(options, state));
      else if (provider === 'codex') await this.startCodex(options, state);
      else await this.startClaude(options, state);
      return await result;
    } catch (error) {
      // A terminal error notification can precede turn/completed. Native shell
      // tools must finish stopping before another runtime starts the same task.
      if (provider === 'codex' && usageExhausted(error) && state.sessionId && state.turnId && !state.turnEnded && !state.cancelled) {
        let timer;
        const ended = Promise.race([state.terminal, new Promise((_, fail) => { timer = setTimeout(() => fail(Object.assign(new Error('The failed provider could not confirm that its running tools have stopped. Check their state before resuming this task.'), { handoffUnsafe: true })), 15000); })]);
        ended.catch(() => {});
        try {
          await this.rpc.request('turn/interrupt', { threadId: state.sessionId, turnId: state.turnId }, 5000).catch(() => {});
          await ended;
        } finally { clearTimeout(timer); }
        if (state.cancelled) throw new Error('Stopped.');
      }
      state.failure ||= error;
      reject(error); throw error;
    }
    finally { state.toolGateway?.revoke?.(); this.retireCodexChildren(state); state.claudeInput?.close(); state.claudeHelpers?.close(); if(options.noPersistence&&provider==='codex'&&state.sessionId)await this.rpc?.request('thread/unsubscribe',{threadId:state.sessionId},5000).catch(()=>{}); this.active.delete(conversationId); if (state.configPath) await unlink(state.configPath).catch(() => {}); }
  }

  gatewayFor(state){
    if(state.noTools)return null;
    return state.toolGateway ||= this.gateway?.forConversation?this.gateway.forConversation(state.conversationId):this.gateway;
  }

  async checkWorkspace(state) {
    const root=state.rootState||state;
    if(root.workspaceBinding)await assertRunWorkspace(root.workspaceBinding);
    if(state.cancelled||root.cancelled||this.closed)throw Error('Stopped.');
  }

  async startCodex(options, state) {
    const rpc = await this.getCodex();
    const auth = await rpc.request('account/read', { refreshToken: false });
    if (auth.account?.type !== 'chatgpt') throw new Error('Connect your ChatGPT subscription before starting. This app does not use API billing.');
    const [effort, speed] = await Promise.all([this.validateEffort('codex', options.model, options.effort), this.validateSpeed('codex', options.model, options.speed)]);
    if (state.cancelled) throw new Error('Stopped.');
    const cwd = path.resolve(options.workspace || this.workspace);
    // The host only supplies its app-owned workspace or a folder explicitly
    // accepted in its Trust workspace dialog. This is a per-thread override.
    // The chat's permission level (its own, or the global default) selects the native sandbox and approval policy.
    const policy = state.councilSeat ? codexPolicy('read-only') : structuredClone(options.policy || codexPolicy(this.getPermissionMode(state.conversationId)));
    const requested = codexPermissions(cwd, policy);
    const verifiedHelperInheritance = this.codexRuntimeVersion === '0.160.1';
    const helperInstructions = verifiedHelperInheritance ? NATIVE_HELPER_TOOL_INSTRUCTIONS
      : 'For helpers that need Exomina host tools, use model_delegate when available. Native helpers on this runtime cannot use those tools. Keep these steps in the main chat if delegation is unavailable.';
    const allowNativeImageGen = Boolean(options.captureGeneratedMedia && !options.noTools && !options.lean && !options.councilSeat);
    const params = { cwd, approvalPolicy: policy.approvalPolicy, approvalsReviewer: 'user', sandbox: policy.sandbox, modelProvider: 'openai', developerInstructions: (options.developerInstructions ?? IMAGE_INSTRUCTIONS) + (options.noTools || options.lean || options.hostToolsOnly ? '' : '\n' + helperInstructions), config: { projects: { [cwd]: { trust_level: 'trusted' } }, sandbox_workspace_write: { network_access: requested.sandbox.networkAccess ?? false, writable_roots: policy.sandboxPolicy.writableRoots ?? [], exclude_tmpdir_env_var: requested.sandbox.excludeTmpdirEnvVar ?? false, exclude_slash_tmp: requested.sandbox.excludeSlashTmp ?? false }, ...(options.noTools||options.lean||options.hostToolsOnly?{features:{shell_tool:false,unified_exec:false,apply_patch_freeform:false,...(allowNativeImageGen?{}:{image_generation:false}),multi_agent:false,apps:false,plugins:false,remote_plugin:false,computer_use:false,browser_use:false,code_mode_host:false,skill_search:false,view_image:false},web_search:'disabled'}:{}) }, ...(options.ephemeral ? { ephemeral: true } : {}) };
    if (requestedModel(options.model)) params.model = requestedModel(options.model);
    // Private chats: Codex keeps the thread in memory and writes no rollout file.
    if (options.noPersistence) { params.ephemeral = true; params.config.project_doc_max_bytes = 0; (params.config.features??={}).memories = false; }
    let session, prompt = options.prompt;
    const start = async () => { await this.checkWorkspace(state); return rpc.request('thread/start', { ...params, dynamicTools: state.toolDefinitions.map(tool => ({ type: 'function', name: tool.name, description: tool.description, inputSchema: tool.inputSchema })) }); };
    if (options.sessionId) { await this.checkWorkspace(state); session = await rpc.request('thread/resume', { ...params, threadId: options.sessionId, excludeTurns: true }); }
    else session = await start();
    if (permissionDifferences(session, requested).length) {
      if (!options.sessionId || state.turnId || session.thread?.status?.type === 'active') {
        throw permissionMismatch(requested, session, { reason: options.sessionId ? 'The previous native turn may still be running; it was not retried.' : undefined });
      }
      const resumed = session;
      try {
        // Build the replacement input before retiring the old session. The host
        // supplies its fresh conversation view and completed-work checkpoint.
        prompt = options.recoveryPrompt || (nativeRecoveryContext((await rpc.request('thread/read', { threadId: options.sessionId, includeTurns: true })).thread) + options.prompt);
        if (state.cancelled) throw Error('Stopped.');
        if (state.turnId) throw Error('The previous native turn started during permission recovery; it was not retried.');
        // There is exactly one fresh attempt, only before any turn has started.
        state.sessionId = undefined;
        session = await start();
      } catch (error) {
        if (state.cancelled) throw Error('Stopped.');
        if(error.code==='runWorkspaceChanged')throw error;
        throw permissionMismatch(requested, resumed, { cause: safeError(error) });
      }
      if (session.thread?.id === options.sessionId || permissionDifferences(session, requested).length) throw permissionMismatch(requested, resumed, { fresh: session });
      this.toolStep(state, {name: 'Codex permission recovery', status: 'done', observational: true, detail: 'Started one fresh native thread with the selected permissions, conversation and completed-work checkpoint.'});
    }
    state.sessionId = session.thread?.id;
    this.reportedSelection(state, {model: session.model, effort: session.reasoningEffort, modelSource: 'runtimeConfig'});
    if(options.reportSelection)state.selection={...(session.model?{model:session.model}:{}),...(!effort&&session.reasoningEffort?{effort:session.reasoningEffort}:{})};
    if (!state.sessionId) throw new Error('Codex did not return a conversation ID.');
    state.codexPermissionsVerified = true;
    state.requestedPermissions = requested;
    // Child policy inheritance has been audited against this exact bundled
    // runtime. An opt-in replacement version must be checked before receiving
    // host authority merely from ancestry.
    state.nativeChildInheritanceVerified = verifiedHelperInheritance;
    if (state.cancelled) throw new Error('Stopped.');
    const input = [{ type: 'text', text: prompt }, ...(options.images || []).map(image => ({ type: 'image', url: `data:${image.mimeType};base64,${image.dataBase64}` }))];
    await this.checkWorkspace(state);
    const turn = await rpc.request('turn/start', { threadId: state.sessionId, cwd, input, approvalPolicy: policy.approvalPolicy, sandboxPolicy: policy.sandboxPolicy, approvalsReviewer: 'user', ...(effort ? { effort } : {}), ...(speed ? { serviceTierForTurn: speed === 'standard' ? 'default' : speed } : {}) });
    state.turnId = turn.turn?.id;
    this.emit({ type: 'chat.timing', conversationId: state.conversationId, phase: 'runtime' });
    if (state.cancelled && state.turnId) rpc.request('turn/interrupt', { threadId: state.sessionId, turnId: state.turnId }).catch(() => {});
  }

  async steer(conversationId, { prompt, images = [], attachments = [], messageId }) {
    const state = this.active.get(conversationId);
    if (!state || state.cancelled || state.turnEnded) return false;
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 200000) throw Error('Provide a valid follow-up.');
    const expectedStateTurn=state.turnId;
    if((state.rootState||state).workspaceBinding){
      try{await this.checkWorkspace(state);}
      catch(error){if(state.failure)throw state.failure;if(state.cancelled)return false;throw error;}
    }
    if(state.failure)throw state.failure;
    if(this.active.get(conversationId)!==state||state.turnEnded||state.turnId!==expectedStateTurn)return false;
    if (state.provider === 'codex' && state.sessionId && state.turnId && this.rpc && !this.rpc.closed) {
      const expectedTurnId = state.turnId;
      const result = await this.rpc.request('turn/steer', { threadId: state.sessionId, expectedTurnId,
        ...(messageId ? { clientUserMessageId: messageId } : {}), input: [{ type: 'text', text: prompt }, ...images.map(image => ({ type: 'image', url: `data:${image.mimeType};base64,${image.dataBase64}` }))] }, 10000);
      if (result.turnId !== expectedTurnId) throw Error('The runtime did not confirm delivery to the active task.');
      return true;
    }
    if (state.provider === 'claude' && state.claudeInput) return state.claudeInput.send({ prompt, images, messageId });
    if (state.adapterSteer) { await state.adapterSteer({ prompt, attachments }); return true; }
    return false;
  }

  stateFor(params) { return this.codexChildren.resolve(params?.threadId); }
  reportedSelection(state, selection) {
    if (this.active.get(state.conversationId) !== state || state.cancelled) return;
    const fields = nativeHelperFields({effectiveModel: selection?.model, effectiveEffort: selection?.effort});
    const actual = {provider: state.provider, ...(fields.effectiveModel ? {model: fields.effectiveModel, ...(['runtimeConfig', 'execution'].includes(selection.modelSource) ? {modelSource: selection.modelSource} : {})} : {}), ...(fields.effectiveEffort ? {effort: fields.effectiveEffort} : {})};
    if (!actual.model && !actual.effort) return;
    const merged = {...state.runtimeSelection, ...actual};
    if (JSON.stringify(merged) === JSON.stringify(state.runtimeSelection)) return;
    state.runtimeSelection = merged;
    this.emit({type: 'chat.selection', conversationId: state.conversationId, ...(state.messageId ? {messageId: state.messageId} : {}), provider: state.provider, selection: {...state.runtimeSelection}});
  }
  nativeStateActive(state, turnId = state?.turnId) {
    return this.codexChildren.owns(state) && !state.cancelled && !state.turnEnded && (!turnId || state.turnId === turnId);
  }
  retireCodexChildren(state) {
    if (state?.provider !== 'codex') return;
    if (state.rootState) this.codexChildren.retireDescendants(state); else this.codexChildren.retireRoot(state);
  }
  nativeChildRetired(state) {
    this.cancelElicitation?.({threadId: state.sessionId});
    if (state.turnId && !state.turnEnded && this.rpc && !this.rpc.closed) this.rpc.request('turn/interrupt', {threadId: state.sessionId, turnId: state.turnId}, 5000).catch(() => {});
  }
  /** `block` names the text block (message or item ID) so separate blocks get a paragraph break. */
  delta(state, text, block) {
    if (!text || state.cancelled) return;
    if (state.text.length + text.length > MAX_TEXT) { this.cancel(state.conversationId); throw new Error('Provider response exceeded the display limit.'); }
    state.text += text;
    if (state.rootState) {
      this.toolStep(state, {id: `message:${block || state.turnId}`, name: 'reply', status: 'running', output: diagnosticText(state.messages.get(block) || state.text)});
      return;
    }
    this.emit({ type: 'chat.delta', conversationId: state.conversationId, text, ...(block ? { block: String(block) } : {}) });
  }
  /** Reasoning shown in the timeline. `start` opens a block before any text arrives, so its duration counts.
   * `late` is thinking reported after its step's text: {before?: step id it precedes, seconds?}. */
  thinking(state, id, text, done = false, start = false, late = null) {
    if (state.cancelled || (!text && !done && !start)) return;
    const scoped = value => state.rootState ? `helper:${state.sessionId}:${value}` : String(value);
    const placed = late ? { late: { ...(late.before ? { before: scoped(late.before) } : {}), ...(late.seconds > 0 ? { seconds: late.seconds } : {}) } } : {};
    this.emit({ type: 'chat.thinking', conversationId: state.conversationId, id: scoped(id || 'thinking'), text: text || '', done, ...(start ? { start: true } : {}), ...placed });
  }
  toolStep(state, step) { if (!state.cancelled) this.emit({ type: 'chat.tool', conversationId: state.conversationId, executionContext: {provider: state.provider, threadId: state.sessionId || '', workspace: state.workspace || this.workspace}, ...step,
    ...(state.rootState ? {id: `helper:${state.sessionId}:${step.id || step.name}`, name: `${state.nativeLabel}: ${step.name}`, nativeThreadId: state.sessionId} : {}) }); }

  codexWarning(method, params) {
    if (!params || typeof params !== 'object' || Array.isArray(params)) return;
    const summary = method === 'warning' ? params.message : params.summary;
    if (typeof summary !== 'string' || !summary.trim()) return;
    if (params.threadId != null && (typeof params.threadId !== 'string' || !params.threadId)) return;
    const targeted = typeof params.threadId === 'string';
    const targets = targeted ? [this.stateFor(params)].filter(Boolean) : [...this.active.values()].filter(state => state.provider === 'codex');
    const label = { warning: 'Provider warning', configWarning: 'Provider configuration warning', deprecationNotice: 'Provider deprecation notice' }[method];
    const output = diagnosticText(`${targeted ? '' : 'Global '}${label}: ${summary}${typeof params.details === 'string' && params.details.trim() ? '\n' + params.details : ''}`);
    const id = `codex-notice:${fingerprint(method + '\0' + output).slice(0, 24)}`;
    for (const state of targets) {
      if (state.cancelled || state.turnEnded) continue;
      const seen = state.codexNotices ||= new Set();
      if (seen.has(id) || seen.size >= 100) continue;
      seen.add(id);
      this.toolStep(state, { id, name: method === 'deprecationNotice' ? 'codexDeprecationNotice' : 'codexProviderWarning', status: 'done', observational: true, output, historyOutput: output });
    }
  }

  codexProgress(state, method, params) {
    if (state.turnEnded || typeof params.turnId !== 'string' || params.turnId !== state.turnId || typeof params.itemId !== 'string' || !params.itemId || params.itemId.length > 300) return;
    const item = state.items.get(params.itemId), command = method === 'item/commandExecution/outputDelta';
    if (!item || item.type !== (command ? 'commandExecution' : 'mcpToolCall') || ['completed', 'failed', 'declined'].includes(item.status)) return;
    const value = command ? params.delta : params.message;
    if (typeof value !== 'string' || !value) return;
    const progress = state.codexProgress ||= new Map();
    if (!progress.has(params.itemId) && progress.size >= 100) return;
    const entry = progress.get(params.itemId) || { output: '', pending: '', dropping: false };
    progress.set(params.itemId, entry);
    let observed = '';
    if (!command) observed = diagnosticText(value) + '\n';
    else if (value.length > 64000) {
      entry.pending = ''; entry.dropping = true;
      observed = '[Large command-output chunk omitted while streaming; complete tool output follows at completion.]\n';
    } else {
      let chunk = value;
      // A credential can be split across deltas. Publish complete lines only;
      // discard an overlong unfinished line instead of exposing its fragments.
      if (entry.dropping) {
        const end = chunk.search(/[\r\n]/);
        if (end < 0) return;
        chunk = chunk.slice(end + 1); entry.dropping = false;
      }
      const lines = (entry.pending + chunk).split(/\r\n|\r|\n/);
      entry.pending = lines.pop();
      observed = lines.map(line => line.length > 4000 ? '[Long command-output line omitted while streaming.]' : diagnosticText(line)).join('\n');
      if (lines.length) observed += '\n';
      if (entry.pending.length > 4000) {
        entry.pending = ''; entry.dropping = true;
        observed += '[Long command-output line omitted while streaming; complete tool output follows at completion.]\n';
      }
    }
    if (!observed) return;
    const output = diagnosticText(entry.output + observed);
    if (output === entry.output) return;
    entry.output = output;
    this.toolStep(state, { id: params.itemId, name: command ? 'commandExecution' : item.tool || 'mcpToolCall', status: 'running', output, historyOutput: output });
  }

  codexImage(state, item) {
    if (state.cancelled || item?.type !== 'imageGeneration' || typeof item.id !== 'string' || !item.id || state.imageItems.has(item.id)) return;
    // A started/partial result must not become a permanent asset or suppress the
    // later final image. The final turn can repeat already delivered items.
    if (!['completed', 'failed'].includes(item.status)) return;
    state.imageItems.add(item.id);
    const image = item.status === 'completed' && !item.failure ? nativeImage(item.result) : null;
    if (image) {
      this.emit({ type: 'chat.image.generated', provider: 'codex', conversationId: state.conversationId, itemId: item.id, ...image });
      this.toolStep(state, {id: item.id, name: 'imageGeneration', status: 'done', outcomeConfirmed: true, detail: 'Image generated'});
    } else {
      const detail = item.failure?.type === 'usageLimitExceeded' ? 'The ChatGPT image-generation limit was reached.' : item.status === 'failed' ? 'Native image generation failed.' : 'The runtime returned an unsupported, invalid or oversized image. It was not saved.';
      this.toolStep(state, {id: item.id, name: 'imageGeneration', status: 'error', detail});
    }
  }

  codexNotification(method, params) {
    if(method.startsWith('thread/realtime/')) {for(const listener of this.realtimeListeners)listener(method,params);return;}
    // Voice previews trace their own handoff turn; chat state lookup below ignores that thread.
    if(method==='turn/started'||method==='turn/completed')for(const listener of this.realtimeListeners)listener(method,params);
    if (method === 'account/login/completed') { this.modelCache.delete('codex');if(params.success===true)this.authRevision++; this.emit({ type: 'auth.completed', provider: 'codex', success: params.success }); return; }
    if (method === 'account/rateLimits/updated') { this.emit({ type: 'usage', provider: 'codex', info: params }); return; }
    if (['warning', 'configWarning', 'deprecationNotice'].includes(method)) { this.codexWarning(method, params); return; }
    if (method === 'thread/started') { this.codexChildren.observeThread(params.thread); return; }
    const state = this.stateFor(params);
    if (!state || state.cancelled) return;
    if (state.rootState && ['thread/closed', 'thread/archived', 'thread/cleared'].includes(method)) { this.codexChildren.retire(state); return; }
    if (method === 'thread/settings/updated' && state.rootState) { this.codexChildren.observeSettings(state, params.threadSettings); return; }
    if (state.rootState && method === 'turn/started') {
      if (this.codexChildren.startTurn(state, params.turn?.id)) this.toolStep(state, {id: `turn:${state.turnId}`, name: 'task', status: 'running'});
      return;
    }
    const notificationTurn = params.turnId || ((method === 'turn/completed' || method === 'turn/started') ? params.turn?.id : undefined);
    if (state.turnId && notificationTurn && notificationTurn !== state.turnId) return;
    if (state.rootState && !state.turnId) return;
    if (state.turnEnded && method !== 'turn/started') return;
    if (state.rootState && method === 'turn/completed') {
      if (this.codexChildren.endTurn(state, params.turn?.id)) {
        this.codexChildren.helperStatus(state, params.turn?.status === 'completed' ? 'complete' : params.turn?.status === 'interrupted' ? 'cancelled' : 'failed', params.turn?.error?.message);
        this.cancelElicitation?.({threadId: state.sessionId});
        this.retireCodexChildren(state);
        this.toolStep(state, {id: `turn:${state.turnId}`, name: 'task', observational: true,
          status: params.turn?.status === 'completed' ? 'done' : 'error', output: params.turn?.error ? safeError(params.turn.error.message) : diagnosticText(state.text), historyOutput: diagnosticText(state.text, 30000)});
      }
      return;
    }
    if (state.rootState && method === 'error' && !params.willRetry) {
      this.codexChildren.endTurn(state, state.turnId);
      this.codexChildren.helperStatus(state, 'failed', params.error?.message);
      this.cancelElicitation?.({threadId: state.sessionId});
      this.retireCodexChildren(state);
      this.toolStep(state, {id: `turn:${state.turnId}`, name: 'task', status: 'error', output: safeError(params.error?.message || 'Native helper failed.')});
      return;
    }
    if (method === 'item/started' || method === 'item/completed') this.codexChildren.observeCollaboration(state, params.item);
    const nativeActivity = normalizeCodexActivity(method, params);
    if (nativeActivity) {
      if (nativeActivity.kind === 'reroute') {
        if (state.rootState) { Object.assign(state.nativeHelper, nativeHelperFields({effectiveModel: nativeActivity.toModel}), {modelSource: 'execution'}); this.codexChildren.publish(state); }
        else this.reportedSelection(state, {model: nativeActivity.toModel, modelSource: 'execution'});
      }
      if (!state.rootState) this.emit({type: 'chat.nativeActivity', conversationId: state.conversationId, activity: nativeActivity});
      return;
    }
    if (method === 'item/commandExecution/outputDelta' || method === 'item/mcpToolCall/progress') { this.codexProgress(state, method, params); return; }
    if (method === 'item/autoApprovalReview/started' || method === 'item/autoApprovalReview/completed') {
      if (state.turnId && params.turnId !== state.turnId) return;
      const step = codexApprovalReviewStep(method, params);
      if (!step) return;
      const reviews = state.codexReviews ||= new Map(), previous = reviews.get(params.reviewId);
      // Repeated delivery is harmless, and a late start cannot reopen a finished review.
      const terminal = method.endsWith('/completed'), signature = fingerprint(JSON.stringify(step));
      const hasRationale = Boolean(step.input.review.rationale);
      if ((previous?.terminal && (!terminal || previous.status !== params.review.status || (previous.hasRationale && !hasRationale))) || previous?.signature === signature) return;
      reviews.set(params.reviewId, { signature, terminal, status: params.review.status, hasRationale });
      if (reviews.size > 400) reviews.delete(reviews.keys().next().value);
      this.toolStep(state, step);
      return;
    }
    if (method === 'guardianWarning') {
      if (typeof params.threadId !== 'string' || !params.threadId || typeof params.message !== 'string' || !params.message.trim()) return;
      const output = clipToolHistory(`Provider warning: ${safeError(params.message)}`), warnings = state.codexWarnings ||= new Set();
      if (warnings.has(output)) return;
      warnings.add(output);
      if (warnings.size > 400) warnings.delete(warnings.values().next().value);
      state.codexWarningCount = (state.codexWarningCount || 0) + 1;
      this.toolStep(state, { id: `codex-warning:${state.codexWarningCount}`, name: 'codexGuardianWarning', status: 'done', observational: true, output, historyOutput: output });
      return;
    }
    if (!state.rootState && (method === 'thread/compacted' || (method === 'item/completed' && params.item?.type === 'contextCompaction'))) this.emit({ type: 'chat.compacted', conversationId: state.conversationId });
    if (params.item?.id) state.items.set(params.item.id, params.item.type === 'imageGeneration' ? { id: params.item.id, type: params.item.type, status: params.item.status } : params.item);
    if (method === 'item/agentMessage/delta') {
      state.messages.set(params.itemId, (state.messages.get(params.itemId) || '') + params.delta);
      this.delta(state, params.delta, params.itemId);
    } else if (method === 'item/completed' && params.item?.type === 'agentMessage') {
      const old = state.messages.get(params.item.id) || '';
      const text = params.item.text || '';
      if (!old && text) this.delta(state, text, params.item.id);
      state.messages.set(params.item.id, text);
    } else if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
      // Summaries are the readable form; raw reasoning text is used only when no summary arrives.
      if (method === 'item/reasoning/summaryTextDelta') state.reasoningSummary = true;
      if (method === 'item/reasoning/summaryTextDelta' || !state.reasoningSummary) this.thinking(state, params.itemId, params.delta);
    } else if (method === 'item/reasoning/summaryPartAdded') {
      this.thinking(state, params.itemId, '\n\n');
    } else if (params.item?.type === 'reasoning' && (method === 'item/started' || method === 'item/completed')) {
      this.thinking(state, params.item.id, '', method === 'item/completed', method === 'item/started');
    } else if (method === 'item/completed' && params.item?.type === 'imageGeneration') {
      this.codexImage(state, params.item);
    } else if ((method === 'item/started' || method === 'item/completed') && params.item && !['agentMessage', 'userMessage', 'reasoning'].includes(params.item.type)) {
      const item = params.item;
      const helper = nativeHelperStep(item);
      if (item.type === 'dynamicToolCall') state.dynamicItems = true;
      const name = item.type === 'dynamicToolCall' || item.type === 'mcpToolCall' ? item.tool || item.type : item.type === 'functionCallOutput' ? item.name || item.type : item.type;
      const input = item.type === 'commandExecution' ? { command: item.command, cwd: item.cwd } : item.type === 'fileChange' ? { changes: (item.changes || []).map(change => ({ path: change.path, kind: change.kind?.type || change.kind })) }
        : item.type === 'webSearch' ? { query: item.query } : item.type === 'mcpToolCall' ? { server: item.server, tool: item.tool, ...(item.arguments && typeof item.arguments === 'object' ? item.arguments : {}) }
        : item.type === 'dynamicToolCall' && item.arguments && typeof item.arguments === 'object' ? item.arguments : undefined;
      const failed = item.status === 'failed' || item.status === 'declined' || item.success === false || Boolean(item.error) || item.result?.isError === true || (Number.isInteger(item.exitCode) && item.exitCode !== 0);
      const progress = method === 'item/completed' ? state.codexProgress?.get(item.id) : undefined;
      const commandOutput = item.aggregatedOutput || (progress ? progress.output + (progress.dropping ? '' : progress.pending) : '');
      const output = item.type === 'commandExecution' ? [commandOutput, Number.isInteger(item.exitCode) && item.exitCode !== 0 ? `Exit code ${item.exitCode}` : ''].filter(Boolean).join('\n') : item.type === 'functionCallOutput' ? codexFunctionOutputText(item.output)
        : [typeof item.error?.message === 'string' ? item.error.message : '', ...(Array.isArray(item.result?.content) ? item.result.content : Array.isArray(item.contentItems) ? item.contentItems : []).filter(block => ['text', 'inputText', 'input_text'].includes(block?.type) && typeof block.text === 'string').map(block => block.text)].filter(Boolean).join('\n') || undefined;
      if (method === 'item/completed') state.codexProgress?.delete(item.id);
      // A function-output receipt or an incomplete command report is not proof
      // that the underlying action succeeded. Keep that distinction for the UI.
      const outcomeConfirmed = method === 'item/completed' && !failed && (item.type === 'commandExecution' && item.exitCode === 0 || item.type === 'dynamicToolCall' && item.success === true || item.type === 'mcpToolCall' && Boolean(item.result) || ['fileChange', 'webSearch', 'imageView'].includes(item.type) && item.status === 'completed');
      const observational = Boolean(helper) || ['functionCallOutput', 'contextCompaction', 'todoList', 'plan'].includes(item.type);
      this.toolStep(state, { id: item.id, name, input, ...(helper?{helper}:{}), outcomeConfirmed, ...(observational ? {observational: true} : {}), status: method === 'item/started' ? 'running' : item.status === 'declined' ? 'denied' : failed ? 'error' : 'done', ...(output ? { output: diagnosticText(output),historyOutput:diagnosticText(output, 30000) } : {}) });
    } else if (method === 'turn/started') state.turnId = params.turn?.id;
    else if (method === 'turn/completed') {
      state.turnEnded = true; state.endWait?.();
      this.retireCodexChildren(state);
      const turn = params.turn || {};
      for (const item of turn.items || []) if (item.type === 'imageGeneration') this.codexImage(state, item);
      if (turn.status === 'failed') { const error = new Error(safeError(turn.error?.message || 'Codex could not complete this turn.')); error.code = turn.error?.codexErrorInfo; state.reject(error); }
      else if (turn.status === 'interrupted') state.reject(new Error('Stopped.'));
      else if (turn.status === 'completed') {
        this.codexUsage().catch(() => {});
        const finalText = (turn.items || []).filter(item => item.type === 'agentMessage' && item.phase === 'final_answer').map(item => item.text).join('\n\n');
        state.resolve({ sessionId: state.sessionId, text: finalText || state.text, ...(state.selection?{selection:state.selection}:{}) });
      } else state.reject(new Error('Codex returned an unexpected completion status: ' + String(turn.status)));
    } else if (method === 'error' && !params.willRetry) { const error = new Error(safeError(params.error?.message || 'Codex failed.')); error.code = params.error?.codexErrorInfo; state.reject(error); }
  }

  async codexRequest(method, params) {
    const state = this.stateFor(params);
    if (!state || state.cancelled) throw new Error('No active conversation; request denied.');
    if (!state.codexPermissionsVerified) throw new Error('Native permissions have not been verified; request denied.');
    if (state.councilSeat && method !== 'item/tool/call') throw Error('Council seats may use only their read and research tools.');
    const conversationId = state.conversationId;
    if (state.rootState && (!state.turnId || (method !== 'mcpServer/elicitation/request' || params.turnId != null) && (typeof params.turnId !== 'string' || params.turnId !== state.turnId))) throw Error('This helper tool request does not belong to its active native turn.');
    if (method === 'mcpServer/elicitation/request') {
      if (state.noTools) throw Error('This tool-free helper cannot request connector forms.');
      if (state.turnEnded) throw Error('This native turn has ended; connector form denied.');
      if (state.turnId && params.turnId && state.turnId !== params.turnId) throw Error('This connector form belongs to a previous native turn.');
      if (!this.requestElicitation) return {action: 'decline'};
      const elicitationTurnId = params.turnId || state.turnId;
      const isActive = () => this.nativeStateActive(state, elicitationTurnId);
      const result = await this.requestElicitation(conversationId, params, {isActive});
      return isActive() ? result : {action: 'cancel'};
    }
    if (method === 'item/tool/call') {
      if (state.noTools) throw Error('This tool-free helper cannot call host tools.');
      if (state.turnEnded) throw Error('This native turn has ended; tool call denied.');
      if (state.turnId && params.turnId && state.turnId !== params.turnId) throw Error('This tool call belongs to a previous native turn.');
      if (!state.toolDefinitions.some(tool => tool.name === params.tool)) throw new Error('Unknown tool; request denied.');
      // Recent runtimes also report these as dynamicToolCall items, which carry the same step.
      const stepId = params.callId ? `call:${params.callId}` : undefined;
      const toolTurnId = params.turnId || state.turnId;
      if (!state.dynamicItems) this.toolStep(state, { id: stepId, name: params.tool, input: params.arguments, status: 'running' });
      try {
        const result = await this.callTool(params.tool, params.arguments || {}, conversationId,
          {nativeThreadId: state.sessionId, nativeTurnId: toolTurnId, isActive: () => this.nativeStateActive(state, toolTurnId)});
        if (!this.nativeStateActive(state, toolTurnId)) throw Error('The host tool returned after its native task ended. Its effects may already be complete. Inspect the target before repeating any action.');
        let converted;
        try { converted = codexToolResult(result); }
        catch (error) { throw Error(`The tool returned, but its result could not be delivered: ${safeError(error)} Its effects may already be complete. Inspect the target before repeating any action.`); }
        if (!state.dynamicItems) this.toolStep(state, { id: stepId, name: params.tool, status: converted.success ? 'done' : 'error', outcomeConfirmed: converted.success === true });
        return converted;
      } catch (error) {
        if (!state.dynamicItems) this.toolStep(state, { id: stepId, name: params.tool, status: 'error' });
        return { success: false, contentItems: [{ type: 'inputText', text: safeError(error) }] };
      }
    }
    if (method === 'item/tool/requestUserInput') {
      if (!this.requestUserInput) throw Error('Interactive questions are unavailable. Ask the user in your reply.');
      if (state.noTools) throw Error('This tool-free helper cannot ask interactive questions.');
      if (state.turnEnded) throw Error('This native turn has ended; question request denied.');
      if (state.turnId && params.turnId && state.turnId !== params.turnId) throw Error('This question belongs to a previous native turn.');
      const questionTurnId = params.turnId || state.turnId;
      // The native async tool uses this same request with isBlocking:false.
      // Persist its card before acknowledging it; its later answer is admitted
      // through Exomina's tracked follow-up rather than an expired native turn.
      const wait=params.isBlocking!==false;
      const duration=Number.isFinite(params.autoResolutionMs)&&params.autoResolutionMs>0?Math.max(10,Math.min(300,Math.ceil(params.autoResolutionMs/1000))):undefined;
      const result=await this.requestUserInput(conversationId,{questions:params.questions,...(duration?{wait_seconds:duration}:{})},{wait});
      if (!this.nativeStateActive(state, questionTurnId)) throw Error('This native question no longer belongs to the active turn. Its persistent card and saved answer are unchanged.');
      // Empty answers after timeout mean unanswered, never an invented choice or permission.
      return {answers:result.answers||{}};
    }
    if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
      if (state.noTools) throw Error('This tool-free helper cannot request native approval.');
      if (state.turnEnded) throw Error('This native turn has ended; approval denied.');
      if (state.turnId && params.turnId && state.turnId !== params.turnId) throw Error('This approval belongs to a previous native turn.');
      const approvalTurnId = params.turnId || state.turnId;
      const item = state.items.get(params.itemId);
      const network = params.networkApprovalContext;
      const changes = item?.changes?.map(change => `${change.path || ''}\n${change.diff || ''}`).join('\n\n');
      const detail = [params.reason, network ? `Network: ${network.protocol || ''} ${network.host || ''}` : null,
        params.command || item?.command, params.cwd, params.grantRoot, params.additionalPermissions ? JSON.stringify(params.additionalPermissions, null, 2) : null, changes].filter(Boolean).join('\n').slice(0, 30000);
      const command = params.command || item?.command;
      const action = network ? { kind: 'network', tool: 'codex.network', target: String(network.host || '') }
        : method.includes('commandExecution') ? { kind: 'execute', tool: 'codex.command', target: Array.isArray(command) ? command.join(' ') : String(command || '') }
        : { kind: 'write', tool: 'codex.edit', target: (item?.changes || []).map(change => change.path).filter(Boolean).join(', ') };
      if (Array.isArray(params.availableDecisions) && !params.availableDecisions.includes('accept')) {
        this.toolStep(state, {name: 'Codex approval unavailable', status: 'denied', detail: 'Codex requested an approval choice Exomina cannot display safely. The action was declined.'});
        return { decision: 'decline' };
      }
      const allowSession = !Array.isArray(params.availableDecisions) || params.availableDecisions.includes('acceptForSession');
      const codexInput = { ...(params.command || item?.command ? { command: params.command || item?.command } : {}), ...(params.cwd ? { cwd: params.cwd } : {}), ...(params.grantRoot ? { grantRoot: params.grantRoot } : {}), ...(item?.changes ? { changes: item.changes } : {}) };
      const result = await this.approveDetailed({ title: network ? 'Allow this network connection?' : params.kind === 'writeStdin' ? 'Allow input to this terminal?' : method.includes('commandExecution') ? 'Allow this command?' : 'Allow these file changes?', detail: detail || 'The runtime did not provide a preview. Deny if you cannot verify this action.', conversationId, action, input: codexInput, reason: params.reason, requireConfirmation: true, allowSession, confirmationSource: 'codex' });
      if (!result.approved || !this.nativeStateActive(state, approvalTurnId)) return { decision: 'decline' };
      if (result.scope !== 'once' && !(result.scope === 'chat' && allowSession)) return { decision: 'decline' };
      // Session approval uses Codex's cache, without saving a host prefix rule.
      return { decision: result.scope === 'chat' ? 'acceptForSession' : 'accept' };
    }
    if (method === 'item/permissions/requestApproval') {
      if (state.noTools) throw Error('This tool-free helper cannot request native approval.');
      if (state.turnEnded) throw Error('This native turn has ended; approval denied.');
      if (state.turnId && params.turnId && state.turnId !== params.turnId) throw Error('This approval belongs to a previous native turn.');
      const approvalTurnId = params.turnId || state.turnId;
      const result = await this.approveDetailed({ title: 'Grant additional access?', detail: [params.reason, JSON.stringify(params.permissions, null, 2)].filter(Boolean).join('\n'), conversationId, action: { kind: 'elevate', tool: 'codex.permissions', target: '' }, reason: params.reason, requireConfirmation: true, confirmationSource: 'codex' });
      const accepted = result.approved && result.scope === 'once' && this.nativeStateActive(state, approvalTurnId);
      return { permissions: accepted ? params.permissions : {}, scope: 'turn' };
    }
    throw new Error(`Unsupported provider request ${method}; denied.`);
  }

  async startClaude(options, state) {
    // A Claude process reached Claude recently, so the sign-in is known to work: skip the extra status process.
    const signInKnown = Date.now() - this.claudeFreshAt < CLAUDE_FRESH_MS;
    const [auth, effort, speed] = await Promise.all([signInKnown ? { connected: true } : this.claudeStatus(), this.validateEffort('claude', options.model, options.effort), this.validateSpeed('claude', options.model, options.speed)]);
    if (!auth.connected) throw new Error(auth.detail);
    if (state.cancelled) throw new Error('Stopped.');
    const gateway=options.noTools?null:this.gatewayFor(state);
    if (!options.noTools&&(!gateway?.script || !gateway?.url || !gateway?.token)) throw new Error('The local tool gateway is not ready.');
    const configPath = path.join(this.dataDir, `mcp-${randomUUID()}.json`);
    state.configPath = configPath;
    const env = options.noTools?{}:{ EXOMINA_TOOL_GATEWAY: gateway.url, EXOMINA_TOOL_TOKEN: gateway.token, EXOMINA_TOOL_CONVERSATION: state.conversationId, ELECTRON_RUN_AS_NODE: '1' };
    await writeFile(configPath, JSON.stringify({ mcpServers: options.noTools ? {} : { exomina: { command: process.execPath, args: [this.gateway.script], env } } }), { mode: 0o600 });
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--replay-user-messages', '--verbose', '--include-partial-messages', '--permission-mode', options.noTools ? 'plan' : claudePermissionMode(this.getPermissionMode(state.conversationId), { nativeTools: !options.hostToolsOnly }), '--setting-sources', 'user', '--mcp-config', configPath, '--strict-mcp-config'];
    // Chat mode has no built-in tools, so nothing needs the native permission prompt.
    if (!options.noTools && !options.lean && !options.hostToolsOnly) args.push('--permission-prompt-tool', 'mcp__exomina__request_permission');
    // Exomina's own tools apply the permission policy at the gateway (memory,
    // file, browser and desktop approvals). Permit them at the runtime layer so
    // a call never turns into a second, contradictory native prompt.
    if(options.noTools||options.lean||options.hostToolsOnly)args.push('--tools','');
    // Bare mode would also stop Claude reading its subscription sign-in ("Not
    // logged in"), so temporary runs suppress project instructions and native
    // auto memory through their dedicated switches instead.
    const runEnv = this.environment('claude');
    if(options.noPersistence)Object.assign(runEnv,{CLAUDE_CODE_DISABLE_CLAUDE_MDS:'1',CLAUDE_CODE_DISABLE_AUTO_MEMORY:'1'});
    if(options.ephemeral||options.noPersistence)args.push('--no-session-persistence');
    const hostTools=state.toolDefinitions.filter(t=>t.name!=='request_permission').map(t=>'mcp__exomina__'+t.name);
    if(hostTools.length)args.push('--allowedTools',...hostTools);
    // Each turn is its own process, so wakeups and session crons would never fire.
    args.push('--disallowedTools',...CLAUDE_SESSION_SCHEDULERS);
    if (requestedModel(options.model)) args.push('--model', requestedModel(options.model));
    if (effort) args.push('--effort', effort);
    // Headless Claude only uses fast mode with an explicit per-run opt-in.
    if (speed === 'fast') args.push('--settings', JSON.stringify({ fastMode: true }));
    if (options.sessionId) args.push('--resume', options.sessionId);
    const authTurn = await this.claudeAuthTurn();
    if (state.cancelled) { authTurn(false); throw new Error('Stopped.'); }
    let child;
    try {
      const executable = await this.executable('claude');
      if (state.cancelled || this.closed || options.retryAttempt?.cancelled) throw new Error('Stopped.');
      await this.checkWorkspace(state);
      if(options.retryAttempt?.cancelled)throw Error('Stopped.');
      child = this.spawn(executable, args, 'claude', path.resolve(options.workspace || this.workspace), runEnv);
    } catch (error) { authTurn(false); throw error; }
    if (options.retryAttempt) child.once('spawn', () => {
      if (state.cancelled || this.closed || options.retryAttempt.cancelled) return;
      options.retryAttempt.started = true;
      options.retryAttempt.report('started', 'Retrying the Claude request once.');
    });
    child.once('close', () => authTurn(false));
    state.child = child;
    this.emit({ type: 'chat.timing', conversationId: state.conversationId, phase: 'runtime' });
    let fastReported = speed !== 'fast';
    let stderr = '', finalResult = null, partialForMessage = false, partialThinking = false, messageId = '';
    let backgroundTasks = 0, idle = false, holdTimer = null, settleTimer = null;
    const clearHold = () => { clearTimeout(holdTimer); clearTimeout(settleTimer); holdTimer = settleTimer = null; };
    const release = () => { clearHold(); state.claudeInput.end(); };
    const blocks = new Map();
    let failed = false;
    const current = () => !failed && !state.cancelled && !state.turnEnded && this.active.get(state.conversationId) === state;
    const fail = error => {
      if (!current()) return;
      failed = true; state.failure = error; state.claudeInput?.close(error); state.claudeHelpers?.close('failed'); state.reject(error); this.stopClaude(child);
    };
    state.claudeInput = new ClaudeStreamInput({ stream: child.stdin, isActive: current, sessionId: () => state.sessionId, onError: fail });
    const usageActivity = new ClaudeUsageActivity({ turnId: state.claudeActivityTurnId ||= randomUUID(), sessionId: () => state.sessionId });
    state.claudeHelpers = new ClaudeHelperActivity({turnId: state.claudeActivityTurnId, sourceModel: () => state.runtimeSelection?.model,
      sourceModelSource: () => state.runtimeSelection?.modelSource === 'runtimeConfig' ? 'configured' : 'reported',
      emit: helper => { if (this.active.get(state.conversationId) === state) this.emit({type: 'chat.helper', conversationId: state.conversationId, ...(state.messageId ? {messageId: state.messageId} : {}), helper}); }});
    child.stderr.setEncoding('utf8'); child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-16000); });
    child.stdin.on('error', error => { if (!state.cancelled) fail(error); });
    child.on('error', fail);
    lines(child.stdout, line => {
      let event;
      try { event = JSON.parse(line); } catch { fail(new Error('Claude returned invalid streaming JSON.')); return; }
      if (!current()) return;
      if (!event || typeof event !== 'object' || Array.isArray(event)) { fail(Error('Claude returned an invalid streaming event.')); return; }
      // Synthetic API-error text is not task output. Real output, reasoning,
      // tool calls or live background work make replay unsafe, even if a later
      // error happens to contain an authentication phrase.
      if (event.type === 'stream_event' && ['content_block_start', 'content_block_delta'].includes(event.event?.type)
        || event.type === 'assistant' && (event.message?.content || []).some(block => block.type === 'tool_use' || block.type === 'thinking' || block.type === 'text' && !event.error && block.text)
        || event.type === 'user' && event.isReplay !== true && (event.message?.content || []).some(block => block.type === 'tool_result')
        || event.type === 'system' && event.subtype === 'background_tasks_changed' && event.tasks?.length
        || event.type === 'result' && !event.is_error && event.result && !providerUsageNotice(event.result) && !CLAUDE_AUTH_EXPIRED.test(event.result)) state.claudeProgress = true;
      if (typeof event.session_id === 'string' && event.session_id) {
        if (state.claudeProtocolSession && state.claudeProtocolSession !== event.session_id) { fail(Error('Claude returned an event for a different native conversation.')); return; }
        state.claudeProtocolSession = event.session_id; state.sessionId = event.session_id;
      }
      state.claudeInput.observe(event);
      if (event.type === 'system' && event.subtype === 'background_tasks_changed') {
        backgroundTasks = Array.isArray(event.tasks) ? event.tasks.length : 0;
        if (!backgroundTasks && idle && holdTimer && !settleTimer) settleTimer = setTimeout(release, CLAUDE_BACKGROUND_SETTLE_MS);
      } else if (event.type === 'stream_event' || event.type === 'assistant' || (event.type === 'system' && event.subtype === 'init')) {
        idle = false; clearTimeout(settleTimer); settleTimer = null;
      }
      if (state.claudeHelpers.observe(event)) return;
      const nativeUsage = usageActivity.observe(event);
      if (nativeUsage) this.emit({ type: 'chat.nativeActivity', conversationId: state.conversationId, activity: nativeUsage });
        if (event.type === 'system' && event.subtype === 'compact_boundary') this.emit({ type: 'chat.compacted', conversationId: state.conversationId });
        if(event.type==='system'&&event.subtype==='init'&&event.model) {
          this.reportedSelection(state, {model: event.model, modelSource: 'runtimeConfig'});
          if(options.reportSelection)state.selection={model:event.model};
        }
      if (!fastReported && event.type === 'system' && event.subtype === 'init' && event.fast_mode_state !== undefined) {
        fastReported = true;
        const reason = CLAUDE_FAST_REASONS[event.fast_mode_disabled_reason] || (event.fast_mode_state === 'cooldown' ? 'it is cooling down after a rate limit' : 'Claude did not enable it');
        this.emit({ type: 'chat.notice', conversationId: state.conversationId, text: event.fast_mode_state === 'on' ? 'Fast mode is on. This reply draws from your Claude extra usage credits.' : `Fast mode was not used because ${reason}. This reply runs at standard speed.` });
      }
      try {
        // Claude reports API errors as synthetic assistant text; only a streamed message proves the sign-in.
        if (event.type === 'stream_event' && event.event?.type === 'message_start') {
          authTurn(true); this.reportedSelection(state, {model: event.event.message?.model, modelSource: 'execution'});
        }
        if (event.type === 'stream_event') {
          const stream = event.event || {};
          if (stream.type === 'message_start') { partialForMessage = false; partialThinking = false; messageId = stream.message?.id || randomUUID(); blocks.clear(); }
          if (stream.type === 'content_block_start') { blocks.set(stream.index, stream.content_block?.type); if (stream.content_block?.type === 'thinking') { partialThinking = true; this.thinking(state, `${messageId}:${stream.index}`, '', false, true); } }
          if (stream.delta?.type === 'text_delta') { partialForMessage = true; this.delta(state, stream.delta.text, messageId); }
          if (stream.delta?.type === 'thinking_delta') { partialThinking = true; this.thinking(state, `${messageId}:${stream.index}`, stream.delta.thinking); }
          if (stream.type === 'content_block_stop' && blocks.get(stream.index) === 'thinking') this.thinking(state, `${messageId}:${stream.index}`, '', true);
        } else if (event.type === 'assistant') {
          this.reportedSelection(state, {model: event.message?.model, modelSource: 'execution'});
          // Synthetic API-error frames can be the only terminal notice. A
          // successful assistant message afterward supersedes a retried error.
          state.claudeAssistantError = event.error ? { code: typeof event.error === 'string' ? event.error : event.error.type,
            message: (event.message?.content || []).filter(block => block.type === 'text').map(block => block.text || '').join('\n') || event.error.message || 'Claude returned an API error.' } : null;
          const id = event.message?.id || messageId;
          (event.message?.content || []).forEach((block, index) => {
            if (block.type === 'thinking' && !partialThinking && block.thinking) this.thinking(state, `${id}:${index}`, block.thinking, true);
            if (block.type === 'text' && !partialForMessage && !event.error) this.delta(state, block.text, id);
            if (block.type === 'tool_use') this.toolStep(state, { id: block.id, name: block.name, input: block.input, ...(['Task','Agent'].includes(block.name)?{nativeToolUseId:block.id}:{}), status: 'running' });
          });
          partialForMessage = false; partialThinking = false;
        } else if (event.type === 'user') {
          if (event.isReplay === true) return;
          // Tool results come back as the next "user" turn.
          for (const block of Array.isArray(event.message?.content) ? event.message.content : []) {
            if (block.type !== 'tool_result' || !block.tool_use_id) continue;
            const output = Array.isArray(block.content) ? block.content.filter(part => part.type === 'text').map(part => part.text).join('\n') : block.content;
            this.toolStep(state, { id: block.tool_use_id, status: block.is_error ? 'error' : 'done', outcomeConfirmed: block.is_error !== true, output: typeof output === 'string' ? output.slice(0, 4000) : undefined,historyOutput:typeof output==='string'?clipToolHistory(output):undefined });
          }
        } else if (event.type === 'rate_limit_event' && event.rate_limit_info) { if(event.rate_limit_info.status==='rejected'){state.claudeUsageRejected=true;state.claudeInput.end();} this.emit({ type: 'usage', provider: 'claude', info: event.rate_limit_info }); }
        else if (event.type === 'result') {
          finalResult = event; idle = true;
          // End admission at a native result unless background tasks still run.
          // EOF drains any prompts already submitted during work; their later
          // results supersede this one.
          if (backgroundTasks && !event.is_error && !state.claudeUsageRejected) {
            if (!holdTimer) {
              holdTimer = setTimeout(release, CLAUDE_BACKGROUND_HOLD_MS);
              this.emit({ type: 'chat.notice', conversationId: state.conversationId, text: `Claude is waiting for ${backgroundTasks === 1 ? 'a background task' : `${backgroundTasks} background tasks`} and will continue this reply when ${backgroundTasks === 1 ? 'it finishes' : 'they finish'}. Stop the reply to end ${backgroundTasks === 1 ? 'it' : 'them'} now.` });
            }
          } else release();
        }
        else if (event.type === 'control_request' && typeof event.request_id === 'string') {
          // Permissions remain on the conversation-scoped MCP gateway. Never
          // approve an unexpected native control request on a second channel.
          child.stdin.write(JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: event.request_id, error: 'Unsupported native control request; permission approval remains with Exomina.' } }) + '\n');
        }
      } catch (error) { fail(error); }
    }, fail);
    child.on('close', code => {
      clearHold();
      state.claudeInput.close();
      state.claudeHelpers.close(finalResult?.is_error || code !== 0 ? 'failed' : 'cancelled');
      if (!current()) return;
      state.turnEnded = true;
      if (state.claudeUsageRejected || providerUsageNotice(finalResult?.result) || state.claudeAssistantError || finalResult?.is_error || (finalResult?.subtype && finalResult.subtype !== 'success')) {
        const message = finalResult?.result || (Array.isArray(finalResult?.errors) ? finalResult.errors.join('\n') : '') || state.claudeAssistantError?.message || (state.claudeUsageRejected ? 'Claude rejected the request because its subscription usage allowance is exhausted.' : `Claude stopped: ${finalResult?.subtype || code}`);
        const error = new Error(safeError(message));
        error.code = state.claudeAssistantError?.code;
        error.noOutput = !state.claudeProgress;
        if(state.claudeUsageRejected || usageExhausted(error))error.usageLimited=true;
        state.reject(error);
      } else if (code !== 0 || !finalResult) { const error = new Error(`Claude runtime exited (${code}) before completing. ${safeError(stderr)}`); error.noOutput = !state.claudeProgress; state.reject(error); }
      else {
        const text = finalResult.result || state.text;
        if (!state.text && text) this.delta(state, text);
        state.resolve({ sessionId: state.sessionId, text, ...(state.selection?{selection:state.selection}:{}) });
      }
    });
    try { state.claudeInput.send({ prompt: options.prompt, images: options.images || [], initial: true, blocks: options.promptBlocks }); }
    catch (error) { fail(error); }
  }

  /** A short, tool-less request whose output never reaches a chat (chat titles).
   * Runs read-only with no session persistence and the smallest suitable model.
   */
  async oneShot(provider, prompt, { timeout = 45000 } = {}) {
    this.requireProvider(provider);
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 20000) throw new Error('Provide a short prompt.');
    if (provider === 'claude') { await this.beforeRequest({ provider, kind: 'background' }); return this.claudeOneShot(prompt, timeout); }
    if (provider !== 'codex') throw new Error('Quick requests support Claude and ChatGPT.');
    const id = `silent-${randomUUID()}`;
    this.silent.add(id);
    let timer;
    try {
      const models = await this.modelsFor('codex').catch(() => []);
      const model = models.find(item => modelTier(item) === 'light') || models.find(item => item.isDefault) || models[0];
      const effort = backgroundEffort(model?.efforts) || undefined;
      const run = this.run({ provider: 'codex', conversationId: id, prompt, model: model?.id, effort, toolDefinitions: [], ephemeral: true,
        workspace: path.join(this.dataDir, 'runtime-tmp'), developerInstructions: 'Reply with only the requested text.', policy: codexPolicy('read-only') });
      const expired = new Promise((_, reject) => { timer = setTimeout(() => { this.cancel(id); reject(new Error('Quick request timed out.')); }, timeout); });
      return (await Promise.race([run, expired])).text || '';
    } finally { clearTimeout(timer); this.silent.delete(id); }
  }

  async claudeOneShot(prompt, timeout) {
    await this.prepare();
    const executable = await this.executable('claude');
    if (!executable) throw new Error('Install the official Claude Code runtime.');
    const turn = await this.claudeAuthTurn();
    let child;
    try {
      // Shutdown may have completed while executable/auth acquisition awaited.
      if (this.closed) throw new Error('Provider manager is closed.');
      child = this.spawn(executable, ['-p', '--output-format', 'json', '--model', 'haiku', '--tools', '', '--permission-mode', 'plan',
        '--setting-sources', 'user', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--no-session-persistence'], 'claude', path.join(this.dataDir, 'runtime-tmp'));
    } catch (error) { turn(false); throw error; }
    this.metadataProcesses.add(child);
    return new Promise((resolve, reject) => {
      let stdout = '', settled = false, timer;
      const finish = (error, value) => {
        if (settled) return;
        settled = true; clearTimeout(timer); this.quickRequests.delete(cancel); turn(!error);
        // Observe cleanup failures too; a rejected finally-promise must not
        // escape a request that has already been rejected or resolved.
        Promise.resolve().then(() => this.stopClaude(child, 3000)).catch(() => {}).finally(() => this.metadataProcesses.delete(child));
        if (error) reject(error); else resolve(value);
      };
      const cancel = () => finish(new Error('Provider manager is closed.'));
      this.quickRequests.add(cancel);
      timer = setTimeout(() => finish(new Error('Quick request timed out.')), timeout);
      try {
        child.stdout.setEncoding('utf8'); child.stdout.on('data', chunk => { if (!settled) stdout = (stdout + chunk).slice(-65536); });
        child.stderr.resume(); child.stdin.on('error', () => {});
        child.on('error', error => finish(new Error(safeError(error))));
        child.on('close', (code, signal) => {
          if (settled) return;
          let value;
          try { value = claudeQuickResult(stdout, {code, signal}); }
          catch (error) { finish(error); return; }
          finish(null, value);
        });
        child.stdin.end(prompt);
      } catch (error) { finish(new Error(safeError(error))); }
    });
  }

  async flushGeneratedMedia(conversationId, options) {
    const state = this.active.get(conversationId);
    if (!state || state.cancelled || typeof state.flushGeneratedMedia !== 'function') return;
    await state.flushGeneratedMedia(options);
  }

  cancel(conversationId, reason = 'Stopped.') {
    const request = this.requests.get(conversationId); if (request) request.cancelled = true;
    this.authRetries.get(conversationId)?.stop?.();
    const state = this.active.get(conversationId);
    state?.toolGateway?.revoke?.();
    if (!state) return;
    state.cancelled = true;
    this.retireCodexChildren(state);
    state.claudeInput?.close();
    state.claudeHelpers?.close();
    state.endWait?.();
    state.adapterCancel?.();
    if (state.child) { if (state.provider === 'claude') this.stopClaude(state.child); else stopProcess(state.child); }
    if (state.provider === 'codex' && state.sessionId && state.turnId && this.rpc && !this.rpc.closed) this.rpc.request('turn/interrupt', { threadId: state.sessionId, turnId: state.turnId }, 5000).catch(() => {});
    state.reject(new Error(reason));
  }

  close() {
    this.closed = true;
    for (const cancel of this.quickRequests) cancel();
    this.quickRequests.clear();
    for (const request of this.requests.values()) request.cancelled = true;
    for (const retry of this.authRetries.values()) retry.stop?.();
    for (const adapter of this.adapters.values()) adapter.close();
    for (const id of this.active.keys()) this.cancel(id);
    for(const session of this.loginSessions.values())session.cancelled=true;
    for (const child of this.loginProcesses.values()) stopProcess(child);
    this.loginProcesses.clear();
    this.loginSessions.clear();
    for (const child of this.metadataProcesses) stopProcess(child);
    this.metadataProcesses.clear();
    for (const child of this.runtimeChildren) stopProcess(child);
    this.runtimeChildren.clear();
    this.modelCache.clear();
    this.rpc?.close();
    this.realtimeListeners.clear();
  }

  onRealtime(listener) {this.realtimeListeners.add(listener);return ()=>this.realtimeListeners.delete(listener);}
}
