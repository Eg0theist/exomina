import nodeTest from 'node:test';
const test=(name,run)=>nodeTest(name,{timeout:2000},run);
import assert from 'node:assert/strict';
import {researchFixture,turn} from './support/research-status-fixture.mjs';

const count=(f,method)=>f.calls.filter(call=>call.method===method).length;
const row=f=>f.view().view?.runs[0];

for(const outcome of ['success','failure']){
 test('pre-Stop read '+outcome+' cannot undo acknowledged stopped status',async t=>{
  const f=await researchFixture();t.after(()=>f.dispose());
  const old=f.hold();f.emit();await old.ready;
  await f.stop();await f.complete();
  assert.equal(row(f).status,'stopped');assert.equal(f.view().view.busy,false);
  const writes=f.writes.length;
  outcome==='success'?old.release():old.fail('Pre-Stop obsolete read');
  await f.settle();
  assert.equal(row(f).status,'stopped');assert.equal(f.view().error,'');
  assert.equal(f.view().view.busy,false);assert.equal(f.writes.length,writes,'retired read writes no state');
  assert.deepEqual(f.cancels,['synthetic-report-1']);
 });
 test('pre-Start read '+outcome+' cannot replace an acknowledged new run',async t=>{
  const f=await researchFixture({running:false});t.after(()=>f.dispose());f.changeTopic();
  const old=f.hold();f.emit();await old.ready;
  f.submit();await f.settle();assert.equal(row(f).status,'running');
  const id=row(f).id,writes=f.writes.length;
  outcome==='success'?old.release():old.fail('Pre-Start obsolete read');
  await f.settle();
  assert.equal(row(f).id,id);assert.equal(f.view().error,'');assert.equal(f.writes.length,writes);
  assert.equal(f.executions.length,1);
 });
}

test('completion events during a held Start acknowledgement are replayed after its older snapshot',async t=>{
 const f=await researchFixture({running:false});t.after(()=>f.dispose());f.changeTopic();
 const held=f.hold('research.start');f.submit();await held.ready;
 await f.complete();held.release();await f.settle();
 assert.equal(row(f).status,'complete');assert.equal(f.view().view.busy,false);
 assert.equal(f.view().busy,false);assert.equal(f.view().startDisabled,false);
 assert.equal(f.executions.length,1);assert.equal(count(f,'research.start'),1);
});

test('completion events during a held Stop acknowledgement retire its old busy snapshot',async t=>{
 const f=await researchFixture();t.after(()=>f.dispose());f.changeTopic();
 const held=f.hold('research.stop');const pending=f.stop();await held.ready;
 await f.complete();held.release();await pending;await f.settle();
 assert.equal(row(f).status,'stopped');assert.equal(f.view().view.busy,false);
 assert.equal(f.view().startDisabled,false);assert.equal(f.view().busy,false);
 assert.equal(count(f,'research.stop'),1);
});

test('events wait for a pending action and flush one current read after acknowledgement',async t=>{
 const f=await researchFixture();t.after(()=>f.dispose());
 const held=f.hold('research.stop','before'),pending=f.stop();await held.ready;
 const before=count(f,'research.view');f.emit();f.emit();f.emit();await f.settle();
 assert.equal(count(f,'research.view'),before,'no pre-mutation reads during the action');
 assert.equal(f.view().busy,true);
 held.release();await pending;await f.settle();
 assert.equal(count(f,'research.view'),before+1,'one deferred event read');
 assert.equal(row(f).status,'stopped');
});

test('event bursts retain one trailing read instead of overlapping or losing the change',async t=>{
 const f=await researchFixture();t.after(()=>f.dispose());
 const old=f.hold();f.emit();await old.ready;
 f.store.state.settings.browserEnabled=false;
 const before=count(f,'research.view');
 f.emit();f.emit();f.emit();f.emit();await f.settle();
 assert.equal(count(f,'research.view'),before,'coalesce events while read is pending');
 old.release();await f.settle();
 assert.equal(count(f,'research.view'),before+1);assert.equal(f.view().view.browserEnabled,false);
 assert.equal(f.view().error,'');
 f.emitOther();await f.settle();assert.equal(count(f,'research.view'),before+1);
});

test('a slow current read can finish through repeated events and then fetch their latest state',async t=>{
 const f=await researchFixture();t.after(()=>f.dispose());
 const first=f.hold();f.emit();await first.ready;
 f.emit();f.emit();const trailing=f.hold();
 first.release();await f.settle();assert.equal(trailing.claimed,true,'queued read starts after current settles');await trailing.ready;
 assert.equal(row(f).status,'running','slow read is allowed to finish');
 assert.equal(count(f,'research.view'),3,'initial plus current plus one queued read');
 trailing.release();await f.settle();assert.equal(f.view().error,'');
});

test('current read failure retains rows and a new successful event clears only the read error',async t=>{
 const f=await researchFixture();t.after(()=>f.dispose());
 const previous=structuredClone(f.view().view);
 const held=f.hold();f.emit();await held.ready;held.fail('Current view unavailable');await f.settle();
 assert.match(f.view().error,/Current view unavailable/);assert.deepEqual(f.view().view,previous);
 f.emit();await f.settle();assert.equal(f.view().error,'');assert.deepEqual(f.view().view,previous);
});

test('an event queued during a failed read is still read once after the failure',async t=>{
 const f=await researchFixture();t.after(()=>f.dispose());
 const held=f.hold();f.emit();await held.ready;f.emit();f.emit();
 f.store.state.settings.browserEnabled=false;
 held.fail('Earlier read failure');await f.settle();
 assert.equal(f.view().view.browserEnabled,false);assert.equal(f.view().error,'');
 assert.equal(count(f,'research.view'),3);
});

for(const method of ['start','stop']){
 test('duplicate '+method+' callbacks before another render send one mutation',async t=>{
  const f=await researchFixture({running:method==='stop'});t.after(()=>f.dispose());f.changeTopic();
  const held=f.hold('research.'+method,'before');
  if(method==='start'){f.submit({renderAfter:false});f.submit({renderAfter:false});}
  else{f.stop(f.runId,{renderAfter:false});f.stop(f.runId,{renderAfter:false});}
  await held.ready;await f.settle();
  assert.equal(count(f,'research.'+method),1);
  assert.equal(f.view().busy,true);assert.equal(f.view().questionDisabled,true);
  held.release();await f.settle();assert.equal(f.view().busy,false);assert.equal(f.view().error,'');
 });
 test('failed '+method+' reports its error across successful event refresh until explicit recovery',async t=>{
  const f=await researchFixture({running:method==='stop'});t.after(()=>f.dispose());f.changeTopic();
  const held=f.hold('research.'+method,'before');
  method==='start'?f.submit():f.stop();await held.ready;
  f.emit();held.fail('Explicit action rejected');await f.settle();
  assert.match(f.view().error,/Explicit action rejected/);assert.equal(f.view().busy,false);
  f.emit();await f.settle();assert.match(f.view().error,/Explicit action rejected/);
  method==='start'?f.submit():f.stop();await f.settle();
  assert.equal(f.view().error,'');assert.equal(count(f,'research.'+method),2);
 });
}

test('real failed Start persistence records failed status without retry and retains its error',async t=>{
 const f=await researchFixture({running:false});t.after(()=>f.dispose());f.changeTopic();
 f.failNextSave('Synthetic disk rejection');f.submit();await f.settle();
 assert.equal(f.executions.length,0);assert.equal(count(f,'research.start'),1);
 assert.equal(row(f).status,'failed');assert.match(f.view().error,/Synthetic disk rejection/);
 assert.equal(f.view().busy,false);assert.equal(f.view().view.busy,false);
 assert.equal(f.view().startDisabled,false);
 f.emit();await f.settle();assert.match(f.view().error,/Synthetic disk rejection/);
 f.submit();await f.settle();assert.equal(f.executions.length,1);assert.equal(row(f).status,'running');
});

for(const outcome of ['success','failure']){
 test('read '+outcome+' after unmount invokes no state setter',async t=>{
  const f=await researchFixture();t.after(()=>f.dispose());
  const held=f.hold();f.emit();await held.ready;f.unmount();
  outcome==='success'?held.release():held.fail('Detached read');await turn();
  assert.equal(f.writes.filter(write=>write.afterUnmount).length,0);
  assert.equal(f.listenerCount(),0);
 });
 for(const method of ['start','stop']){
  test(method+' '+outcome+' after unmount cannot publish or begin a refresh',async t=>{
   const f=await researchFixture({running:method==='stop'});t.after(()=>f.dispose());f.changeTopic();
   const held=f.hold('research.'+method,'before');
   method==='start'?f.submit():f.stop();await held.ready;
   const before=count(f,'research.view');f.unmount();
   outcome==='success'?held.release():held.fail('Detached action');await turn();
   assert.equal(f.writes.filter(write=>write.afterUnmount).length,0);
   assert.equal(count(f,'research.view'),before);assert.equal(f.listenerCount(),0);
  });
 }
 test('retired lifetime read '+outcome+' cannot disturb the new subscription',async t=>{
  const f=await researchFixture();t.after(()=>f.dispose());
  const held=f.hold();f.emit();await held.ready;
  f.store.state.settings.browserEnabled=false;f.replayEffects();await f.settle();
  assert.equal(f.listenerCount(),1);assert.equal(f.view().view.browserEnabled,false);
  const writes=f.writes.length;
  outcome==='success'?held.release():held.fail('Old lifetime read');await f.settle();
  assert.equal(f.writes.length,writes);assert.equal(f.view().error,'');assert.equal(f.view().view.browserEnabled,false);
 });
 test('retired lifetime action '+outcome+' cannot release a new pending action',async t=>{
  const f=await researchFixture();t.after(()=>f.dispose());
  const old=f.hold('research.stop','before');f.stop();await old.ready;
  f.replayEffects();await f.settle();assert.equal(f.view().busy,false);
  const current=f.hold('research.stop','before');f.stop();await current.ready;
  const writes=f.writes.length;
  outcome==='success'?old.release():old.fail('Old lifetime action');await f.settle();
  assert.equal(f.view().busy,true);assert.equal(f.view().error,'');
  assert.equal(f.writes.length,writes,'old completion does not own current state');
  current.release();await f.settle();assert.equal(f.view().busy,false);assert.equal(row(f).status,'stopped');
 });
}

test('actual controls and dispatch preserve explicit research limits, Stop and Open report',async t=>{
 const f=await researchFixture({running:false});t.after(()=>f.dispose());
 assert.equal(f.view().startDisabled,true,'question is required');
 f.changeTopic();assert.equal(f.view().startDisabled,false);
 f.submit();await f.settle();
 const run=row(f);assert.equal(run.provider,'codex');assert.equal(run.approach,'source_review');
 assert.equal(run.minutes,5);assert.equal(run.calls,18);
 assert.equal(f.view().stopVisible(run),true);assert.equal(f.view().questionDisabled,true);
 f.view().open(run);assert.deepEqual(f.opened,['synthetic-report-1']);
 await f.stop(run.id);await f.complete();assert.equal(f.view().stopVisible(row(f)),false);
 assert.equal(f.view().startDisabled,false);assert.equal(f.executions.length,1);
 assert.equal(count(f,'research.start'),1);assert.equal(count(f,'research.stop'),1);
});

for(const method of ['start','stop']){
 test('held post-'+method+' refresh keeps explicit controls consistent with the acknowledged run',async t=>{
  const f=await researchFixture({running:method==='stop'});t.after(()=>f.dispose());f.changeTopic();
  const refresh=f.hold(),ack=f.hold('research.'+method);
  method==='start'?f.submit():f.stop();await ack.ready;ack.release();await refresh.ready;await f.settle();
  assert.equal(f.view().busy,false,'action acknowledgement has settled');
  assert.equal(row(f).status,method==='start'?'running':'stopped');
  assert.equal(f.view().startDisabled,true,'acknowledged backend busy state excludes another Start');
  assert.equal(f.view().stopVisible(row(f)),method==='start');
  assert.equal(f.view().stopDisabled,false,'an acknowledged Start can still be stopped');
  assert.equal(f.executions.length,1);assert.equal(count(f,'research.'+method),1);
  refresh.release();await f.settle();assert.equal(f.view().error,'');
 });
 test('failed post-'+method+' refresh reports incomplete status and a later event recovers without repeating the action',async t=>{
  const f=await researchFixture({running:method==='stop'});t.after(()=>f.dispose());f.changeTopic();
  const refresh=f.hold();
  method==='start'?f.submit():f.stop();await refresh.ready;refresh.fail('Post-action status unavailable');await f.settle();
  assert.equal(row(f).status,method==='start'?'running':'stopped');
  assert.equal(f.view().busy,false);assert.match(f.view().error,/Could not refresh research: Post-action status unavailable/);
  const reads=count(f,'research.view');await f.settle();assert.equal(count(f,'research.view'),reads,'no automatic retry');
  await f.complete();assert.equal(row(f).status,method==='start'?'complete':'stopped');
  assert.equal(f.view().view.busy,false);assert.equal(f.view().error,'');assert.equal(f.view().startDisabled,false);
  assert.equal(f.executions.length,1);assert.equal(count(f,'research.'+method),1);
 });
}

for(const outcome of ['success','failure']){
 test('retired read '+outcome+' cannot release the current post-action read or its queued event',async t=>{
  const f=await researchFixture();t.after(()=>f.dispose());
  const old=f.hold();f.emit();await old.ready;
  const refresh=f.hold();f.stop();await refresh.ready;await f.settle();
  const before=count(f,'research.view'),writes=f.writes.length;
  f.emit();outcome==='success'?old.release():old.fail('Retired read failure');await f.settle();
  assert.equal(count(f,'research.view'),before);assert.equal(f.writes.length,writes);
  assert.equal(row(f).status,'stopped');assert.equal(f.view().error,'');
  refresh.release();await f.settle();assert.equal(count(f,'research.view'),before+1);
  assert.equal(row(f).status,'stopped');assert.equal(f.view().error,'');
 });
}

test('a settled stale Start callback remains backend-excluded before another render',async t=>{
 const f=await researchFixture({running:false});t.after(()=>f.dispose());f.changeTopic();
 const submit=f.view().submit;submit({preventDefault(){}});await turn();
 // Deliberately call an old callback after the in-flight lock has settled.
 // This does not assert ordinary React can expose that sequence.
 submit({preventDefault(){}});await f.settle();
 assert.equal(count(f,'research.start'),2,'component lock covers only overlapping actions');
 assert.equal(f.executions.length,1,'actual backend rejects a second active run');
 assert.match(f.view().error,/already active/);assert.equal(f.view().busy,false);
});
