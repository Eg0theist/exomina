import test from 'node:test';
import assert from 'node:assert/strict';
import {Workbench, validateSchedule, scheduledPermission} from '../desktop/workbench.mjs';
import {AppControl} from '../desktop/app-control.mjs';
import {prepareAppOperation} from '../desktop/app-control-contract.mjs';
import {Store} from '../desktop/store.mjs';

const base = {name:'Adopt R&D work', prompt:'Review waiting R&D work.', provider:'claude', model:'opus', frequency:'daily', time:'08:00', delivery:'desktop'};
const fixture = () => {
  const store = new Store('synthetic'); store.save = async () => {};
  let now = new Date('2026-11-12T10:00:00Z'); const runs = [];
  const work = new Workbench({store, now:()=>now, execute:async task=>{runs.push(task); return {text:'done', conversationId:'result-chat'};}});
  return {store, work, runs, setNow:value=>{now=new Date(value);}};
};

test('scheduled runs default to read-only and never exceed the global level', () => {
  assert.equal(scheduledPermission({}, 'full'), 'read-only');
  assert.equal(scheduledPermission({permissionMode:'bogus'}, 'full'), 'read-only');
  assert.equal(scheduledPermission({permissionMode:'full'}, 'full'), 'full');
  assert.equal(scheduledPermission({permissionMode:'full'}, 'ask'), 'ask');
  assert.equal(scheduledPermission({permissionMode:'auto-edit'}, 'read-only'), 'read-only');
  assert.equal(scheduledPermission({permissionMode:'full'}, undefined), 'ask');
  assert.equal(scheduledPermission({permissionMode:'full'}, 'full', {event:true}), 'read-only');
});

test('validation keeps old tasks read-only and limits catch-up to daily and weekly tasks', () => {
  const plain = validateSchedule(base);
  assert.equal(plain.permissionMode, 'read-only'); assert.equal(plain.catchUp, false);
  assert.equal(validateSchedule({...base, permissionMode:'full', catchUp:true}).permissionMode, 'full');
  assert.throws(() => validateSchedule({...base, permissionMode:'root'}), /permission level/);
  assert.throws(() => validateSchedule({...base, catchUp:'yes'}), /catches up/);
  assert.throws(() => validateSchedule({...base, frequency:'interval', intervalMinutes:30, maxRuns:3, catchUp:true}), /daily or weekly/);
});

test('a missed catch-up task runs once when next available; others still report the miss', async () => {
  const f = fixture();
  const caught = await f.work.saveSchedule({...base, catchUp:true, permissionMode:'full'});
  const skipped = await f.work.saveSchedule({...base, name:'Plain'});
  caught.nextRun = skipped.nextRun = '2026-11-10T07:00:00Z';
  await f.work.tick(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.runs.length, 1); assert.equal(f.runs[0].id, caught.id); assert.equal(f.runs[0].permissionMode, 'full');
  assert.equal(skipped.last.status, 'missed');
  assert.ok(Date.parse(caught.nextRun) > Date.parse('2026-11-12T10:00:00Z'), 'one catch-up, then the next future slot');
  await f.work.tick(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.runs.length, 1);
});

test('event-started runs are marked so they stay read-only', async () => {
  const f = fixture(), task = await f.work.saveSchedule({...base, permissionMode:'full'});
  await f.work.run(task.id, true, 'new-file.txt');
  assert.equal(f.runs[0].event, true);
  assert.equal(scheduledPermission(f.runs[0], 'full', {event:f.runs[0].event}), 'read-only');
  await f.work.run(task.id, true);
  assert.notEqual(f.runs[1].event, true);
});

function controlFixture(){
  const store = new Store('synthetic'); store.save = async () => {};
  store.state.settings = {...store.state.settings, permissionMode:'full'};
  store.state.conversations = [{id:'chat'}];
  const work = new Workbench({store, now:()=>new Date('2026-11-12T10:00:00Z')}), approvals = [];
  const service = new AppControl({getState:()=>store.state, getScope:()=>({active:true}), check:()=>{}, authorize:async request=>{approvals.push(request); return true;},
    execute:async (method, payload) => method==='schedules.save' ? work.saveSchedule(payload) : method==='schedules.toggle' ? work.toggle(payload.id, payload.enabled) : (()=>{throw Error('route');})(),
    now:()=>Date.parse('2026-11-12T10:00:00Z')});
  return {store, service, approvals};
}

test('app control creates and toggles a scheduled task with confirmation and verified state', async () => {
  const f = controlFixture();
  const preview = await f.service.call({action:'preview', operation:'schedule.save', input:{...base, permissionMode:'full', catchUp:true, delivery:undefined}}, 'chat').catch(error=>error);
  assert.match(String(preview.message||''), /Unsupported scheduled task field: delivery/);
  const p = await f.service.call({action:'preview', operation:'schedule.save', input:{name:base.name, prompt:base.prompt, provider:'claude', model:'opus', frequency:'daily', time:'08:00', permissionMode:'full', catchUp:true}}, 'chat');
  assert.match(p.authority, /full permission/); assert.equal(f.store.state.schedules?.length || 0, 0);
  const applied = await f.service.call({action:'apply', previewId:p.previewId}, 'chat');
  assert.equal(applied.status, 'applied'); assert.equal(f.approvals.length, 1); assert.equal(f.approvals[0].requireConfirmation, true);
  const saved = f.store.state.schedules[0];
  assert.equal(saved.permissionMode, 'full'); assert.equal(saved.catchUp, true); assert.equal(saved.delivery, 'desktop'); assert.equal(applied.observed.id, saved.id);
  const off = await f.service.call({action:'preview', operation:'schedule.toggle', input:{id:saved.id, enabled:false}}, 'chat');
  assert.equal((await f.service.call({action:'apply', previewId:off.previewId}, 'chat')).status, 'applied');
  assert.equal(saved.enabled, false);
});

test('schedule operations refuse outbound delivery, unknown tasks and missing projects', () => {
  const state = {schedules:[], projects:[]};
  assert.throws(() => prepareAppOperation('schedule.save', {...base}, state), /delivery/);
  assert.throws(() => prepareAppOperation('schedule.save', {name:'x', prompt:'y', provider:'codex', frequency:'daily', time:'08:00', recipient:'someone'}, state), /recipient/);
  assert.throws(() => prepareAppOperation('schedule.toggle', {id:'missing', enabled:true}, state), /no longer exists/);
  assert.throws(() => prepareAppOperation('schedule.save', {name:'x', prompt:'y', provider:'codex', frequency:'daily', time:'08:00', projectId:'gone'}, state), /existing project/);
});

test('a task can run in an existing chat; results there stay on this desktop', async () => {
  const kept = validateSchedule({...base, conversationId:'12345678-1234-4056-8890-123456789abc', permissionMode:'full'});
  assert.equal(kept.conversationId, '12345678-1234-4056-8890-123456789abc');
  assert.equal(validateSchedule(base).conversationId, '', 'old tasks keep starting a new chat');
  assert.throws(() => validateSchedule({...base, conversationId:'../x'}), /existing chat/);
  assert.throws(() => validateSchedule({...base, conversationId:42}), /existing chat/);
  assert.throws(() => validateSchedule({...base, conversationId:'chat', delivery:'telegram', recipient:'r'}), /shows its result there only/);
  const f = fixture(), task = await f.work.saveSchedule({...base, conversationId:'chat', permissionMode:'full'});
  await f.work.run(task.id, true);
  assert.equal(f.runs[0].conversationId, 'chat');
});

test('a run whose chat is busy waits for the next check instead of being skipped', async () => {
  const store = new Store('synthetic'); store.save = async () => {};
  let busy = true; const runs = [], now = new Date('2026-11-12T05:00:30Z');
  const work = new Workbench({store, now:()=>now, available:task=>!(task.conversationId&&busy), execute:async task=>{runs.push(task);return {text:'done',conversationId:task.conversationId};}});
  const task = await work.saveSchedule({...base, time:'06:00', conversationId:'chat', permissionMode:'full', catchUp:true});
  task.nextRun = '2026-11-12T05:00:00Z';
  await work.tick(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(runs.length, 0); assert.equal(task.nextRun, '2026-11-12T05:00:00Z', 'still due');
  busy = false;
  await work.tick(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(runs.length, 1);
});

test('a run is capped by its task level even inside a full-access chat', async () => {
  const {modeDecision} = await import('../desktop/permissions.mjs');
  assert.equal(modeDecision('full', 'execute'), 'allow');
  assert.equal(modeDecision('auto-edit', 'write'), 'allow');
  assert.notEqual(modeDecision('auto-edit', 'execute'), 'allow');
  assert.notEqual(modeDecision('ask', 'write'), 'allow');
  assert.equal(modeDecision('read-only', 'execute'), 'deny');
  assert.notEqual(modeDecision('full', 'nonsense'), undefined);
});

test('app control accepts only an existing saved chat as the place to run', () => {
  const state = {schedules:[], projects:[], conversations:[{id:'chat'},{id:'temp',private:true},{id:'bg',background:true}], settings:{permissionMode:'full'}};
  const {delivery, ...input} = base;
  const plan = prepareAppOperation('schedule.save', {...input, conversationId:'chat', permissionMode:'full'}, state);
  assert.equal(plan.payload.conversationId, 'chat');
  for (const id of ['missing', 'temp', 'bg']) assert.throws(() => prepareAppOperation('schedule.save', {...input, conversationId:id}, state), /existing saved chat/);
});
