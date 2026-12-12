import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../desktop/store.mjs';
import {durableReplace} from '../desktop/durable-state.mjs';
import {Scratchpad} from '../desktop/scratchpad.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

const turn=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve;const promise=new Promise(yes=>{resolve=yes;});return {promise,resolve};};
async function fixture(t,journal){
 let fault=null,ackFailure=false;
 const dir=await temporaryDirectory(t,'exomina-note-work-recovery-');
 const store=new Store(dir,{journal,writeState:async(...args)=>{if(fault==='before'){fault=null;throw Error('Synthetic checkpoint failure');}const result=await durableReplace(...args);if(fault==='after'){fault=null;throw Error('Synthetic unconfirmed checkpoint');}return result;}});
 await store.init();const realSave=store.save.bind(store);store.save=async(...args)=>{const rejectAck=ackFailure;ackFailure=false;const result=await realSave(...args);if(rejectAck)throw Error('Synthetic unconfirmed checkpoint acknowledgement');return result;};
 // Force injected writes through the real snapshot writer in either Store mode.
 const fail=(when='before')=>{store.needsSnapshot=true;store.state.syntheticFault=(store.state.syntheticFault||0)+1;if(when==='ack')ackFailure=true;else fault=when;};
 let executions=0,choices=0;const cancelled=[];
 const pad=new Scratchpad({store,scope:()=>dir,cancel:id=>cancelled.push(id),choose:async()=>{choices++;return {text:'{"noteId":null}'};},execute:async request=>{executions++;await request.onStarted('synthetic-chat');return {text:'Synthetic result'};}});
 t.after(()=>pad.close());
 await pad.configure({...pad.settings(),provider:'synthetic',enabled:true,onlyWhenIdle:false,maxSteps:3});
 const note=await pad.create();await pad.update({...note,title:'Synthetic task',text:'Check the synthetic result',allowAI:true});
 const job=await pad.enqueue({id:note.id,text:note.text});
 return {pad,store,dir,note,job,fail,cancelled,get executions(){return executions;},get choices(){return choices;}};
}
for(const journal of [false,true]){
 const mode=journal?'journal':'snapshot';
 test(mode+': rejected initial scan releases busy state and prevents automatic retry',async t=>{
  const f=await fixture(t,journal);f.fail();await assert.rejects(f.pad.scan(true),/checkpoint failure/);
  assert.equal(f.pad.view().scanning,false);assert.equal(f.choices,0);
  await f.pad.tick();await f.pad.pending;assert.equal(f.executions,0);assert.equal(f.choices,0);
 });
 test(mode+': rejected initial task save releases active ownership without execution',async t=>{
  const f=await fixture(t,journal);f.fail();await assert.rejects(f.pad.startItem(f.job.id,{manual:true}),/checkpoint failure/);
  assert.equal(f.pad.view().activeId,null);assert.equal(f.job.status,'paused');assert.equal(f.executions,0);
 });
 test(mode+': a handled progress-save failure cannot admit another execution',async t=>{
  const f=await fixture(t,journal);let calls=0;
  f.pad.execute=async request=>{calls++;await request.onStarted('synthetic-chat');if(calls===1){f.fail();await assert.rejects(f.pad.progress('synthetic-chat',{status:'continue',summary:'First synthetic checkpoint',nextStep:'Read back the synthetic output'}),/checkpoint failure/);}return {text:'Synthetic result'};};
  await f.pad.startItem(f.job.id,{manual:true});await f.pad.pending;
  assert.equal(calls,1);assert.equal(f.job.status,'paused');assert.equal(f.pad.settings().enabled,false);
 });
 test(mode+': enqueue persistence failure fences an already active result',async t=>{
  const f=await fixture(t,journal),gate=deferred(),started=deferred();let calls=0;
  f.pad.execute=async request=>{calls++;await request.onStarted('synthetic-chat');started.resolve();await gate.promise;return {text:'Synthetic result'};};
  await f.pad.startItem(f.job.id,{manual:true});await started.promise;
  f.fail();try{await assert.rejects(f.pad.enqueue({id:f.note.id,text:f.note.text}),/checkpoint failure/);}finally{gate.resolve();}
  await f.pad.pending;assert.equal(calls,1);assert.equal(f.job.status,'paused');assert.equal(f.pad.settings().enabled,false);
 });
}


for(const journal of [false,true]){
 const mode=journal?'journal':'snapshot';
 for(const timing of ['before','ack']){
  test(mode+': '+timing+' write rejection retains a save-only recovery until acknowledged',async t=>{
   const f=await fixture(t,journal);f.job.checkpoint='Earlier acknowledged checkpoint';f.job.steps=2;await f.pad.save();
   f.fail(timing);await assert.rejects(f.pad.startItem(f.job.id,{manual:true}),/checkpoint/);
   assert.ok(f.pad.view().workPersistenceFailure);assert.equal(f.pad.view().workPending,false);assert.equal(f.job.steps,2);
   for(const operation of [()=>f.pad.startItem(f.job.id,{manual:true}),()=>f.pad.scan(true),()=>f.pad.enqueue({id:f.note.id,text:f.note.text}),()=>f.pad.configure({...f.pad.settings(),enabled:true})])await assert.rejects(operation(),/Retry work save/);
   f.fail(timing);await assert.rejects(f.pad.retryWorkSave(),/checkpoint/);
   assert.ok(f.pad.view().workPersistenceFailure);await f.pad.tick();assert.equal(f.executions,0);assert.equal(f.choices,0);
   await f.pad.retryWorkSave();assert.equal(f.pad.view().workPersistenceFailure,null);assert.equal(f.pad.settings().enabled,false);assert.equal(f.job.status,'paused');assert.equal(f.job.checkpoint,'Earlier acknowledged checkpoint');
   const reopened=new Store(f.dir,{journal});await reopened.init();let calls=0;
   const restored=new Scratchpad({store:reopened,scope:()=>f.dir,execute:async()=>{calls++;},choose:async()=>{calls++;}});t.after(()=>restored.close());restored.start();await restored.tick();
   assert.equal(restored.view().workPersistenceFailure,null);assert.equal(restored.settings().enabled,false);assert.equal(restored.view().jobs[0].status,'paused');assert.equal(restored.view().jobs[0].checkpoint,'Earlier acknowledged checkpoint');assert.equal(calls,0);
   f.pad.execute=async request=>{await request.onStarted('explicit-resume');await f.pad.progress('explicit-resume',{status:'complete',summary:'Verified after explicit resume',evidence:['Synthetic read-back']});return {text:'Complete'};};
   await f.pad.startItem(f.job.id,{manual:true});await f.pad.pending;assert.equal(f.job.status,'complete');
  });
 }
 test(mode+': ordinary note saving persists the paused marker without clearing the barrier',async t=>{
  const f=await fixture(t,journal);f.fail();await assert.rejects(f.pad.startItem(f.job.id,{manual:true}));
  const saved=await f.pad.update({...f.pad.view().notes[0],text:'Check the synthetic result plus a later edit'});
  assert.match(saved.text,/later edit/);assert.ok(f.pad.view().workPersistenceFailure);
  const reopened=new Store(f.dir,{journal});await reopened.init();const restored=new Scratchpad({store:reopened});t.after(()=>restored.close());
  // A persisted marker must win over inconsistent legacy or external enabled state.
  reopened.state.scratchpad.settings.enabled=true;restored.start();await restored.tick();
  assert.equal(restored.settings().enabled,false);assert.equal(restored.view().jobs[0].status,'paused');assert.ok(restored.view().workPersistenceFailure);
  await assert.rejects(restored.startItem(f.job.id,{manual:true}),/Retry work save/);assert.equal(f.executions,0);
 });
 test(mode+': recovery waits for an active execution and rejects late chat callbacks and progress',async t=>{
  const f=await fixture(t,journal),gate=deferred(),started=deferred();let request,calls=0;
  f.pad.execute=async value=>{calls++;request=value;await value.onStarted('known-chat');started.resolve();await gate.promise;return {text:'Late result'};};
  await f.pad.startItem(f.job.id,{manual:true});await started.promise;
  try{
   f.fail();await assert.rejects(f.pad.enqueue({id:f.note.id,text:f.note.text}));
   assert.ok(f.cancelled.includes('known-chat'));assert.equal(f.pad.view().activeId,null);assert.equal(f.pad.view().workPending,true);
   await assert.rejects(f.pad.retryWorkSave(),/pending note work/);
   await request.onStarted('late-chat');assert.ok(f.cancelled.includes('late-chat'));assert.equal(f.job.conversationId,'known-chat');
   await assert.rejects(f.pad.progress('known-chat',{status:'complete',summary:'Late completion',evidence:['Unconfirmed']}),/Retry work save/);
  }finally{gate.resolve();}
  await f.pad.pending;assert.equal(calls,1);assert.equal(f.job.status,'paused');assert.equal(f.job.checkpoint,'');
  await f.pad.retryWorkSave();assert.equal(f.pad.settings().enabled,false);assert.equal(calls,1);
 });
 test(mode+': a pending admission save cannot dispatch after another work write fails',async t=>{
  const f=await fixture(t,journal),gate=deferred(),held=deferred(),realSave=f.store.save.bind(f.store);let hold=true;
  f.store.save=async(...args)=>{const delay=hold;hold=false;const result=await realSave(...args);if(delay){held.resolve();await gate.promise;}return result;};
  const starting=f.pad.startItem(f.job.id,{manual:true});await held.promise;
  try{f.fail();await assert.rejects(f.pad.enqueue({id:f.note.id,text:f.note.text}));await assert.rejects(f.pad.retryWorkSave(),/pending note work/);}finally{gate.resolve();}
  await starting;assert.equal(f.executions,0);assert.equal(f.job.status,'paused');await f.pad.retryWorkSave();assert.equal(f.executions,0);
 });
 test(mode+': a failed question report rolls back without leaving a phantom unanswered question',async t=>{
  const f=await fixture(t,journal);let calls=0;
  f.pad.execute=async request=>{calls++;await request.onStarted('question-chat');f.fail();await assert.rejects(f.pad.progress('question-chat',{status:'blocked',summary:'Need an input',question:'Which synthetic format?'}));return {text:'Handled tool rejection'};};
  await f.pad.startItem(f.job.id,{manual:true});await f.pad.pending;
  assert.equal(calls,1);assert.equal(f.job.status,'paused');assert.equal(f.job.clarification,undefined);assert.equal(f.job.report,undefined);await f.pad.retryWorkSave();
 });
 test(mode+': failed clarification answer restores the question and does not resume work',async t=>{
  const f=await fixture(t,journal);
  Object.assign(f.job,{status:'needs-answer',report:{status:'blocked',summary:'Choose a format'},clarification:{id:'synthetic-question',question:'Which format?',askedAt:'2026-11-11T00:00:00.000Z'}});await f.pad.save();
  f.fail();await assert.rejects(f.pad.answerClarification({id:f.job.id,clarificationId:'synthetic-question',answer:'Plain text'}));
  assert.equal(f.job.status,'needs-answer');assert.equal(f.job.clarification.id,'synthetic-question');assert.equal(f.job.clarifications,undefined);assert.equal(f.pad.view().activeId,null);assert.equal(f.executions,0);await f.pad.retryWorkSave();
 });
 test(mode+': planner late results are cancelled and cannot enqueue after failure',async t=>{
  const f=await fixture(t,journal),gate=deferred(),started=deferred();let request;
  f.pad.choose=async value=>{request=value;value.onStarted('planner-chat');started.resolve();await gate.promise;return {text:JSON.stringify({noteId:f.note.id,idea:f.note.text})};};
  const scan=f.pad.scan(true);await started.promise;const count=f.pad.view().jobs.length;
  try{f.fail();await assert.rejects(f.pad.enqueue({id:f.note.id,text:f.note.text}));await assert.rejects(f.pad.retryWorkSave(),/pending note work/);assert.equal(request.cancelled(),true);request.onStarted('late-planner');assert.ok(f.cancelled.includes('late-planner'));}finally{gate.resolve();}
  await scan;assert.equal(f.pad.view().scanning,false);assert.equal(f.pad.view().jobs.length,count+1);assert.ok(f.pad.view().jobs.every(job=>job.status==='paused'));await f.pad.retryWorkSave();assert.equal(f.executions,0);
 });
}

for(const journal of [false,true])test((journal?'journal':'snapshot')+': low-level post-replace failure preserves Store protection and the local barrier',async t=>{
 const f=await fixture(t,journal);f.fail('after');await assert.rejects(f.pad.startItem(f.job.id,{manual:true}),/unconfirmed checkpoint/);
 assert.ok(f.pad.view().workPersistenceFailure);assert.equal(f.pad.view().activeId,null);assert.equal(f.executions,0);
 if(journal){
  await assert.rejects(f.pad.retryWorkSave(),/Chat storage changed outside the writer/);
  assert.ok(f.pad.view().workPersistenceFailure);assert.equal(f.pad.settings().enabled,false);await f.pad.tick();assert.equal(f.executions,0);
 }else{await f.pad.retryWorkSave();assert.equal(f.pad.view().workPersistenceFailure,null);assert.equal(f.pad.settings().enabled,false);}
});

for(const journal of [false,true]){
 const mode=journal?'journal':'snapshot';
 test(mode+': recovery remains isolated until its own save acknowledgement',async t=>{
  const f=await fixture(t,journal);f.fail();await assert.rejects(f.pad.startItem(f.job.id,{manual:true}));
  const gate=deferred(),held=deferred(),realSave=f.store.save.bind(f.store);let hold=true;
  f.store.save=async(...args)=>{const delay=hold;hold=false;const result=await realSave(...args);if(delay){held.resolve();await gate.promise;}return result;};
  const recovery=f.pad.retryWorkSave();await held.promise;
  try{assert.ok(f.pad.view().workPersistenceFailure);await assert.rejects(f.pad.retryWorkSave(),/pending note work/);await assert.rejects(f.pad.startItem(f.job.id,{manual:true}),/Retry work save/);await f.pad.update({...f.pad.view().notes[0],title:'Later synthetic title'});assert.ok(f.pad.view().workPersistenceFailure);}finally{gate.resolve();}
  await recovery;assert.equal(f.pad.view().workPersistenceFailure,null);assert.equal(f.pad.settings().enabled,false);assert.equal(f.executions,0);
  const reopened=new Store(f.dir,{journal});await reopened.init();assert.equal(reopened.state.scratchpad.notes[0].title,'Later synthetic title');assert.equal(reopened.state.scratchpad.settings.enabled,false);
 });
 test(mode+': a newer work-save failure cannot be cleared by an older recovery acknowledgement',async t=>{
  const f=await fixture(t,journal);f.fail();await assert.rejects(f.pad.startItem(f.job.id,{manual:true}));
  const gate=deferred(),held=deferred(),realSave=f.store.save.bind(f.store);let hold=true;
  f.store.save=async(...args)=>{const delay=hold;hold=false;const result=await realSave(...args);if(delay){held.resolve();await gate.promise;}return result;};
  const recovery=f.pad.retryWorkSave();await held.promise;
  try{f.fail();await assert.rejects(f.pad.removeJob(f.job.id),/checkpoint failure/);}finally{gate.resolve();}
  await assert.rejects(recovery,/Another note-work save failed/);assert.ok(f.pad.view().workPersistenceFailure);assert.equal(f.pad.settings().enabled,false);await f.pad.tick();assert.equal(f.executions,0);
  await f.pad.retryWorkSave();assert.equal(f.pad.view().workPersistenceFailure,null);assert.equal(f.pad.view().jobs.length,0);assert.equal(f.executions,0);
 });
}

for(const journal of [false,true]){
 const mode=journal?'journal':'snapshot';
 test(mode+': review regression - progress cannot acknowledge after another work save fails',async t=>{
  const f=await fixture(t,journal),gate=deferred(),held=deferred();let acknowledged,error;
  f.pad.execute=async request=>{
   await request.onStarted('progress-race-chat');const realSave=f.store.save.bind(f.store);let hold=true;
   f.store.save=async(...args)=>{const delay=hold;hold=false;const result=await realSave(...args);if(delay){held.resolve();await gate.promise;}return result;};
   try{acknowledged=await f.pad.progress('progress-race-chat',{status:'continue',summary:'Pending report',nextStep:'Verify the result'});}catch(value){error=value;}
   return {text:'Handled synthetic response'};
  };
  await f.pad.startItem(f.job.id,{manual:true});await held.promise;
  try{f.fail();await assert.rejects(f.pad.enqueue({id:f.note.id,text:f.note.text}));}finally{gate.resolve();}
  await f.pad.pending;assert.equal(acknowledged,undefined);assert.match(error?.message||'',/changed|paused/);assert.equal(f.job.status,'paused');
 });
 test(mode+': review regression - recovery cannot overtake failed clarification rollback',async t=>{
  const f=await fixture(t,journal);Object.assign(f.job,{status:'needs-answer',report:{status:'blocked',summary:'Choose a format'},clarification:{id:'reentrant-question',question:'Which format?'}});await f.pad.save();
  let attempt,error,admitted=false;
  f.pad.emit=()=>{if(f.pad.workFailureState()&&f.pad.answering&&!attempt)attempt=f.pad.retryWorkSave().then(()=>{admitted=true;},value=>{error=value;});};
  f.fail();await assert.rejects(f.pad.answerClarification({id:f.job.id,clarificationId:'reentrant-question',answer:'Text'}));await attempt;
  assert.equal(admitted,false);assert.match(error?.message||'',/pending note work/);assert.equal(f.job.clarification.id,'reentrant-question');assert.ok(f.pad.view().workPersistenceFailure);
 });
 test(mode+': review regression - recovery cannot overtake failed initial-step rollback',async t=>{
  const f=await fixture(t,journal);f.job.steps=2;await f.pad.save();let attempt,error,admitted=false;
  f.pad.emit=()=>{if(f.pad.workFailureState()&&!attempt)attempt=f.pad.retryWorkSave().then(()=>{admitted=true;},value=>{error=value;});};
  f.fail();await assert.rejects(f.pad.startItem(f.job.id,{manual:true}));await attempt;
  assert.equal(admitted,false);assert.match(error?.message||'',/pending note work/);assert.equal(f.job.steps,2);assert.ok(f.pad.view().workPersistenceFailure);
 });
}

for(const journal of [false,true])test((journal?'journal':'snapshot')+': unrelated idle overview-budget failure does not create a note-work barrier',async t=>{
 const f=await fixture(t,journal);f.fail();await assert.rejects(f.pad.claimOverview(),/checkpoint failure/);
 assert.equal(f.pad.view().workPersistenceFailure,null);assert.equal(f.pad.settings().enabled,true);assert.equal(f.job.status,'queued');assert.equal(f.executions,0);
});
