import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtemp, mkdir, readFile, writeFile, appendFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeVoice,
  patchVoice,
  ANTIGRAVITY_VOICE_ACKNOWLEDGMENT,
  ANTIGRAVITY_VOICES,
  ANTIGRAVITY_VOICE_SPEEDS,
} from '../desktop/voice-settings.mjs';
import { ANTIGRAVITY_VOICE_DISCLOSURE, AiVoiceConsent } from '../desktop/voice-consent.mjs';
import {
  AntigravitySubscriptionVoice,
  buildAntigravityVoiceSettings,
  parseAntigravityVoiceOutput,
  extractAntigravityVoiceTranscript,
} from '../desktop/antigravity-voice.mjs';
import {
  antigravityLaneId,
  antigravityLaneSession,
  ANTIGRAVITY_NO_BROWSER,
} from '../desktop/antigravity-profile.mjs';
import { antigravityTranscriptPath } from '../desktop/provider-antigravity.mjs';
import { appendVoiceTranscript } from '../desktop/voice-transcript.mjs';
import { RealtimeVoiceSession } from '../src/realtime-voice-session.js';

function fakePty() {
  const child = new EventEmitter();
  child.pid = 4242;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.written = '';
  child.stdin.on('data', chunk => { child.written += chunk.toString('utf8'); });
  child.killed = false;
  child.kill = () => {
    if (child.killed) return;
    child.killed = true;
    setImmediate(() => child.emit('close', 0, null));
  };
  return child;
}

test('voice settings normalize and patch Antigravity subscription voice options', () => {
  assert.equal(ANTIGRAVITY_VOICES.length, 9);
  assert.equal(ANTIGRAVITY_VOICES[0].id, 'Fola');
  assert.ok(ANTIGRAVITY_VOICE_SPEEDS.includes(1));

  const defaults = normalizeVoice({});
  assert.equal(defaults.antigravityVoice, 'Fola');
  assert.equal(defaults.antigravityVoiceDuplex, true);
  assert.equal(defaults.antigravityVoiceSpeed, 1);
  assert.equal(defaults.antigravityVoiceAcknowledged, undefined);

  const patched = patchVoice(defaults, {
    antigravityVoice: 'Arlo',
    antigravityVoiceDuplex: false,
    antigravityVoiceSpeed: 1.25,
    antigravityVoiceAcknowledged: ANTIGRAVITY_VOICE_ACKNOWLEDGMENT,
  });
  assert.equal(patched.antigravityVoice, 'Arlo');
  assert.equal(patched.antigravityVoiceDuplex, false);
  assert.equal(patched.antigravityVoiceSpeed, 1.25);
  assert.equal(patched.antigravityVoiceAcknowledged, ANTIGRAVITY_VOICE_ACKNOWLEDGMENT);

  const invalid = normalizeVoice({
    antigravityVoice: 'NotARealVoice',
    antigravityVoiceSpeed: 99,
    antigravityVoiceAcknowledged: 999,
  });
  assert.equal(invalid.antigravityVoice, 'Fola');
  assert.equal(invalid.antigravityVoiceSpeed, 1);
  assert.equal(invalid.antigravityVoiceAcknowledged, undefined);
});

test('Antigravity voice consent gates startup with subscription-only disclosure', async () => {
  assert.match(ANTIGRAVITY_VOICE_DISCLOSURE.title, /Gemini voice/i);
  assert.match(ANTIGRAVITY_VOICE_DISCLOSURE.detail, /subscription/i);
  assert.match(ANTIGRAVITY_VOICE_DISCLOSURE.detail, /API key/i);
  let saved = 0, asked = 0;
  const settings = { voice: {} };
  const consent = new AiVoiceConsent({
    read: () => settings.voice,
    field: 'antigravityVoiceAcknowledged',
    version: ANTIGRAVITY_VOICE_ACKNOWLEDGMENT,
    disclosure: ANTIGRAVITY_VOICE_DISCLOSURE,
    confirm: async () => { asked++; return true; },
    save: async version => { saved = version; settings.voice = patchVoice(settings.voice, { antigravityVoiceAcknowledged: version }); },
  });
  assert.equal(await consent.ensure(), true);
  assert.equal(asked, 1);
  assert.equal(saved, ANTIGRAVITY_VOICE_ACKNOWLEDGMENT);
  assert.equal(await consent.ensure(), true);
  assert.equal(asked, 1);
});

test('buildAntigravityVoiceSettings enforces subscription-only, inline TUI, and strict tool denial', () => {
  const settings = buildAntigravityVoiceSettings({
    voice: 'Lora',
    fullDuplex: false,
    playbackSpeed: 1.5,
    trustedWorkspace: 'C:\\Temp\\lane',
  });
  assert.equal(settings.useG1Credits, false);
  assert.equal(settings.altScreenMode, 'never');
  assert.equal(settings.agentMode, 'plan');
  assert.equal(settings.toolPermission, 'strict');
  assert.deepEqual(settings.permissions.allow, []);
  for (const rule of ['read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'command(*)', 'unsandboxed(*)']) {
    assert.ok(settings.permissions.deny.includes(rule), `missing deny rule ${rule}`);
  }
  assert.deepEqual(settings.trustedWorkspaces, [path.resolve('C:\\Temp\\lane')]);
  assert.deepEqual(settings.voice, {
    voiceMode: 'live',
    voice: 'Lora',
    fullDuplex: false,
    playbackSpeed: 1.5,
  });
});

test('parseAntigravityVoiceOutput classifies status phases, mute, stop, and actionable errors', () => {
  assert.equal(parseAntigravityVoiceOutput('Started voice chat')?.kind, 'started');
  assert.deepEqual(parseAntigravityVoiceOutput('\x1b[32mLive 00:14, listening\x1b[0m'), { kind: 'phase', phase: 'listening', muted: false });
  assert.deepEqual(parseAntigravityVoiceOutput('Live 00:18, thinking'), { kind: 'phase', phase: 'waiting', muted: false });
  assert.deepEqual(parseAntigravityVoiceOutput('Live 00:20, speaking'), { kind: 'phase', phase: 'speaking', muted: false });
  assert.deepEqual(parseAntigravityVoiceOutput('Live 00:22, muted'), { kind: 'phase', phase: 'listening', muted: true });
  assert.equal(parseAntigravityVoiceOutput('Stopped voice chat')?.kind, 'stopped');

  const unavailable = parseAntigravityVoiceOutput("Live mode isn't available for your account.");
  assert.equal(unavailable?.kind, 'error');
  assert.match(unavailable.message, /isn’t available|not available/i);

  const reauth = parseAntigravityVoiceOutput('Voice mode requires updated authentication permission. Sign out and sign back in.');
  assert.equal(reauth?.kind, 'error');
  assert.match(reauth.message, /Sign out.*Sign in/i);

  const quota = parseAntigravityVoiceOutput('Usage limit reached for Gemini Live.');
  assert.equal(quota?.kind, 'error');
  assert.match(quota.message, /limit/i);

  const mic = parseAntigravityVoiceOutput('Microphone blocked by OS privacy settings.');
  assert.equal(mic?.kind, 'error');
  assert.match(mic.message, /microphone/i);
});

test('extractAntigravityVoiceTranscript keeps spoken turns and skips slash commands and raw thinking', () => {
  assert.equal(extractAntigravityVoiceTranscript({ type: 'USER_INPUT', step_index: 1, user_input: { items: [{ text: '/voice live' }] } }), null);
  assert.deepEqual(
    extractAntigravityVoiceTranscript({ type: 'USER_INPUT', step_index: 2, user_input: { items: [{ text: 'How is the build looking?' }] } }),
    { id: 'agv-2-user', role: 'user', text: 'How is the build looking?' },
  );
  assert.deepEqual(
    extractAntigravityVoiceTranscript({ type: 'PLANNER_RESPONSE', step_index: 3, raw_thinking: 'Secret reasoning', response: 'All checks are green.' }),
    { id: 'agv-3-assistant', role: 'assistant', text: 'All checks are green.' },
  );
  assert.equal(
    extractAntigravityVoiceTranscript({ type: 'PLANNER_RESPONSE', step_index: 4, raw_thinking: 'Only thinking, no spoken reply' }),
    null,
  );
});

test('AntigravitySubscriptionVoice drives /voice live, resumes lane, streams new transcripts, mutes with F6, and stops with F7', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'exomina-agv-voice-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));

  const chatId = 'chat-voice-1';
  const existingLane = antigravityLaneId(chatId);
  const existingConvId = '11111111-2222-3333-4444-555555555555';
  const savedSession = antigravityLaneSession(existingLane, existingConvId);

  const laneHome = path.join(dataDir, 'antigravity-lanes', existingLane);
  const transcriptFile = antigravityTranscriptPath(laneHome, existingConvId);
  await mkdir(path.dirname(transcriptFile), { recursive: true });
  await writeFile(
    transcriptFile,
    JSON.stringify({ type: 'USER_INPUT', step_index: 0, user_input: { items: [{ text: 'Old history that must not re-emit' }] } }) + '\n',
    'utf8',
  );

  const launches = [];
  const events = [];
  let settledCount = 0;
  let classicTls = true;
  const service = new AntigravitySubscriptionVoice({
    dataDir,
    getProvider: () => ({
      executable: async () => 'C:\\fake\\agy.exe',
      environment: async (_opts, home) => ({
        PATH: 'C:\\Windows\\System32;C:\\fake',
        HOME: home,
        GODEBUG: classicTls ? 'tlsmlkem=0' : '',
      }),
      tlsSwitchRefused: text => {
        if (classicTls && /removed GODEBUG "?tlsmlkem/i.test(String(text || ''))) {
          classicTls = false;
          return true;
        }
        return false;
      },
    }),
    spawnLogin: async (executable, args, options) => {
      const child = fakePty();
      launches.push({ executable, args, options, child });
      return child;
    },
    stopChild: child => child.kill(),
    emit: event => events.push(event),
    settled: () => { settledCount++; },
    settleMs: 10,
    typeByMs: 40,
    enterMs: 10,
    transcriptPollMs: 25,
    stopGraceMs: 40,
    connectTimeoutMs: 5000,
  });

  const started = await service.start({
    conversationId: chatId,
    savedSession,
    voice: 'Arlo',
    fullDuplex: true,
    playbackSpeed: 1.25,
  });

  assert.ok(started.sessionId);
  assert.equal(launches.length, 1);
  const launch = launches[0];
  assert.equal(launch.executable, 'C:\\fake\\agy.exe');
  assert.equal(launch.options.env.BROWSER, ANTIGRAVITY_NO_BROWSER);
  assert.match(launch.options.env.PATH, /System32/i, 'System32 must remain on PATH for Windows audio');
  assert.ok(launch.args.includes('--conversation'));
  assert.equal(launch.args[launch.args.indexOf('--conversation') + 1], existingConvId);
  const settingsJson = JSON.parse(launch.args[launch.args.indexOf('--settings') + 1]);
  assert.equal(settingsJson.useG1Credits, false);
  assert.equal(settingsJson.voice.voice, 'Arlo');
  assert.equal(settingsJson.voice.playbackSpeed, 1.25);
  assert.deepEqual(settingsJson.permissions.allow, []);

  // TUI becomes ready -> sends /voice live + Enter
  launch.child.stdout.write('Welcome to Antigravity\n? for shortcuts\n');
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.match(launch.child.written, /\/voice live\r/);

  // Voice starts and transitions through phases
  launch.child.stdout.write('Started voice chat\nLive 00:02, listening\n');
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(service.active.phase, 'listening');

  launch.child.stdout.write('Live 00:05, speaking\n');
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(service.active.phase, 'speaking');

  // Append new spoken turns to transcript_full.jsonl; old turn 0 must be ignored
  await appendFile(
    transcriptFile,
    JSON.stringify({ type: 'USER_INPUT', step_index: 1, user_input: { items: [{ text: 'Check the status' }] } }) + '\n' +
    JSON.stringify({ type: 'PLANNER_RESPONSE', step_index: 2, raw_thinking: 'Hidden thought', response: 'Everything is ready.' }) + '\n',
    'utf8',
  );
  await new Promise(resolve => setTimeout(resolve, 80));

  const transcriptEvents = events.filter(item => item.event?.type === 'transcript');
  assert.equal(transcriptEvents.length, 2);
  assert.equal(transcriptEvents[0].provider, 'antigravity');
  assert.equal(transcriptEvents[0].event.role, 'user');
  assert.equal(transcriptEvents[0].event.text, 'Check the status');
  assert.equal(transcriptEvents[1].event.role, 'assistant');
  assert.equal(transcriptEvents[1].event.text, 'Everything is ready.');

  // Transcript events persist cleanly via appendVoiceTranscript with provider 'antigravity'
  const chat = { id: chatId, messages: [] };
  for (const item of transcriptEvents) assert.equal(appendVoiceTranscript(chat, item), true);
  assert.equal(chat.messages.length, 2);
  assert.equal(chat.messages[0].provider, 'antigravity');
  assert.equal(chat.messages[1].content, 'Everything is ready.');

  // Mute sends F6
  const muteResult = service.mute(started.sessionId, true);
  assert.equal(muteResult.muted, true);
  assert.ok(launch.child.written.includes('\x1b[17~'));

  // Stop sends F7 and cleans up
  const stopped = await service.stop(started.sessionId);
  assert.equal(stopped.stopped, true);
  assert.ok(launch.child.written.includes('\x1b[18~'));
  assert.equal(service.active, null);
  assert.ok(settledCount >= 1);
});

test('AntigravitySubscriptionVoice retries once when Go refuses classic TLS switch and reports voice errors cleanly', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'exomina-agv-tls-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));

  const launches = [];
  const events = [];
  let classicTls = true;
  const service = new AntigravitySubscriptionVoice({
    dataDir,
    getProvider: () => ({
      executable: async () => 'C:\\fake\\agy.exe',
      environment: async (_opts, home) => ({ PATH: 'C:\\Windows\\System32', HOME: home, GODEBUG: classicTls ? 'tlsmlkem=0' : '' }),
      tlsSwitchRefused: text => {
        if (classicTls && /removed GODEBUG "?tlsmlkem/i.test(String(text || ''))) { classicTls = false; return true; }
        return false;
      },
    }),
    spawnLogin: async (_exe, _args, options) => {
      const child = fakePty();
      launches.push({ options, child });
      if (launches.length === 1) {
        setImmediate(() => {
          child.stdout.write('fatal error: removed GODEBUG tlsmlkem\n');
          child.emit('close', 2, null);
        });
      } else {
        setImmediate(() => {
          child.stdout.write('? for shortcuts\n');
        });
      }
      return child;
    },
    stopChild: child => child.kill(),
    emit: event => events.push(event),
    settleMs: 10,
    typeByMs: 40,
    enterMs: 10,
    transcriptPollMs: 50,
    stopGraceMs: 30,
  });

  await service.start({ conversationId: 'chat-tls-1', voice: 'Fola' });
  await new Promise(resolve => setTimeout(resolve, 90));
  assert.equal(launches.length, 2);
  assert.equal(launches[1].options.env.GODEBUG, '');
  assert.match(launches[1].child.written, /\/voice live\r/);

  launches[1].child.stdout.write("Live mode isn't available on this account.\n");
  for (let i = 0; i < 20 && service.active !== null; i++) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const errorEvent = events.find(item => item.event?.type === 'error');
  assert.ok(errorEvent, 'expected error event when live mode is unavailable');
  assert.match(errorEvent.event.message, /isn’t available|not available/i);
  assert.equal(service.active, null);
});

test('RealtimeVoiceSession drives antigravity-voice without browser WebRTC or getUserMedia', async () => {
  const calls = [];
  const states = [];
  let mediaOpened = false;
  let peerCreated = false;
  const session = new RealtimeVoiceSession({
    invoke: async (method, payload) => {
      calls.push({ method, payload });
      if (method === 'voice.antigravityVoice.start') {
        return { sessionId: 'agv-sess-1', conversationId: 'chat-9', phase: 'starting', hint: 'Connecting Gemini voice…' };
      }
      return { ok: true };
    },
    current: () => ({
      conversationId: 'chat-9',
      page: 'chat',
      provider: 'antigravity',
      settings: { antigravityVoice: 'Lora', antigravityVoiceDuplex: false, antigravityVoiceSpeed: 1.25 },
    }),
    update: state => states.push(state),
    getMedia: async () => { mediaOpened = true; throw Error('must not open browser mic'); },
    createPeer: () => { peerCreated = true; throw Error('must not create WebRTC peer'); },
  });

  await session.start({ antigravityVoice: true });
  assert.equal(mediaOpened, false);
  assert.equal(peerCreated, false);
  assert.equal(session.mode, 'antigravity-voice');
  assert.equal(calls[0].method, 'voice.antigravityVoice.start');
  assert.equal(calls[0].payload.voice, 'Lora');
  assert.equal(calls[0].payload.fullDuplex, false);
  assert.equal(calls[0].payload.playbackSpeed, 1.25);

  await session.receive({
    type: 'voice.realtime.event',
    sessionId: 'agv-sess-1',
    event: { type: 'phase', phase: 'listening', hint: 'Gemini voice · microphone on.' },
  });
  assert.equal(states.at(-1).phase, 'listening');

  session.toggleMute();
  assert.equal(calls.at(-1).method, 'voice.antigravityVoice.mute');
  assert.equal(calls.at(-1).payload.muted, true);

  await session.stop();
  assert.equal(calls.at(-1).method, 'voice.antigravityVoice.stop');
  assert.equal(calls.at(-1).payload.sessionId, 'agv-sess-1');
  assert.equal(session.mode, '');
});

test('stopping AntigravitySubscriptionVoice while start is still preparing cancels immediately without spawning PTY', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'exomina-agv-cancel-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));

  let resolveExe;
  let spawned = false;
  const service = new AntigravitySubscriptionVoice({
    dataDir,
    getProvider: () => ({
      executable: () => new Promise(resolve => { resolveExe = resolve; }),
      environment: async (_opts, home) => ({ PATH: 'C:\\Windows\\System32', HOME: home }),
      tlsSwitchRefused: () => false,
    }),
    spawnLogin: async () => {
      spawned = true;
      return fakePty();
    },
  });

  const starting = service.start({ conversationId: 'chat-cancel-1', voice: 'Fola' });
  // Pending session is published synchronously before any await resolves.
  assert.ok(service.active, 'pending session should be visible immediately');
  // Let start() reach provider.executable() so stop() cancels mid-preparation.
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof resolveExe, 'function');
  const stopped = await service.stop();
  assert.equal(stopped.stopped, true);
  assert.equal(service.active, null);
  resolveExe('C:\\fake\\agy.exe');
  await assert.rejects(starting, /cancelled/i);
  assert.equal(spawned, false);
});

test('VoiceControls keeps subscription options clearly labeled at top, folds disconnected API options, and accounts for borderless window headers', async () => {
  const jsx = await readFile(new URL('../src/VoiceControls.jsx', import.meta.url), 'utf8');
  assert.match(jsx, /document\.querySelector\(['"]\.topbar,\s*\.window-header['"]\)/, 'placeMenu should measure .window-header in borderless mode');
  const chatGptIdx = jsx.indexOf('Talk with ChatGPT (Subscription)');
  const geminiIdx = jsx.indexOf('Talk with Gemini (Subscription)');
  const dictateIdx = jsx.indexOf('Dictate a message');
  const apiDrawerIdx = jsx.indexOf('className="voice-api-group"');
  assert.ok(chatGptIdx > 0, 'ChatGPT subscription voice should be clearly labeled');
  assert.ok(geminiIdx > chatGptIdx, 'Gemini subscription voice should follow ChatGPT subscription voice');
  assert.ok(dictateIdx > geminiIdx, 'Dictate should stay accessible without scrolling past disabled API banners');
  assert.ok(apiDrawerIdx > 0, 'Disconnected API live video options should fold into a compact .voice-api-group disclosure');
});
