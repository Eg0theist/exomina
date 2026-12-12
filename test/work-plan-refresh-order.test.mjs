import test from 'node:test';
import assert from 'node:assert/strict';
import {workPlanFixture,planInput,turn} from './support/work-plan-refresh-fixture.mjs';

function row(f){return f.view().plans.find(p=>p.id===f.planId);}
const viewCalls=f=>f.calls.filter(c=>c.method==='plans.view').length;

for(const method of ['pause','remove']){
 test('old poll cannot undo acknowledged '+method,async t=>{
  const f=await workPlanFixture({running:method==='pause'});t.after(()=>f.dispose());
  const old=f.hold();f.tick();await old.ready;
  await f.action(method);
  const expected=structuredClone(f.view().plans);const writes=f.writes.length;
  old.release();await f.settle();
  assert.deepEqual(f.view().plans,expected);
  assert.equal(f.writes.length,writes,'obsolete completion writes no state');
  assert.equal(method==='pause'?row(f).phase:f.view().plans.length,method==='pause'?'paused':0);
  assert.equal(f.sends.length,method==='pause'?1:0,'no automatic work');
 });
 test('old poll failure cannot add an error after acknowledged '+method,async t=>{
  const f=await workPlanFixture({running:method==='pause'});t.after(()=>f.dispose());
  const old=f.hold();f.tick();await old.ready;await f.action(method);
  const writes=f.writes.length;old.fail('Obsolete poll failure');await f.settle();
  assert.equal(f.view().error,'');
  assert.equal(f.writes.length,writes);
 });
 test('poll before '+method+' cannot publish during the pending mutation',async t=>{
  const f=await workPlanFixture({running:method==='pause'});t.after(()=>f.dispose());
  const old=f.hold();f.tick();await old.ready;
  const mutation=f.hold('plans.'+method,'before');const pending=f.action(method);await mutation.ready;
  const writes=f.writes.length;old.fail('Read predates action');await f.settle();
  assert.equal(f.view().error,'');
  assert.equal(f.writes.length,writes);
  assert.equal(f.view().busy,true);
  mutation.release();await pending;
 });
 test('poll ticks do not start obsolete reads during '+method,async t=>{
  const f=await workPlanFixture({running:method==='pause'});t.after(()=>f.dispose());
  const mutation=f.hold('plans.'+method,'before');const pending=f.action(method);await mutation.ready;
  const before=viewCalls(f);f.tick();f.tick();await f.settle();
  assert.equal(viewCalls(f),before,'polling waits for mutation');
  mutation.release();await pending;
  assert.equal(viewCalls(f),before+1,'one authoritative post-action read');
  f.tick();await f.settle();assert.equal(viewCalls(f),before+2,'future polling resumes');
 });
 test('duplicate '+method+' callbacks before another commit invoke mutation once',async t=>{
  const f=await workPlanFixture({running:method==='pause'});t.after(()=>f.dispose());
  const held=f.hold('plans.'+method,'before');
  const plan=row(f),first=f.view()[method](plan),second=f.view()[method](plan);
  await held.ready;
  assert.equal(f.calls.filter(c=>c.method==='plans.'+method).length,1);
  held.release();await Promise.all([first,second]);await f.settle();
  assert.equal(f.view().error,'');
 });
}

test('latest-started explicit read owns rows even if older completes first',async t=>{
 const f=await workPlanFixture();t.after(()=>f.dispose());
 const older=f.hold();const first=f.run('load');await older.ready;
 f.backend.plan(f.planId).name='New snapshot';
 const newer=f.hold();const second=f.run('load');await newer.ready;
 const writes=f.writes.length;older.release();await f.settle();
 assert.equal(f.writes.length,writes);
 assert.notEqual(row(f).name,'New snapshot','new request still pending');
 newer.release();await Promise.all([first,second]);await f.settle();assert.equal(row(f).name,'New snapshot');
});

test('older explicit read completed last cannot undo newer rows',async t=>{
 const f=await workPlanFixture();t.after(()=>f.dispose());
 const older=f.hold();const first=f.run('load');await older.ready;
 f.backend.plan(f.planId).name='Current snapshot';await f.run('load');await f.settle();
 assert.equal(row(f).name,'Current snapshot');
 older.release();await first;await f.settle();assert.equal(row(f).name,'Current snapshot');
});

test('older explicit read failure cannot replace latest successful read',async t=>{
 const f=await workPlanFixture();t.after(()=>f.dispose());
 const older=f.hold();const first=f.run('load');await older.ready;await f.run('load');await f.settle();
 const writes=f.writes.length;older.fail('Obsolete error');await first;await f.settle();
 assert.equal(f.view().error,'');assert.equal(f.writes.length,writes);
});

test('current read error retains last rows and a fresh successful poll clears it',async t=>{
 const f=await workPlanFixture();t.after(()=>f.dispose());
 const previous=structuredClone(f.view().plans);
 const held=f.hold();f.tick();await held.ready;held.fail('Current read failed');await f.settle();
 assert.match(f.view().error,/Current read failed/);assert.deepEqual(f.view().plans,previous);
 f.tick();await f.settle();assert.equal(f.view().error,'');assert.deepEqual(f.view().plans,previous);
});

test('older success cannot clear newer read failure or replace saved rows',async t=>{
 const f=await workPlanFixture();t.after(()=>f.dispose());
 const older=f.hold();const first=f.run('load');await older.ready;
 f.backend.plan(f.planId).name='Should not display from failed read';
 const newer=f.hold();const second=f.run('load');await newer.ready;newer.fail('Latest read failed');await second;await f.settle();
 const previous=structuredClone(f.view().plans),writes=f.writes.length;
 older.release();await first;await f.settle();
 assert.deepEqual(f.view().plans,previous);assert.match(f.view().error,/Latest read failed/);
 assert.equal(f.writes.length,writes);
});

test('mutation failure is retained across a successful periodic read and another action can recover',async t=>{
 const f=await workPlanFixture();t.after(()=>f.dispose());
 const mutation=f.hold('plans.pause','before'),pending=f.action('pause');await mutation.ready;
 mutation.fail('Pause was rejected');await pending;
 assert.match(f.view().error,/Pause was rejected/);assert.equal(f.view().busy,false);assert.equal(row(f).phase,'running');
 f.tick();await f.settle();assert.match(f.view().error,/Pause was rejected/);
 await f.action('pause');assert.equal(f.view().error,'');assert.equal(row(f).phase,'paused');
});

test('post-mutation read stays authoritative through polling ticks',async t=>{
 const f=await workPlanFixture();t.after(()=>f.dispose());
 const read=f.hold();const pending=f.action('pause');await read.ready;
 const count=viewCalls(f);f.tick();f.tick();await f.settle();
 assert.equal(viewCalls(f),count);assert.equal(f.view().busy,true);
 read.release();await pending;assert.equal(row(f).phase,'paused');assert.equal(f.view().busy,false);
});

test('a failed post-mutation read retains rows and releases busy for recovery without repeating mutation',async t=>{
 const f=await workPlanFixture();t.after(()=>f.dispose());
 const read=f.hold();const pending=f.action('pause');await read.ready;read.fail('Reload failed');await pending;
 assert.equal(f.backend.view()[0].phase,'paused');assert.equal(row(f).phase,'running','last readable snapshot retained');
 assert.match(f.view().error,/Reload failed/);assert.equal(f.view().busy,false);
 f.tick();await f.settle();assert.equal(row(f).phase,'paused');assert.equal(f.view().error,'');
 assert.equal(f.calls.filter(c=>c.method==='plans.pause').length,1);assert.equal(f.sends.length,1);
});

test('acknowledged create survives failed follow-up read without becoming a failed mutation',async t=>{
 const f=await workPlanFixture({running:false});t.after(()=>f.dispose());
 const read=f.hold();const pending=f.run('act','plans.create',planInput());await read.ready;
 read.fail('List unavailable');const saved=await pending;
 assert.ok(saved?.id,'acknowledged record returned despite refresh failure');
 assert.equal(f.backend.view().length,2);assert.match(f.view().error,/List unavailable/);
 assert.equal(f.calls.filter(c=>c.method==='plans.create').length,1);assert.equal(f.sends.length,0);
 f.tick();await f.settle();assert.equal(f.view().plans.length,2);assert.equal(f.view().error,'');
});

for(const outcome of ['success','failure']){
 test('pending read '+outcome+' after unmount writes no state',async t=>{
  const f=await workPlanFixture();t.after(()=>f.dispose());
  const held=f.hold();f.tick();await held.ready;f.unmount();
  outcome==='success'?held.release():held.fail('Detached read');await turn();
  assert.equal(f.lateSetters(),0);
 });
 test('pending mutation '+outcome+' after unmount starts no reload and writes no state',async t=>{
  const f=await workPlanFixture();t.after(()=>f.dispose());
  const held=f.hold('plans.pause','before'),pending=f.action('pause');await held.ready;
  const count=viewCalls(f);f.unmount();
  outcome==='success'?held.release():held.fail('Detached mutation');await pending;
  assert.equal(viewCalls(f),count);assert.equal(f.lateSetters(),0);
 });
}

test('unmount while action reload is pending suppresses list and busy/error completion',async t=>{
 const f=await workPlanFixture();t.after(()=>f.dispose());
 const read=f.hold();const pending=f.action('pause');await read.ready;f.unmount();read.release();await pending;
 assert.equal(f.lateSetters(),0);
});

test('effect replay invalidates old polls and a fresh lifetime can read',async t=>{
 const f=await workPlanFixture();t.after(()=>f.dispose());
 const older=f.hold();f.tick();await older.ready;
 f.backend.plan(f.planId).name='New effect session';f.replayEffects();await f.settle();
 assert.equal(row(f).name,'New effect session');
 const writes=f.writes.length;older.release();await f.settle();
 assert.equal(row(f).name,'New effect session');assert.equal(f.writes.length,writes);
});

test('effect replay detaches pending mutation completion and its error',async t=>{
 const f=await workPlanFixture();t.after(()=>f.dispose());
 const mutation=f.hold('plans.pause','before'),pending=f.action('pause');await mutation.ready;
 f.replayEffects();await f.settle();
 assert.equal(f.view().busy,false,'detached action does not disable new effect lifetime');
 const count=viewCalls(f),writes=f.writes.length;mutation.fail('Old effect action failed');await pending;
 assert.equal(viewCalls(f),count);assert.equal(f.writes.length,writes);assert.equal(f.view().error,'');
 await f.action('pause');assert.equal(row(f).phase,'paused');
});

test('explicit actions still use real backend stop and remove validation',async t=>{
 const f=await workPlanFixture();t.after(()=>f.dispose());
 await f.action('remove');assert.match(f.view().error,/Stop the running steps/);assert.equal(f.backend.view().length,1);
 await f.action('pause');assert.equal(f.active.size,0);assert.equal(f.cancels.length,1);
 await f.action('remove');assert.equal(f.backend.view().length,0);assert.equal(f.view().plans.length,0);
 assert.equal(f.sends.length,1);
});

test('slow periodic reads coalesce so timer ticks cannot starve their completion',async t=>{
 const f=await workPlanFixture();t.after(()=>f.dispose());
 f.backend.plan(f.planId).name='Slow but valid observation';
 const held=f.hold();f.tick();await held.ready;
 const count=viewCalls(f);f.tick();f.tick();f.tick();await f.settle();
 assert.equal(viewCalls(f),count,'one slow read in flight across repeated timer ticks');
 held.release();await f.settle();assert.equal(row(f).name,'Slow but valid observation');
 f.tick();await f.settle();assert.equal(viewCalls(f),count+1);
});

for(const outcome of ['success','failure']){
 test('read preceding a failed mutation cannot publish its '+outcome,async t=>{
  const f=await workPlanFixture();t.after(()=>f.dispose());
  const old=f.hold();f.tick();await old.ready;
  const mutation=f.hold('plans.pause','before'),pending=f.action('pause');await mutation.ready;
  mutation.fail('Latest action failed');await pending;const writes=f.writes.length;
  outcome==='success'?old.release():old.fail('Pre-action error');await f.settle();
  assert.equal(f.writes.length,writes);assert.match(f.view().error,/Latest action failed/);
  f.tick();await f.settle();assert.match(f.view().error,/Latest action failed/);
 });
 test('old-session action reload '+outcome+' cannot affect a new pending action',async t=>{
  const f=await workPlanFixture();t.after(()=>f.dispose());
  const read=f.hold(),first=f.action('pause');await read.ready;
  f.replayEffects();await f.settle();assert.equal(row(f).phase,'paused');
  const mutation=f.hold('plans.remove','before'),second=f.action('remove');await mutation.ready;
  const count=viewCalls(f),writes=f.writes.length;
  outcome==='success'?read.release():read.fail('Detached reload error');await first;
  assert.equal(viewCalls(f),count);assert.equal(f.writes.length,writes);
  assert.equal(f.view().busy,true);assert.equal(f.view().error,'');
  mutation.release();await second;assert.equal(f.view().plans.length,0);
 });
}

test('actual create submit closes unchanged form after acknowledgement even if only refresh fails',async t=>{
 const f=await workPlanFixture({running:false});t.after(()=>f.dispose());
 f.props.draftRequest={id:'draft-1',goal:'Synthetic saved goal',provider:'codex'};f.render();assert.ok(f.view().form);
 const read=f.hold(),pending=f.run('submit',{preventDefault(){}});await read.ready;
 read.fail('Only refresh failed');await pending;
 assert.equal(f.view().form,null);assert.equal(f.backend.view().length,2);
 assert.match(f.view().error,/Could not refresh work plans: Only refresh failed/);
 assert.equal(f.calls.filter(c=>c.method==='plans.create').length,1);assert.equal(f.sends.length,0);
});

test('actual create submit retains form when mutation itself fails',async t=>{
 const f=await workPlanFixture({running:false});t.after(()=>f.dispose());
 f.props.draftRequest={id:'draft-1',goal:'Synthetic retained goal',provider:'codex'};f.render();
 const before=structuredClone(f.view().form),mutation=f.hold('plans.create','before'),pending=f.run('submit',{preventDefault(){}});await mutation.ready;
 mutation.fail('Create rejected');await pending;
 assert.deepEqual(f.view().form,before);assert.equal(f.backend.view().length,1);assert.match(f.view().error,/Create rejected/);
});

test('unmounted create submit cannot clear form after mutation acknowledgement',async t=>{
 const f=await workPlanFixture({running:false});t.after(()=>f.dispose());
 f.props.draftRequest={id:'draft-1',goal:'Synthetic detached goal',provider:'codex'};f.render();
 const mutation=f.hold('plans.create','before'),pending=f.run('submit',{preventDefault(){}});await mutation.ready;
 const count=viewCalls(f);f.unmount();mutation.release();await pending;
 assert.equal(f.lateSetters(),0);assert.equal(viewCalls(f),count);assert.equal(f.backend.view().length,2);
});
