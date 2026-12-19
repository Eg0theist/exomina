import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { DictationRecorder } from '../src/dictation-recorder.js';
import { VoiceSession } from '../src/voice-session.js';

// Execute actual label and action-visibility expressions. This is not a rendered/React test.
const controls = await readFile(new URL('../src/VoiceControls.jsx', import.meta.url), 'utf8');
const toolbarStart = controls.indexOf('if (voice.active) return');
const toolbar = controls.slice(toolbarStart, controls.indexOf('  return <div className="voice-controls"', toolbarStart));
const label = toolbar.match(/<span>\{([^{}]+)\}<\/span>/)?.[1];
const transcribeVisible = toolbar.match(/\{([^{}]+)&&<button[^>]+onClick=\{voice.finishDictation\}/)?.[1];
assert.ok(label && transcribeVisible, 'actual toolbar expressions located');
function toolbarState(voice) {
  const context = vm.createContext({ voice });
  return { label: vm.runInContext(label, context), transcribe: !!vm.runInContext(transcribeVisible, context) };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

// Synthetic browser boundaries. stop() intentionally does not fire ended, as in browsers.
function captureFixture({ options = {}, delayedMicrophone = false, delayedResume = false, initiallyEnded = false } = {}) {
  const events = [], microphone = deferred(), resuming = deferred(), resume = deferred();
  let context, queuedAudio, requests = 0;
  const endCallbacks = [];
  const tracks = [0, 1].map(index => {
    const track = new EventTarget();
    track.readyState = initiallyEnded ? 'ended' : 'live';
    track.stops = 0;
    const add = track.addEventListener.bind(track), remove = track.removeEventListener.bind(track);
    track.addEventListener = (type, callback, config) => { if (type === 'ended') endCallbacks.push(callback); add(type, callback, config); };
    track.removeEventListener = (type, callback, config) => { events.push('remove:' + index); remove(type, callback, config); };
    track.stop = () => { track.stops++; track.readyState = 'ended'; events.push('stop:' + index); };
    track.end = () => { track.readyState = 'ended'; track.dispatchEvent(new Event('ended')); track.onended?.(); };
    return track;
  });
  const stream = { getTracks: () => tracks };
  const nodes = Array.from({ length: 3 }, (_, index) => ({
    connects: 0, disconnects: 0,
    connect() { this.connects++; },
    disconnect() { this.disconnects++; events.push('disconnect:' + index); },
  }));
  nodes[2].gain = { value: 1 };
  class AudioContextImpl {
    constructor() { context = this; this.sampleRate = 16000; this.closes = 0; this.destination = {}; }
    async resume() { resuming.resolve(); if (delayedResume) await resume.promise; }
    createMediaStreamSource() { return nodes[0]; }
    createScriptProcessor() { return nodes[1]; }
    createGain() { return nodes[2]; }
    close() { this.closes++; events.push('close'); return Promise.resolve(); }
  }
  const recorder = new DictationRecorder({
    ...options,
    mediaDevices: { getUserMedia: async () => { requests++; return delayedMicrophone ? microphone.promise : stream; } },
    AudioContextImpl,
  });
  return {
    recorder, tracks, nodes, events, resuming: resuming.promise,
    get context() { return context; },
    get requests() { return requests; },
    releaseMicrophone() { microphone.resolve(stream); },
    releaseResume() { resume.resolve(); },
    rejectResume() { resume.reject(Error('Synthetic resume failed after close')); },
    async start() { await recorder.start(); queuedAudio = nodes[1].onaudioprocess; },
    deliver(samples = 4096, value = 0.25) {
      (queuedAudio || nodes[1].onaudioprocess)?.({ inputBuffer: { getChannelData: () => new Float32Array(samples).fill(value) } });
    },
    queuedEnd() { for (const callback of endCallbacks) callback(new Event('ended')); },
    assertReleased() {
      assert.deepEqual(tracks.map(track => track.stops), [1, 1], 'all microphone tracks released exactly once');
      assert.equal(context?.closes || 0, context ? 1 : 0, 'context closed exactly once if acquired');
      for (const node of nodes) assert.equal(node.disconnects, node.connects ? 1 : 0, 'each acquired connected node released once');
      assert.equal(nodes[1].onaudioprocess ?? null, null);
    },
  };
}

function sessionFixture(captureOptions = {}) {
  const calls = [], states = [], drafts = [], captures = [], transcription = deferred();
  const current = { conversationId: 'capture-chat', projectId: 'capture-project', settings: { dictationEngine: 'whisper' } };
  let sequence = 0;
  const session = new VoiceSession({
    current: () => current,
    update: value => states.push(value),
    draft: text => drafts.push(text),
    send: () => assert.fail('finite dictation must never send a message'),
    capture: options => {
      const capture = captureFixture({ ...captureOptions, options });
      captures.push(capture);
      return capture.recorder;
    },
    invoke: async (method, payload) => {
      calls.push({ method, payload });
      if (method === 'voice.listen') return { sessionId: 'capture-' + ++sequence, capture: true, language: 'en' };
      if (method === 'voice.local.transcribe') return transcription.promise;
      assert.equal(method, 'voice.stop');
      return {};
    },
  });
  return {
    session, calls, states, drafts, current, captures,
    get capture() { return captures.at(-1); },
    complete(text = 'Retained synthetic phrase.') { transcription.resolve({ text }); },
    transcriptions() { return calls.filter(call => call.method === 'voice.local.transcribe'); },
  };
}

function assertClip(encoded, samples = 4096) {
  const wav = Buffer.from(encoded, 'base64');
  assert.equal(wav.length, 44 + samples * 2);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.readUInt32LE(40), samples * 2);
  for (let offset = 44; offset < wav.length; offset += 2) assert.equal(wav.readInt16LE(offset), 8192);
}

test('unexpected track end releases capture before notifying and retains exactly the audio already captured', async () => {
  const notices = [];
  let f;
  f = captureFixture({ options: { onInterrupted: value => { f.assertReleased(); notices.push(value); } } });
  await f.start(); f.deliver();
  f.tracks[0].end();
  f.assertReleased();
  assert.deepEqual(notices, [{ hasAudio: true }]);
  f.deliver(4096, -1);
  f.recorder.append(new Float32Array(4096).fill(-1), 16000);
  assert.equal(f.recorder.samples, 4096, 'late callbacks cannot extend a stopped capture');
  f.tracks[1].end(); f.queuedEnd();
  assert.equal(notices.length, 1, 'one interruption despite multiple ended events');
  assertClip(f.recorder.finish());
  f.recorder.cancel();
  f.assertReleased();
});

for (const samples of [0, 1599, 1600]) {
  test('interruption reports usable audio accurately at ' + samples + ' samples', async () => {
    const notices = [], f = captureFixture({ options: { onInterrupted: value => notices.push(value) } });
    await f.start(); f.deliver(samples);
    f.tracks[0].end();
    f.assertReleased();
    assert.deepEqual(notices, [{ hasAudio: samples >= 1600 }]);
    f.recorder.cancel();
  });
}

test('intentional finish and cancel release once without an interruption notification', async () => {
  for (const action of ['finish', 'cancel']) {
    let notices = 0;
    const f = captureFixture({ options: { onInterrupted: () => notices++ } });
    await f.start(); f.deliver();
    f.recorder[action]();
    f.tracks[0].end(); f.queuedEnd(); f.recorder.cancel(); f.recorder.release();
    assert.equal(notices, 0);
    f.assertReleased();
  }
});

test('an already ended input fails startup before connecting an audio graph', async () => {
  const f = captureFixture({ initiallyEnded: true });
  await assert.rejects(f.start(), /microphone.*stopped/i);
  f.assertReleased();
  assert.equal(f.nodes.some(node => node.connects), false);
});

test('track end during context resume cannot later announce an active recording', async () => {
  const f = sessionFixture({ delayedResume: true });
  const starting = f.session.start('dictation');
  // The capture factory is reached after the initial host stop/listen microtasks.
  while (!f.capture) await Promise.resolve();
  await f.capture.resuming;
  f.capture.tracks[0].end();
  f.capture.releaseResume();
  await starting;
  assert.equal(f.session.phase, 'error');
  assert.match(f.states.at(-1).error, /microphone.*stopped/i);
  assert.equal(f.states.some(state => state.phase === 'listening'), false);
  assert.equal(f.capture.nodes.some(node => node.connects), false);
  f.capture.assertReleased();
  assert.equal(f.transcriptions().length, 0);
});

test('Stop while microphone permission is pending releases the late stream and does not start audio', async () => {
  const f = captureFixture({ delayedMicrophone: true });
  const starting = f.start();
  f.recorder.cancel(); f.releaseMicrophone();
  await assert.rejects(starting, /cancelled/i);
  f.tracks[0].end(); f.queuedEnd();
  f.assertReleased();
  assert.equal(f.nodes.some(node => node.connects), false);
});

test('usable interrupted dictation stays explicit and scoped, and transcribes its original clip only once', async () => {
  const f = sessionFixture();
  await f.session.start('dictation'); f.capture.deliver();
  f.capture.tracks[0].end();
  assert.equal(f.session.phase, 'listening');
  assert.equal(f.states.at(-1).captureStopped, true);
  assert.match(f.states.at(-1).hint, /microphone.*stopped.*Transcribe recording.*Stop/i);
  f.capture.assertReleased();
  assert.equal(f.transcriptions().length, 0);
  assert.deepEqual(f.drafts, []);
  const finishing = f.session.finishDictation();
  await f.session.finishDictation();
  f.capture.queuedEnd();
  assert.equal(f.session.phase, 'transcribing');
  assert.deepEqual(toolbarState(f.states.at(-1)), { label: 'Transcribing', transcribe: false });
  assert.equal(f.transcriptions().length, 1);
  const { wav, ...scope } = f.transcriptions()[0].payload;
  assertClip(wav);
  assert.deepEqual(scope, { sessionId: 'capture-1', conversationId: 'capture-chat', projectId: 'capture-project' });
  f.complete(); await finishing;
  assert.deepEqual(f.drafts, ['Retained synthetic phrase.']);
  assert.equal(f.session.phase, 'idle');
  assert.equal(f.states.at(-1).captureStopped, false);
  f.capture.assertReleased();
});

for (const samples of [0, 1599]) {
  test('input ending after ' + samples + ' samples offers a clear restart instead of unusable audio', async () => {
    const f = sessionFixture();
    await f.session.start('dictation'); f.capture.deliver(samples);
    f.capture.tracks[0].end();
    assert.equal(f.session.phase, 'error');
    assert.equal(f.session.mode, '');
    assert.match(f.states.at(-1).error, /microphone.*stopped.*Start dictation again/i);
    assert.equal(f.states.at(-1).recording, false);
    assert.equal(f.capture.recorder.samples, 0);
    f.capture.assertReleased();
    await f.session.finishDictation();
    assert.equal(f.transcriptions().length, 0);
    assert.deepEqual(f.drafts, []);
  });
}

for (const action of ['stop', 'chat', 'project', 'page', 'reset']) {
  test(action + ' discards interrupted audio and cannot later transcribe it', async () => {
    const f = sessionFixture();
    await f.session.start('dictation'); f.capture.deliver(); f.capture.tracks[0].end();
    if (action === 'stop') await f.session.stop();
    else if (action === 'reset') f.session.receive({ type: 'voice.reset' });
    else f.session.scopeChanged(action === 'chat' ? 'other-chat' : 'capture-chat', action === 'page' ? 'settings' : 'chat', action === 'project' ? 'other-project' : 'capture-project');
    f.capture.queuedEnd(); f.capture.deliver();
    await f.session.finishDictation();
    assert.equal(f.session.phase, 'idle');
    assert.equal(f.session.mode, '');
    assert.equal(f.capture.recorder.samples, 0);
    assert.deepEqual(f.capture.recorder.chunks, []);
    assert.equal(f.transcriptions().length, 0);
    assert.deepEqual(f.drafts, []);
    f.capture.assertReleased();
  });
}

test('late ended callbacks from a replaced capture cannot change or release its successor', async () => {
  const f = sessionFixture();
  await f.session.start('dictation'); const old = f.capture;
  old.deliver(); old.tracks[0].end();
  await f.session.start('dictation');
  const latest = f.states.at(-1);
  old.queuedEnd();
  assert.equal(f.session.phase, 'listening');
  assert.equal(f.session.sessionId, 'capture-2');
  assert.equal(f.states.at(-1), latest);
  assert.equal(f.capture.context.closes, 0);
  assert.deepEqual(f.capture.tracks.map(track => track.stops), [0, 0]);
  assert.equal(latest.captureStopped, false);
  await f.session.stop();
});

test('navigation during interrupted-clip transcription cannot insert a late result', async () => {
  const f = sessionFixture();
  await f.session.start('dictation'); f.capture.deliver(); f.capture.tracks[0].end();
  const finishing = f.session.finishDictation();
  f.current.conversationId = 'another-chat';
  f.session.scopeChanged('another-chat', 'chat', 'capture-project');
  f.complete(); await finishing;
  assert.deepEqual(f.drafts, []);
  assert.equal(f.session.phase, 'idle');
  assert.equal(f.transcriptions().length, 1);
});

test('an interruption before start settles keeps its recovery hint instead of announcing live capture', async () => {
  const f = sessionFixture(), createCapture = f.session.capture;
  f.session.capture = options => {
    const recorder = createCapture(options), start = recorder.start.bind(recorder);
    recorder.start = async () => {
      await start();
      f.capture.deliver(); f.capture.tracks[0].end();
    };
    return recorder;
  };
  await f.session.start('dictation');
  assert.equal(f.states.at(-1).captureStopped, true);
  assert.match(f.states.at(-1).hint, /microphone.*stopped.*Transcribe recording/i);
  assert.doesNotMatch(f.states.at(-1).hint, /Recording locally/);
  assert.equal(f.transcriptions().length, 0);
  await f.session.stop();
});

test('cutoff before start settles keeps its limit instructions', async () => {
  const f = sessionFixture(), createCapture = f.session.capture;
  f.session.capture = options => {
    const recorder = createCapture(options), start = recorder.start.bind(recorder);
    recorder.start = async () => { await start(); recorder.append(new Float32Array(1_920_000), 16000); };
    return recorder;
  };
  await f.session.start('dictation');
  assert.equal(f.states.at(-1).captureStopped, true);
  assert.match(f.states.at(-1).hint, /limit reached.*Transcribe recording/);
  assert.equal(f.transcriptions().length, 0);
  await f.session.stop();
});

test('end during pending resume followed by rejection cannot resurrect or renotify the session', async () => {
  const f = sessionFixture({ delayedResume: true }), starting = f.session.start('dictation');
  while (!f.capture) await Promise.resolve();
  await f.capture.resuming;
  f.capture.tracks[0].end();
  const last = f.states.at(-1), count = f.states.length;
  f.capture.rejectResume(); await starting;
  f.capture.queuedEnd();
  assert.equal(f.session.phase, 'error');
  assert.equal(f.states.at(-1), last);
  assert.equal(f.states.length, count);
  f.capture.assertReleased();
  assert.equal(f.transcriptions().length, 0);
});

test('a late microphone stream after replacement releases its old tracks without touching the new capture', async () => {
  const f = sessionFixture({ delayedMicrophone: true }), first = f.session.start('dictation');
  while (f.captures.length < 1) await Promise.resolve();
  const old = f.capture, second = f.session.start('dictation');
  while (f.captures.length < 2) await Promise.resolve();
  const next = f.capture;
  next.releaseMicrophone(); await second;
  const latest = f.states.at(-1);
  old.releaseMicrophone(); await first;
  old.tracks[0].end(); old.queuedEnd();
  old.assertReleased();
  assert.equal(f.states.at(-1), latest);
  assert.equal(f.session.sessionId, 'capture-2');
  assert.equal(next.context.closes, 0);
  assert.deepEqual(next.tracks.map(track => track.stops), [0, 0]);
  await f.session.stop();
  next.assertReleased();
});

test('actual toolbar says Recording stopped for retained audio while keeping explicit Transcribe available', () => {
  assert.deepEqual(toolbarState({ mode: 'dictation', phase: 'listening', recording: true, captureStopped: true }), { label: 'Recording stopped', transcribe: true });
  assert.deepEqual(toolbarState({ mode: 'dictation', phase: 'listening', recording: true, captureStopped: false }), { label: 'Listening', transcribe: true });
  assert.deepEqual(toolbarState({ mode: 'dictation', phase: 'transcribing', recording: false }), { label: 'Transcribing', transcribe: false });
  assert.deepEqual(toolbarState({ mode: 'conversation', phase: 'listening' }), { label: 'Listening', transcribe: false });
});

test('existing two-minute limit also identifies the released microphone as stopped', async () => {
  const f = sessionFixture();
  await f.session.start('dictation');
  f.capture.recorder.append(new Float32Array(1_920_000), 16000);
  assert.equal(f.states.at(-1).captureStopped, true);
  assert.equal(toolbarState(f.states.at(-1)).label, 'Recording stopped');
  f.capture.assertReleased();
  assert.equal(f.transcriptions().length, 0);
  await f.session.stop();
});
