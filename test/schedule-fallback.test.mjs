import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../desktop/store.mjs';
import {Workbench, validateSchedule} from '../desktop/workbench.mjs';
import {prepareAppOperation} from '../desktop/app-control-contract.mjs';

// A research desk led by one AI, with another named to take over when the first is out of usage.
const desk = {name:'Research desk', prompt:'Work the desk.', provider:'antigravity', model:'gemini-4-neon', effort:'xhigh', frequency:'interval', intervalMinutes:60, watch:true, delivery:'desktop', permissionMode:'full'};
const fallback = {fallbackProvider:'codex', fallbackModel:'gpt-6.2-astra', fallbackEffort:'max'};

function fixture({available}) {
  const store = new Store('synthetic'); store.save = async () => {};
  let now = new Date('2026-11-22T17:00:00Z');
  const runs = [];
  const work = new Workbench({store, now: () => now, available, execute: async task => { runs.push(task); return {text:'<watch-result>quiet</watch-result>', conversationId:'run-chat'}; }});
  return {store, work, runs, later: minutes => { now = new Date(+now + minutes * 60000); }};
}

test('a task keeps its fallback AI through edits that leave it out, and an empty provider removes it', () => {
  const saved = validateSchedule({...desk, ...fallback});
  assert.deepEqual([saved.fallbackProvider, saved.fallbackModel, saved.fallbackEffort], ['codex', 'gpt-6.2-astra', 'max']);
  const edited = validateSchedule({...desk, intervalMinutes:120}, new Date(), saved);
  assert.deepEqual([edited.fallbackProvider, edited.fallbackModel, edited.fallbackEffort], ['codex', 'gpt-6.2-astra', 'max']);
  const cleared = validateSchedule({...desk, fallbackProvider:''}, new Date(), saved);
  assert.deepEqual([cleared.fallbackProvider, cleared.fallbackModel, cleared.fallbackEffort], ['', '', '']);
  assert.deepEqual([validateSchedule(desk).fallbackProvider, validateSchedule(desk).fallbackModel], ['', '']);
  assert.throws(() => validateSchedule({...desk, fallbackProvider:'antigravity'}), /different AI as the fallback/);
  assert.throws(() => validateSchedule({...desk, ...fallback, fallbackEffort:'MAX!'}), /reasoning effort for the fallback/);
});

test('when the task’s own AI cannot start, its fallback AI runs that occurrence', async () => {
  const usable = new Set(['codex']);
  const f = fixture({available: task => usable.has(task.provider)});
  const task = await f.work.saveSchedule({...desk, ...fallback});
  f.later(61);
  const result = await f.work.run(task.id);
  assert.equal(f.runs.length, 1, 'the run is not skipped');
  assert.deepEqual([f.runs[0].provider, f.runs[0].model, f.runs[0].effort], ['codex', 'gpt-6.2-astra', 'max']);
  assert.equal(f.runs[0].permissionMode, 'full', 'the task’s other settings carry over');
  assert.deepEqual(result.fallback, {provider:'codex', model:'gpt-6.2-astra'});
  // The saved task itself still names its own AI.
  const stored = f.store.state.schedules.find(item => item.id === task.id);
  assert.deepEqual([stored.provider, stored.model, stored.effort], ['antigravity', 'gemini-4-neon', 'xhigh']);
  // Once its own AI is back, it leads again and carries the fallback along for a mid-run handoff.
  usable.add('antigravity'); f.later(61);
  const next = await f.work.run(task.id);
  assert.deepEqual([f.runs[1].provider, f.runs[1].model, f.runs[1].fallbackProvider], ['antigravity', 'gemini-4-neon', 'codex']);
  assert.equal(next.fallback, undefined);
});

test('without a fallback, or with both AIs unavailable, the run waits as before', async () => {
  const none = fixture({available: () => false});
  const plain = await none.work.saveSchedule(desk);
  none.later(61);
  assert.equal(await none.work.run(plain.id), undefined);
  const both = await none.work.saveSchedule({...desk, name:'Second desk', ...fallback});
  none.later(61);
  assert.equal(await none.work.run(both.id), undefined);
  assert.equal(none.runs.length, 0);
  await assert.rejects(none.work.run(both.id, true), /disconnected, its usage is exhausted/);
});

test('the fallback can be set and read through the task controls without touching other settings', () => {
  const saved = {id:'desk', time:'09:00', day:0, onceAt:'', maxRuns:100, catchUp:false, watchSites:[], reportTaskId:'', projectId:'', conversationId:'', recipient:'', enabled:true, ...desk};
  const state = {settings:{permissionMode:'full'}, conversations:[], projects:[], schedules:[saved]};
  const plan = prepareAppOperation('schedule.save', {id:'desk', ...fallback}, state);
  assert.deepEqual([plan.payload.fallbackProvider, plan.payload.fallbackModel, plan.payload.fallbackEffort], ['codex', 'gpt-6.2-astra', 'max']);
  assert.deepEqual([plan.payload.provider, plan.payload.model, plan.payload.effort, plan.payload.permissionMode, plan.payload.intervalMinutes], ['antigravity', 'gemini-4-neon', 'xhigh', 'full', 60]);
  assert.equal(plan.before.fallbackProvider, '');
  // Choosing another fallback AI drops the old fallback model and effort.
  const withFallback = {...state, schedules:[{...saved, ...fallback}]};
  const swapped = prepareAppOperation('schedule.save', {id:'desk', fallbackProvider:'claude'}, withFallback);
  assert.deepEqual([swapped.payload.fallbackProvider, swapped.payload.fallbackModel, swapped.payload.fallbackEffort], ['claude', 'auto', '']);
  assert.equal(prepareAppOperation('schedule.save', {id:'desk', intervalMinutes:120}, withFallback).payload.fallbackModel, 'gpt-6.2-astra');
});
