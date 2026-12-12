import test from 'node:test';
import assert from 'node:assert/strict';
import {createUsageUpdates} from '../src/usage-updates.js';
import {UsageTracker} from '../desktop/usage.mjs';
import {UsagePoller} from '../desktop/usage-poller.mjs';

const sample = used => ({codex:{windows:[{usedPercent:used}],resetCredits:{availableCount:used>=90?0:1},fetchStatus:'ready'}});
test('ordinary bootstrap and later refresh accept full snapshots',()=>{
  const updates=createUsageUpdates(),first=sample(20),second=sample(91);
  assert.equal(updates.snapshot(first,updates.read())({}),first);
  assert.equal(updates.snapshot(second,updates.read())(first),second);
});
for(const kind of ['bootstrap','refresh']){
  test(kind+' reply cannot replace a later usage event',()=>{
    const updates=createUsageUpdates(),read=updates.read(),current=updates.event(sample(99))({});
    assert.equal(updates.snapshot(sample(12),read)(current),current);
  });
}
test('newer accepted reply prevents an older reply even without events',()=>{
  const updates=createUsageUpdates(),old=updates.read(),fresh=updates.read(),current=sample(91);
  assert.equal(updates.snapshot(current,fresh)({}),current);
  assert.equal(updates.snapshot(sample(12),old)(current),current);
});
test('earlier reply is useful while a newer read is pending',()=>{
  const updates=createUsageUpdates(),old=updates.read(),fresh=updates.read(),first=sample(20),second=sample(91);
  assert.equal(updates.snapshot(first,old)({}),first);
  assert.equal(updates.snapshot(second,fresh)(first),second);
});
test('a newer failed or missing-usage read does not retire an older successful read',()=>{
  const updates=createUsageUpdates(),old=updates.read(),failed=updates.read(),current=sample(40),result=sample(60);
  assert.equal(updates.snapshot(undefined,failed)(current),current);
  assert.equal(updates.snapshot(result,old)(current),result);
});
test('event between read starts invalidates only the earlier read',()=>{
  const updates=createUsageUpdates(),old=updates.read(),current=updates.event(sample(50))({});
  const fresh=updates.read(),next=sample(70);
  assert.equal(updates.snapshot(sample(10),old)(current),current);
  assert.equal(updates.snapshot(next,fresh)(current),next);
});
for(const value of [{}, {codex:{fetchStatus:'error',error:'Unavailable',windows:[]}}, {codex:{fetchStatus:'refreshing',windows:[]}}]){
  test('full events preserve deletion or status against pending replies: '+JSON.stringify(value),()=>{
    const updates=createUsageUpdates(),read=updates.read(),current=updates.event(value)(sample(20));
    assert.equal(current,value);
    assert.equal(updates.snapshot(sample(12),read)(current),value);
  });
}
test('empty accepted reply removes providers instead of merging them',()=>{
  const updates=createUsageUpdates(),empty={};
  assert.equal(updates.snapshot(empty,updates.read())(sample(20)),empty);
});
test('missing or invalid events do not invalidate a valid pending read',()=>{
  for(const invalid of [undefined,null,[],0,'usage']){
    const updates=createUsageUpdates(),read=updates.read(),current=sample(20),next=sample(30);
    assert.equal(updates.event(invalid)(current),current);
    assert.equal(updates.snapshot(next,read)(current),next);
  }
});
test('duplicate and foreign tokens cannot publish',()=>{
  const updates=createUsageUpdates(),other=createUsageUpdates(),read=updates.read(),current=sample(20);
  assert.equal(updates.snapshot(current,read)({}),current);
  for(const token of [read,other.read(),{},undefined,null,1]){
    assert.equal(updates.snapshot(sample(5),token)(current),current);
  }
});
test('accepted and rejected reducers remain pure when React replays them',()=>{
  const updates=createUsageUpdates(),read=updates.read(),first=sample(20),accepted=updates.snapshot(first,read);
  const stale=updates.read(),second=sample(91),event=updates.event(second),rejected=updates.snapshot(sample(12),stale);
  for(let i=0;i<3;i++){
    assert.equal(accepted({}),first);assert.equal(event(first),second);assert.equal(rejected(second),second);
  }
  const final=sample(99);
  assert.equal(updates.snapshot(final,updates.read())(second),final);
});
test('provider changes invalidate a whole older snapshot without losing other current providers',()=>{
  const updates=createUsageUpdates(),read=updates.read();
  const current={...sample(91),claude:{windows:[{usedPercent:40}]}};
  updates.event(current);
  const stale={...sample(12),claude:{windows:[{usedPercent:60}]}};
  assert.equal(updates.snapshot(stale,read)(current),current);
});
test('separate renderers own separate tokens and event epochs',()=>{
  const one=createUsageUpdates(),two=createUsageUpdates(),read=two.read(),current=sample(20);
  one.event(sample(91));
  assert.equal(two.snapshot(current,read)({}),current);
});
test('real poller terminal success and failure are delivered even when their refresh replies are redundant',async()=>{
  const updates=createUsageUpdates();
  let visible={},fail=false;
  const tracker=new UsageTracker({emit:event=>{visible=updates.event(event.usage)(visible);}});
  const poller=new UsagePoller({tracker,connected:id=>id==='codex',providers:{codexUsage:async()=>{
    if(fail)throw Error('Synthetic failure');
    return {rateLimits:{primary:{usedPercent:91,windowDurationMins:300}}};
  }}});
  try {
    let read=updates.read(),response=await poller.refresh({details:true});
    visible=updates.snapshot(response,read)(visible);
    assert.equal(visible.codex.fetchStatus,'ready');assert.equal(visible.codex.windows[0].usedPercent,91);
    fail=true;read=updates.read();response=await poller.refresh();
    visible=updates.snapshot(response,read)(visible);
    assert.equal(visible.codex.fetchStatus,'error');assert.equal(visible.codex.windows[0].usedPercent,91);
    assert.equal(visible.codex.error,'Synthetic failure');
  }finally{poller.stop();}
});
