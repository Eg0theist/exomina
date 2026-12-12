import test from 'node:test';
import assert from 'node:assert/strict';
import {workProse,workSnapshot,workStreamRows} from '../desktop/work-stream.mjs';
import {subscribeResearchStatus, subscribeWorkStream} from '../src/work-stream-subscription.js';
import {createWindowVisibility} from '../src/window-activity.js';

test('the live display retains narration, targets, plans and outcomes without prompts, raw output or thinking text',()=>{
  const snapshot=workSnapshot({id:'rnd',messages:[{role:'user',content:'private prompt'},{id:'reply',role:'assistant',content:'Checking the result. [RND_TASK]{"internal":"record"}',activity:[
    {id:'read',kind:'tool',title:'Reading a file',doneTitle:'Read a file',target:'src/example.js',status:'done',outcomeConfirmed:true,input:'raw input',output:'raw output'},
    {id:'unknown',kind:'tool',title:'Run checks',status:'done',outcomeConfirmed:false},
    {id:'thought',kind:'thinking',text:'hidden thinking text',status:'running'},
    {id:'note',kind:'note',text:'Comparing the observed results.'},
    {id:'plan',kind:'native',native:{kind:'plan',steps:[{status:'inProgress',text:'Test interruption recovery'}]}},
    {id:'hidden',kind:'tool',hidden:true,title:'Hidden work'},
  ]}]},{running:true});
  assert.equal(snapshot.running,true);assert.equal(snapshot.messages[0].content,'Checking the result.');
  assert.deepEqual(snapshot.messages[0].rows.map(row=>row.kind),['tool','tool','thinking','note','plan']);
  assert.equal(snapshot.messages[0].rows[0].target,'src/example.js');assert.equal(snapshot.messages[0].rows[1].status,'unknown');
  assert.doesNotMatch(JSON.stringify(snapshot),/raw input|raw output|hidden thinking text|private prompt|internal|Hidden work/);
  assert.match(snapshot.messages[0].rows.at(-1).label,/Test interruption recovery/);
});

test('internal R&D blocks and credentials stay out of the live display, including incomplete records',()=>{
  assert.equal(workProse('Before. [RND_TASK]{"x":1}[/RND_TASK] After.'),'Before.  After.');
  assert.equal(workProse('Progress. [RND_RESEARCH]{"unfinished":'),'Progress.');
  assert.doesNotMatch(workProse('Authorization: Bearer abcdef1234'),/abcdef1234/);
  assert.deepEqual(workSnapshot({private:true,messages:[{role:'assistant',content:'temporary'}]}).messages,[]);
});

test('two recent replies and sixty merged activity rows bound long-running research',()=>{
  const messages=Array.from({length:100},(_,i)=>({id:'reply-'+i,role:'assistant',activity:Array.from({length:100},(_,j)=>({id:'row-'+j,kind:'tool',title:'Tool '+j,status:'done',outcomeConfirmed:true}))}));
  const snapshot=workSnapshot({id:'rnd',messages});assert.equal(snapshot.messages.length,2);assert.equal(snapshot.messages[0].rows.length,50);
  const rows=workStreamRows([{id:'rnd',label:'R&D',snapshot}]);assert.equal(rows.length,60);assert.equal(new Set(rows.map(row=>row.id)).size,60);
});

test('a finished or stale reply never presents a running tool as live, while separate sources keep identity',()=>{
  const snapshot=workSnapshot({id:'a',messages:[{id:'m',role:'assistant',activity:[{id:'t',kind:'tool',title:'Read',status:'running'}]}]});
  const rows=workStreamRows([{id:'a',label:'Conversation',snapshot},{id:'b',label:'R&D',snapshot:{...snapshot,running:true}}]);
  assert.equal(rows[0].status,'recorded');assert.equal(rows[0].live,false);assert.equal(rows[1].live,true);assert.notEqual(rows[0].id,rows[1].id);
});

function fixture({subscribe = subscribeWorkStream, shown = true, includeThinking = false} = {}) {
  const tasks = new Map(), handlers = new Map(), published = [], requests = [];
  let nextTimer = 0, event, resolve, reject;
  const document = {
    hidden: false,
    addEventListener: (key, fn) => handlers.set(key, fn),
    removeEventListener: key => handlers.delete(key),
  };
  const visibility = createWindowVisibility(document);
  visibility.setNativeVisible(shown);
  const close = subscribe({
    id: 'rnd', includeThinking, visibility,
    invoke(method, payload) {
      requests.push({method, payload});
      return new Promise((yes, no) => {
        resolve = yes;
        reject = no;
      });
    },
    onEvent(fn) {
      event = fn;
      return () => { event = null; };
    },
    publish: value => published.push(value),
    unavailable: () => published.push('unavailable'),
    setTimer(fn, ms) {
      tasks.set(++nextTimer, {fn, ms});
      return nextTimer;
    },
    clearTimer: id => tasks.delete(id),
  });
  const tick = () => {
    const [id, task] = tasks.entries().next().value || [];
    if (task) {
      tasks.delete(id);
      return task.fn();
    }
  };
  return {
    close, tasks, document, handlers, published, requests, visibility, tick,
    event: value => event?.(value),
    resolve: value => resolve(value), reject: error => reject(error),
    reads: () => requests.length,
  };
}

test('background activity coalesces into bounded snapshots, ignores other chats and serializes reads',async()=>{
  const f=fixture(),first=f.tick();assert.equal(f.reads(),1);
  for(let i=0;i<20;i++)f.event({type:'chat.activity',conversationId:'rnd'});
  assert.equal(f.tasks.size,0);f.resolve({id:'rnd',messages:[]});await first;
  assert.equal(f.tasks.size,1);assert.equal([...f.tasks.values()][0].ms,180);
  const second=f.tick();assert.equal(f.reads(),2);f.resolve({id:'rnd',messages:[]});await second;
  assert.equal([...f.tasks.values()][0].ms,5000);f.event({type:'chat.delta',conversationId:'other'});assert.equal([...f.tasks.values()][0].ms,5000);
  f.event({type:'chat.delta',conversationId:'rnd'});assert.equal([...f.tasks.values()][0].ms,180);
  const timer=[...f.tasks.keys()][0];for(let i=0;i<30;i++)f.event({type:'chat.delta',conversationId:'rnd'});
  assert.equal([...f.tasks.keys()][0],timer,'Continuous tokens must not postpone the refresh');f.close();assert.equal(f.tasks.size,0);
});

test('navigation and hidden windows reject late snapshots; visibility and reconnect refresh promptly',async()=>{
  const f=fixture(),first=f.tick();f.close();f.resolve({id:'old'});await first;assert.deepEqual(f.published,[]);assert.equal(f.handlers.size,0);
  const g=fixture(),pending=g.tick();g.document.hidden=true;g.handlers.get('visibilitychange')();g.resolve({id:'hidden'});await pending;assert.deepEqual(g.published,[]);assert.equal(g.tasks.size,0);
  g.document.hidden=false;g.handlers.get('visibilitychange')();assert.equal([...g.tasks.values()][0].ms,0);
  g.event({type:'transport.reconnected'});assert.equal(g.tasks.size,1);g.close();
});

test('native hide clears work even while Chromium reports visible', async t => {
  const f = fixture({includeThinking: true});
  t.after(f.close);
  const initial = f.tick();
  f.resolve('initial');
  await initial;
  assert.deepEqual(f.requests, [
    {method: 'conversations.work', payload: {id: 'rnd', includeThinking: true}},
  ]);
  assert.equal(f.tasks.values().next().value.ms, 5000);
  f.visibility.setNativeVisible(false);
  assert.equal(f.document.hidden, false);
  f.event({type: 'chat.activity', conversationId: 'rnd'});
  f.event({type: 'transport.reconnected'});
  assert.equal(f.tasks.size, 0);
  assert.equal(f.reads(), 1);
  f.visibility.setNativeVisible(true);
  assert.equal(f.tasks.values().next().value.ms, 0);
  const restored = f.tick();
  f.resolve('fresh');
  await restored;
  assert.deepEqual(f.published, ['initial', 'fresh']);
});

test('a mount after native hide waits for both window and document visibility', async t => {
  const f = fixture({shown: false});
  t.after(f.close);
  assert.equal(f.tasks.size, 0);
  f.document.hidden = true;
  f.handlers.get('visibilitychange')();
  f.visibility.setNativeVisible(true);
  assert.equal(f.tasks.size, 0);
  f.document.hidden = false;
  f.handlers.get('visibilitychange')();
  assert.equal(f.tasks.size, 1);
  assert.equal(f.tasks.values().next().value.ms, 0);
  const pending = f.tick();
  f.visibility.setNativeVisible(true);
  f.resolve('first visible snapshot');
  await pending;
  assert.equal(f.reads(), 1);
  assert.equal(f.tasks.values().next().value.ms, 5000);
});

for (const outcome of ['resolve', 'reject']) {
  test('a read spanning hide and restore discards its ' + outcome, async t => {
    const f = fixture();
    t.after(f.close);
    const previous = f.tick();
    f.visibility.setNativeVisible(false);
    f.visibility.setNativeVisible(true);
    f.event({type: 'chat.complete', conversationId: 'rnd'});
    assert.equal(f.tasks.size, 0);
    f[outcome]('old reply');
    await previous;
    assert.deepEqual(f.published, []);
    assert.equal(f.tasks.size, 1);
    assert.equal(f.tasks.values().next().value.ms, 0);
    const fresh = f.tick();
    f.resolve('fresh reply');
    await fresh;
    assert.deepEqual(f.published, ['fresh reply']);
  });
}

test('research status uses one scoped read, with a 15-second visible fallback', async t => {
  const f = fixture({subscribe: subscribeResearchStatus});
  t.after(f.close);
  const previous = f.tick();
  f.event({type: 'rnd.changed'});
  f.event({type: 'rnd.changed'});
  assert.equal(f.tasks.size, 0);
  f.resolve('initial status');
  await previous;
  assert.deepEqual(f.requests, [{method: 'rnd.view', payload: {scope: 'work'}}]);
  assert.equal(f.tasks.values().next().value.ms, 180);
  f.visibility.setNativeVisible(false);
  f.event({type: 'rnd.changed'});
  assert.equal(f.tasks.size, 0);
  f.visibility.setNativeVisible(true);
  const next = f.tick();
  f.resolve('fresh status');
  await next;
  f.event({type: 'chat.activity', conversationId: 'rnd'});
  assert.equal(f.tasks.values().next().value.ms, 15000);
  assert.deepEqual(f.published, ['initial status', 'fresh status']);
});
