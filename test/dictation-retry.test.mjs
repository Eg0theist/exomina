import test from 'node:test';
import assert from 'node:assert/strict';
import {readdir} from 'node:fs/promises';
import {dictationFixture, recoveryToolbar, until, deferred, tick, controls} from './support/dictation-retry-fixture.mjs';

function assertRetry(f) {
  assert.equal(f.session.mode, 'dictation');
  assert.equal(f.session.phase, 'retry');
  assert.ok(f.retainedBytes() > 0, 'one bounded clip remains available');
  assert.equal(f.last().recording, false, 'microphone is off');
  assert.deepEqual(recoveryToolbar(f.last()), {retry: true, stopLabel: 'Discard recording', label: 'Recording kept'});
  assert.match(f.last().error, /retry transcription.*discard/i);
  assert.equal(f.captures[0].track.stops, 1);
  assert.equal(f.captures[0].closes, 1);
}
async function failed(t, options = {}) {
  const f = await dictationFixture(t, {outcomes: [{failure: true}, {text: 'Recovered synthetic phrase.'}], ...options});
  await f.record(); await f.session.finishDictation();
  return f;
}

test('a real recognizer failure keeps the exact finite clip for one explicit fresh-session retry', async t => {
  const f = await failed(t);
  assertRetry(f);
  assert.deepEqual(await readdir(f.root), [], 'real backend removed temporary audio');
  const first = f.transcriptions()[0].payload;
  const wav = Buffer.from(first.wav, 'base64');
  assert.equal(wav.length, 44 + 4096 * 2);
  assert.equal(wav.readUInt32LE(24), 16000);
  for (let at = 44; at < wav.length; at += 2) assert.equal(wav.readInt16LE(at), 4096);
  assert.equal(f.retainedBytes(), first.wav.length);
  assert.deepEqual(f.drafts, []);
  assert.equal(f.service.mediaAllowed(), false);
  await tick(); await tick();
  assert.equal(f.transcriptions().length, 1, 'no automatic retry');
  f.text += '\nNewer typed edit';
  f.current.settings.language = 'en-US';
  await f.session.finishDictation();
  assert.equal(f.transcriptions().length, 2);
  const second = f.transcriptions()[1].payload;
  assert.equal(second.wav, first.wav, 'retry uses original bytes');
  assert.notEqual(second.sessionId, first.sessionId, 'one-shot backend session replaced');
  assert.equal(f.listens()[1].payload.language, 'de', 'original host language retained');
  assert.equal(f.listens()[1].payload.engine, 'whisper');
  assert.equal(second.conversationId, first.conversationId);
  assert.equal(second.projectId, first.projectId);
  assert.deepEqual(f.drafts, ['Recovered synthetic phrase.']);
  assert.equal(f.text, 'Existing typed text\nNewer typed edit\nRecovered synthetic phrase.');
  assert.equal(f.captures.length, 1, 'retry never creates another recorder');
  assert.equal(f.captures[0].requests, 1, 'retry never reopens the microphone');
  assert.equal(f.session.phase, 'idle');
  assert.equal(f.retainedBytes(), 0);
  assert.equal(f.service.active, null);
  assert.deepEqual(await readdir(f.root), []);
  await f.session.finishDictation();
  assert.equal(f.transcriptions().length, 2, 'success cannot be appended again');
});

for (const text of ['', ' \n\t ']) {
  test('an empty transcript remains recoverable: ' + JSON.stringify(text), async t => {
    const f = await failed(t, {outcomes: [{text}, {text: 'Speech recovered.'}]});
    assertRetry(f); assert.match(f.last().error, /no speech/i);
    assert.deepEqual(f.drafts, []);
    await f.session.finishDictation();
    assert.deepEqual(f.drafts, ['Speech recovered.']);
    assert.equal(f.retainedBytes(), 0);
  });
}

test('repeated recognizer failures keep one clip and exclude overlapping explicit retries', async t => {
  const f = await failed(t, {outcomes: [{failure: true}, {hold: true}, {failure: true}, {text: 'Final phrase.'}]});
  assertRetry(f); const clip = f.session.recording;
  const retry = f.session.finishDictation();
  await f.session.finishDictation(); await f.session.finishDictation();
  await until(() => f.children.length === 2);
  assert.equal(f.last().phase, 'transcribing');
  assert.equal(recoveryToolbar(f.last()).retry, false);
  f.children[1].finish({failure: true}); await retry;
  assertRetry(f); assert.equal(f.session.recording, clip);
  await f.session.finishDictation(); assertRetry(f);
  assert.equal(f.session.recording, clip);
  await f.session.finishDictation();
  assert.deepEqual(f.drafts, ['Final phrase.']);
  assert.equal(f.children.length, 4);
  assert.equal(new Set(f.transcriptions().map(row => row.payload.sessionId)).size, 4);
  assert.equal(new Set(f.transcriptions().map(row => row.payload.wav)).size, 1);
  assert.equal(f.captures.length, 1);
  assert.equal(f.retainedBytes(), 0);
});

test('failed rearming retains the clip and a later explicit retry can succeed', async t => {
  const f = await failed(t);
  assertRetry(f); const clip = f.session.recording;
  f.listenFailure = Error('Synthetic setup failed');
  await f.session.finishDictation();
  assertRetry(f);
  assert.match(f.last().error, /setup failed/);
  assert.equal(f.session.recording, clip);
  assert.equal(f.transcriptions().length, 1);
  await f.session.finishDictation();
  assert.deepEqual(f.drafts, ['Recovered synthetic phrase.']);
  assert.equal(f.captures.length, 1);
});

test('a failed targeted cleanup does not throw away the retained clip or stop a later session', async t => {
  const f = await dictationFixture(t, {outcomes: [{failure: true}, {text: 'After cleanup failure.'}]});
  await f.record(); f.stopFailure = true;
  await f.session.finishDictation(); assertRetry(f);
  assert.ok(f.service.active, 'synthetic stop fault left old host session');
  f.stopFailure = false;
  await f.session.finishDictation();
  assert.deepEqual(f.drafts, ['After cleanup failure.']);
  assert.equal(f.service.active, null);
});

test('successful draft insertion stays committed even if subsequent host Stop rejects', async t => {
  const f = await dictationFixture(t, {outcomes: [{text: 'One committed phrase.'}]});
  await f.record(); f.stopFailure = true;
  await f.session.finishDictation();
  assert.deepEqual(f.drafts, ['One committed phrase.']);
  assert.equal(f.retainedBytes(), 0);
  assert.equal(f.session.phase, 'idle');
  await f.session.finishDictation();
  assert.equal(f.transcriptions().length, 1);
  assert.deepEqual(f.drafts, ['One committed phrase.']);
});

test('a current host error retains the clip while the aborted attempt settles before retry', async t => {
  const f = await dictationFixture(t, {outcomes: [{hold: true}, {text: 'Recovered after host error.'}]});
  await f.record();
  const first = f.session.finishDictation();
  await until(() => f.children.length === 1);
  const old = f.transcriptions()[0].payload.sessionId;
  f.session.receive({type: 'voice.event', sessionId: old, event: {type: 'error', message: 'Synthetic host error'}});
  assertRetry(f);
  const retry = f.session.finishDictation();
  await first; await retry;
  assert.deepEqual(f.drafts, ['Recovered after host error.']);
  assert.equal(f.retainedBytes(), 0);
  assert.equal(f.captures.length, 1);
});

test('replacement during the first transcription waits for its complete temporary-file cleanup', async t => {
  const f = await dictationFixture(t, {outcomes: [{hold: true}]});
  await f.record();
  const first = f.session.finishDictation();
  await until(() => f.children.length === 1);
  await f.session.start('dictation'); await first;
  assert.equal(f.session.phase, 'listening');
  assert.equal(f.captures.length, 2);
  assert.deepEqual(f.drafts, []);
  assert.deepEqual(await readdir(f.root), []);
  assert.equal(f.service.mediaAllowed(), true, 'replacement owns its fresh host capture');
});

test('a refused rearm retains recovery while the actual main eligibility guard stays in effect', async t => {
  const f = await failed(t);
  assertRetry(f); f.hidden = true;
  await f.session.finishDictation();
  assertRetry(f); assert.match(f.last().error, /Open Exomina/);
  assert.equal(f.children.length, 1);
  f.hidden = false;
  await f.session.finishDictation();
  assert.deepEqual(f.drafts, ['Recovered synthetic phrase.']);
  assert.equal(f.captures.length, 1);
});

for (const action of ['discard', 'replacement']) {
  test(action + ' after host rearm but before its response reaches the renderer stops only the obsolete id', async t => {
    const f = await failed(t); assertRetry(f);
    const gate = {entered: deferred(), release: deferred()};
    f.nextListenReturn = gate;
    const retry = f.session.finishDictation();
    const armed = await gate.entered.promise;
    if (action === 'discard') await f.session.stop();
    else await f.session.start('dictation');
    const latest = f.last(), replacement = f.service.active?.sessionId;
    gate.release.resolve(); await retry;
    assert.equal(f.last(), latest);
    assert.equal(f.retainedBytes(), 0);
    assert.deepEqual(f.drafts, []);
    assert.equal(f.transcriptions().length, 1);
    assert.equal(f.calls.at(-1).method, 'voice.stop');
    assert.equal(f.calls.at(-1).payload.sessionId, armed.sessionId);
    assert.equal(f.service.active?.sessionId, replacement);
    if (action === 'replacement') assert.notEqual(replacement, armed.sessionId);
  });
}

for (const action of ['stop', 'chat', 'project', 'page', 'away-back', 'reset', 'replacement']) {
  test(action + ' releases the clip and old callbacks cannot resurrect it', async t => {
    const f = await failed(t);
    assertRetry(f);
    const old = f.transcriptions()[0].payload.sessionId;
    if (action === 'stop') await f.session.stop();
    else if (action === 'reset') f.session.receive({type: 'voice.reset'});
    else if (action === 'replacement') await f.session.start('dictation');
    else if (action === 'chat' || action === 'away-back') {
      f.current.conversationId = 'other'; f.session.scopeChanged('other', 'chat', f.current.projectId);
      if (action === 'away-back') { f.current.conversationId = 'recording-chat'; f.session.scopeChanged('recording-chat', 'chat', f.current.projectId); }
    } else if (action === 'project') { f.current.projectId = 'other'; f.session.scopeChanged(f.current.conversationId, 'chat', 'other'); }
    else f.session.scopeChanged(f.current.conversationId, 'settings', f.current.projectId);
    const state = f.last();
    f.session.receive({type: 'voice.event', sessionId: old, event: {type: 'error', message: 'Late old error'}});
    f.session.receive({type: 'voice.event', sessionId: old, event: {type: 'stopped'}});
    await tick();
    assert.equal(f.last(), state, 'stale events have no owner');
    assert.equal(f.retainedBytes(), 0);
    assert.deepEqual(f.drafts, []);
    if (action !== 'replacement') { await f.session.finishDictation(); assert.equal(f.transcriptions().length, 1); }
    else { assert.equal(f.session.phase, 'listening'); assert.equal(f.captures.length, 2); }
  });
}

for (const action of ['discard', 'navigate-away-back', 'reset', 'replacement']) {
  test(action + ' while retry is rearming stops its late host session by id', async t => {
    const f = await failed(t);
    assertRetry(f);
    const gate = deferred(), entered = deferred();
    f.verify = async () => { entered.resolve(); await gate.promise; };
    const retry = f.session.finishDictation();
    await entered.promise;
    if (action === 'discard') await f.session.stop();
    else if (action === 'reset') f.session.receive({type: 'voice.reset'});
    else if (action === 'navigate-away-back') {
      f.current.conversationId = 'other'; f.session.scopeChanged('other', 'chat', f.current.projectId);
      f.current.conversationId = 'recording-chat'; f.session.scopeChanged('recording-chat', 'chat', f.current.projectId);
    } else {
      f.verify = async () => {};
      await f.session.start('dictation');
    }
    const latest = f.last();
    gate.resolve(); await retry;
    assert.equal(f.last(), latest);
    assert.equal(f.retainedBytes(), 0);
    assert.deepEqual(f.drafts, []);
    assert.equal(f.transcriptions().length, 1);
    if (action !== 'replacement') assert.equal(f.service.active, null);
    else { assert.equal(f.session.phase, 'listening'); assert.equal(f.captures.length, 2); }
  });
}

for (const action of ['stop', 'page', 'reset', 'replacement']) {
  test(action + ' while retry transcribes prevents late text insertion', async t => {
    const f = await failed(t, {outcomes: [{failure: true}, {hold: true}]});
    assertRetry(f);
    const retry = f.session.finishDictation();
    await until(() => f.children.length === 2);
    const old = f.transcriptions()[1].payload.sessionId;
    if (action === 'stop') await f.session.stop();
    else if (action === 'page') f.session.scopeChanged(f.current.conversationId, 'settings', f.current.projectId);
    else if (action === 'reset') { f.session.receive({type: 'voice.reset'}); f.service.stop(old); }
    else await f.session.start('dictation');
    f.children[1].finish({text: 'Late obsolete text'});
    await retry;
    assert.equal(f.retainedBytes(), 0);
    assert.deepEqual(f.drafts, []);
    assert.notEqual(f.session.phase, 'retry');
    if (action === 'replacement') assert.equal(f.session.phase, 'listening');
  });
}

test('scope is rechecked before retry and before insertion without waiting for a navigation effect', async t => {
  for (const at of ['retry', 'insert']) {
    const f = await failed(t, {outcomes: [{failure: true}, {hold: true}]});
    assertRetry(f);
    let retry;
    if (at === 'insert') { retry = f.session.finishDictation(); await until(() => f.children.length === 2); }
    f.current.projectId = 'different-project';
    if (at === 'retry') await f.session.finishDictation();
    else { f.children[1].finish({text: 'Wrong project text'}); await retry; }
    assert.deepEqual(f.drafts, []);
    assert.equal(f.retainedBytes(), 0);
    assert.equal(f.session.phase, 'idle');
    assert.equal(f.transcriptions().length, at === 'retry' ? 1 : 2);
  }
});

for (const key of ['projectId', 'page']) {
  test(key + ' changed during host rearm is checked before transcribing without waiting for an effect', async t => {
    const f = await failed(t); assertRetry(f);
    const gate = {entered: deferred(), release: deferred()};
    f.nextListenReturn = gate;
    const retry = f.session.finishDictation();
    await gate.entered.promise;
    f.current[key] = key === 'page' ? 'settings' : 'other-project';
    gate.release.resolve(); await retry;
    assert.deepEqual(f.drafts, []);
    assert.equal(f.transcriptions().length, 1);
    assert.equal(f.retainedBytes(), 0);
    assert.equal(f.service.active, null);
    assert.equal(f.session.phase, 'idle');
  });
}

test('maximum finite clip stays bounded and retry reuses its exact bytes without recapture', async t => {
  const f = await failed(t, {samples: 1_920_000});
  assertRetry(f);
  const payload = f.transcriptions()[0].payload;
  assert.equal(Buffer.from(payload.wav, 'base64').length, 3_840_044);
  assert.ok(payload.wav.length <= 5_120_100);
  assert.equal(f.retainedBytes(), payload.wav.length);
  await f.session.finishDictation();
  assert.equal(f.transcriptions()[1].payload.wav, payload.wav);
  assert.equal(f.retainedBytes(), 0);
  assert.equal(f.captures.length, 1);
});

test('a too-short capture has no useful clip to retry and still reports the existing phrase requirement', async t => {
  const f = await dictationFixture(t, {samples: 1599});
  await f.record(); await f.session.finishDictation();
  assert.equal(f.session.phase, 'error');
  assert.equal(f.retainedBytes(), 0);
  assert.match(f.last().error, /short phrase/);
  assert.equal(f.transcriptions().length, 0);
  assert.equal(recoveryToolbar(f.last()).retry, false);
});

test('actual hook hide and unmount callbacks invoke Stop while recovery owns the voice session', async t => {
  // These are the actual lifecycle callback expressions, not a React DOM test.
  const hide = controls.match(/const hide = \(\) => \{([\s\S]*?)\};\s*document.addEventListener\('visibilitychange'/)?.[1];
  const unmount = controls.match(/return \(\) => \{ document.removeEventListener\('visibilitychange', hide\);([\s\S]*?)\};/ )?.[1];
  assert.ok(hide && unmount);
  const vm = await import('node:vm');
  for (const body of [hide, unmount]) {
    const f = await failed(t); assertRetry(f);
    vm.runInNewContext(body, {document: {hidden: true}, session: {current: f.session}, realtime: {current: {mode: ''}}, preview: {current: {mode: ''}}});
    assert.equal(f.retainedBytes(), 0);
    assert.equal(f.session.phase, 'idle');
    await tick();
    assert.equal(f.service.active, null);
  }
});
