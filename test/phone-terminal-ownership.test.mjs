import test from 'node:test';
import assert from 'node:assert/strict';
import {phoneTerminalFixture,phoneWorkSource} from './support/phone-terminal-fixture.mjs';

async function fixture(t){const f=await phoneTerminalFixture();t.after(()=>f.dispose());return f;}
const ids=view=>Array.from(view.value?.sessions||[],session=>session.id);
const state=f=>{const s=f.state();return JSON.parse(JSON.stringify({value:s.value,output:s.output,busy:s.busy,error:s.error,statusError:s.statusError||''}));};
const noOutput=f=>{assert.equal(f.state().output,null,'no retained output');assert.equal(f.view()?.outputVisible||false,false,'actual JSX hides output');};

test('bootstrap stays metadata-only and actual dispatch excludes user/private/background/channel sessions',async t=>{
 const f=await fixture(t);assert.deepEqual(ids(f.view()),['term-a','term-b']);
 assert.equal(f.terminalReads.length,0);assert.equal(f.calls.length,1);noOutput(f);
 await f.read('term-a');
 assert.equal(f.terminalReads.length,1);
 assert.deepEqual(f.terminalReads[0],{args:{id:'term-a',conversationId:'chat-a',cursor:4000,limit:8000},options:{agent:true}});
 assert.equal(f.view().output.id,'term-a');assert.equal(f.view().outputVisible,true);
 assert.equal(Object.hasOwn(f.view().value,'output'),false,'metadata does not retain a second output snapshot');
});

test('normal read remains bounded and stripped through the real snapshot method',async t=>{
 const f=await fixture(t);f.setBody('\x1b[31m'+'x'.repeat(9000)+'\x1b[0m\x00');await f.read('term-a');
 assert.equal(f.view().output.text.length,8000);assert.doesNotMatch(f.view().output.text,/\x1b|\x00/);
 assert.equal(f.calls.filter(call=>call.payload.id).length,1);
});

test('output carries the requested terminal title and markup labels that attribution',async t=>{
 const f=await fixture(t);await f.read('term-a');
 assert.equal(f.view().output.title,'Terminal A');assert.equal(f.view().output.conversationId,'chat-a');
 assert.match(phoneWorkSource,/<summary>[^<]*\{output.title\}/);
});

test('starting a different read clears the old snapshot while its explicit request waits',async t=>{
 const f=await fixture(t);await f.read('term-a');
 const gate=f.hold('output'),pending=f.read('term-b');await gate.ready;
 noOutput(f);assert.equal(f.state().busy,true);
 gate.release();await pending;assert.equal(f.view().output.id,'term-b');
});

for(const fail of [false,true])test('leaving Work retires pending '+(fail?'failure':'success')+' through return',async t=>{
 const f=await fixture(t),gate=f.hold('output'),pending=f.read('term-a');await gate.ready;
 f.set({active:false});const retired=state(f);
 if(fail)gate.fail('Retired read failure');else gate.release();await pending;
 assert.deepEqual(state(f),retired,'inactive state is untouched');
 f.set({active:true});await f.settle();noOutput(f);assert.equal(f.state().busy,false);assert.equal(f.state().error,'');
 assert.equal(f.calls.filter(call=>call.payload.id).length,1,'return never replays an output read');
});

for(const fail of [false,true])test('disconnect retires pending '+(fail?'failure':'success')+' through reconnect',async t=>{
 const f=await fixture(t),gate=f.hold('output'),pending=f.read('term-a');await gate.ready;
 f.set({online:false});if(fail)gate.fail('Retired offline failure');else gate.release();await pending;
 f.set({online:true});await f.settle();noOutput(f);assert.equal(f.state().error,'');assert.equal(f.state().busy,false);
 assert.equal(f.calls.filter(call=>call.payload.id).length,1);
 await f.read('term-b');assert.equal(f.view().output.id,'term-b');
});

for(const fail of [false,true])test('remote replacement isolates old '+(fail?'error':'output')+' and busy cleanup',async t=>{
 const f=await fixture(t),old=f.hold('output'),pa=f.read('term-a');await old.ready;
 f.set({remote:f.makeRemote()});await f.settle();
 const next=f.hold('output'),pb=f.read('term-b',{checkDisabled:false});await next.ready;
 if(fail)old.fail('Old connection failure');else old.release();await pa;
 assert.equal(f.state().busy,true,'replacement read still owns busy');noOutput(f);assert.equal(f.state().error,'');
 next.release();await pb;assert.equal(f.view().output.id,'term-b');assert.equal(f.state().busy,false);
});

for(const fail of [false,true])test('unmount makes no state writes after late '+(fail?'failure':'success'),async t=>{
 const f=await fixture(t),gate=f.hold('output'),pending=f.read('term-a');await gate.ready;
 f.unmount();const writes=f.stateWrites.length;if(fail)gate.fail();else gate.release();await pending;
 assert.equal(f.stateWrites.length,writes);assert.equal(f.stateWrites.some(write=>write.afterUnmount),false);
});

test('effect cleanup/setup replay retires the previous pending read',async t=>{
 const f=await fixture(t),gate=f.hold('output'),pending=f.read('term-a');await gate.ready;
 f.replayEffects();await f.settle();gate.release();await pending;
 noOutput(f);assert.equal(f.state().busy,false);assert.equal(f.state().error,'');
});

test('same-turn duplicate activation invokes the backend once',async t=>{
 const f=await fixture(t),gate=f.hold('output');
 const pa=f.read('term-a',{renderAfter:false}),pb=f.read('term-a',{renderAfter:false});f.view();await gate.ready;
 assert.equal(f.calls.filter(call=>call.payload.id).length,1);
 gate.release();await Promise.all([pa,pb]);assert.equal(f.view().output.id,'term-a');
});

test('current read failure remains visible across successful metadata refresh and permits explicit retry',async t=>{
 const f=await fixture(t),gate=f.hold('output'),pending=f.read('term-a');await gate.ready;
 gate.fail('Current read failed');await pending;assert.equal(f.state().error,'Current read failed');noOutput(f);
 f.refresh();await f.settle();assert.equal(f.state().error,'Current read failed','list success does not erase read failure');
 await f.read('term-a');assert.equal(f.state().error,'');assert.equal(f.view().output.id,'term-a');
});

for(const change of ['sharing off','session removed','chat private'])test('new authoritative metadata clears retained output: '+change,async t=>{
 const f=await fixture(t);await f.read('term-a');
 if(change==='sharing off')f.setAllowed(false);else if(change==='session removed')f.sessions.delete('term-a');else f.chats[0].private=true;
 f.refresh();await f.settle();noOutput(f);assert.equal(f.state().busy,false);
 if(change==='sharing off')assert.equal(f.view().disabled(f.view().value.sessions[0]),true);
 assert.equal(f.calls.filter(call=>call.payload.id).length,1,'metadata does not reread output');
});

for(const fail of [false,true])test('accepted revocation retires pending '+(fail?'error':'success')+' and releases busy immediately',async t=>{
 const f=await fixture(t),gate=f.hold('output'),pending=f.read('term-a');await gate.ready;
 f.setAllowed(false);f.refresh();await f.settle();noOutput(f);assert.equal(f.state().busy,false);
 const accepted=state(f);if(fail)gate.fail('Revoked read failed');else gate.release();await pending;
 assert.deepEqual(state(f),accepted);
});

for(const fail of [false,true])test('retired A cannot disturb replacement B after sharing returns: '+fail,async t=>{
 const f=await fixture(t),a=f.hold('output'),pa=f.read('term-a');await a.ready;
 f.setAllowed(false);f.refresh();await f.settle();
 f.setAllowed(true);f.refresh();await f.settle();
 const b=f.hold('output'),pb=f.read('term-b',{checkDisabled:false});await b.ready;
 if(fail)a.fail('Retired A failure');else a.release();await pa;
 assert.equal(f.state().busy,true);assert.equal(f.state().error,'');noOutput(f);
 b.release();await pb;assert.equal(f.view().output.id,'term-b');assert.equal(f.state().busy,false);
});

test('an older metadata list cannot overwrite the metadata acknowledged by a newer explicit read',async t=>{
 const f=await fixture(t),old=f.hold('list');f.refresh();await old.ready;
 f.sessions.get('term-a').title='Updated terminal A';f.sessions.get('term-a').status='exited';
 await f.read('term-a');const accepted=state(f);
 old.release();await f.settle();assert.deepEqual(state(f),accepted);
 assert.equal(f.view().value.sessions.find(session=>session.id==='term-a').title,'Updated terminal A');
});

test('an older list error cannot override a later read success',async t=>{
 const f=await fixture(t),old=f.hold('list');f.refresh();await old.ready;
 await f.read('term-a');const accepted=state(f);
 old.fail('Retired list error');await f.settle();assert.deepEqual(state(f),accepted);
});

test('a newer list stays authoritative when an earlier output reply finishes later',async t=>{
 const f=await fixture(t),old=f.hold('output'),pending=f.read('term-a');await old.ready;
 f.sessions.get('term-b').title='Updated terminal B';f.refresh();await f.settle();
 old.release();await pending;
 assert.equal(f.view().value.sessions.find(session=>session.id==='term-b').title,'Updated terminal B');
 assert.equal(f.view().output.id,'term-a','still-allowed explicitly requested output is accepted');
});

test('newer pending metadata does not discard a successful read when both still allow the session',async t=>{
 const f=await fixture(t),read=f.hold('output'),pending=f.read('term-a');await read.ready;
 const list=f.hold('list');f.refresh();await list.ready;
 read.release();await pending;assert.equal(f.view().output.id,'term-a');assert.equal(f.state().busy,false);
 list.release();await f.settle();assert.equal(f.view().output.id,'term-a');
});

test('newest list wins and stale list failure is ignored',async t=>{
 const f=await fixture(t),old=f.hold('list');f.refresh();await old.ready;
 f.sessions.get('term-b').status='running';f.refresh();await f.settle();const accepted=state(f);
 old.fail('Old list failure');await f.settle();assert.deepEqual(state(f),accepted);
});

test('actual backend rejects sharing changes during terminal read without revealing content',async t=>{
 const f=await fixture(t),gate=f.holdTerminalRead(),pending=f.read('term-a');await gate.ready;
 f.setAllowed(false);gate.release();await pending;noOutput(f);assert.match(f.state().error,/sharing changed/);
 assert.equal(f.state().busy,false);
});

test('actual backend rejects making the chat private while a read waits',async t=>{
 const f=await fixture(t),gate=f.holdTerminalRead(),pending=f.read('term-a');await gate.ready;
 f.chats[0].private=true;gate.release();await pending;noOutput(f);assert.match(f.state().error,/sharing changed/);
});

test('explicit read failure does not make a retired older list authoritative',async t=>{
 const f=await fixture(t);f.setAllowed(false);const list=f.hold('list');f.refresh();await list.ready;
 f.setAllowed(true);const read=f.hold('output'),pending=f.read('term-a');await read.ready;
 read.fail('Explicit attempt failed');await pending;list.release();await f.settle();
 assert.equal(f.state().error,'Explicit attempt failed');
 assert.equal(f.state().value.capabilities.terminalOutput,true,'latest-started metadata policy retains last accepted view');
 noOutput(f);
});

for(const change of [{active:false},{online:false}])test('committed lifetime change retires a reply before passive cleanup: '+Object.keys(change)[0],async t=>{
 const f=await fixture(t),gate=f.hold('output'),pending=f.read('term-a');await gate.ready;
 f.set(change,{deferPassive:true});const retired=state(f);gate.release();await pending;
 assert.deepEqual(state(f),retired,'layout cleanup already retired old output');noOutput(f);
});

test('an unsupported protocol list retires retained output and its pending replacement',async t=>{
 const f=await fixture(t);await f.read('term-a');
 const gate=f.hold('output'),pending=f.read('term-b');await gate.ready;
 const remote=f.props.remote,invoke=remote.invoke;remote.invoke=async function(method,payload){const result=await invoke.call(this,method,payload);return {...result,protocolVersion:0};};
 f.refresh();await f.settle();noOutput(f);assert.equal(f.state().busy,false);
 gate.release();await pending;noOutput(f);assert.equal(f.state().value.protocolVersion,0);
});

for(const missing of [false,true])test('missing or mismatched output never appears: missing='+missing,async t=>{
 const f=await fixture(t),remote=f.props.remote,invoke=remote.invoke;
 remote.invoke=async function(method,payload){const result=await invoke.call(this,method,payload);return payload?.id?{...result,output:missing?undefined:{...result.output,id:'different-terminal'}}:result;};
 await f.read('term-a');noOutput(f);assert.match(f.state().error,/no longer available/);assert.equal(f.state().busy,false);
});

test('current metadata failure retains the attributed observation and the next refresh recovers',async t=>{
 const f=await fixture(t);await f.read('term-a');const output=f.state().output;
 const gate=f.hold('list');f.refresh();await gate.ready;gate.fail('Synthetic list failure');await f.settle();
 assert.match(f.state().statusError||f.state().error,/does not currently provide terminal status/);
 assert.deepEqual(f.state().output,output,'snapshot still has its original observed time');
 f.refresh();await f.settle();assert.equal(f.state().statusError||f.state().error,'');assert.deepEqual(f.state().output,output);
 assert.equal(f.calls.filter(call=>call.payload.id).length,1,'refresh never fetches terminal contents');
});

for(const change of [{active:false},{online:false}])test('a completed snapshot is cleared when its visit ends: '+Object.keys(change)[0],async t=>{
 const f=await fixture(t);await f.read('term-a');f.set(change);noOutput(f);
 f.set({active:true,online:true});await f.settle();noOutput(f);
 assert.equal(f.calls.filter(call=>call.payload.id).length,1);
});

test('a remote replacement retires old output at layout commit before passive list work',async t=>{
 const f=await fixture(t),gate=f.hold('output'),pending=f.read('term-a');await gate.ready;
 f.set({remote:f.makeRemote()},{deferPassive:true});gate.release();await pending;await f.settle();
 noOutput(f);assert.equal(f.state().busy,false);assert.equal(f.state().error,'');
 assert.equal(f.calls.filter(call=>call.payload.id).length,1);
});

test('a stale callback cannot dispatch an output read after a sharing-off list',async t=>{
 const f=await fixture(t);f.setAllowed(false);f.refresh();await f.settle();const count=f.calls.length;
 await f.read('term-a',{checkDisabled:false});noOutput(f);
 assert.equal(f.calls.length,count,'synchronous ownership/capability guard blocks dispatch');
 assert.equal(f.state().busy,false);
});
