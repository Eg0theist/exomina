import test from 'node:test';
import assert from 'node:assert/strict';
import { DictationRecorder } from '../src/dictation-recorder.js';
import { VoiceSession } from '../src/voice-session.js';

const outputRate = 16_000;
const sampleLimit = 120 * outputRate;

// Synthetic browser audio only: no device, network, recognizer or file access.
function captureFixture(sampleRate, onLimit = () => {}) {
  const tracks = [{ stops: 0 }, { stops: 0 }];
  for (const track of tracks) track.stop = () => { track.stops++; };
  const stream = { getTracks: () => tracks };
  const node = () => ({ disconnects: 0, connect() {}, disconnect() { this.disconnects++; } });
  const source = node(), processor = node(), mute = { ...node(), gain: { value: 1 } };
  let context, microphoneRequests = 0;
  class AudioContextImpl {
    constructor() { context = this; this.sampleRate = sampleRate; this.closes = 0; }
    async resume() {}
    createMediaStreamSource() { return source; }
    createScriptProcessor() { return processor; }
    createGain() { return mute; }
    close() { this.closes++; return Promise.resolve(); }
  }
  const recorder = new DictationRecorder({
    mediaDevices: { async getUserMedia() { microphoneRequests++; return stream; } },
    AudioContextImpl,
    onLimit,
  });
  let queuedAudio;
  return {
    recorder, tracks, source, processor, mute,
    get context() { return context; },
    async start() {
      await recorder.start();
      assert.equal(microphoneRequests, 1);
      queuedAudio = processor.onaudioprocess;
      assert.equal(typeof queuedAudio, 'function');
    },
    // Retain the original callback to also simulate audio already queued at teardown.
    deliver(input) { queuedAudio({ inputBuffer: { getChannelData: () => input } }); },
    assertReleased() {
      assert.deepEqual(tracks.map(track => track.stops), [1, 1], 'all microphone tracks stop');
      for (const [name, audioNode] of Object.entries({ source, processor, mute })) {
        assert.ok(audioNode.disconnects >= 1, name + ' is disconnected');
      }
      assert.ok(context.closes >= 1, 'audio context is closed');
      assert.equal(processor.onaudioprocess, null, 'live audio handler is removed');
    },
  };
}

function fillToOneSampleBeforeLimit(capture, sampleRate) {
  const inputSamples = (sampleLimit - 1) * (sampleRate / outputRate);
  const block = new Float32Array(4096).fill(0.25);
  let remaining = inputSamples;
  while (remaining >= block.length) { capture.deliver(block); remaining -= block.length; }
  if (remaining) capture.deliver(block.subarray(0, remaining));
  assert.equal(capture.recorder.samples, sampleLimit - 1);
}

function reachLimit(capture, sampleRate) {
  fillToOneSampleBeforeLimit(capture, sampleRate);
  // Cross the boundary with a normal audio block; its excess must be dropped.
  capture.deliver(new Float32Array(4096).fill(0.75));
  assert.equal(capture.recorder.samples, sampleLimit);
}

function assertFullClip(encoded) {
  const wav = Buffer.from(encoded, 'base64');
  assert.equal(wav.length, 44 + sampleLimit * 2);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(4), wav.length - 8);
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.toString('ascii', 12, 16), 'fmt ');
  assert.equal(wav.readUInt32LE(16), 16);
  assert.equal(wav.readUInt16LE(20), 1, 'PCM');
  assert.equal(wav.readUInt16LE(22), 1, 'mono');
  assert.equal(wav.readUInt32LE(24), outputRate);
  assert.equal(wav.readUInt32LE(28), outputRate * 2);
  assert.equal(wav.readUInt16LE(32), 2);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.toString('ascii', 36, 40), 'data');
  assert.equal(wav.readUInt32LE(40), sampleLimit * 2);
  assert.equal(wav.readInt16LE(44), 8192, 'retains beginning of clip');
  assert.equal(wav.readInt16LE(wav.length - 4), 8192, 'retains audio before cutoff');
  assert.equal(wav.readInt16LE(wav.length - 2), 24575, 'retains final allowed sample');
}

for (const sampleRate of [16_000, 48_000]) {
  test('two-minute cutoff releases input before one notification and retains a bounded WAV at ' + sampleRate + ' Hz', async () => {
    let notifications = 0;
    const capture = captureFixture(sampleRate, () => {
      notifications++;
      capture.assertReleased();
      assert.deepEqual(capture.tracks.map(track => track.stops), [1, 1]);
      for (const audioNode of [capture.source, capture.processor, capture.mute]) assert.equal(audioNode.disconnects, 1);
      assert.equal(capture.context.closes, 1);
      assert.equal(capture.recorder.samples, sampleLimit);
    });
    await capture.start();
    fillToOneSampleBeforeLimit(capture, sampleRate);
    assert.equal(notifications, 0);
    assert.deepEqual(capture.tracks.map(track => track.stops), [0, 0]);
    assert.equal(capture.context.closes, 0);
    capture.deliver(new Float32Array(4096).fill(0.75));
    assert.equal(notifications, 1);
    const chunksAtLimit = capture.recorder.chunks.length;
    capture.deliver(new Float32Array(4096).fill(-1));
    capture.recorder.append(new Float32Array(4096).fill(-1), sampleRate);
    assert.equal(notifications, 1, 'late audio cannot notify again');
    assert.equal(capture.recorder.samples, sampleLimit, 'late audio cannot extend clip');
    assert.equal(capture.recorder.chunks.length, chunksAtLimit);
    assertFullClip(capture.recorder.finish());
    assert.equal(capture.recorder.samples, 0);
    assert.deepEqual(capture.recorder.chunks, []);
    assert.throws(() => capture.recorder.finish(), /cancelled/);
  });
}

function sessionFixture() {
  const calls = [], drafts = [], states = [];
  let capture, completeTranscription;
  const session = new VoiceSession({
    current: () => ({ conversationId: 'cutoff-chat', projectId: 'cutoff-project', settings: { dictationEngine: 'whisper' } }),
    update: value => states.push(value),
    draft: text => drafts.push(text),
    send: () => assert.fail('finite dictation must never send a message'),
    capture: ({ onLimit }) => {
      capture = captureFixture(48_000, onLimit);
      return { start: () => capture.start(), finish: () => capture.recorder.finish(), cancel: () => capture.recorder.cancel() };
    },
    invoke: async (method, payload) => {
      calls.push({ method, payload });
      if (method === 'voice.listen') return { sessionId: 'cutoff-session', capture: true, language: 'en' };
      if (method === 'voice.local.transcribe') return new Promise(resolve => { completeTranscription = resolve; });
      assert.equal(method, 'voice.stop');
      return {};
    },
  });
  return { session, calls, drafts, states, get capture() { return capture; }, complete: text => completeTranscription({ text }) };
}

test('cutoff never auto-transcribes; explicit Transcribe consumes the retained clip once', async () => {
  const f = sessionFixture();
  await f.session.start('dictation');
  reachLimit(f.capture, 48_000);
  f.capture.assertReleased();
  assert.equal(f.session.phase, 'listening');
  assert.match(f.states.at(-1).hint, /limit reached.*Transcribe recording or Stop/);
  assert.equal(f.calls.filter(call => call.method === 'voice.local.transcribe').length, 0);
  assert.deepEqual(f.drafts, []);
  const finishing = f.session.finishDictation();
  await f.session.finishDictation();
  assert.equal(f.session.phase, 'transcribing');
  const requests = f.calls.filter(call => call.method === 'voice.local.transcribe');
  assert.equal(requests.length, 1);
  const { wav, ...scope } = requests[0].payload;
  assert.deepEqual(scope, { sessionId: 'cutoff-session', conversationId: 'cutoff-chat', projectId: 'cutoff-project' });
  assertFullClip(wav);
  assert.deepEqual(f.drafts, [], 'no draft until transcription completes');
  f.complete('Synthetic cutoff transcript.');
  await finishing;
  assert.deepEqual(f.drafts, ['Synthetic cutoff transcript.']);
  assert.equal(f.session.phase, 'idle');
  assert.equal(f.session.mode, '');
  assert.deepEqual(f.calls.at(-1), { method: 'voice.stop', payload: { sessionId: 'cutoff-session' } });
  await f.session.finishDictation();
  assert.equal(f.calls.filter(call => call.method === 'voice.local.transcribe').length, 1);
});

test('Stop at cutoff discards the retained clip and cannot later transcribe or send it', async () => {
  const f = sessionFixture();
  await f.session.start('dictation');
  reachLimit(f.capture, 48_000);
  f.capture.assertReleased();
  await f.session.stop();
  assert.equal(f.capture.recorder.samples, 0);
  assert.deepEqual(f.capture.recorder.chunks, []);
  assert.throws(() => f.capture.recorder.finish(), /cancelled/);
  f.capture.deliver(new Float32Array(4096).fill(-1));
  await f.session.finishDictation();
  assert.equal(f.session.phase, 'idle');
  assert.equal(f.session.mode, '');
  assert.equal(f.calls.filter(call => call.method === 'voice.local.transcribe').length, 0);
  assert.deepEqual(f.drafts, []);
  assert.deepEqual(f.calls.at(-1), { method: 'voice.stop', payload: { sessionId: 'cutoff-session' } });
});
