import test from 'node:test';
import assert from 'node:assert/strict';
import { RunActivity } from '../desktop/activity.mjs';
import { workSnapshot, workStreamRows } from '../desktop/work-stream.mjs';
import { extractMindTimeline, parseThoughtBeats, splitThoughtSections, thoughtGist } from '../src/cot-stream.js';
import { buildSolarisModel, solarisCadence, solarisEmitters, solarisLayout, solarisOrbits } from '../src/solaris.js';

test('reused ACP thinking keys append to the active turn step instead of shattering per chunk', () => {
  let clock = Date.parse('2026-11-29T01:00:00Z');
  const message = { id: 'reply', role: 'assistant', content: '' };
  const activity = new RunActivity(message, { conversationId: 'c1', emit() {}, now: () => clock });

  activity.thinking({ id: 'thought', text: 'First ' });
  clock += 400;
  activity.thinking({ id: 'thought', text: 'turn thought.' });
  activity.tool({ id: 't1', name: 'Read', input: { path: 'a.js' }, status: 'running' });
  activity.tool({ id: 't1', status: 'done', outcomeConfirmed: true });
  clock += 1000;
  activity.thinking({ id: 'thought', text: 'Second ' });
  clock += 300;
  activity.thinking({ id: 'thought', text: 'turn ' });
  clock += 300;
  activity.thinking({ id: 'thought', text: 'thought.' });
  activity.thinking({ id: 'thought', done: true });

  const thoughts = message.activity.filter(step => step.kind === 'thinking');
  assert.equal(thoughts.length, 2);
  assert.equal(thoughts[0].text, 'First turn thought.');
  assert.equal(thoughts[0].status, 'done');
  assert.equal(thoughts[1].text, 'Second turn thought.');
  assert.equal(thoughts[1].status, 'done');
});

test('workSnapshot omits thinking text by default and exposes redacted CoT when opted in', () => {
  const chat = {
    id: 'chat-1',
    title: 'Design',
    messages: [{
      id: 'm1',
      role: 'assistant',
      startedAt: '2026-11-29T01:00:00Z',
      content: 'Ready to inspect.',
      activity: [
        { id: 'th1', kind: 'thinking', text: '**Checking cache**\n\nBearer secret_token_12345 should stay masked.', status: 'done', startedAt: '2026-11-29T01:00:01Z', endedAt: '2026-11-29T01:00:05Z' },
        { id: 'tool1', kind: 'tool', category: 'read', title: 'Reading a file', target: 'src/App.jsx', status: 'done', outcomeConfirmed: true, startedAt: '2026-11-29T01:00:06Z' },
        { id: 'plan1', kind: 'native', native: { kind: 'plan', steps: [{ text: 'Inspect', status: 'completed' }, { text: 'Build', status: 'inProgress' }] }, startedAt: '2026-11-29T01:00:07Z' },
      ],
    }],
  };

  const defaultSnap = workSnapshot(chat, { running: true });
  assert.doesNotMatch(JSON.stringify(defaultSnap), /Checking cache|secret_token_12345/);

  const cotSnap = workSnapshot(chat, { running: true, includeThinking: true });
  const thinkingRow = cotSnap.messages[0].rows.find(row => row.kind === 'thinking');
  assert.ok(thinkingRow);
  assert.match(thinkingRow.text, /Checking cache/);
  assert.doesNotMatch(thinkingRow.text, /secret_token_12345/);
  assert.match(thinkingRow.text, /credential redacted/);
  const planRow = cotSnap.messages[0].rows.find(row => row.kind === 'plan');
  assert.equal(planRow.planSteps.length, 2);

  assert.deepEqual(workSnapshot({ private: true, messages: chat.messages }, { running: true, includeThinking: true }).messages, []);
});

test('cot-stream splits bold headings, compresses tools into silent counts, and keeps problems visible', () => {
  const sections = splitThoughtSections('**Checking state**\n\nLook at the render loop.\n\n**Choosing an approach**\n\nUse WebGL2 FBOs.');
  assert.equal(sections.length, 2);
  assert.equal(sections[0].heading, 'Checking state');
  assert.equal(sections[0].body, 'Look at the render loop.');
  assert.equal(sections[1].heading, 'Choosing an approach');
  assert.equal(sections[1].body, 'Use WebGL2 FBOs.');

  const now = Date.parse('2026-11-29T01:05:00Z');
  const rows = workStreamRows([{
    id: 'c1',
    label: 'This chat',
    title: 'Solaris',
    snapshot: workSnapshot({
      id: 'c1',
      title: 'Solaris',
      messages: [{
        id: 'm1',
        role: 'assistant',
        startedAt: '2026-11-29T01:04:00Z',
        content: 'Finished the first pass.',
        activity: [
          { id: 't1', kind: 'tool', category: 'read', title: 'Read a file', target: 'a.js', status: 'done', outcomeConfirmed: true, startedAt: '2026-11-29T01:04:01Z' },
          { id: 't2', kind: 'tool', category: 'execute', title: 'Ran a command', target: 'npm test', status: 'done', outcomeConfirmed: true, startedAt: '2026-11-29T01:04:02Z' },
          { id: 'th1', kind: 'thinking', text: '**Tracing shader state**\n\nVerify float FBO support before allocating.', status: 'done', startedAt: '2026-11-29T01:04:03Z', endedAt: '2026-11-29T01:04:10Z' },
          { id: 't3', kind: 'tool', category: 'execute', title: 'Running a command', target: 'vite build', status: 'running', startedAt: '2026-11-29T01:04:11Z' },
          { id: 't4', kind: 'tool', category: 'write', title: 'Editing file', target: 'bad.js', status: 'error', startedAt: '2026-11-29T01:04:12Z' },
        ],
      }],
    }, { running: true, includeThinking: true }),
  }], { limit: 120 });

  const { beats } = parseThoughtBeats(rows, { now });
  assert.equal(beats.length, 1);
  assert.equal(beats[0].heading, 'Tracing shader state');
  assert.equal(beats[0].toolsBefore, 2);

  const mind = extractMindTimeline(rows, 'c1', { now });
  assert.equal(mind.hasThoughts, true);
  assert.equal(mind.activeVerb, 'running checks');
  assert.equal(mind.items.some(item => item.kind === 'tool'), false);
  assert.equal(mind.items.filter(item => item.kind === 'thought').length, 1);
  assert.equal(mind.items.filter(item => item.kind === 'problem').length, 1);
  assert.equal(mind.items.filter(item => item.kind === 'reply').length, 1);
  assert.equal(thoughtGist(rows, 'c1'), 'Tracing shader state');
});

test('solaris layout and constellation adapt across 32:9 ultrawide, 16:9 wide, and narrow viewports', () => {
  assert.equal(solarisLayout(2926, 823).tier, 'ultrawide');
  assert.equal(solarisLayout(1920, 1080).tier, 'wide');
  assert.equal(solarisLayout(760, 820).tier, 'narrow');

  const ultra = solarisLayout(2926, 823);
  const emitters = solarisEmitters([
    { id: 'a', state: 'running', kind: 'chat', laneIndex: 0 },
    { id: 'b', state: 'running', kind: 'research', laneIndex: 1 },
  ], ultra);
  assert.equal(emitters.length, 2);
  for (const em of emitters) {
    assert.ok(em.x >= 0.1 && em.x <= 0.88);
    assert.ok(em.y >= 0.14 && em.y <= 0.86);
  }

  const now = Date.parse('2026-11-29T01:10:00Z');
  const model = buildSolarisModel({
    tasks: [
      { id: 'c1', title: 'Main chat', kind: 'chat', startedAt: '2026-11-29T01:08:00Z' },
      { id: 'c2', title: 'Lean 4 Desk', kind: 'chat', startedAt: '2026-11-29T01:05:00Z' },
    ],
    rows: [
      { id: 'c2:m:th', lane: 'c2', title: 'Lean 4 Desk', kind: 'thinking', text: '**Proving base lemma**\n\nInduction over k works cleanly.', status: 'running', live: true, at: '2026-11-29T01:09:50Z' },
      { id: 'c1:m:th', lane: 'c1', title: 'Main chat', kind: 'thinking', text: '**Designing Solaris**\n\nBalancing negative space.', status: 'running', live: true, at: '2026-11-29T01:09:55Z' },
    ],
    selectedId: 'c1',
    focusedId: 'c2',
    colors: { accent: '#8ad8f0' },
    now,
  });
  assert.equal(model.focusedTask.id, 'c2');
  assert.equal(model.activeCount, 2);
  assert.equal(model.constellation.find(item => item.id === 'c2').gist, 'Proving base lemma');
  assert.equal(model.mind.items[0].heading, 'Proving base lemma');
  assert.equal(model.orbits.length, 2);
  assert.equal(model.cadence.bins.length, 28);
  assert.equal(model.cadence.total, 2);
  assert.ok(model.cadence.bins[27] > 0, 'recent thinking registers in newest cadence bin');

  const emptyCadence = solarisCadence([], now, 28);
  assert.equal(emptyCadence.total, 0);
  assert.ok(emptyCadence.bins.every(v => v === 0));

  const orbits = solarisOrbits(model.constellation);
  assert.equal(orbits.length, 2);
  assert.ok(orbits.every(o => o.radiusX > 0.1 && o.radiusY > 0.03 && o.speed > 0));
});
