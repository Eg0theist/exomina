import assert from 'node:assert/strict';
import {readFile, mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {DictationRecorder} from '../../src/dictation-recorder.js';
import {normalizeVoice} from '../../desktop/voice-settings.mjs';

const baseline = process.env.EXOMINA_DICTATION_RETRY_BASELINE === '1';
const sourceUrl = new URL(baseline ? '../../.rnd-evidence/dictation-retry/before/voice-session.js' : '../../src/voice-session.js', import.meta.url);
const source = await readFile(sourceUrl, 'utf8');
const moduleUrl = baseline ? 'data:text/javascript;base64,' + Buffer.from(source
  .replace("'../desktop/voice-settings.mjs'", JSON.stringify(new URL('../../desktop/voice-settings.mjs', import.meta.url).href))
  .replace("'../desktop/dictation.mjs'", JSON.stringify(new URL('../../desktop/dictation.mjs', import.meta.url).href))
  .replace("'./dictation-recorder.js'", JSON.stringify(new URL('../../src/dictation-recorder.js', import.meta.url).href))).toString('base64') : sourceUrl.href;
export const {VoiceSession} = await import(moduleUrl);
const backendUrl = new URL(baseline ? '../../.rnd-evidence/dictation-retry/before/dictation-local.mjs' : '../../desktop/dictation-local.mjs', import.meta.url);
const backendSource = await readFile(backendUrl, 'utf8');
const backendModule = baseline ? 'data:text/javascript;base64,' + Buffer.from(backendSource.replace("'./disk-guard.mjs'", JSON.stringify(new URL('../../desktop/disk-guard.mjs', import.meta.url).href))).toString('base64') : backendUrl.href;
export const {LocalDictation} = await import(backendModule);
export const controls = await readFile(new URL(baseline ? '../../.rnd-evidence/dictation-retry/before/VoiceControls.jsx' : '../../src/VoiceControls.jsx', import.meta.url), 'utf8');
const main = await readFile(new URL('../../desktop/main.mjs', import.meta.url), 'utf8');
const from = main.indexOf("    case 'voice.local.transcribe':"), to = main.indexOf("    case 'voice.speak':", from);
const stopFrom = main.indexOf("    case 'voice.stop':"), stopTo = main.indexOf("    case 'voice.realtime.voices':", stopFrom);
assert.ok(from > 0 && to > from && stopFrom > 0 && stopTo > stopFrom, 'actual local voice dispatch found');
export const tick = () => new Promise(resolve => setImmediate(resolve));
export async function until(condition) {
  for (let n = 0; n < 1000; n++) { if (condition()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.fail('synthetic operation did not reach its checkpoint');
}
export function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
}
const copy = value => JSON.parse(JSON.stringify(value));

export async function dictationFixture(t, {outcomes = [], text = 'Existing typed text', samples = 4096} = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'exomina-dictation-retry-'));
  const calls = [], states = [], drafts = [], children = [], captures = [], events = [];
  const current = {conversationId: 'recording-chat', projectId: 'recording-project', page: 'chat', settings: {dictationEngine: 'whisper', language: 'de-DE'}};
  const f = {root, calls, states, drafts, children, captures, events, current, text, samples, outcomes: [...outcomes], verify: async () => {}, listenFailure: null, stopFailure: false};
  let session;
  const service = new LocalDictation({
    root, platform: 'win32', arch: 'x64', verifyImpl: () => f.verify(),
    emit: event => { events.push(copy(event)); session?.receive(event); },
    spawnImpl() {
      const child = new EventEmitter();
      child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stops = 0;
      child.finish = (outcome = {}) => {
        if (child.exited) return;
        child.exited = true;
        if (outcome.text) child.stdout.write(outcome.text);
        child.emit('close', outcome.failure ? 1 : 0);
      };
      child.kill = () => { child.stops++; queueMicrotask(() => child.finish({failure: true})); return true; };
      children.push(child);
      const outcome = f.outcomes.shift() || {text: 'Recovered synthetic phrase.'};
      if (!outcome.hold) setImmediate(() => child.finish(outcome));
      return child;
    },
  });
  const dispatch = {
    normalizeVoice, voiceLocked: false, store: {state: {settings: {voice: current.settings}}},
    window: {isVisible: () => !f.hidden, isMinimized: () => false},
    clientScoped: id => id === 'client-chat', clientScopes: {binding: (_kind, id) => id === 'client-project'},
    voice: {stop: () => ({stopped: false}), start: () => assert.fail('device speech not used')},
    realtimeVoice: {stop: async () => {}},
    openAiLiveVoice: {stop: async () => {}}, geminiLiveVoice: {stop: async () => {}}, antigravityVoice: {stop: async () => {}}, localDictation: service,
  };
  vm.createContext(dispatch);
  vm.runInContext('async function invoke(method,payload={}){switch(method){' + main.slice(from, to) + main.slice(stopFrom, stopTo) + 'default:throw Error("Unexpected method: "+method);}}', dispatch);
  session = new VoiceSession({
    invoke: async (method, payload) => {
      calls.push({method, payload: copy(payload)});
      if (method === 'voice.listen' && f.listenFailure) { const error = f.listenFailure; f.listenFailure = null; throw error; }
      if (method === 'voice.stop' && f.stopFailure) throw Error('Synthetic stop rejection');
      const result = await dispatch.invoke(method, payload);
      if (method === 'voice.listen' && f.nextListenReturn) {
        const gate = f.nextListenReturn; f.nextListenReturn = null;
        gate.entered.resolve(result); await gate.release.promise;
      }
      return result;
    },
    current: () => current, update: value => states.push(copy(value)),
    draft: value => { drafts.push(value); f.text += '\n' + value; return {id: 'receipt'}; },
    send: () => assert.fail('finite dictation never sends messages'),
    capture: options => {
      const track = new EventTarget(); track.readyState = 'live'; track.stops = 0;
      track.stop = () => { track.readyState = 'ended'; track.stops++; };
      const capture = {track, requests: 0, closes: 0};
      class AudioContextImpl {
        constructor() { this.sampleRate = 16000; this.destination = {}; }
        async resume() {}
        createMediaStreamSource() { return {connect() {}, disconnect() {}}; }
        createScriptProcessor() { return {connect() {}, disconnect() {}}; }
        createGain() { return {gain: {value: 1}, connect() {}, disconnect() {}}; }
        async close() { capture.closes++; }
      }
      capture.recorder = new DictationRecorder({...options, AudioContextImpl, mediaDevices: {
        getUserMedia: async () => { capture.requests++; return {getTracks: () => [track]}; },
      }});
      captures.push(capture);
      return capture.recorder;
    },
  });
  Object.assign(f, {
    session, service, dispatch,
    async record() { await session.start('dictation'); captures.at(-1).recorder.append(new Float32Array(f.samples).fill(0.125), 16000); },
    transcriptions: () => calls.filter(call => call.method === 'voice.local.transcribe'),
    listens: () => calls.filter(call => call.method === 'voice.listen'),
    last: () => states.at(-1),
    retainedBytes: () => session.recording?.wav?.length || 0,
  });
  t.after(async () => {
    f.stopFailure = false;
    await session.stop({clear: true}); service.close(); await service.settled();
    await rm(root, {recursive: true, force: true});
  });
  return f;
}

export function recoveryToolbar(state) {
  const start = controls.indexOf('if (voice.active) return');
  const toolbar = controls.slice(start, controls.indexOf('  return <div className="voice-controls"', start));
  const retry = toolbar.match(/\{([^{}]+)&&<button[^>]+onClick=\{voice.finishDictation\}>Retry transcription<\/button>/);
  const discard = toolbar.match(/aria-label=\{([^{}]+)\} onClick=\{voice.stop\}/);
  const label = toolbar.match(/<span>\{([^{}]+)\}<\/span>/);
  const context = vm.createContext({voice: {...state, active: !!state.mode}});
  return {
    retry: !!retry && !!vm.runInContext(retry[1], context),
    stopLabel: discard ? vm.runInContext(discard[1], context) : 'Stop voice',
    label: label ? vm.runInContext(label[1], context) : '',
  };
}
