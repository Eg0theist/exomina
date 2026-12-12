import test from 'node:test';
import assert from 'node:assert/strict';
import {UsageTracker} from '../desktop/usage.mjs';
import {UsagePoller} from '../desktop/usage-poller.mjs';
import {usageBlocksSelection} from '../desktop/model-preferences.mjs';

const tick=()=>new Promise(setImmediate);
const raw=(used=45,count=0,details=false)=>({rateLimits:{primary:{usedPercent:used,windowDurationMins:300}},rateLimitResetCredits:{availableCount:count,...(details?{credits:count?[{id:'test-credit',title:'Test credit',status:'available',resetType:'codexRateLimits',expiresAt:null}]:[]}: {})}});
function fixture(t){
 const calls=[],events=[];let connected=true;
 const tracker=new UsageTracker({emit:event=>events.push(event)});
 tracker.update('codex',raw(20,0));
 const poller=new UsagePoller({tracker,connected:id=>id==='codex'&&connected,providers:{codexUsage:options=>new Promise((resolve,reject)=>calls.push({options,resolve,reject}))}});
 t.after(()=>poller.stop());
 return{tracker,poller,calls,events,disconnect:()=>{connected=false;tracker.forget('codex');},reconnect:()=>{connected=true;}};
}
for(const outcome of ['success','failure']){
 test('older summary '+outcome+' cannot replace completed detailed usage',async t=>{
  const f=fixture(t);const old=f.poller.refresh(),current=f.poller.refresh({details:true});await tick();
  assert.equal(f.calls.length,2);f.calls[1].resolve(raw(91,0,true));await current;
  const snapshot=f.tracker.snapshot(),events=f.events.length;
  if(outcome==='success')f.calls[0].resolve(raw(12,1));else f.calls[0].reject(Error('Old read failed'));
  await old;assert.deepEqual(f.tracker.snapshot(),snapshot);assert.equal(f.events.length,events);
 });
 test('older summary '+outcome+' cannot settle the pending detailed view',async t=>{
  const f=fixture(t);const old=f.poller.refresh(),current=f.poller.refresh({details:true});await tick();
  const events=f.events.length;
  if(outcome==='success')f.calls[0].resolve(raw(12,1));else f.calls[0].reject(Error('Old read failed'));
  await old;assert.equal(f.tracker.snapshot().codex.fetchStatus,'refreshing');assert.equal(f.events.length,events);
  f.calls[1].resolve(raw(91,0,true));await current;assert.equal(f.tracker.snapshot().codex.windows[0].usedPercent,91);
 });
 test('live observation survives an older poll '+outcome,async t=>{
  const f=fixture(t);const old=f.poller.refresh();await tick();f.tracker.update('codex',raw(96,0,true));
  const snapshot=f.tracker.snapshot(),events=f.events.length;
  if(outcome==='success')f.calls[0].resolve(raw(12,1));else f.calls[0].reject(Error('Old read failed'));
  await old;assert.deepEqual(f.tracker.snapshot(),snapshot);assert.equal(f.events.length,events);
 });
}
test('background triggers join an active detailed request without downgrading it',async t=>{
 const f=fixture(t);const detail=f.poller.refresh({details:true});const summaries=[f.poller.refresh(),f.poller.refresh()];await tick();
 const count=f.calls.length;for(const call of f.calls)call.resolve(raw(88,1,call.options.details===true));await Promise.all([detail,...summaries]);
 assert.equal(count,1);assert.equal(f.tracker.snapshot().codex.resetCredits.credits[0].id,'test-credit');
});
test('obsolete summary completion cannot remove the newer pending read',async t=>{
 const f=fixture(t);const old=f.poller.refresh(),detail=f.poller.refresh({details:true});await tick();
 f.calls[0].resolve(raw());await old;const joined=f.poller.refresh({details:true});await tick();assert.equal(f.calls.length,2);
 f.calls[1].resolve(raw(92,0,true));await Promise.all([detail,joined]);assert.equal(f.tracker.snapshot().codex.windows[0].usedPercent,92);
});
test('new summary after detailed completion does not join an obsolete background read',async t=>{
 const f=fixture(t);const old=f.poller.refresh(),detail=f.poller.refresh({details:true});await tick();f.calls[1].resolve(raw(91,0,true));await detail;
 const fresh=f.poller.refresh();await tick();const count=f.calls.length;
 // Settle every deferred call before the assertion, including the baseline defect.
 f.calls[0].resolve(raw(12,1));if(f.calls[2])f.calls[2].resolve(raw(94,0));await Promise.all([old,fresh]);
 assert.equal(count,3);assert.equal(f.tracker.snapshot().codex.windows[0].usedPercent,94);
});
test('forget and reconnect invalidate old reads and permit a fresh read',async t=>{
 const f=fixture(t);const old=f.poller.refresh();await tick();f.disconnect();f.reconnect();
 const current=f.poller.refresh();await tick();const count=f.calls.length;
 f.calls[0].resolve(raw(12,1));if(f.calls[1])f.calls[1].resolve(raw(97,0));await Promise.all([old,current]);
 assert.equal(count,2);assert.equal(f.tracker.snapshot().codex.windows[0].usedPercent,97);
});
test('a fresh explicit read can replace a pending read invalidated by a live observation',async t=>{
 const f=fixture(t);const old=f.poller.refresh({details:true});await tick();f.tracker.update('codex',raw(90,0));
 const fresh=f.poller.refresh({details:true});await tick();const count=f.calls.length;
 f.calls[0].resolve(raw(12,1,true));if(f.calls[1])f.calls[1].resolve(raw(94,1,true));await Promise.all([old,fresh]);
 assert.equal(count,2);assert.equal(f.tracker.snapshot().codex.windows[0].usedPercent,94);
});
test('current failure preserves previous figures, reports stale and permits explicit recovery',async t=>{
 const f=fixture(t);const first=f.poller.refresh({details:true});await tick();f.calls[0].reject(Error('Current read unavailable'));await first;
 const failed=f.tracker.snapshot().codex;assert.equal(failed.windows[0].usedPercent,20);assert.equal(failed.fetchStatus,'error');assert.equal(failed.stale,true);assert.match(failed.error,/Current read unavailable/);
 const second=f.poller.refresh();await tick();f.calls[1].resolve(raw(30,0));await second;assert.equal(f.tracker.snapshot().codex.fetchStatus,'ready');assert.equal(f.calls.length,2);
});
test('latest detailed failure cannot be erased by older summary success',async t=>{
 const f=fixture(t);const old=f.poller.refresh(),detail=f.poller.refresh({details:true});await tick();f.calls[1].reject(Error('Current detailed read failed'));await detail;
 const snapshot=f.tracker.snapshot();f.calls[0].resolve(raw(12,1));await old;assert.deepEqual(f.tracker.snapshot(),snapshot);
});
test('stopped or disconnected pollers publish no late result',async t=>{
 for(const action of ['stop','disconnect']){
  const f=fixture(t);const pending=f.poller.refresh();await tick();if(action==='stop')f.poller.stop();else f.disconnect();
  const snapshot=f.tracker.snapshot(),events=f.events.length;f.calls[0].resolve(raw(99,1));await pending;
  assert.deepEqual(f.tracker.snapshot(),snapshot);assert.equal(f.events.length,events);
 }
});

test('late success cannot reopen availability after a newer exhausted observation',async t=>{
 const f=fixture(t);const old=f.poller.refresh();await tick();f.tracker.update('codex',raw(100,0,true));
 assert.equal(usageBlocksSelection(f.tracker.snapshot().codex,{provider:'codex'}),true);
 f.calls[0].resolve(raw(12,1));const result=await old;
 assert.equal(usageBlocksSelection(result.codex,{provider:'codex'}),true);assert.equal(result.codex.resetCredits.availableCount,0);
});
test('invalid observations do not steal publication ownership from a current poll',async t=>{
 const f=fixture(t);const pending=f.poller.refresh();await tick();assert.equal(f.tracker.update('codex',null),null);
 f.calls[0].resolve(raw(60,1));await pending;assert.equal(f.tracker.snapshot().codex.windows[0].usedPercent,60);
});
test('a synchronous observation during refreshing is newer than that read',async t=>{
 const f=fixture(t);let observed=false;
 f.tracker.emit=event=>{if(!observed&&event.usage.codex.fetchStatus==='refreshing'){observed=true;f.tracker.update('codex',raw(98,0,true));}};
 const old=f.poller.refresh();await tick();f.calls[0].resolve(raw(12,1));await old;
 assert.equal(f.tracker.snapshot().codex.windows[0].usedPercent,98);assert.equal(f.tracker.snapshot().codex.resetCredits.availableCount,0);
});
test('a new failure observation cannot be cleared by an older pending read',async t=>{
 const f=fixture(t);const old=f.poller.refresh();await tick();f.tracker.failed('codex',Error('New observation unavailable'));
 f.calls[0].resolve(raw(12,1));await old;assert.match(f.tracker.snapshot().codex.error,/New observation unavailable/);
});
test('provider reads expose no raw payload and repeated detail triggers coalesce',async t=>{
 const f=fixture(t);const a=f.poller.refreshProvider('codex',{details:true}),b=f.poller.refreshProvider('codex',{details:true});await tick();assert.equal(f.calls.length,1);
 f.calls[0].resolve(raw(66,1,true));assert.deepEqual(await Promise.all([a,b]),[undefined,undefined]);
 const c=f.poller.refreshProvider('codex');await tick();assert.equal(f.calls.length,2);f.calls[1].resolve(raw(67,1));await c;
 assert.equal(f.tracker.snapshot().codex.resetCredits.credits[0].id,'test-credit');
});
test('one provider observation does not invalidate another provider read',async t=>{
 const f=fixture(t);const old=f.poller.refresh();await tick();
 f.tracker.update('claude',{rate_limits:{five_hour:{utilization:99,resets_at:new Date(Date.now()+3600000).toISOString()}}});
 f.calls[0].resolve(raw(50,0));await old;assert.equal(f.tracker.snapshot().codex.windows[0].usedPercent,50);
 assert.equal(f.tracker.snapshot().claude.windows[0].usedPercent,99);
});

test('an older Muse observation ignored by its normalizer cannot strand a current refresh',
 async t => {
  const now = Date.now();
  const quota = (observedAtMs, usedPercent) => ({
   observedAtMs,
   tier: 'test',
   window: {usedPercent, windowDurationMins: 300, resetsAtMs: now + 3600000},
   weekly: {usedPercent: 30, resetsAtMs: now + 86400000},
  });
  const tracker = new UsageTracker();
  tracker.update('muse-code', quota(now, 20));
  let finish;
  const poller = new UsagePoller({
   tracker,
   connected: id => id === 'muse-code',
   providers: {museUsage: () => new Promise(resolve => { finish = resolve; })},
  });
  t.after(() => poller.stop());

  const pending = poller.refresh();
  await tick();
  tracker.update('muse-code', quota(now - 1000, 90));
  finish(quota(now + 100, 40));
  const ready = (await pending)['muse-code'];
  assert.equal(ready.fetchStatus, 'ready');
  assert.equal(ready.windows[0].usedPercent, 40);

  const old = poller.refresh();
  await tick();
  finish(quota(now, 95));
  const stale = (await old)['muse-code'];
  assert.deepEqual(stale.windows, ready.windows);
  assert.equal(stale.updatedAt, ready.updatedAt);
  assert.equal(poller.pending.size, 0);
  assert.equal(stale.fetchStatus, 'error');
  assert.equal(stale.stale, true);

  const retry = poller.refresh();
  await tick();
  finish(quota(now + 200, 42));
  const recovered = (await retry)['muse-code'];
  assert.equal(recovered.fetchStatus, 'ready');
  assert.equal(recovered.windows[0].usedPercent, 42);
 });

test('an incomplete Codex read retains reported credits and leaves its figures stale', async t => {
 const f = fixture(t);
 const before = f.tracker.snapshot().codex;
 const pending = f.poller.refresh({details: true});
 await tick();
 f.calls[0].resolve({rateLimitResetCredits: {availableCount: 2}});
 const stale = (await pending).codex;
 assert.deepEqual(stale.windows, before.windows);
 assert.equal(stale.updatedAt, before.updatedAt);
 assert.equal(stale.resetCredits.availableCount, 2);
 assert.equal(f.poller.pending.size, 0);
 assert.equal(stale.fetchStatus, 'error');
 assert.equal(stale.stale, true);
 assert.match(stale.error, /did not return usage percentages/);

 const retry = f.poller.refresh({details: true});
 await tick();
 assert.equal(f.calls.length, 2);
 f.calls[1].resolve(raw(43, 2, true));
 const recovered = (await retry).codex;
 assert.equal(recovered.fetchStatus, 'ready');
 assert.equal(recovered.windows[0].usedPercent, 43);
 assert.equal(recovered.resetCredits.credits[0].id, 'test-credit');
});

test('settling a poll preserves the restriction from a newer partial Codex observation',
 async t => {
  const f = fixture(t);
  const pending = f.poller.refresh();
  await tick();
  f.tracker.update('codex', {
   ordinaryUsageAllowed: false,
   rateLimitResetCredits: {availableCount: 2},
  });
  f.calls[0].resolve({...raw(10, 0), ordinaryUsageAllowed: true});
  const result = (await pending).codex;
  assert.equal(result.windows[0].usedPercent, 20);
  assert.equal(result.resetCredits.availableCount, 2);
  assert.equal(usageBlocksSelection(result, {provider: 'codex'}), true);
  assert.equal(f.poller.pending.size, 0);
  assert.equal(result.fetchStatus, 'error');
  assert.equal(result.stale, true);
 });

test('stop before dispatch retires every queued provider read', async () => {
 const calls = [];
 const events = [];
 const tracker = new UsageTracker({emit: event => events.push(event)});
 const poller = new UsagePoller({
  tracker,
  connected: id => ['codex', 'muse-code'].includes(id),
  providers: {
   async codexUsage() { calls.push('codex'); },
   async museUsage() { calls.push('muse-code'); },
  },
 });
 const pending = poller.refresh();
 poller.stop();
 const eventCount = events.length;
 await pending;
 assert.equal(poller.pending.size, 0);
 assert.equal(events.length, eventCount);
 assert.deepEqual(calls, []);
});
