import test from 'node:test';
import assert from 'node:assert/strict';
import { SubscriptionRealtimeVoice } from '../desktop/realtime-voice.mjs';
import { normalizeVoice, patchVoice, LIVE_API_ACKNOWLEDGMENT } from '../desktop/voice-settings.mjs';
import { RealtimeTranscriptCollector, sanitizeRealtimeTranscriptEvent } from '../desktop/realtime-transcript.mjs';
import {
  OpenAiLiveVoice,
  GPT_LIVE_MODEL,
  GPT_LIVE_VOICES,
  GPT_LIVE_SPEECH_EAGERNESS,
  liveMediaPermission,
  buildLiveSessionInput,
} from '../desktop/openai-live-voice.mjs';
import { RealtimeVoiceSession } from '../src/realtime-voice-session.js';
import { VoicePreviewSession } from '../src/voice-preview-session.js';

const AUDIO_SDP = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n';
const AV_SDP = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=sendonly\r\n';

test('SubscriptionRealtimeVoice merges live account/voiceSettings voices and v3 voices while preserving fallback', async () => {
  const rpc = {
    async request(method) {
      if (method === 'thread/realtime/listVoices') {
        return { voices: { v1: ['juniper', 'cove'], defaultV1: 'juniper', v3: ['marin', 'vesper'] } };
      }
      if (method === 'account/voiceSettings/read') {
        return {
          selected: 'vesper',
          voices: [
            { voice: 'vesper', name: 'Vesper', accent: 'British', description: 'Warm British voice' },
            { voice: 'nuri', name: 'Nuri', accent: 'German', description: 'Natural German voice' },
            { voice: 'invalid voice!', name: 'Bad', accent: '', description: '' },
          ],
        };
      }
      return {};
    },
  };
  const host = new SubscriptionRealtimeVoice({ getRpc: async () => rpc });
  const result = await host.voices();
  assert.ok(result.voices.includes('juniper'));
  assert.ok(result.voices.includes('marin'));
  assert.ok(result.voices.includes('vesper'));
  assert.ok(result.voices.includes('nuri'));
  assert.ok(!result.voices.includes('invalid voice!'));
  assert.equal(result.voiceDetails.find(v => v.id === 'vesper')?.accent, 'British');
  assert.equal(result.selectedVoice, 'vesper');

  // Falls back cleanly when account/voiceSettings/read is unsupported
  const legacyRpc = {
    async request(method) {
      if (method === 'thread/realtime/listVoices') return { voices: { v1: ['juniper', 'cove'], defaultV1: 'juniper' } };
      if (method === 'account/voiceSettings/read') throw Error('method not found');
      return {};
    },
  };
  const legacy = await new SubscriptionRealtimeVoice({ getRpc: async () => legacyRpc }).voices();
  assert.deepEqual(legacy.voices, ['juniper', 'cove']);
  assert.equal(legacy.defaultVoice, 'juniper');
});

test('voice settings normalize and patch GPT-Live-1.2 voice, speech_eagerness, and acknowledgment', () => {
  const defaults = normalizeVoice({});
  assert.equal(defaults.liveApiVoice, 'marin');
  assert.equal(defaults.liveSpeechEagerness, 'medium');
  assert.equal(defaults.liveApiAcknowledged, undefined);

  const patched = patchVoice(defaults, {
    liveApiVoice: 'vesper',
    liveSpeechEagerness: 'low',
    liveApiAcknowledged: LIVE_API_ACKNOWLEDGMENT,
  });
  assert.equal(patched.liveApiVoice, 'vesper');
  assert.equal(patched.liveSpeechEagerness, 'low');
  assert.equal(patched.liveApiAcknowledged, LIVE_API_ACKNOWLEDGMENT);

  const invalid = normalizeVoice({ liveSpeechEagerness: 'turbo', liveApiVoice: 'bad voice!' });
  assert.equal(invalid.liveSpeechEagerness, 'medium');
  assert.equal(invalid.liveApiVoice, 'marin');
});

test('RealtimeTranscriptCollector handles GPT-Live full-duplex input/output transcript deltas and flushes', () => {
  const userDelta = sanitizeRealtimeTranscriptEvent({
    type: 'session.input_transcript.delta',
    event_id: 'evt_1',
    delta: 'Can you see ',
    start_ms: 1000,
    end_ms: 1400,
  });
  assert.equal(userDelta.role, 'user');
  assert.equal(userDelta.delta, 'Can you see ');
  assert.equal(userDelta.done, false);

  const assistantDelta = sanitizeRealtimeTranscriptEvent({
    type: 'session.output_transcript.delta',
    event_id: 'evt_2',
    delta: 'Yes, I see the chart.',
    start_ms: 1500,
    end_ms: 2100,
  });
  assert.equal(assistantDelta.role, 'assistant');
  assert.equal(assistantDelta.delta, 'Yes, I see the chart.');

  const collector = new RealtimeTranscriptCollector();
  const c1 = collector.consume({ type: 'session.input_transcript.delta', delta: 'Hello ' }, { source: 'webrtc' });
  const c2 = collector.consume({ type: 'session.output_transcript.delta', delta: 'Hi there.' }, { source: 'webrtc' });
  const c3 = collector.consume({ type: 'session.input_transcript.delta', delta: 'world?' }, { source: 'webrtc' });
  assert.equal(c1[0].text, 'Hello ');
  assert.equal(c2[0].text, 'Hi there.');
  assert.equal(c3[0].text, 'Hello world?');
  const doneUser = collector.consume({ type: 'transcript', role: 'user', done: true, text: '' }, { source: 'webrtc' });
  assert.equal(doneUser.length, 1);
  assert.equal(doneUser[0].text, 'Hello world?');
  assert.equal(doneUser[0].done, true);
});

test('OpenAiLiveVoice exposes GPT-Live-1.2 catalog, enforces API connection, posts /v1/live/sessions, and gates video', async () => {
  assert.equal(GPT_LIVE_MODEL, 'gpt-live-1.2');
  assert.deepEqual(GPT_LIVE_SPEECH_EAGERNESS, ['low', 'medium', 'high']);
  assert.ok(GPT_LIVE_VOICES.length >= 40);
  assert.ok(GPT_LIVE_VOICES.some(v => v.id === 'vesper' && v.region === 'British'));
  assert.ok(GPT_LIVE_VOICES.some(v => v.id === 'nuri' && v.language === 'German'));

  const requests = [];
  const events = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, init, body: JSON.parse(init.body) });
    return new Response(
      JSON.stringify({
        session: { id: 'live_sess_123' },
        transport: { type: 'webrtc', sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=recvonly\r\n' },
      }),
      { status: 201, headers: { 'Content-Type': 'application/json' } },
    );
  };

  const host = new OpenAiLiveVoice({
    getConnection: async () => ({
      provider: 'openai-api',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-live-secret-key-12345',
    }),
    fetchImpl,
    emit: evt => events.push(evt),
  });

  assert.equal(host.mediaAllowed(), false);
  assert.equal(host.videoAllowed(), false);

  const prepared = await host.prepare();
  assert.equal(host.mediaAllowed(), true);
  assert.equal(host.videoAllowed(), false);
  assert.equal(prepared.model, 'gpt-live-1.2');

  await assert.rejects(
    host.start({ sessionId: prepared.sessionId, sdp: 'not-sdp', conversationId: 'chat-1' }),
    /valid WebRTC/i,
  );

  const started = await host.start({
    sessionId: prepared.sessionId,
    sdp: AV_SDP,
    conversationId: 'chat-1',
    context: 'Talk about the dashboard.',
    recentMessages: [
      { role: 'user', content: 'Look at this chart' },
      { role: 'assistant', content: 'Sure, show me.' },
    ],
    voice: 'vesper',
    speechEagerness: 'high',
  });
  assert.equal(started.liveSessionId, 'live_sess_123');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://api.openai.com/v1/live/sessions');
  assert.equal(requests[0].init.headers.Authorization, 'Bearer sk-live-secret-key-12345');
  assert.equal(requests[0].body.session.model, 'gpt-live-1.2');
  assert.equal(requests[0].body.session.speech_eagerness, 'high');
  assert.equal(requests[0].body.session.audio.output.voice, 'vesper');
  assert.deepEqual(requests[0].body.session.delegation, { type: 'client' });
  assert.equal(requests[0].body.session.input.length, 2);
  assert.equal(requests[0].body.transport.sdp, AV_SDP);
  assert.equal(events.at(-1).event.type, 'sdp');

  // Video permission is gated separately from audio
  const mainContents = { id: 1 };
  assert.equal(liveMediaPermission({ webContents: mainContents, mainContents, permission: 'media', details: { isMainFrame: true, mediaTypes: ['audio'] }, visible: true, audioArmed: true, videoArmed: false, request: true }), true);
  assert.equal(liveMediaPermission({ webContents: mainContents, mainContents, permission: 'media', details: { isMainFrame: true, mediaTypes: ['video'] }, visible: true, audioArmed: true, videoArmed: false, request: true }), false);

  host.armVideo(prepared.sessionId, true);
  assert.equal(host.videoAllowed(), true);
  assert.equal(liveMediaPermission({ webContents: mainContents, mainContents, permission: 'media', details: { isMainFrame: true, mediaTypes: ['video'] }, visible: true, audioArmed: true, videoArmed: true, request: true }), true);

  // Stopping disarms both and flushes open transcripts
  host.transcript(prepared.sessionId, { type: 'session.input_transcript.delta', delta: 'Check this button' });
  await host.stop(prepared.sessionId);
  assert.equal(host.mediaAllowed(), false);
  assert.equal(host.videoAllowed(), false);
  assert.ok(events.some(e => e.event.type === 'transcript' && e.event.done === true && e.event.text === 'Check this button'));
});

test('OpenAiLiveVoice rejects missing API key and redacts secrets from upstream errors', async () => {
  const noKey = new OpenAiLiveVoice({
    getConnection: async () => { throw Error('Configure this connection first.'); },
  });
  await assert.rejects(noKey.prepare(), /Configure|OpenAI API/i);

  const failing = new OpenAiLiveVoice({
    getConnection: async () => ({ provider: 'openai-api', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-super-secret-999' }),
    fetchImpl: async () => new Response('Auth failed for sk-super-secret-999', { status: 401 }),
  });
  const p = await failing.prepare();
  await assert.rejects(
    failing.start({ sessionId: p.sessionId, sdp: AUDIO_SDP, conversationId: 'c1' }),
    err => !err.message.includes('sk-super-secret-999') && /\[redacted\]|401/i.test(err.message),
  );
});

test('buildLiveSessionInput keeps recent user/assistant messages within limits', () => {
  const input = buildLiveSessionInput([
    { role: 'user', content: 'First question' },
    { role: 'assistant', content: 'First answer' },
    { role: 'assistant', content: 'Broken', error: true },
    { role: 'user', content: '   ' },
  ]);
  assert.deepEqual(input, [
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'First question' }] },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'First answer' }] },
  ]);
});

test('RealtimeVoiceSession supports live mode with sendonly video transceiver, replaceTrack camera/screen share, and graceful close', async () => {
  const calls = [];
  const sent = [];
  const states = [];
  const replacedTracks = [];
  const audioTrack = { kind: 'audio', enabled: true, stopped: false, stop() { this.stopped = true; } };
  const videoTrack = { kind: 'video', readyState: 'live', stopped: false, listeners: {}, addEventListener(k, fn) { this.listeners[k] = fn; }, stop() { this.stopped = true; } };
  let channel;
  const videoTransceiver = {
    currentDirection: 'sendonly',
    sender: {
      track: null,
      async replaceTrack(track) {
        this.track = track;
        replacedTracks.push(track);
      },
    },
  };
  const peer = {
    connectionState: 'new',
    iceConnectionState: 'new',
    iceGatheringState: 'complete',
    localDescription: { sdp: AV_SDP },
    transceivers: [],
    addTrack() {},
    addTransceiver(kind, opts) {
      this.transceivers.push({ kind, opts });
      return videoTransceiver;
    },
    createDataChannel(name) {
      channel = {
        label: name,
        readyState: 'open',
        send(data) { sent.push(JSON.parse(data)); },
        close() { this.readyState = 'closed'; },
      };
      return channel;
    },
    async createOffer() { return { type: 'offer', sdp: AV_SDP }; },
    async setLocalDescription(desc) { this.localDescription = desc; },
    async setRemoteDescription() {},
    addEventListener() {},
    removeEventListener() {},
    close() { this.connectionState = 'closed'; },
  };

  const session = new RealtimeVoiceSession({
    invoke: async (method, payload) => {
      calls.push({ method, payload });
      if (method === 'voice.live.prepare') return { sessionId: 'live-1', model: 'gpt-live-1.2', defaultVoice: 'marin', voices: ['marin', 'vesper'] };
      if (method === 'voice.live.start') return { sessionId: 'live-1', conversationId: 'chat-1', liveSessionId: 'live_srv_1' };
      if (method === 'voice.live.video') return { ok: true };
      return {};
    },
    current: () => ({ conversationId: 'chat-1', page: 'chat', provider: 'codex', settings: { liveApiVoice: 'vesper', liveSpeechEagerness: 'high' } }),
    update: next => states.push(next),
    onConversation: () => {},
    createPeer: () => peer,
    getMedia: async constraints => {
      if (constraints.video) return { getTracks: () => [videoTrack], getVideoTracks: () => [videoTrack], getAudioTracks: () => [] };
      return { getTracks: () => [audioTrack], getAudioTracks: () => [audioTrack], getVideoTracks: () => [] };
    },
    createAudio: () => ({ autoplay: false, pause() {}, play: async () => {} }),
  });

  await session.start({ liveApi: true });
  assert.deepEqual(peer.transceivers, [{ kind: 'video', opts: { direction: 'sendonly' } }]);
  assert.equal(calls.find(c => c.method === 'voice.live.start')?.payload.voice, 'vesper');
  assert.equal(calls.find(c => c.method === 'voice.live.start')?.payload.speechEagerness, 'high');

  await session.receive({ type: 'voice.realtime.event', sessionId: 'live-1', liveApi: true, event: { type: 'sdp', sdp: 'v=0\r\nanswer' } });
  channel.onmessage({ data: JSON.stringify({ type: 'session.started', session: { id: 'live_srv_1', speech_eagerness: 'high' } }) });
  assert.equal(states.at(-1).videoSupported, true);

  await session.toggleCamera();
  assert.equal(replacedTracks.at(-1), videoTrack);
  assert.ok(sent.some(m => m.type === 'session.thinking.append'));
  assert.equal(states.at(-1).videoSource, 'camera');

  await session.stopVideo();
  assert.equal(replacedTracks.at(-1), null);
  assert.equal(videoTrack.stopped, true);
  assert.equal(states.at(-1).videoSource, '');

  session.toggleMute();
  assert.ok(sent.some(m => m.type === 'session.input_audio.mute'));
  session.toggleMute();
  assert.ok(sent.some(m => m.type === 'session.input_audio.unmute'));

  const stopping = session.stop();
  assert.ok(sent.some(m => m.type === 'session.close'));
  channel.onmessage({ data: JSON.stringify({ type: 'session.closed' }) });
  await stopping;
  assert.equal(calls.at(-1).method, 'voice.live.stop');
});

test('SubscriptionRealtimeVoice loads English voices with spokenLanguage:en, normalizes legacy aliases, orders English first, and fetches verified previewAudio', async () => {
  const rpcCalls = [];
  const rpc = {
    async request(method, params) {
      rpcCalls.push({ method, params });
      if (method === 'thread/realtime/listVoices') {
        return {
          voices: {
            v1: ['juniper', 'arbor', 'sol', 'spruce', 'cove'],
            v3: ['juniper', 'arbor', 'sol', 'spruce', 'cove', 'marin', 'bubbie', 'aube', 'sonna', 'viola'],
            defaultV1: 'cove',
          },
        };
      }
      if (method === 'account/voiceSettings/read') {
        if (params?.spokenLanguage === 'en') {
          return {
            selected: 'fathom',
            voices: [
              { voice: 'bubbie', name: 'Bubbie', accent: 'American', description: 'Warm and playful', previewUrl: 'https://cdn.oaistatic.com/assets/bubbie.mp3' },
              { voice: 'fathom', name: 'Arbor', accent: 'British', description: 'Easygoing and versatile', previewUrl: 'https://cdn.oaistatic.com/assets/arbor.mp3' },
              { voice: 'glimmer', name: 'Sol', accent: 'American', description: 'Savvy and relaxed', previewUrl: 'https://cdn.oaistatic.com/assets/sol.mp3' },
              { voice: 'orbit', name: 'Spruce', accent: 'American', description: 'Calm and affirming', previewUrl: 'https://cdn.oaistatic.com/assets/spruce.mp3' },
              { voice: 'marin', name: 'Marin', accent: 'American', description: 'Clear and natural', previewUrl: 'http://evil.example.com/fake.mp3' },
            ],
          };
        }
        return {
          selected: 'bubbie',
          voices: [
            { voice: 'sonna', name: 'Sonna', accent: 'German', description: 'Warm German voice', previewUrl: 'https://persistent.oaistatic.com/voice/sonna.wav' },
          ],
        };
      }
      return {};
    },
  };

  const mp3Bytes = Uint8Array.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xfb, 0x90, 0x00]);
  const fetchCalls = [];
  const fetchImpl = async (url, init) => {
    fetchCalls.push({ url, init });
    return new Response(mp3Bytes, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
  };

  const host = new SubscriptionRealtimeVoice({ getRpc: async () => rpc, fetchImpl });
  const catalog = await host.voices();

  // Must request English voices explicitly
  assert.ok(rpcCalls.some(c => c.method === 'account/voiceSettings/read' && c.params?.spokenLanguage === 'en'));

  // Legacy aliases (fathom/glimmer/orbit) must normalize to arbor/sol/spruce with no duplicates
  assert.ok(!catalog.voices.includes('fathom'));
  assert.ok(!catalog.voices.includes('glimmer'));
  assert.ok(!catalog.voices.includes('orbit'));
  assert.ok(catalog.voices.includes('arbor'));
  assert.ok(catalog.voices.includes('bubbie'));

  // English voices ordered ahead of non-English voices
  assert.ok(catalog.voices.indexOf('bubbie') < catalog.voices.indexOf('aube'));
  assert.ok(catalog.voices.indexOf('marin') < catalog.voices.indexOf('sonna'));

  const bubbie = catalog.voiceDetails.find(v => v.id === 'bubbie');
  const arbor = catalog.voiceDetails.find(v => v.id === 'arbor');
  const marin = catalog.voiceDetails.find(v => v.id === 'marin');
  const aube = catalog.voiceDetails.find(v => v.id === 'aube');
  assert.equal(bubbie.language, 'English');
  assert.equal(bubbie.accent, 'American');
  assert.equal(bubbie.hasPreview, true);
  assert.equal(arbor.accent, 'British');
  assert.equal(arbor.hasPreview, true);
  // Untrusted http://evil.example.com previewUrl must be rejected
  assert.equal(marin.hasPreview, false);
  assert.equal(aube.language, 'French');

  // Fetching verified preview audio succeeds and caches
  const clip1 = await host.previewAudio('bubbie');
  assert.equal(clip1.mimeType, 'audio/mpeg');
  assert.deepEqual(Array.from(clip1.bytes), Array.from(mp3Bytes));
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, 'https://cdn.oaistatic.com/assets/bubbie.mp3');
  assert.equal(fetchCalls[0].init.credentials, 'omit');

  const clip2 = await host.previewAudio('bubbie');
  assert.equal(fetchCalls.length, 1);
  assert.deepEqual(Array.from(clip2.bytes), Array.from(mp3Bytes));

  // Voice with rejected or missing previewUrl fails cleanly
  await assert.rejects(host.previewAudio('marin'), /No preview recording/);
  await assert.rejects(host.previewAudio('__proto__'), /Invalid voice/);
});

test('SubscriptionRealtimeVoice.previewAudio rejects untrusted redirects and non-audio payloads', async () => {
  const rpc = {
    async request(method) {
      if (method === 'thread/realtime/listVoices') return { voices: { v1: ['cove'], v3: ['cove', 'bubbie', 'marin'], defaultV1: 'cove' } };
      if (method === 'account/voiceSettings/read') {
        return {
          selected: 'bubbie',
          voices: [
            { voice: 'bubbie', name: 'Bubbie', accent: 'American', previewUrl: 'https://cdn.oaistatic.com/redirect.mp3' },
            { voice: 'marin', name: 'Marin', accent: 'American', previewUrl: 'https://cdn.oaistatic.com/html.mp3' },
          ],
        };
      }
      return {};
    },
  };
  const host = new SubscriptionRealtimeVoice({
    getRpc: async () => rpc,
    fetchImpl: async url => {
      if (url.includes('redirect')) return new Response(null, { status: 302, headers: { Location: 'https://evil.example.com/steal.mp3' } });
      return new Response('<html>not audio</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    },
  });
  await host.voices();
  await assert.rejects(host.previewAudio('bubbie'), /untrusted|redirect|blocked/i);
  await assert.rejects(host.previewAudio('marin'), /valid audio/i);
});

test('SubscriptionRealtimeVoice.start forwards selected voice in thread/start config.realtime.voice for Codex 0.179+', async () => {
  const calls = [];
  const rpc = {
    async request(method, params) {
      calls.push({ method, params });
      if (method === 'account/read') return { account: { type: 'chatgpt' } };
      if (method === 'thread/realtime/listVoices') return { voices: { v1: ['cove'], v3: ['cove', 'bubbie'], defaultV1: 'cove' } };
      if (method === 'account/voiceSettings/read') return { selected: 'bubbie', voices: [{ voice: 'bubbie', name: 'Bubbie', accent: 'English' }] };
      if (method === 'thread/start') return { thread: { id: 'thr-1' }, sandbox: { type: 'readOnly' } };
      return {};
    },
  };
  const host = new SubscriptionRealtimeVoice({ getRpc: async () => rpc });
  const ready = await host.prepare();
  await host.start({ sessionId: ready.sessionId, sdp: AUDIO_SDP, conversationId: 'chat-1', workspace: 'C:/synthetic', voice: 'bubbie' });
  const threadStart = calls.find(c => c.method === 'thread/start');
  assert.deepEqual(threadStart.params.config.realtime, { voice: 'bubbie' });
  await host.stop();
});

test('VoicePreviewSession plays remote official preview via blob URL and revokes it cleanly on stop/end', async () => {
  const events = [];
  const audios = [];
  const invoked = [];
  const createdUrls = [];
  const revokedUrls = [];
  const session = new VoicePreviewSession({
    current: () => ({ conversationId: 'chat', page: 'settings', settings: { previewTone: 'clear' } }),
    update: evt => events.push(evt),
    clips: { cove: 'local-cove.wav' },
    clearClips: { cove: 'local-cove-clear.wav' },
    invoke: async (method, payload) => {
      invoked.push({ method, payload });
      return { bytes: new Uint8Array([0x49, 0x44, 0x33, 0x04]), mimeType: 'audio/mpeg' };
    },
    createObjectURL: blob => {
      const url = `blob:exomina-test-${createdUrls.length + 1}`;
      createdUrls.push({ url, type: blob.type, size: blob.size });
      return url;
    },
    revokeObjectURL: url => revokedUrls.push(url),
    createAudio: () => {
      const audio = { src: '', playCalls: 0, play() { this.playCalls++; return Promise.resolve(); }, pause() { this.paused = true; }, removeAttribute(n) { this.removedAttr = n; }, load() {}, remove() {} };
      audios.push(audio);
      return audio;
    },
    schedule: (fn, ms) => ({ fn, ms, cancelled: false }),
    unschedule: t => { if (t) t.cancelled = true; },
  });

  await session.start({ previewVoice: 'bubbie', remotePreview: true });
  assert.deepEqual(invoked, [{ method: 'voice.realtime.preview.audio', payload: { voice: 'bubbie' } }]);
  assert.equal(createdUrls.length, 1);
  assert.equal(createdUrls[0].type, 'audio/mpeg');
  assert.equal(audios[0].src, 'blob:exomina-test-1');
  assert.equal(session.phase, 'playing');

  audios[0].onended();
  await new Promise(r => setImmediate(r));
  assert.deepEqual(revokedUrls, ['blob:exomina-test-1']);
  assert.equal(session.mode, '');
});
