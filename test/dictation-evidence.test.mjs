import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as evaluation from '../scripts/dictation-evaluation.mjs';

const corpus = JSON.parse(await readFile(new URL('./fixtures/dictation-evaluation-corpus.json', import.meta.url), 'utf8'));
const evaluateScript = fileURLToPath(new URL('../scripts/evaluate-dictation.mjs', import.meta.url));
const engine = { name: 'Synthetic recognition evidence' };
const [first] = corpus.cases;
const english = corpus.cases.filter(item => item.language === 'en-GB');
const german = corpus.cases.filter(item => item.language === 'de-DE');
const noSamples = { samples: 0, p50: null, p95: null };
const measured = value => ({ samples: 1, p50: value, p95: value });

const recordings = (cases = corpus.cases) => cases.map(item => ({
  id: item.id,
  text: item.reference,
  recognitionProcessingMs: 200,
  coldLoadMs: 50,
  audioDurationMs: 1000,
}));

const score = (rows, options = {}) => evaluation.evaluateDictation(corpus, rows, { engine, ...options });
const comparison = (baseline, candidate) => evaluation.compareDictationReports(baseline, candidate);
const degraded = () => score(recordings().map(row => row.id === 'en-control' ? { ...row, text: '' } : row));

function assertCoverage(summary, usableCases, complete, issues = [], expectedCases = corpus.cases.length) {
  assert.deepEqual(summary.coverage, { expectedCases, usableCases, complete, issues });
}

test('complete evidence has stable case coverage in either input order', () => {
  const ordered = score(recordings()).summary;
  const reversed = score(recordings().reverse()).summary;
  assertCoverage(ordered, 10, true);
  assert.deepEqual(reversed, ordered);
  assert.equal(ordered.wer, 0);
  assert.deepEqual(ordered.realTimeFactor, { samples: 10, p50: 0.2, p95: 0.2 });
});

test('an omitted recording remains a skipped diagnostic with a missing case receipt', () => {
  const report = score(recordings().slice(1));
  assertCoverage(report.summary, 9, false, [{ id: first.id, status: 'missing' }]);
  assert.equal(report.summary.wer, 0);
  assert.equal(report.summary.skipped, 1);
  assert.equal(report.cases[0].reason, 'No recording supplied');
});

test('an explicit skip stays distinct from missing evidence even with stale transcript text', () => {
  const rows = recordings();
  rows[0] = { ...rows[0], skipped: true, reason: 'Synthetic engine unavailable' };
  const report = score(rows);
  assertCoverage(report.summary, 9, false, [{ id: first.id, status: 'skipped' }]);
  assert.equal(report.cases[0].reason, 'Synthetic engine unavailable');
});

test('an engine error cannot fill coverage even if the row contains correct text', () => {
  const rows = recordings();
  rows[0].error = 'Synthetic engine error';
  const report = score(rows);
  assertCoverage(report.summary, 9, false, [{ id: first.id, status: 'failed' }]);
  assert.equal(report.cases[0].error, 'Synthetic engine error');
  assert.equal(report.summary.wer, 0);
});

test('missing or non-string transcript is invalid recognition evidence', () => {
  for (const text of [undefined, null, 42]) {
    const rows = recordings();
    rows[0].text = text;
    assertCoverage(score(rows).summary, 9, false, [{ id: first.id, status: 'invalid' }]);
  }
});

test('explicit empty recognition is a measured deletion outcome', () => {
  const rows = recordings();
  rows[0].text = '';
  const report = score(rows);
  assertCoverage(report.summary, 10, true);
  assert.equal(report.cases[0].score.wer, 1);
  assert.ok(report.summary.wer > 0);
});

test('an unexpected recording invalidates an exact cohort and duplicates are rejected', () => {
  const unexpected = { id: 'out-of-cohort', text: 'Outside the evaluation.' };
  const report = score([...recordings(), unexpected]);
  assertCoverage(report.summary, 10, false, [{ id: unexpected.id, status: 'unexpected' }]);
  const rows = recordings();
  assert.throws(() => score([...rows, rows[0]]), /Duplicate recognition case/);
});

test('an empty corpus provides no evidence and repeated corpus case IDs are rejected', () => {
  const empty = evaluation.evaluateDictation({ ...corpus, cases: [] }, [], { engine });
  assertCoverage(empty.summary, 0, false, [], 0);
  assert.equal(empty.summary.wer, null);
  assert.throws(() => evaluation.evaluateDictation({ ...corpus, cases: [first, first] }, recordings([first]), { engine }), /Duplicate corpus case/);
});

test('audio duration without processing time does not contribute a real-time factor', () => {
  const rows = recordings([first]);
  delete rows[0].recognitionProcessingMs;
  const { summary } = score(rows);
  assert.deepEqual(summary.recognitionProcessingMs, noSamples);
  assert.deepEqual(summary.realTimeFactor, noSamples);
});

test('measured zero processing and cold-load durations remain valid observations', () => {
  const rows = [{ ...recordings([first])[0], recognitionProcessingMs: 0, coldLoadMs: 0 }];
  const { summary } = score(rows);
  assert.deepEqual(summary.recognitionProcessingMs, measured(0));
  assert.deepEqual(summary.coldLoadMs, measured(0));
  assert.deepEqual(summary.realTimeFactor, measured(0));
});

test('negative, nonfinite, and string durations never contribute timing samples', () => {
  for (const duration of [-1, Infinity, NaN, '200']) {
    const [row] = recordings([first]);
    const invalidProcessing = score([{ ...row, recognitionProcessingMs: duration, coldLoadMs: duration }]).summary;
    assert.deepEqual(invalidProcessing.recognitionProcessingMs, noSamples);
    assert.deepEqual(invalidProcessing.coldLoadMs, noSamples);
    assert.deepEqual(invalidProcessing.realTimeFactor, noSamples);
    const invalidAudio = score([{ ...row, audioDurationMs: duration }]).summary;
    assert.deepEqual(invalidAudio.recognitionProcessingMs, measured(200));
    assert.deepEqual(invalidAudio.realTimeFactor, noSamples);
  }
});

test('reported timing measures usable recognition rows only', () => {
  const rows = recordings(english.slice(0, 3));
  rows[1].error = 'Synthetic failure';
  delete rows[2].text;
  const { summary } = score(rows);
  assert.deepEqual(summary.recognitionProcessingMs, measured(200));
  assert.deepEqual(summary.coldLoadMs, measured(50));
  assert.deepEqual(summary.realTimeFactor, measured(0.2));
});

test('zero or absent audio duration leaves valid standalone processing time visible', () => {
  for (const audioDurationMs of [0, null, undefined]) {
    const rows = [{ ...recordings([first])[0], audioDurationMs }];
    const { summary } = score(rows);
    assert.deepEqual(summary.recognitionProcessingMs, measured(200));
    assert.deepEqual(summary.realTimeFactor, noSamples);
  }
});

test('lower WER on complete matching evidence is an improvement', () => {
  assert.deepEqual(comparison(degraded(), score(recordings())), {
    recognitionComparable: true, passedRecognitionImprovement: true, qualityAccepted: true,
  });
});

test('equal WER on complete matching evidence is comparable without an improvement', () => {
  const complete = score(recordings());
  assert.deepEqual(comparison(complete, complete), {
    recognitionComparable: true, passedRecognitionImprovement: false, qualityAccepted: true,
  });
});

test('zero rows, one clean row, and one clean language cannot win or pass quality', () => {
  for (const rows of [[], recordings([first]), recordings(english)]) {
    assert.deepEqual(comparison(degraded(), score(rows)), {
      recognitionComparable: false, passedRecognitionImprovement: false, qualityAccepted: false,
    });
  }
});

test('complete candidate can meet absolute quality while an incomplete baseline blocks comparison', () => {
  assert.deepEqual(comparison(score(recordings().slice(1)), score(recordings())), {
    recognitionComparable: false, passedRecognitionImprovement: false, qualityAccepted: true,
  });
});

test('cohorts with the same case IDs and different references cannot be compared', () => {
  const changedCorpus = {
    ...corpus,
    cases: corpus.cases.map(item => item.id === 'en-control' ? { ...item, reference: 'Keep a copy.' } : item),
  };
  const candidate = evaluation.evaluateDictation(changedCorpus, recordings(changedCorpus.cases), { engine });
  assertCoverage(candidate.summary, 10, true);
  assert.deepEqual(comparison(degraded(), candidate), {
    recognitionComparable: false, passedRecognitionImprovement: false, qualityAccepted: true,
  });
});

test('differences in cleanup mode or vocabulary block a same-configuration comparison', () => {
  const candidates = [score(recordings(), { mode: 'minimal' }), score(recordings(), { vocabulary: ['Synthetic'] })];
  for (const candidate of candidates) {
    assert.deepEqual(comparison(degraded(), candidate), {
      recognitionComparable: false, passedRecognitionImprovement: false, qualityAccepted: true,
    });
  }
});

test('complete evidence still fails quality when WER or a protected target misses its threshold', () => {
  const commandLost = score(recordings().map(row => row.id === 'en-command' ? { ...row, text: row.text.replace('git status', 'git log') } : row));
  const highWer = score(recordings().map(row => ['en-name', 'de-name', 'en-control'].includes(row.id) ? { ...row, text: '' } : row));
  assert.ok(commandLost.summary.wer < 0.15);
  assert.ok(highWer.summary.wer > 0.15);
  for (const candidate of [commandLost, highWer]) {
    assertCoverage(candidate.summary, 10, true);
    assert.equal(comparison(degraded(), candidate).qualityAccepted, false);
  }
});

async function replayRecords(t, rows) {
  const folder = await mkdtemp(join(tmpdir(), 'exomina-dictation-evidence-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const records = join(folder, 'input.json');
  const destination = join(folder, 'report');
  await writeFile(records, JSON.stringify({ metadata: { runtime: 'synthetic' }, recordings: rows }));
  const child = spawnSync(process.execPath, [evaluateScript, destination, '--records', records], {
    encoding: 'utf8', timeout: 10_000,
  });
  assert.ifError(child.error);
  assert.equal(child.signal, null);
  const report = JSON.parse(await readFile(join(destination, 'report.json'), 'utf8'));
  const consoleReport = JSON.parse(child.stdout);
  assert.equal(report.rescoredExistingRecords, true);
  assert.equal(report.exitCode, 0);
  assert.equal(consoleReport.completed, report.completed);
  assert.deepEqual(consoleReport.raw, report.raw.summary);
  assert.deepEqual(consoleReport.minimal, report.minimal.summary);
  return { status: child.status, report };
}

test('records-only CLI succeeds with full aggregate and per-language evidence', async t => {
  const { status, report } = await replayRecords(t, recordings().reverse());
  assert.equal(status, 0);
  assert.equal(report.completed, true);
  for (const mode of ['raw', 'minimal']) {
    assertCoverage(report[mode].summary, 10, true);
    assertCoverage(report.languages['en-GB'][mode], 5, true, [], 5);
    assertCoverage(report.languages['de-DE'][mode], 5, true, [], 5);
  }
});

test('records-only CLI retains empty import diagnostics and exits unsuccessfully', async t => {
  const { status, report } = await replayRecords(t, []);
  assert.equal(status, 1);
  assert.equal(report.completed, false);
  assertCoverage(report.raw.summary, 0, false, corpus.cases.map(({ id }) => ({ id, status: 'missing' })));
  assert.equal(report.raw.summary.wer, null);
  assert.equal(report.languages['en-GB'].raw.cases, 0);
  assert.equal(report.languages['de-DE'].raw.cases, 0);
});

test('records-only CLI attributes an explicit skip to its language and retains clean controls', async t => {
  const [skipped] = german;
  const rows = recordings().map(row => row.id === skipped.id ? { id: row.id, skipped: true } : row);
  const { status, report } = await replayRecords(t, rows);
  assert.equal(status, 1);
  assert.equal(report.completed, false);
  const issues = [{ id: skipped.id, status: 'skipped' }];
  assertCoverage(report.raw.summary, 9, false, issues);
  assertCoverage(report.languages['en-GB'].raw, 5, true, [], 5);
  assertCoverage(report.languages['de-DE'].raw, 4, false, issues, 5);
});

test('records-only CLI reports a failed recognition row without treating it as completion', async t => {
  const rows = recordings();
  rows[0] = { id: first.id, text: '', error: 'Synthetic adapter error' };
  const { status, report } = await replayRecords(t, rows);
  assert.equal(status, 1);
  assert.equal(report.completed, false);
  assertCoverage(report.raw.summary, 9, false, [{ id: first.id, status: 'failed' }]);
  assert.equal(report.raw.cases[0].error, 'Synthetic adapter error');
  assert.equal(report.raw.cases[0].score.wer, 1);
});
