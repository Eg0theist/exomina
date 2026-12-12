import test from 'node:test';
import assert from 'node:assert/strict';
import {createFeatureActionFeedback} from '../src/feature-action-feedback.js';
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
function fixture(refresh=async()=>{}){
  let entries=[],pending=new Set();const snapshots=[];
  const actions=createFeatureActionFeedback({refresh,changed:(next,active)=>{entries=next;pending=active;snapshots.push({entries:next,pending:active});}});
  return {actions,snapshots,get entries(){return entries;},get pending(){return pending;}};
}
test('unrelated pending, success and dismissal preserve a failed action and its label',async()=>{
  const f=fixture(),gate=deferred();
  assert.equal(await f.actions.run('chat:a','A: Read chats',async()=>{throw Error('denied');}),false);
  const task=f.actions.run('disable:b','B: Turn off',()=>gate.promise,'B is off.');
  assert.deepEqual(f.entries.map(x=>x.status),['error','pending']);assert.deepEqual([...f.pending],['disable:b']);
  f.actions.dismiss('disable:b');assert.equal(f.entries.length,2);
  gate.resolve();assert.equal(await task,true);
  f.actions.dismiss('disable:b');assert.deepEqual(f.entries,[{key:'chat:a',label:'A: Read chats',status:'error',message:'denied'}]);
});
test('a later failure cannot be overwritten by an earlier pending completion',async()=>{
  const f=fixture(),gate=deferred();const task=f.actions.run('a','A',()=>gate.promise);
  await f.actions.run('b','B',async()=>{throw Error('B failed');});gate.resolve();await task;
  assert.deepEqual(f.entries.map(x=>[x.key,x.message]),[['b','B failed']]);
});
test('same-action double submission shares one pending operation and outcome',async()=>{
  const f=fixture(),gate=deferred();let calls=0;
  const first=f.actions.run('a','A',()=>{calls++;return gate.promise;});
  const duplicate=f.actions.run('a','A',()=>{calls++;});
  assert.equal(first,duplicate);await Promise.resolve();assert.equal(calls,1);
  gate.resolve();assert.equal(await first,true);assert.equal(f.entries.length,0);assert.equal(f.pending.size,0);
});
test('Stop has a separate key and can complete while a run request remains pending',async()=>{
  const f=fixture(),gate=deferred();const running=f.actions.run('poll:run','Run',()=>gate.promise);
  let stopped=0;assert.equal(await f.actions.run('poll:stop','Stop',async()=>{stopped++;}),true);
  assert.equal(stopped,1);assert.deepEqual([...f.pending],['poll:run']);gate.resolve();await running;
});
test('retry replaces only its own failure with pending, then removes routine success',async()=>{
  const f=fixture(),gate=deferred();
  await f.actions.run('a','A',()=>{throw Error('A failed');});await f.actions.run('b','B',()=>{throw Error('B failed');});
  const retry=f.actions.run('a','A retry',()=>gate.promise);
  assert.deepEqual(f.entries.map(x=>[x.label,x.status]),[['B','error'],['A retry','pending']]);
  gate.resolve();await retry;assert.deepEqual(f.entries.map(x=>x.label),['B']);
});
test('a completed mutation returns success when list refresh fails, without repeating work',async()=>{
  let writes=0,reads=0;const f=fixture(async()=>{reads++;throw Error('read unavailable');});
  assert.equal(await f.actions.run('limit','A: Limit',async()=>{writes++;}),true);
  assert.equal(writes,1);assert.equal(reads,1);assert.equal(f.pending.size,0);
  assert.equal(f.entries[0].status,'warning');assert.match(f.entries[0].message,/Action completed.*list could not refresh.*read unavailable/);
});
test('explicit refresh reads once, resolves refresh warnings and retains unrelated failures',async()=>{
  let fail=true,reads=0,writes=0;const f=fixture(async()=>{reads++;if(fail)throw Error('list failed');});
  await f.actions.run('save','Save',async()=>{writes++;},'Saved.');
  f.actions.fail('other','Other',Error('do not erase'));fail=false;
  assert.equal(await f.actions.refresh(),true);assert.equal(reads,2);assert.equal(writes,1);
  assert.deepEqual(f.entries.map(x=>[x.key,x.status,x.message]),[['save','success','Saved.'],['other','error','do not erase']]);
});
test('failed explicit refresh does not retry itself or erase completed-operation warnings',async()=>{
  let reads=0;const f=fixture(async()=>{reads++;throw Error('offline');});
  await f.actions.run('save','Save',async()=>{});assert.equal(await f.actions.refresh(),false);
  assert.equal(reads,2);assert.deepEqual(f.entries.map(x=>x.status),['warning','error']);assert.equal(f.pending.size,0);
});
test('operation failure remains a failure if the following refresh also rejects',async()=>{
  let writes=0;const f=fixture(async()=>{throw Error('read failed');});
  assert.equal(await f.actions.run('save','Save',async()=>{writes++;throw Error('write failed');}),false);
  assert.equal(writes,1);assert.equal(f.entries[0].message,'write failed');assert.equal(f.entries[0].status,'error');
});
test('useful result-dependent confirmation remains until dismissal',async()=>{
  const f=fixture();await f.actions.run('share','A: Share',async()=>({saved:'synthetic-file'}),result=>'Saved to '+result.saved);
  assert.equal(f.entries[0].message,'Saved to synthetic-file');f.actions.dismiss('share');assert.equal(f.entries.length,0);
});
test('successful explicit refresh clears initial load failure and routine refresh warnings',async()=>{
  let fail=true;const f=fixture(async()=>{if(fail)throw Error('offline');});f.actions.fail('load','Feature list',Error('offline'));
  await f.actions.run('save','Save',async()=>{});fail=false;await f.actions.refresh();assert.deepEqual(f.entries,[]);
});
test('snapshots do not retroactively change as another action is admitted',async()=>{
  const f=fixture();f.actions.notice('draft','Build','Request added.');const before=f.snapshots.at(-1);
  await f.actions.run('save','Save',async()=>{});assert.equal(before.entries.length,1);assert.equal(before.pending.size,0);
});
test('a refresh cannot clear newer warnings or replacement load errors',async()=>{
  const gate=deferred();let reads=0;
  const f=fixture(()=>{reads++;if(reads===2)return gate.promise;throw Error('read failed');});
  await f.actions.run('a','A',async()=>{});
  const refresh=f.actions.refresh();await Promise.resolve();
  f.actions.fail('load','Feature list',Error('new load failure'));
  await f.actions.run('b','B',async()=>{});gate.resolve();await refresh;
  assert.deepEqual(f.entries.map(x=>[x.key,x.status]),[['load','error'],['b','warning']]);
});
test('read-only recheck failure is reported as failed rather than as a completed mutation',async()=>{
  let reads=0;const read=async()=>{reads++;throw Error('controls unreadable');};const f=fixture(read);
  assert.equal(await f.actions.run('recheck:a','A: Check saved controls again',read,undefined,false),false);
  assert.equal(reads,1);assert.equal(f.entries[0].status,'error');assert.equal(f.entries[0].message,'controls unreadable');
});
test('controlled-input work captures the event value before its handler returns',async()=>{
  const f=fixture(),event={target:{checked:true}};let saved;
  const task=f.actions.run('automatic','Automatic tasks',()=>{saved=event.target.checked;});
  event.target.checked=false;
  await task;assert.equal(saved,true);
});
test('synchronous reentrant submission still shares the registered operation',async()=>{
  const f=fixture();let inner,calls=0;
  const outer=f.actions.run('a','A',()=>{calls++;inner=f.actions.run('a','A',()=>{calls++;});});
  assert.equal(inner,outer);assert.equal(await outer,true);assert.equal(calls,1);
});
