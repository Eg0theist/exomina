import test from 'node:test';
import assert from 'node:assert/strict';
import {serialize} from 'node:v8';
import {Rnd} from '../desktop/rnd.mjs';
import {researchWorkSnapshot} from '../desktop/work-stream.mjs';
import {nightshiftState} from '../src/nightshift-state.js';
import {nightshiftSize,startNightshift} from '../src/nightshift.js';
import {THEMES,normalizeAppearance} from '../desktop/themes.mjs';

const program={id:'research',name:'Synthetic research',enabled:true,status:'waiting',reason:'The allowance reached its reserve.',currentTaskId:'task',tasks:[{id:'task',title:'One experiment',status:'continue'},{title:'Checked candidate',status:'done',lastAt:'2026-11-09T21:00:00Z'}],research:[{url:'https://example.org'}],steps:[{startedAt:'2026-11-09T20:55:00Z',usageBefore:{windows:[{label:'Session',remainingPercent:80,reservePercent:80}]}}]};
test('Nightshift resolves as a selectable artwork-free theme',()=>{assert.equal(normalizeAppearance({theme:'nightshift'}).theme,'nightshift');assert.equal(THEMES.find(t=>t.id==='nightshift').effect,'nightshift');});
test('the observatory shows waiting as idle rather than fabricating work, and identifies real busy state',()=>{
  const runtime = researchWorkSnapshot({programs: [program], activeProgramId: null, busy: false});
  const state = nightshiftState({runtime});
  assert.equal(state.mode, 'idle');
  assert.equal(state.program.status, 'waiting');
  assert.equal(state.completed, 1);
  assert.deepEqual(state.usage, [{label: 'Session', remaining: 80, reserve: 80}]);
  const active = researchWorkSnapshot({programs: [program], activeProgramId: program.id, busy: true});
  assert.equal(nightshiftState({runtime: active}).mode, 'working');
  assert.equal(nightshiftState({working: true, waiting: true}).mode, 'waiting');
  assert.equal(nightshiftState().mode, 'idle');
});
test('private chats omit project activity, stale unconfirmed tool results are labelled recorded, and lists are bounded',()=>{
  const message={role:'assistant',activity:Array.from({length:7},(_,i)=>({kind:'tool',title:'Tool '+i,status:'done'}))};
  const runtime = researchWorkSnapshot({programs: [program], activeProgramId: program.id, busy: true});
  const state = nightshiftState({runtime, message, privateChat: true});
  assert.equal(state.mode, 'idle');
  assert.equal(state.program, null);
  assert.equal(state.completed, 0);
  assert.equal(state.recent.length, 0);
  assert.equal(state.usage.length, 0);
  assert.equal(state.activity.length, 3);
  assert.ok(state.activity.every(item => item.status === 'recorded'));
});

test('the live work snapshot stays small as the research ledger grows', () => {
  const at = '2026-11-09T21:00:00Z';
  const report = 'Synthetic step report. '.repeat(900);
  const latest = {startedAt: at, retrospective: true, usageBefore: {windows: [
    {label: ' Session\n', remainingPercent: 75, reservePercent: 10},
    {label: 'Unknown', remainingPercent: null, reservePercent: 20},
    {label: 'Week', remainingPercent: 90, reservePercent: 5},
  ]}};
  const active = {
    ...program, id: 'active', conversationId: 'work-chat', name: ' Active assignment ',
    steps: [latest], currentTaskId: null, adoption: {files: [{path: 'candidate.txt'}]},
    research: [...program.research],
    tasks: [
      {title: 'Work recorded before task tracking', status: 'done', lastAt: at},
      ...Array.from({length: 4}, (_, i) => ({title: 'Result ' + i, status: 'done', lastAt: at})),
    ],
  };
  const other = {...program, id: 'other', steps: [{report}]};
  const rnd = new Rnd({store: {state: {rndPrograms: [other, active]}}});
  rnd.activeToken = {program: active};
  const small = researchWorkSnapshot(rnd.view());
  active.steps.unshift(...Array.from({length: 49}, (_, i) => ({id: 'step-' + i, report})));
  active.checkpoints = Array.from({length: 5}, () => ({report}));
  active.adoption.files[0].details = report;
  active.research[0] = {...active.research[0], findings: report};
  const full = rnd.view();
  assert.ok(serialize(full).length > 1_000_000);
  const compact = researchWorkSnapshot(full);
  assert.deepEqual(compact, small);
  assert.ok(serialize(compact).length <= 4096);
  assert.deepEqual(compact, {
    running: true,
    program: {
      id: 'active', conversationId: 'work-chat', name: 'Active assignment', enabled: true,
      status: 'running', reason: program.reason, task: 'Reviewing the research workflow',
    },
    completed: 4, sources: 1, files: 1,
    recent: [3, 2, 1].map(i => ({title: 'Result ' + i, at})),
    usage: [
      {label: 'Session', remaining: 75, reserve: 10},
      {label: 'Week', remaining: 90, reserve: 5},
    ],
    snapshotAt: at,
  });
  assert.equal(full.programs[1].steps[0].report, report);
});

test('the work snapshot falls back to the first enabled assignment, then the first saved one', () => {
  const paused = {...program, id: 'paused', enabled: false, status: 'paused'};
  const programs = [paused, program];
  assert.equal(researchWorkSnapshot({programs}).program.id, program.id);
  assert.equal(researchWorkSnapshot({programs: [paused]}).program.id, paused.id);
  assert.equal(researchWorkSnapshot().program, null);
});

test('invalid saved references cannot carry nested records into the live work snapshot', () => {
  const nested = {report: 'Nested synthetic record'};
  const corrupt = {
    ...program, id: nested, conversationId: nested,
    tasks: [{status: 'done', lastAt: nested}], steps: [{startedAt: nested}],
  };
  const compact = researchWorkSnapshot({programs: [corrupt]});
  assert.equal(compact.program.id, null);
  assert.equal(compact.program.conversationId, null);
  assert.equal(compact.recent[0].at, null);
  assert.equal(compact.snapshotAt, null);
});
test('canvas resolution stays within a three-million-pixel budget on high-DPI ultrawide displays',()=>{
  for(const [w,h,dpr] of [[1920,1080,2],[5120,1440,2],[7680,2160,2],[400,700,3]]){const size=nightshiftSize(w,h,dpr);assert.ok(size.width*size.height<=3004000);assert.ok(size.ratio<=1.5);}
});

test('Nightshift paints all the paths without recomputing rotation per point', t => {
  const browser = {
    window: {devicePixelRatio: 1, matchMedia: () => new EventTarget()},
    document: new EventTarget(),
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    cancelAnimationFrame() {},
  };
  for (const [key, value] of Object.entries(browser)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, {value, configurable: true});
    t.after(() => {
      if (original) {
        Object.defineProperty(globalThis, key, original);
      } else {
        delete globalThis[key];
      }
    });
  }

  const sin = t.mock.method(Math, 'sin');
  const cos = t.mock.method(Math, 'cos');
  const ctx = new Proxy({
    createRadialGradient: () => ({addColorStop() {}}),
    lineTo() {},
  }, {get: (target, key) => target[key] ?? (() => {})});
  const lineTo = t.mock.method(ctx, 'lineTo');
  const canvas = {
    getContext: () => ctx,
    getBoundingClientRect: () => ({width: 1440, height: 900}),
  };
  const theme = startNightshift(canvas, {motion: 'reduced', mode: () => 'working'});
  theme.stop();
  const trigCalls = sin.mock.callCount() + cos.mock.callCount();
  assert.equal(lineTo.mock.callCount(), 3274);
  assert.ok(trigCalls <= 12_500, `Nightshift used ${trigCalls} trig calls for one paint`);
});

test('reduced motion renders once, hidden windows stop drawing, cleanup removes observers and animation',()=>{
  const original={window:globalThis.window,document:globalThis.document,ResizeObserver:globalThis.ResizeObserver,requestAnimationFrame:globalThis.requestAnimationFrame,cancelAnimationFrame:globalThis.cancelAnimationFrame};
  let frames=0,draws=0,disconnected=0,unsubscribed=0;const handlers={},media={matches:false,addEventListener(){},removeEventListener(){}};
  const context=new Proxy({createRadialGradient:()=>({addColorStop(){}}),clearRect(){draws++;}},{get:(target,key)=>target[key]||(()=>{})});
  try{
    globalThis.window={matchMedia:()=>media,devicePixelRatio:1};globalThis.document={hidden:false,addEventListener:(key,fn)=>handlers[key]=fn,removeEventListener:key=>delete handlers[key]};
    globalThis.ResizeObserver=class{observe(){}disconnect(){disconnected++;}};globalThis.requestAnimationFrame=()=>++frames;globalThis.cancelAnimationFrame=()=>{};
    const canvas={getContext:()=>context,getBoundingClientRect:()=>({width:1920,height:1080})};
    const reduced=startNightshift(canvas,{motion:'reduced'});assert.equal(frames,0);assert.equal(draws,1);reduced.stop();
    let visible;const animated=startNightshift(canvas,{subscribeVisibility:fn=>{visible=fn;return()=>unsubscribed++;}});assert.equal(frames,1);visible(false);assert.equal(frames,1);visible(true);assert.equal(frames,2);animated.stop();assert.equal(disconnected,2);assert.equal(unsubscribed,1);assert.deepEqual(handlers,{});
  }finally{for(const [key,value] of Object.entries(original))if(value===undefined)delete globalThis[key];else globalThis[key]=value;}
});
