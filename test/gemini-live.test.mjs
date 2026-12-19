import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeVoice, patchVoice, GEMINI_LIVE_ACKNOWLEDGMENT } from '../desktop/voice-settings.mjs';
import { GEMINI_LIVE_VOICE_DISCLOSURE, AiVoiceConsent } from '../desktop/voice-consent.mjs';
import { RealtimeTranscriptCollector, sanitizeRealtimeTranscriptEvent } from '../desktop/realtime-transcript.mjs';
import { appendVoiceTranscript } from '../desktop/voice-transcript.mjs';
import {
  GeminiLiveVoice,
  GEMINI_LIVE_MODELS,
  GEMINI_LIVE_DEFAULT_MODEL,
  GEMINI_LIVE_VOICES,
  GEMINI_LIVE_DEFAULT_VOICE,
  geminiLiveApiRoot,
  normalizeGeminiLiveThinkingLevel,
} from '../desktop/gemini-live-voice.mjs';
import { RealtimeVoiceSession } from '../src/realtime-voice-session.js';

const AUDIO_SDP = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n';
const AV_SDP = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=sendonly\r\n';

test('voice settings normalize and patch Gemini Live model, voice, thinking level, language, and consent', () => {
  const defaults = normalizeVoice({});
  assert.equal(defaults.geminiLiveModel, 'gemini-live-duplex-1');
  assert.equal(defaults.geminiLiveVoice, 'Fola');
  assert.equal(defaults.geminiLiveThinking, 'medium');
  assert.equal(defaults.geminiLiveLanguage, '');
  assert.equal(defaults.geminiLiveAcknowledged, undefined);

  const patched = patchVoice(defaults, {
    geminiLiveModel: 'gemini-live-1',
    geminiLiveVoice: 'Kore',
    geminiLiveThinking: 'minimal',
    geminiLiveLanguage: 'de',
    geminiLiveAcknowledged: GEMINI_LIVE_ACKNOWLEDGMENT,
  });
  assert.equal(patched.geminiLiveModel, 'gemini-live-1');
  assert.equal(patched.geminiLiveVoice, 'Kore');
  assert.equal(patched.geminiLiveThinking, 'minimal');
  assert.equal(patched.geminiLiveLanguage, 'de');
  assert.equal(patched.geminiLiveAcknowledged, GEMINI_LIVE_ACKNOWLEDGMENT);

  const invalid = normalizeVoice({
    geminiLiveModel: 'unknown-model',
    geminiLiveVoice: 'bad voice!',
    geminiLiveThinking: 'xhigh',
    geminiLiveLanguage: '$(bad)',
    geminiLiveAcknowledged: 99,
  });
  assert.equal(invalid.geminiLiveModel, 'gemini-live-duplex-1');
  assert.equal(invalid.geminiLiveVoice, 'Fola');
  assert.equal(invalid.geminiLiveThinking, 'medium');
  assert.equal(invalid.geminiLiveLanguage, '');
  assert.equal(invalid.geminiLiveAcknowledged, undefined);
});

test('Gemini Live consent disclosure covers Free/Paid tiers, audio/video privacy, and persists separately', async () => {
  assert.equal(GEMINI_LIVE_VOICE_DISCLOSURE.defaultId, 0);
  assert.match(GEMINI_LIVE_VOICE_DISCLOSURE.detail, /Free|Paid/i);
  assert.match(GEMINI_LIVE_VOICE_DISCLOSURE.detail, /camera|screen/i);
  let settings = {};
  const gate = new AiVoiceConsent({
    read: () => settings,
    field: 'geminiLiveAcknowledged',
    version: GEMINI_LIVE_ACKNOWLEDGMENT,
    disclosure: GEMINI_LIVE_VOICE_DISCLOSURE,
    confirm: async () => true,
    save: async version => { settings = patchVoice(settings, { geminiLiveAcknowledged: version }); },
  });
  assert.equal(await gate.ensure(), true);
  assert.equal(settings.geminiLiveAcknowledged, GEMINI_LIVE_ACKNOWLEDGMENT);
  assert.equal(settings.liveApiAcknowledged, undefined);
});

test('RealtimeTranscriptCollector handles Gemini Live output.transcript.* overlapping streams, skips interim deltas, and flushes all open streams', () => {
  assert.equal(sanitizeRealtimeTranscriptEvent({
    event_type: 'output.transcript.delta',
    transcript_id: 'tr_1',
    source: 'user',
    transcription_type: 'interim',
    text: 'helo',
  }), null);

  const collector = new RealtimeTranscriptCollector();
  const s1 = collector.consume({ event_type: 'output.transcript.start', transcript_id: 'tr_u1', source: 'user' }, { source: 'webrtc' });
  const s2 = collector.consume({ event_type: 'output.transcript.start', transcript_id: 'tr_m1', source: 'model' }, { source: 'webrtc' });
  assert.equal(s1[0].role, 'user');
  assert.equal(s2[0].role, 'assistant');

  const d1 = collector.consume({ event_type: 'output.transcript.delta', transcript_id: 'tr_u1', transcription_type: 'final', text: 'Look at ' }, { source: 'webrtc' });
  const d2 = collector.consume({ event_type: 'output.transcript.delta', transcript_id: 'tr_m1', transcription_type: 'final', text: 'I see the chart.' }, { source: 'webrtc' });
  const d3 = collector.consume({ event_type: 'output.transcript.delta', transcript_id: 'tr_u1', transcription_type: 'final', text: 'this error.' }, { source: 'webrtc' });
  assert.equal(d1[0].text, 'Look at ');
  assert.equal(d2[0].text, 'I see the chart.');
  assert.equal(d3[0].text, 'Look at this error.');

  const doneUser = collector.consume({ event_type: 'output.transcript.stop', transcript_id: 'tr_u1' }, { source: 'webrtc' });
  assert.equal(doneUser.length, 1);
  assert.equal(doneUser[0].role, 'user');
  assert.equal(doneUser[0].text, 'Look at this error.');
  assert.equal(doneUser[0].done, true);

  // Overlapping second model stream before first stops, then flushAll commits both
  collector.consume({ event_type: 'output.transcript.start', transcript_id: 'tr_m2', source: 'model' }, { source: 'webrtc' });
  collector.consume({ event_type: 'output.transcript.delta', transcript_id: 'tr_m2', transcription_type: 'final', text: 'Let me check.' }, { source: 'webrtc' });
  const flushed = collector.flushAll('webrtc');
  assert.deepEqual(flushed.map(item => [item.role, item.text]), [
    ['assistant', 'I see the chart.'],
    ['assistant', 'Let me check.'],
  ]);

  const chat = { messages: [] };
  assert.equal(appendVoiceTranscript(chat, { sessionId: 'gem-1', provider: 'gemini', event: doneUser[0] }), true);
  assert.equal(chat.messages[0].provider, 'gemini');
  assert.equal(chat.messages[0].content, 'Look at this error.');
});

test('GeminiLiveVoice derives native v1beta root, coerces Duplex thinking level, creates interaction + WebRTC exchange, reconnects, and loads live prebuilt voices', async () => {
  assert.equal(GEMINI_LIVE_DEFAULT_MODEL, 'gemini-live-duplex-1');
  assert.equal(GEMINI_LIVE_DEFAULT_VOICE, 'Fola');
  assert.ok(GEMINI_LIVE_MODELS.some(m => m.id === 'gemini-live-duplex-1'));
  assert.ok(GEMINI_LIVE_MODELS.some(m => m.id === 'gemini-live-1'));
  assert.ok(GEMINI_LIVE_VOICES.length >= 31);
  assert.equal(geminiLiveApiRoot('https://generativelanguage.googleapis.com/v1beta/openai'), 'https://generativelanguage.googleapis.com/v1beta');
  assert.equal(geminiLiveApiRoot('http://127.0.0.1:4321/v1beta/openai/'), 'http://127.0.0.1:4321/v1beta');
  assert.throws(() => geminiLiveApiRoot('http://example.com/v1beta/openai'), /HTTPS/i);
  assert.equal(normalizeGeminiLiveThinkingLevel('gemini-live-duplex-1', 'minimal'), 'low');
  assert.equal(normalizeGeminiLiveThinkingLevel('gemini-live-duplex-1', ''), 'medium');
  assert.equal(normalizeGeminiLiveThinkingLevel('gemini-live-1', 'minimal'), 'minimal');

  const requests = [];
  const events = [];
  const fetchImpl = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    requests.push({ url, method: init?.method || 'GET', headers: init?.headers, body });
    if (url.includes('/voices?')) {
      return new Response(JSON.stringify({
        voices: [
          { id: 'Fola', display_name: 'Fola', language_code: 'en-US', accent: 'American', gender: 'female', description: 'Warm conversational' },
          { id: 'CustomPrebuilt', display_name: 'CustomPrebuilt', language_code: 'en-GB', accent: 'British', gender: 'male', description: 'Crisp studio' },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url.endsWith('/interactions')) {
      return new Response(JSON.stringify({ id: 'int_live_123' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url.endsWith('/interactions/int_live_123:webrtc')) {
      return new Response(JSON.stringify({ answer_sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=sendrecv\r\n' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('not found', { status: 404 });
  };

  const host = new GeminiLiveVoice({
    getConnection: async () => ({
      provider: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      apiKey: 'AIzaSyTestSecretKey9876543210',
    }),
    fetchImpl,
    emit: evt => events.push(evt),
  });

  const liveCatalog = await host.voices({ live: true });
  assert.ok(liveCatalog.voices.includes('Fola'));
  assert.ok(liveCatalog.voices.includes('CustomPrebuilt'));
  assert.equal(requests[0].headers['x-goog-api-key'], 'AIzaSyTestSecretKey9876543210');

  const prepared = await host.prepare();
  assert.equal(host.mediaAllowed(), true);
  assert.equal(host.videoAllowed(), false);

  const started = await host.start({
    sessionId: prepared.sessionId,
    sdp: AV_SDP,
    conversationId: 'chat-gem',
    context: 'Review the shader render.',
    model: 'gemini-live-duplex-1',
    voice: 'Kore',
    thinkingLevel: 'minimal', // Must coerce to 'low' on Duplex 1!
    language: 'en-GB',
  });
  assert.equal(started.interactionId, 'int_live_123');
  assert.equal(started.model, 'gemini-live-duplex-1');

  const createReq = requests.find(r => r.url === 'https://generativelanguage.googleapis.com/v1beta/interactions');
  assert.ok(createReq);
  assert.equal(createReq.headers['x-goog-api-key'], 'AIzaSyTestSecretKey9876543210');
  assert.equal(createReq.body.model, 'gemini-live-duplex-1');
  assert.equal(createReq.body.store, false);
  assert.equal(createReq.body.generation_config.thinking_level, 'low');
  assert.deepEqual(createReq.body.generation_config.speech_config, [{ voice: 'Kore', language: 'en-GB' }]);
  assert.match(createReq.body.system_instruction, /Review the shader render/);

  const webrtcReq = requests.find(r => r.url === 'https://generativelanguage.googleapis.com/v1beta/interactions/int_live_123:webrtc');
  assert.ok(webrtcReq);
  assert.equal(webrtcReq.body.offer_sdp, AV_SDP);
  assert.equal(events.at(-1).provider, 'gemini');
  assert.equal(events.at(-1).event.type, 'sdp');

  // Reconnection uses the same interactionId
  const reconnected = await host.reconnect({ sessionId: prepared.sessionId, sdp: AUDIO_SDP });
  assert.equal(reconnected.interactionId, 'int_live_123');
  assert.equal(events.at(-1).event.reconnect, true);

  // Secret redaction on upstream errors
  const failing = new GeminiLiveVoice({
    getConnection: async () => ({ provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', apiKey: 'AIzaSySecretLeak999999999' }),
    fetchImpl: async () => new Response('Rejected AIzaSySecretLeak999999999', { status: 403 }),
  });
  const fp = await failing.prepare();
  await assert.rejects(
    failing.start({ sessionId: fp.sessionId, sdp: AUDIO_SDP, conversationId: 'c1' }),
    err => !err.message.includes('AIzaSySecretLeak999999999') && /\[redacted\]|403/i.test(err.message),
  );

  await host.stop(prepared.sessionId);
  assert.equal(host.mediaAllowed(), false);
});

test('RealtimeVoiceSession handles gemini-live events DataChannel, soft-mute without DataChannel audio events, reconnect, and clean interaction.complete', async () => {
  const calls = [];
  const sent = [];
  const states = [];
  const createdChannels = [];
  const audioTrack = { kind: 'audio', enabled: true, stopped: false, stop() { this.stopped = true; } };
  let peerCount = 0;
  let activeChannel = null;

  const makePeer = () => {
    const id = ++peerCount;
    const videoTransceiver = {
      currentDirection: 'sendonly',
      sender: { track: null, async replaceTrack(track) { this.track = track; } },
    };
    return {
      id,
      connectionState: 'new',
      iceConnectionState: 'new',
      iceGatheringState: 'complete',
      localDescription: { sdp: AV_SDP },
      addTrack() {},
      addTransceiver() { return videoTransceiver; },
      createDataChannel(name) {
        createdChannels.push(name);
        activeChannel = {
          label: name,
          readyState: 'open',
          send(data) { sent.push(JSON.parse(data)); },
          close() { this.readyState = 'closed'; },
        };
        return activeChannel;
      },
      async createOffer() { return { type: 'offer', sdp: AV_SDP }; },
      async setLocalDescription(desc) { this.localDescription = desc; },
      async setRemoteDescription() {},
      addEventListener() {},
      removeEventListener() {},
      close() { this.connectionState = 'closed'; },
    };
  };

  const session = new RealtimeVoiceSession({
    invoke: async (method, payload) => {
      calls.push({ method, payload });
      if (method === 'voice.geminiLive.prepare') return { sessionId: 'gem-1', defaultModel: 'gemini-live-duplex-1', defaultVoice: 'Fola', voices: ['Fola', 'Kore'] };
      if (method === 'voice.geminiLive.start') return { sessionId: 'gem-1', conversationId: 'chat-1', interactionId: 'int_1', model: 'gemini-live-duplex-1' };
      if (method === 'voice.geminiLive.reconnect') return { sessionId: 'gem-1', interactionId: 'int_1' };
      return {};
    },
    current: () => ({
      conversationId: 'chat-1',
      page: 'chat',
      provider: 'antigravity',
      settings: { geminiLiveModel: 'gemini-live-duplex-1', geminiLiveVoice: 'Kore', geminiLiveThinking: 'high', geminiLiveLanguage: 'en-US' },
    }),
    update: next => states.push(next),
    onConversation: () => {},
    createPeer: makePeer,
    getMedia: async () => ({ getTracks: () => [audioTrack], getAudioTracks: () => [audioTrack], getVideoTracks: () => [] }),
    createAudio: () => ({ autoplay: false, pause() {}, play: async () => {} }),
  });

  await session.start({ geminiLive: true });
  assert.deepEqual(createdChannels, ['events']);
  const startCall = calls.find(c => c.method === 'voice.geminiLive.start');
  assert.equal(startCall.payload.model, 'gemini-live-duplex-1');
  assert.equal(startCall.payload.voice, 'Kore');
  assert.equal(startCall.payload.thinkingLevel, 'high');
  assert.equal(startCall.payload.language, 'en-US');

  await session.receive({ type: 'voice.realtime.event', sessionId: 'gem-1', liveApi: true, liveProvider: 'gemini', event: { type: 'sdp', sdp: 'v=0\r\nanswer' } });
  activeChannel.onmessage({ data: JSON.stringify({ event_type: 'interaction.connected' }) });
  assert.equal(states.at(-1).liveReady, true);
  assert.equal(states.at(-1).videoSupported, true);

  // Soft mute toggles track.enabled ONLY (never sends input.audio.stop or session.input_audio.mute)
  const sentBeforeMute = sent.length;
  session.toggleMute();
  assert.equal(audioTrack.enabled, false);
  assert.equal(sent.length, sentBeforeMute);
  session.toggleMute();
  assert.equal(audioTrack.enabled, true);

  // Transcript events forward non-interim deltas and stop to voice.geminiLive.transcript
  activeChannel.onmessage({ data: JSON.stringify({ event_type: 'output.transcript.start', transcript_id: 't1', source: 'model' }) });
  activeChannel.onmessage({ data: JSON.stringify({ event_type: 'output.transcript.delta', transcript_id: 't1', transcription_type: 'interim', text: 'hm' }) });
  activeChannel.onmessage({ data: JSON.stringify({ event_type: 'output.transcript.delta', transcript_id: 't1', transcription_type: 'final', text: 'Hello from Gemini.' }) });
  activeChannel.onmessage({ data: JSON.stringify({ event_type: 'output.transcript.stop', transcript_id: 't1' }) });
  const trCalls = calls.filter(c => c.method === 'voice.geminiLive.transcript');
  assert.equal(trCalls.length, 3);
  assert.equal(trCalls[1].payload.event.delta, 'Hello from Gemini.');
  assert.equal(trCalls[2].payload.event.done, true);

  // Server drain reconnect waits for detach flush/close, keeps mic track alive, and negotiates a fresh peer on the same interaction
  const oldChannel = activeChannel;
  activeChannel.onmessage({ data: JSON.stringify({ event_type: 'interaction.requires_reconnection' }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(sent.some(m => m.event_type === 'interaction.disconnect'));
  assert.equal(calls.some(c => c.method === 'voice.geminiLive.reconnect'), false, 'must wait for detach flush/close before reconnecting');
  oldChannel.onclose?.();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(audioTrack.stopped, false);
  assert.ok(calls.some(c => c.method === 'voice.geminiLive.reconnect'));
  assert.equal(peerCount, 2);

  // Clean stop sends interaction.complete and waits for interaction.completed
  const stopping = session.stop();
  assert.ok(sent.some(m => m.event_type === 'interaction.complete'));
  activeChannel.onmessage({ data: JSON.stringify({ event_type: 'interaction.completed' }) });
  await stopping;
  assert.equal(audioTrack.stopped, true);
  assert.equal(calls.at(-1).method, 'voice.geminiLive.stop');
});
