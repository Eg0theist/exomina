import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { AntigravityProvider } from '../desktop/provider-antigravity.mjs';
import { fitPromptToBudget, providerPromptByteLimit } from '../desktop/prompt-budget.mjs';
import { CoordinatedWorkPlans } from '../desktop/work-plan-coordinator.mjs';
import { workPlanStore } from './support/work-plan-store.mjs';

const currentRequest = '\nCurrent user request:\n';
const stepStart = 'Step begins here. ';
const stepEnd = currentRequest + 'Finish checking the evidence.';
const completeGoal = 'Goal begins here. '.padEnd(12000, '\u754c');
const completeStep = stepStart.padEnd(12000 - stepEnd.length, '\u6f22') + stepEnd;
const source = 'Saved source evidence. ' + '\u754c'.repeat(24100);
const answer = 'Worker evidence. ' + '\u5b57'.repeat(24100);
const decision = JSON.stringify({
  action: 'accept', reason: 'Synthetic result.', checks: ['Read the fixture.'],
});

function fixture(t, { sourceText = source, workerText = answer } = {}) {
  const store = workPlanStore({ conversations: [{
    id: 'source', title: 'Saved source', messages: [{ role: 'assistant', content: sourceText }],
  }] });
  const requests = [];
  const plans = new CoordinatedWorkPlans({
    store, providerReady: () => true, isActive: () => false, cancel: () => {},
    send: async request => {
      const reviewing = request.text.startsWith('[WORK_PLAN_COORDINATOR]');
      const id = 'chat-' + (requests.length + 1);
      requests.push({ ...request, reviewing });
      store.state.conversations.push({ id, messages: [{
        role: 'assistant', content: reviewing ? decision : workerText,
      }] });
      return { conversationId: id };
    },
  });
  t.after(() => plans.close());
  return { plans, requests };
}

function input(reviewMode, count = 8) {
  return {
    name: 'Fixture Plan', goal: completeGoal, sourceChatId: 'source',
    reviewMode, coordinatorProvider: 'antigravity', maxRequests: 20,
    steps: Array.from({ length: count }, (_, index) => ({
      name: 'Step ' + (index + 1), prompt: completeStep, provider: 'antigravity',
      after: index > 0 ? 'all' : 'independent',
    })),
  };
}

async function captureGemini(t, text) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'exomina-plan-prompt-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  let written = '';
  const adapter = new AntigravityProvider({
    dataDir, environment: () => ({}),
    delta(state, value) { state.text = value; },
    spawn() {
      const child = new EventEmitter();
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.stdin.setEncoding('utf8');
      child.stdin.on('data', chunk => { written += chunk; });
      child.stdin.on('finish', () => setImmediate(() => {
        const result = { status: 'SUCCESS', response: 'Synthetic answer.' };
        child.stdout.end(JSON.stringify({ event: 'result', result }) + '\n');
        setImmediate(() => child.emit('close', 0));
      }));
      return child;
    },
  }, { executablePath: fileURLToPath(import.meta.url) });
  const { prompt } = fitPromptToBudget({
    prefix: 'Synthetic history\n' + 'x'.repeat(50000),
    tail: 'Host status\n' + 's'.repeat(12000) + currentRequest + text,
    maxBytes: providerPromptByteLimit('antigravity'),
  });
  await adapter.run({ prompt, noTools: true }, {});
  return JSON.parse(written).message.content;
}

function evidenceRows(prompt) {
  const json = prompt.split('\n').find(line => line.startsWith('[{'));
  assert.ok(json, 'the prompt contains the handoff array');
  assert.ok(json.length <= 60_000, 'the serialized array includes all row metadata in its budget');
  return JSON.parse(json);
}

async function startManual(plans, plan) {
  for (const step of plan.steps) {
    await plans.start({ id: plan.id, stepId: step.id });
    await plans.accept({ id: plan.id, stepId: step.id });
  }
}

for (const [label, mode, reviewing] of [
  ['manual worker', 'human', false],
  ['automatic worker', 'automatic', false],
  ['coordinator review', 'automatic', true],
]) {
  test(label + ' sends a complete Work Plan request through the Gemini adapter', async t => {
    const { plans, requests } = fixture(t);
    const plan = await plans.create(input(mode));
    if (mode === 'human') {
      await startManual(plans, plan);
    } else {
      await plans.run({ id: plan.id });
      assert.equal(plan.phase, 'complete');
    }
    const { text } = requests.findLast(request => request.reviewing === reviewing);
    const delivered = await captureGemini(t, text);
    const bytes = Buffer.byteLength(text);
    assert.ok(delivered.endsWith(currentRequest + text),
      'expected the complete request on Gemini stdin, generated ' + bytes + ' bytes');
    assert.ok(bytes <= 140_000, 'the request leaves room for ordinary host status');
    assert.ok(delivered.includes(completeGoal));
    assert.ok(delivered.includes(completeStep));
    if (reviewing) {
      assert.ok(delivered.includes('Return ONLY JSON:'));
    } else {
      assert.ok(delivered.endsWith('Do not start other steps.'));
    }

    const previous = plan.steps.slice(0, -1);
    const expected = reviewing
      ? ['Current worker result', 'Saved source',
        ...previous.map(step => 'Other accepted step: ' + step.name)]
      : ['Saved source', ...previous.map(step => step.name)];
    const rows = evidenceRows(text);
    assert.deepEqual(rows.map(row => row.name), expected);
    assert.ok(rows[0].text.length > 0, 'the first evidence row keeps its priority');
    for (const row of rows) {
      const original = row.name === 'Saved source' ? source : answer;
      assert.ok(original.startsWith(row.text), 'the excerpt is an exact prefix');
      assert.equal(row.truncated, true);
    }
  });
}

test('fitting escaped evidence is delivered in full and correctly marked', async t => {
  const sourceText = 'Source with "quotes", \\ and a newline\n\u754c\u{1f9ea}.';
  const workerText = 'Result with a control \u0001 and an astral symbol \u{1f9ea}.';
  const { plans, requests } = fixture(t, { sourceText, workerText });
  const plan = await plans.create({ ...input('human', 2), goal: 'Short goal' });
  await startManual(plans, plan);
  const { text } = requests.at(-1);
  const delivered = await captureGemini(t, text);
  assert.ok(delivered.endsWith(currentRequest + text));
  assert.deepEqual(evidenceRows(text), [
    { name: 'Saved source', text: sourceText, truncated: false },
    { name: 'Step 1', text: workerText, truncated: false },
  ]);
});

test('a frozen result cut at the saved limit does not send half a Unicode character', async t => {
  const prefix = 'x'.repeat(23999);
  const { plans, requests } = fixture(t, { workerText: prefix + '\u{1f9ea} ends here.' });
  const plan = await plans.create({ ...input('human', 2), sourceChatId: undefined });
  await startManual(plans, plan);
  const [row] = evidenceRows(requests.at(-1).text);
  assert.ok(row.text.isWellFormed(), 'the visible excerpt does not end in a lone surrogate');
  assert.ok(row.text === prefix);
  assert.equal(row.truncated, true);
});

test('an oversized mandatory collision warning stops before reserving a review', async t => {
  const { plans, requests } = fixture(t, { workerText: 'A small result.' });
  const submission = { ...input('automatic', 2), sourceChatId: undefined, maxRequests: 8 };
  submission.steps[0].writeScope = ['docs'];
  const plan = await plans.create(submission);
  await plans.recordWorkerOutcome({
    id: plan.id, stepId: plan.steps[0].id, eventId: 'synthetic-file-list',
    changedPaths: Array.from({ length: 600 }, (_, index) => ({
      path: 'outside/' + '\u754c'.repeat(56) + index + '.txt',
    })),
  });

  await plans.run({ id: plan.id });
  assert.equal(plan.phase, 'paused');
  assert.equal(plan.requestCount, 1, 'only the first worker reserved a request');
  assert.deepEqual(requests.map(request => request.reviewing), [false]);
  assert.equal(plan.steps[0].review, undefined);
  assert.equal(plan.collisions[0].paths.length, 600);
  assert.match(plan.issue, /too large.*collision/i);
});

test('a fitting collision warning reaches Gemini in full with oversized evidence', async t => {
  const { plans, requests } = fixture(t);
  const submission = input('automatic', 2);
  submission.steps[0].writeScope = ['docs'];
  const plan = await plans.create(submission);
  await plans.recordWorkerOutcome({
    id: plan.id, stepId: plan.steps[0].id, eventId: 'synthetic-file-list',
    changedPaths: Array.from({ length: 120 }, (_, index) => ({
      path: 'outside/' + '\u754c'.repeat(56) + index + '.txt',
    })),
  });
  await plans.run({ id: plan.id });
  const { text } = requests.find(request => request.reviewing);
  const delivered = await captureGemini(t, text);
  const warning = plans.collisionWarning(plan);
  assert.ok(delivered.includes('File collision warning: ' + JSON.stringify(warning)));
  assert.ok(delivered.includes('Include collisionAcknowledgement with this exact signature'));
  assert.ok(delivered.endsWith(currentRequest + text));
  assert.equal(plan.requestCount, 2);
  assert.match(plan.issue, /acknowledge the current file collision warning/);
});
