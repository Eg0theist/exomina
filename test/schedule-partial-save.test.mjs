import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareAppOperation} from '../desktop/app-control-contract.mjs';
import {AppInspection} from '../desktop/app-inspection.mjs';

const desk = {id:'desk', name:'Desk', prompt:'Work the desk.', frequency:'interval', time:'09:00', day:0, onceAt:'', intervalMinutes:120, maxRuns:100,
  provider:'claude', model:'opus', effort:'high', permissionMode:'full', catchUp:false, watch:true, watchSites:[], reportTaskId:'', projectId:'math',
  conversationId:'', delivery:'desktop', recipient:'', enabled:true};
const scout = {...desk, id:'scout', name:'Scout', intervalMinutes:60, permissionMode:'read-only', watchSites:['example.org'], projectId:'', provider:'codex', model:'gpt-6.2-sol', effort:'max'};
const host = {...desk, id:'host', name:'Host', projectId:'', permissionMode:'auto-edit'};
const state = () => ({settings:{permissionMode:'full'}, conversations:[], projects:[{id:'math'}], schedules:[structuredClone(desk), structuredClone(scout), structuredClone(host)]});

test('changing only the interval keeps permission level, watch switch and stays uncounted', () => {
  const plan = prepareAppOperation('schedule.save', {id:'desk', intervalMinutes:60}, state());
  assert.equal(plan.payload.intervalMinutes, 60);
  assert.equal(plan.payload.permissionMode, 'full');
  assert.equal(plan.payload.watch, true);
  assert.equal(plan.payload.projectId, 'math');
  assert.equal(plan.payload.effort, 'high');
  assert.equal(plan.payload.prompt, 'Work the desk.');
});

test('pointing a watch at another report chat keeps its site limits and permission', () => {
  const plan = prepareAppOperation('schedule.save', {id:'scout', reportTaskId:'host'}, state());
  assert.equal(plan.payload.reportTaskId, 'host');
  assert.deepEqual(plan.payload.watchSites, ['example.org']);
  assert.equal(plan.payload.permissionMode, 'read-only');
  assert.equal(plan.payload.model, 'gpt-6.2-sol');
});

test('switching the AI drops the old model and effort unless given', () => {
  const swapped = prepareAppOperation('schedule.save', {id:'desk', provider:'antigravity', model:'gemini-4-neon', effort:'xhigh'}, state());
  assert.deepEqual([swapped.payload.provider, swapped.payload.model, swapped.payload.effort, swapped.payload.permissionMode], ['antigravity', 'gemini-4-neon', 'xhigh', 'full']);
  const bare = prepareAppOperation('schedule.save', {id:'desk', provider:'codex'}, state());
  assert.equal(bare.payload.model, 'auto');
  assert.equal(bare.payload.effort, '');
});

test('a short interval brings back the stored run limit; a new task keeps its old defaults', () => {
  assert.equal(prepareAppOperation('schedule.save', {id:'desk', intervalMinutes:30}, state()).payload.maxRuns, 100);
  const fresh = prepareAppOperation('schedule.save', {name:'New', prompt:'p', frequency:'daily', time:'08:00', provider:'claude'}, state());
  assert.equal(fresh.payload.permissionMode, 'read-only');
  assert.equal(fresh.payload.watch, false);
});

test('inspection shows the settings an edit must keep', async () => {
  const s = {...state(), conversations:[{id:'reader', messages:[]}]};
  const inspector = new AppInspection({getState:()=>s, authorize:async()=>true, now:()=>1000});
  const {content} = await inspector.call({section:'schedules', id:'scout'}, 'reader');
  const [item] = JSON.parse(JSON.parse(content[0].text).text);
  assert.equal(item.permissionMode, 'read-only');
  assert.equal(item.watch, true);
  assert.deepEqual(item.watchSites, ['example.org']);
});
