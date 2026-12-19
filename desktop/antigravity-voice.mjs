import { randomUUID } from 'node:crypto';
import { open, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import {
  ANTIGRAVITY_VOICE_DEFAULT,
  ANTIGRAVITY_VOICES,
  ANTIGRAVITY_VOICE_SPEEDS,
} from './voice-settings.mjs';
import {
  acquireAntigravityTurn,
  acquireAntigravityStart,
  antigravityLaneId,
  parseAntigravitySession,
  markAntigravitySetupDone,
  ANTIGRAVITY_NO_BROWSER,
} from './antigravity-profile.mjs';
import {
  ANTIGRAVITY_INSTALL,
  antigravityPromptReady,
  antigravityLastWords,
  antigravityTranscriptPath,
} from './provider-antigravity.mjs';

export { ANTIGRAVITY_VOICE_DEFAULT, ANTIGRAVITY_VOICES, ANTIGRAVITY_VOICE_SPEEDS };

const ANTIGRAVITY_VOICE_IDS = new Set(ANTIGRAVITY_VOICES.map(item => item.id));
const VOICE_DENY_RULES = Object.freeze([
  'read_file(*)',
  'write_file(*)',
  'read_url(*)',
  'execute_url(*)',
  'command(*)',
  'unsandboxed(*)',
]);
const TRANSCRIPT_READ_BYTES = 2 * 2 ** 20;
const F6_MUTE = '\x1b[17~';
const F7_STOP = '\x1b[18~';

const stripAnsi = value => String(value || '')
  .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
  .replace(/\x1b\[\d*C/g, ' ')
  .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
  .replace(/\r/g, '\n');

const pause = ms => new Promise(resolve => {
  const timer = setTimeout(resolve, ms);
  timer.unref?.();
});

/** Session-only settings passed to `agy --settings` (never saved by the CLI).
 * Enforces subscription-only billing (`useG1Credits: false`), inline TUI rendering,
 * and strict denial of all native file/URL/shell tools during voice calls. */
export function buildAntigravityVoiceSettings({
  voice = ANTIGRAVITY_VOICE_DEFAULT,
  fullDuplex = true,
  playbackSpeed = 1,
  trustedWorkspace,
} = {}) {
  const selectedVoice = ANTIGRAVITY_VOICE_IDS.has(voice) ? voice : ANTIGRAVITY_VOICE_DEFAULT;
  const speed = ANTIGRAVITY_VOICE_SPEEDS.includes(Number(playbackSpeed)) ? Number(playbackSpeed) : 1;
  return {
    useG1Credits: false,
    altScreenMode: 'never',
    agentMode: 'plan',
    toolPermission: 'strict',
    permissions: {
      allow: [],
      deny: [...VOICE_DENY_RULES],
    },
    ...(trustedWorkspace ? { trustedWorkspaces: [path.resolve(trustedWorkspace)] } : {}),
    voice: {
      voiceMode: 'live',
      voice: selectedVoice,
      fullDuplex: fullDuplex !== false,
      playbackSpeed: speed,
    },
  };
}

/** Classifies a clean chunk or line from `agy`'s interactive voice TUI. */
export function parseAntigravityVoiceOutput(raw) {
  const text = stripAnsi(raw).replace(/\s+/g, ' ').trim();
  if (!text) return null;

  if (/live mode isn['’]t available|voice (?:mode )?isn['’]t available|voice mode is not available|not available (?:for|on) your account/i.test(text)) {
    return {
      kind: 'error',
      message: 'Gemini Live voice mode isn’t available on this Google account or region yet.',
    };
  }
  if (/updated authentication permission|sign out and sign back in|re-?authenticate|not signed in|auth(?:entication|orization)? required|please sign in/i.test(text)) {
    return {
      kind: 'error',
      message: 'Gemini voice needs a fresh Google sign-in. Open Settings → AI connections → Gemini → Sign out, then Sign in again.',
    };
  }
  if (/usage limit reached|quota exceeded|rate limit exceeded|daily limit reached/i.test(text)) {
    return {
      kind: 'error',
      message: 'Your Google subscription voice usage limit was reached. Try again later.',
    };
  }
  if (/microphone (?:blocked|denied|unavailable|not found)|no audio (?:from|input)|audio device (?:error|not found)|failed to open (?:mic|microphone|audio)/i.test(text)) {
    return {
      kind: 'error',
      message: 'Antigravity CLI could not access your Windows microphone. Check Windows microphone privacy settings and your default input device, then try again.',
    };
  }
  if (/stopped voice chat|voice chat ended|ended voice chat/i.test(text)) {
    return { kind: 'stopped' };
  }
  const phaseMatch = /\blive\b[^a-z]{0,24}\b(listening|thinking|speaking|muted)\b/i.exec(text)
    || /\b(listening|thinking|speaking|muted)\b[^a-z]{0,16}\blive\b/i.exec(text);
  if (phaseMatch) {
    const state = phaseMatch[1].toLowerCase();
    if (state === 'thinking') return { kind: 'phase', phase: 'waiting', muted: false };
    if (state === 'speaking') return { kind: 'phase', phase: 'speaking', muted: false };
    if (state === 'muted') return { kind: 'phase', phase: 'listening', muted: true };
    return { kind: 'phase', phase: 'listening', muted: false };
  }
  if (/started voice chat/i.test(text)) {
    return { kind: 'started' };
  }
  if (/\b(?:microphone|mic|voice)\s+muted\b/i.test(text)) {
    return { kind: 'phase', phase: 'listening', muted: true };
  }
  if (/\b(?:microphone|mic|voice)\s+unmuted\b/i.test(text)) {
    return { kind: 'phase', phase: 'listening', muted: false };
  }
  return null;
}

/** Extracts one spoken turn from a `transcript_full.jsonl` record.
 * Ignores slash commands (`/voice live`, `/exit`) and raw reasoning blocks. */
export function extractAntigravityVoiceTranscript(record, fallbackIndex = 0) {
  if (!record || typeof record !== 'object') return null;
  const stepKey = Number.isSafeInteger(record.step_index) ? record.step_index : fallbackIndex;
  if (record.type === 'USER_INPUT' || record.role === 'user') {
    let text = '';
    if (Array.isArray(record.user_input?.items)) {
      text = record.user_input.items
        .map(item => (typeof item?.text === 'string' ? item.text : ''))
        .filter(Boolean)
        .join('\n')
        .trim();
    } else if (typeof record.text === 'string') {
      text = record.text.trim();
    } else if (typeof record.content === 'string') {
      text = record.content.trim();
    }
    if (!text || text.startsWith('/')) return null;
    return { id: `agv-${stepKey}-user`, role: 'user', text };
  }
  if (record.type === 'PLANNER_RESPONSE') {
    const text = [record.modified_response, record.response, record.text]
      .find(value => typeof value === 'string' && value.trim());
    if (!text) return null;
    return { id: `agv-${stepKey}-assistant`, role: 'assistant', text: text.trim() };
  }
  return null;
}

function hintForPhase(phase, muted) {
  if (muted) return 'Microphone muted.';
  if (phase === 'speaking') return 'Gemini voice (subscription) speaking. You can interrupt.';
  if (phase === 'waiting') return 'Gemini voice (subscription) thinking…';
  if (phase === 'listening') return 'Gemini voice (subscription) · microphone on.';
  return 'Starting Gemini voice (subscription)…';
}

async function snapshotBrainSizes(home) {
  const brainDir = path.join(home, '.gemini', 'antigravity-cli', 'brain');
  const sizes = new Map();
  let entries;
  try { entries = await readdir(brainDir, { withFileTypes: true }); } catch { return sizes; }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const file = antigravityTranscriptPath(home, entry.name);
    const info = await stat(file).catch(() => null);
    sizes.set(entry.name, info ? info.size : -1);
  }
  return sizes;
}

/** Subscription-backed Gemini Live voice host using Google's official Antigravity CLI
 * (`/voice live`) inside Exomina's hidden private PTY. Audio goes directly between
 * Windows' default microphone/speakers and Google via `agy`; Exomina controls start,
 * mute (`F6`), stop (`F7`), strict tool denial, and chat transcript persistence. */
export class AntigravitySubscriptionVoice {
  constructor({
    dataDir,
    getProvider,
    spawnLogin,
    stopChild = child => child?.kill?.(),
    emit = () => {},
    settled = () => {},
    settleMs = 600,
    typeByMs = 4000,
    enterMs = 250,
    transcriptPollMs = 750,
    stopGraceMs = 1200,
    connectTimeoutMs = 35000,
  }) {
    Object.assign(this, {
      dataDir,
      getProvider,
      spawnLogin,
      stopChild,
      emit,
      settled,
      settleMs,
      typeByMs,
      enterMs,
      transcriptPollMs,
      stopGraceMs,
      connectTimeoutMs,
    });
    this.active = null;
  }

  voices() {
    return {
      defaultVoice: ANTIGRAVITY_VOICE_DEFAULT,
      voices: ANTIGRAVITY_VOICES.map(item => item.id),
      voiceDetails: ANTIGRAVITY_VOICES,
      speeds: [...ANTIGRAVITY_VOICE_SPEEDS],
    };
  }

  async start({
    conversationId,
    savedSession,
    voice = ANTIGRAVITY_VOICE_DEFAULT,
    fullDuplex = true,
    playbackSpeed = 1,
  } = {}) {
    const provider = this.getProvider?.();
    if (!provider) throw Error('Gemini (Antigravity) connection is unavailable in this build.');
    const spawn = this.spawnLogin;
    if (!spawn) throw Error('Gemini voice needs Exomina’s private terminal helper, which is unavailable in this build.');
    if (!conversationId || typeof conversationId !== 'string') throw Error('A saved chat is required for Gemini voice.');

    const previousStop = this.active ? this.stop() : Promise.resolve();
    const parsedSession = parseAntigravitySession(savedSession);
    const resumeId = parsedSession.lane && parsedSession.id && /^[A-Za-z0-9_-]{8,100}$/.test(parsedSession.id)
      ? parsedSession.id
      : null;
    const lane = resumeId ? parsedSession.lane : antigravityLaneId(`voice-${conversationId}`);
    const selectedVoice = ANTIGRAVITY_VOICE_IDS.has(voice) ? voice : ANTIGRAVITY_VOICE_DEFAULT;
    const speed = ANTIGRAVITY_VOICE_SPEEDS.includes(Number(playbackSpeed)) ? Number(playbackSpeed) : 1;
    const sessionId = randomUUID();
    const turnState = { cancelled: false, adapterCancel: null };

    const state = {
      sessionId,
      conversationId,
      lane,
      resumeId,
      voice: selectedVoice,
      fullDuplex: fullDuplex !== false,
      playbackSpeed: speed,
      phase: 'starting',
      muted: false,
      stopping: false,
      voiceStarted: false,
      turnState,
      workspace: null,
      child: null,
      childClosed: null,
      childExited: false,
      connectTimer: null,
      pollTimer: null,
      attemptTimers: [],
      transcriptFile: null,
      transcriptOffset: 0,
      transcriptRest: '',
      transcriptDecoder: new StringDecoder('utf8'),
      transcriptSeq: 0,
      seenTranscriptIds: new Set(),
      existingBrain: null,
      polling: false,
      released: false,
    };
    // Publish pending session synchronously so concurrent stop/lock/restart checks always see it.
    this.active = state;
    const assertActive = () => {
      if (state.stopping || this.active !== state) throw Error('Gemini voice start was cancelled.');
    };

    try {
      await previousStop;
      assertActive();
      const executable = await provider.executable();
      assertActive();
      if (!executable) throw Error(ANTIGRAVITY_INSTALL);

      const workspace = await acquireAntigravityTurn(this.dataDir, turnState, { lane });
      state.workspace = workspace;
      assertActive();

      await workspace.configure(null);
      assertActive();
      await markAntigravitySetupDone(workspace.path);
      assertActive();
      if (resumeId) {
        state.transcriptFile = antigravityTranscriptPath(workspace.path, resumeId);
        const info = await stat(state.transcriptFile).catch(() => null);
        assertActive();
        state.transcriptOffset = info ? info.size : 0;
      } else {
        state.existingBrain = await snapshotBrainSizes(workspace.path);
        assertActive();
      }
      await this.launchAttempt(state, provider, executable, 0);
      assertActive();
      return {
        sessionId: state.sessionId,
        conversationId: state.conversationId,
        phase: state.phase,
        voice: state.voice,
        hint: hintForPhase(state.phase, state.muted),
      };
    } catch (error) {
      await this.cleanupSession(state);
      throw error;
    }
  }

  emitEvent(state, event) {
    this.emit({
      type: 'voice.realtime.event',
      sessionId: state.sessionId,
      conversationId: state.conversationId,
      provider: 'antigravity',
      liveProvider: 'antigravity',
      event,
    });
  }

  clearAttemptTimers(state) {
    for (const timer of state.attemptTimers) clearTimeout(timer);
    state.attemptTimers = [];
  }

  async launchAttempt(state, provider, executable, attempt) {
    const startGate = await acquireAntigravityStart(this.dataDir, { state: state.turnState });
    let gateReleased = false;
    const releaseGate = () => {
      if (gateReleased) return;
      gateReleased = true;
      startGate();
    };
    if (state.stopping || this.active !== state) {
      releaseGate();
      return;
    }

    const voiceSettings = buildAntigravityVoiceSettings({
      voice: state.voice,
      fullDuplex: state.fullDuplex,
      playbackSpeed: state.playbackSpeed,
      trustedWorkspace: state.workspace.path,
    });
    const logFile = process.platform === 'win32' ? 'NUL' : '/dev/null';
    const args = [
      '--log-file', logFile,
      '--settings', JSON.stringify(voiceSettings),
      ...(state.resumeId ? ['--conversation', state.resumeId] : []),
    ];

    // Preserve System32 on PATH (Windows audio stack needs it), while blocking auto-browser launches.
    const baseEnv = await provider.environment({}, state.workspace.path);
    if (state.stopping || this.active !== state) {
      releaseGate();
      return;
    }
    const env = { ...baseEnv, BROWSER: ANTIGRAVITY_NO_BROWSER };

    let child;
    try {
      if (state.stopping || this.active !== state) {
        releaseGate();
        return;
      }
      child = await this.spawnLogin(executable, args, { cwd: state.workspace.path, env });
    } catch (error) {
      releaseGate();
      throw error;
    }

    if (state.stopping || this.active !== state) {
      releaseGate();
      this.stopChild(child);
      return;
    }

    state.child = child;
    state.childExited = false;
    let attemptOutput = '';
    let lineRemainder = '';
    let promptSeen = false;
    let typedCommand = false;
    let closed = false;
    let settleTimer = null;
    let typeByTimer = null;
    let enterTimer = null;

    const registerTimer = timer => {
      timer.unref?.();
      state.attemptTimers.push(timer);
      return timer;
    };

    const sendVoiceCommand = () => {
      if (typedCommand || closed || state.stopping || state.child !== child) return;
      typedCommand = true;
      releaseGate();
      clearTimeout(settleTimer);
      clearTimeout(typeByTimer);
      try { child.stdin.write('/voice live'); } catch { /* Closing. */ }
      enterTimer = registerTimer(setTimeout(() => {
        if (!closed && !state.stopping && state.child === child) {
          try { child.stdin.write('\r'); } catch { /* Closing. */ }
        }
      }, this.enterMs));
    };

    clearTimeout(state.connectTimer);
    state.connectTimer = setTimeout(() => {
      if (state.stopping || this.active !== state || state.voiceStarted) return;
      const tail = antigravityLastWords(attemptOutput);
      const message = tail
        ? `Gemini voice did not start in time. ${tail}`
        : 'Gemini voice did not start in time. Check your Gemini connection and try again.';
      void this.failSession(state, message);
    }, this.connectTimeoutMs);
    state.connectTimer.unref?.();

    const handleParsed = parsed => {
      if (!parsed || state.stopping || this.active !== state) return;
      if (parsed.kind === 'error') {
        void this.failSession(state, parsed.message);
        return;
      }
      if (parsed.kind === 'started') {
        state.voiceStarted = true;
        clearTimeout(state.connectTimer);
        state.connectTimer = null;
        state.phase = 'listening';
        state.muted = false;
        this.startTranscriptPolling(state);
        this.emitEvent(state, { type: 'phase', phase: 'listening', muted: false, hint: hintForPhase('listening', false) });
        return;
      }
      if (parsed.kind === 'phase') {
        if (!state.voiceStarted) {
          state.voiceStarted = true;
          clearTimeout(state.connectTimer);
          state.connectTimer = null;
          this.startTranscriptPolling(state);
        }
        const changed = state.phase !== parsed.phase || state.muted !== parsed.muted;
        state.phase = parsed.phase;
        state.muted = parsed.muted;
        if (changed) {
          this.emitEvent(state, {
            type: 'phase',
            phase: state.phase,
            muted: state.muted,
            hint: hintForPhase(state.phase, state.muted),
          });
        }
        return;
      }
      if (parsed.kind === 'stopped' && state.voiceStarted) {
        void this.stop(state.sessionId, { emitStopped: true });
      }
    };

    const childClosed = new Promise(resolve => {
      child.once('close', () => {
        closed = true;
        if (state.child === child) state.childExited = true;
        releaseGate();
        this.clearAttemptTimers(state);
        resolve();
      });
    });
    state.childClosed = childClosed;

    child.stdout?.setEncoding?.('utf8');
    child.stdout?.on('data', chunk => {
      if (state.stopping || state.child !== child) return;
      const text = String(chunk);
      attemptOutput = (attemptOutput + text).slice(-16000);

      if (!typedCommand) {
        if (!promptSeen && antigravityPromptReady(attemptOutput)) {
          promptSeen = true;
          releaseGate();
          typeByTimer = registerTimer(setTimeout(sendVoiceCommand, this.typeByMs));
        }
        if (promptSeen) {
          clearTimeout(settleTimer);
          settleTimer = registerTimer(setTimeout(sendVoiceCommand, this.settleMs));
        }
      }

      const clean = stripAnsi(text);
      const parts = (lineRemainder + clean).split('\n');
      lineRemainder = parts.pop() || '';
      for (const line of parts) {
        const parsed = parseAntigravityVoiceOutput(line);
        if (parsed) handleParsed(parsed);
      }
      if (lineRemainder.trim()) {
        const parsed = parseAntigravityVoiceOutput(lineRemainder);
        if (parsed) {
          lineRemainder = '';
          handleParsed(parsed);
        }
      }
    });
    child.stdout?.on('error', () => {});
    child.stderr?.on('error', () => {});
    child.stdin?.on?.('error', () => {});
    child.on('error', error => {
      if (state.stopping || state.child !== child) return;
      void this.failSession(state, `Gemini voice process failed: ${error?.message || error}`);
    });

    childClosed.then(async () => {
      if (state.stopping || this.active !== state || state.child !== child) return;
      if (attempt === 0 && !state.voiceStarted && provider.tlsSwitchRefused?.(attemptOutput)) {
        try {
          await this.launchAttempt(state, provider, executable, 1);
          return;
        } catch (error) {
          await this.failSession(state, `Gemini voice could not restart: ${error?.message || error}`);
          return;
        }
      }
      await this.pollTranscripts(state).catch(() => {});
      const parsed = parseAntigravityVoiceOutput(attemptOutput);
      if (parsed?.kind === 'error') {
        await this.failSession(state, parsed.message);
        return;
      }
      if (state.voiceStarted) {
        this.emitEvent(state, { type: 'stopped' });
        await this.cleanupSession(state);
        return;
      }
      const tail = antigravityLastWords(attemptOutput);
      await this.failSession(
        state,
        tail ? `Gemini voice closed before connecting. ${tail}` : 'Gemini voice closed before connecting.',
      );
    }).catch(() => {});
  }

  startTranscriptPolling(state) {
    if (state.pollTimer || state.stopping) return;
    state.pollTimer = setInterval(() => {
      void this.pollTranscripts(state).catch(() => {});
    }, this.transcriptPollMs);
    state.pollTimer.unref?.();
  }

  async pollTranscripts(state) {
    if (!state || state.polling) return;
    state.polling = true;
    try {
      if (!state.transcriptFile) {
        const brainDir = path.join(state.workspace.path, '.gemini', 'antigravity-cli', 'brain');
        const entries = await readdir(brainDir, { withFileTypes: true }).catch(() => []);
        for (const entry of entries) {
          if (!entry.isDirectory()) continue;
          const file = antigravityTranscriptPath(state.workspace.path, entry.name);
          const info = await stat(file).catch(() => null);
          if (!info) continue;
          const previousSize = state.existingBrain?.get(entry.name);
          if (previousSize === undefined || info.size > previousSize) {
            state.transcriptFile = file;
            state.transcriptOffset = previousSize !== undefined && previousSize >= 0 ? previousSize : 0;
            break;
          }
        }
      }
      if (!state.transcriptFile) return;

      let handle;
      try { handle = await open(state.transcriptFile, 'r'); } catch { return; }
      try {
        for (;;) {
          const { size } = await handle.stat();
          if (size < state.transcriptOffset) {
            state.transcriptOffset = size;
            state.transcriptRest = '';
            state.transcriptDecoder = new StringDecoder('utf8');
            break;
          }
          if (size === state.transcriptOffset) break;
          const buffer = Buffer.alloc(Math.min(size - state.transcriptOffset, TRANSCRIPT_READ_BYTES));
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, state.transcriptOffset);
          if (!bytesRead) break;
          state.transcriptOffset += bytesRead;
          const lines = (state.transcriptRest + state.transcriptDecoder.write(buffer.subarray(0, bytesRead))).split('\n');
          state.transcriptRest = lines.pop() || '';
          for (const line of lines) {
            let record;
            try { record = JSON.parse(line); } catch { continue; }
            const turn = extractAntigravityVoiceTranscript(record, ++state.transcriptSeq);
            if (!turn || state.seenTranscriptIds.has(turn.id)) continue;
            state.seenTranscriptIds.add(turn.id);
            this.emitEvent(state, { type: 'transcript', id: turn.id, role: turn.role, text: turn.text, done: true });
          }
        }
      } finally {
        await handle.close().catch(() => {});
      }
    } finally {
      state.polling = false;
    }
  }

  mute(sessionId, desiredMuted) {
    const state = this.active;
    if (!state || (sessionId && state.sessionId !== sessionId) || state.stopping) {
      return { muted: false };
    }
    const nextMuted = typeof desiredMuted === 'boolean' ? desiredMuted : !state.muted;
    if (nextMuted !== state.muted) {
      state.muted = nextMuted;
      try { state.child?.stdin?.write?.(F6_MUTE); } catch { /* Closing. */ }
      this.emitEvent(state, {
        type: 'phase',
        phase: state.phase === 'starting' ? 'listening' : state.phase,
        muted: state.muted,
        hint: hintForPhase(state.phase, state.muted),
      });
    }
    return { muted: state.muted };
  }

  async failSession(state, message) {
    if (this.active !== state || state.stopping) return;
    this.emitEvent(state, { type: 'error', message: String(message || 'Gemini voice failed.') });
    await this.stop(state.sessionId);
  }

  async stop(sessionId, { emitStopped = false } = {}) {
    const state = this.active;
    if (!state || (sessionId && state.sessionId !== sessionId)) {
      return { stopped: false };
    }
    if (state.stopping) return { stopped: true };
    state.stopping = true;
    if (state.turnState) {
      state.turnState.cancelled = true;
      try { state.turnState.adapterCancel?.(); } catch { /* Already settled. */ }
    }
    clearTimeout(state.connectTimer);
    state.connectTimer = null;
    clearInterval(state.pollTimer);
    state.pollTimer = null;
    this.clearAttemptTimers(state);

    const child = state.child;
    const childClosed = state.childClosed;
    const isAlive = () => Boolean(child) && !state.childExited && child.exitCode == null;
    if (isAlive()) {
      if (state.voiceStarted) {
        try { child.stdin?.write?.(F7_STOP); } catch { /* Closing. */ }
        await Promise.race([childClosed || Promise.resolve(), pause(Math.min(250, this.stopGraceMs))]);
      }
      if (isAlive()) {
        try { child.stdin?.write?.('/exit\r'); } catch { /* Closing. */ }
        await Promise.race([childClosed || Promise.resolve(), pause(this.stopGraceMs)]);
      }
      if (isAlive()) {
        this.stopChild(child);
      }
      if (childClosed) {
        const exited = await Promise.race([childClosed.then(() => true), pause(4000).then(() => false)]);
        if (!exited && state.workspace) {
          state.workspace.block();
          childClosed.then(() => state.workspace.close()).catch(() => {});
          state.released = true;
        }
      }
    }

    if (state.workspace) await this.pollTranscripts(state).catch(() => {});
    if (emitStopped) this.emitEvent(state, { type: 'stopped' });
    await this.cleanupSession(state);
    return { stopped: true };
  }

  async cleanupSession(state) {
    clearTimeout(state.connectTimer);
    state.connectTimer = null;
    clearInterval(state.pollTimer);
    state.pollTimer = null;
    this.clearAttemptTimers(state);
    if (this.active === state) this.active = null;
    if (!state.released && state.workspace) {
      state.released = true;
      await state.workspace.close().catch(() => {});
    }
    this.settled();
  }
}
