import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {TriggerSettingsState} from '../src/trigger-settings-state.js';
import {AgentTriggers} from '../desktop/agent-triggers.mjs';
import {Store} from '../desktop/store.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';

const draft={name:'Original',folder:path.resolve('synthetic-folder'),taskId:'synthetic-task',condition:'Original condition',filter:'',enabled:false};

test('save snapshots and user edits update synchronously, including equal-text retyping',()=>{
  const state=new TriggerSettingsState();const external={...draft};state.open(external);external.name='External mutation';
  const operation=state.begin('save');state.edit({name:'Newer',filter:'*.pdf',condition:'Newer condition',enabled:true});
  assert.deepEqual(operation.form,draft);assert.equal(state.begin('save'),null);
  assert.equal(state.acknowledge(operation,{id:'confirmed',name:'Normalized'}),'edited');
  assert.deepEqual(state.form,{...draft,name:'Newer',filter:'*.pdf',condition:'Newer condition',enabled:true,id:'confirmed'});
  assert.equal(state.revision,1,'acknowledgement is not a user edit');
  state.finish(operation);const next=state.begin('save');state.edit({name:'Other'});state.edit({name:'Newer'});
  assert.equal(state.acknowledge(next,{id:'confirmed'}),'edited');
});
test('an unchanged confirmed form closes once; a finished action cannot affect a new one',()=>{
  const state=new TriggerSettingsState();state.open(draft);const first=state.begin('save');
  assert.equal(state.acknowledge(first,{id:'confirmed'}),'closed');assert.equal(state.form,null);
  assert.equal(state.acknowledge(first,{id:'confirmed'}),null);assert.equal(state.finish(first),true);
  state.open(draft);const next=state.begin('save');assert.equal(state.finish(first),false);
  assert.equal(state.acknowledge(first,{id:'retired'}),null);assert.equal(state.pending,next);
});
for(const replacement of ['different','same','blank','closed'])test('save and folder completions leave a replacement visit alone: '+replacement,()=>{
  const state=new TriggerSettingsState();state.open({...draft,id:'first'});const operation=state.begin('save');
  const value=replacement==='closed'?null:replacement==='blank'?{name:'',folder:''}:{...draft,id:replacement==='same'?'first':'second'};
  state.open(value);assert.equal(state.owns(operation),false);
  assert.equal(state.acknowledge(operation,{id:'confirmed'}),null);assert.equal(state.chooseFolder(operation,'other-folder'),false);
  assert.deepEqual(state.form,value);assert.equal(state.begin('folder'),null);
  state.finish(operation);assert.ok(state.begin('panel'));
});
test('folder choice merges into newer unrelated fields only in the originating visit',()=>{
  const state=new TriggerSettingsState();state.open(draft);const operation=state.begin('folder');state.edit({name:'New name',condition:'Keep condition'});
  assert.equal(state.chooseFolder(operation,null),false);assert.equal(state.form.folder,draft.folder);
  assert.equal(state.chooseFolder(operation,'chosen-folder'),true);
  assert.deepEqual(state.form,{...draft,name:'New name',condition:'Keep condition',folder:'chosen-folder'});
});
test('a late field or folder event cannot recreate a closed form',()=>{
  const state=new TriggerSettingsState();assert.equal(state.edit({name:'Late'}),null);
  state.open(draft);const op=state.begin('folder');state.open();assert.equal(state.chooseFolder(op,'chosen'),false);assert.equal(state.form,null);
});
test('a cancellation can interrupt an action without releasing its lock or allowing duplicate cancellation',()=>{
  const state=new TriggerSettingsState();const regular=state.begin('panel');const cancel=state.begin('cancel',true);
  assert.ok(cancel);assert.equal(state.begin('cancel',true),null);assert.equal(state.begin('save'),null);
  assert.equal(state.finish(cancel),true);assert.equal(state.current(regular),true);assert.equal(state.begin('save'),null);
  assert.equal(state.finish(regular),true);assert.ok(state.begin('save'));
});
test('an owned cancellation blocks later actions and cannot release a later download',()=>{
  const state=new TriggerSettingsState();const cancel=state.begin('cancel',true);
  assert.equal(state.begin('download'),null);assert.equal(state.begin('panel'),null);
  assert.equal(state.finish(cancel),true);const download=state.begin('download');
  assert.equal(state.current(cancel),false);assert.equal(state.finish(cancel),false);assert.equal(state.pending,download);
  const current=state.begin('cancel',true);assert.equal(state.finish(cancel),false);assert.equal(state.interrupt,current);
});
test('disposal invalidates every operation and read; setup replay can acquire new ownership',()=>{
  const state=new TriggerSettingsState();state.open(draft);const action=state.begin('save'),cancel=state.begin('cancel',true),status=state.beginStatus();
  state.dispose();assert.equal(state.form,null);assert.equal(state.current(action),false);assert.equal(state.current(cancel),false);assert.equal(state.acceptsStatus(status),false);
  state.open(draft);const next=state.begin('folder'),nextRead=state.beginStatus();
  assert.equal(state.finish(action),false);assert.equal(state.finish(cancel),false);assert.equal(state.pending,next);assert.equal(state.acceptsStatus(nextRead),true);
});
test('only the latest-started status read may supply either success or failure',()=>{
  const state=new TriggerSettingsState(),older=state.beginStatus(),newer=state.beginStatus();
  assert.equal(state.acceptsStatus(older),false);assert.equal(state.acceptsStatus(newer),true);
  state.invalidateStatus();assert.equal(state.acceptsStatus(newer),false);
  const latest=state.beginStatus();assert.equal(state.acceptsStatus(latest),true);
});
test('repeated download progress invalidates reads even if its numeric values repeat',()=>{
  const state=new TriggerSettingsState(),first=state.beginStatus();state.invalidateStatus();const second=state.beginStatus();state.invalidateStatus();
  assert.equal(state.acceptsStatus(first),false);assert.equal(state.acceptsStatus(second),false);
});

test('real durable trigger creation reuses the confirmed id on a subsequent explicit save',async t=>{
  const directory=await temporaryDirectory(t,'exomina-trigger-settings-state-');
  const store=new Store(path.join(directory,'data'));await store.init();store.state.settings.agent={enabled:false};store.state.schedules=[{id:'synthetic-task'}];
  const agent=new AgentTriggers({store,watch:()=>{throw Error('No watchers');}});t.after(()=>agent.stop());
  const originalSave=store.save.bind(store);let release;const gate=new Promise(resolve=>release=resolve);let hold=true,writes=0;
  store.save=async()=>{writes++;if(hold)await gate;return originalSave();};
  const state=new TriggerSettingsState();state.open({...draft,folder:directory});const operation=state.begin('save');
  const pending=agent.saveTrigger(operation.form);state.edit({name:'Newer',condition:'Keep this condition'});
  hold=false;release();const saved=await pending;assert.equal(state.acknowledge(operation,saved),'edited');state.finish(operation);
  const next=state.begin('save');assert.equal(next.form.id,saved.id);await agent.saveTrigger(next.form);state.finish(next);
  assert.equal(writes,2);assert.equal(agent.triggers().length,1);assert.equal(agent.triggers()[0].name,'Newer');
  await store.queue;const reopened=new Store(path.join(directory,'data'));await reopened.init();
  assert.equal(reopened.state.agentTriggers.length,1);assert.equal(reopened.state.agentTriggers[0].condition,'Keep this condition');
});
test('a real service rejection after in-memory mutation leaves the draft with no automatic retry',async t=>{
  const directory=await temporaryDirectory(t,'exomina-trigger-settings-rejected-');
  const store=new Store(path.join(directory,'data'));await store.init();store.state.settings.agent={enabled:false};store.state.schedules=[{id:'synthetic-task'}];
  let writes=0;store.save=async()=>{writes++;throw Error('Synthetic persistence refusal');};
  const agent=new AgentTriggers({store});t.after(()=>agent.stop());
  const state=new TriggerSettingsState();state.open({...draft,folder:directory});const op=state.begin('save');
  await assert.rejects(agent.saveTrigger(op.form),/Synthetic persistence refusal/);state.finish(op);
  assert.equal(writes,1);assert.equal(store.state.agentTriggers.length,1,'the service may publish in memory before failed acknowledgement');
  assert.deepEqual(state.form,{...draft,folder:directory});assert.equal(state.form.id,undefined,'an unconfirmed id is not invented');
});
