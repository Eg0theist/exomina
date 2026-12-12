import test from 'node:test';
import assert from 'node:assert/strict';
import {LibraryEditor} from '../src/library-editor.js';
import {Workbench} from '../desktop/workbench.mjs';

const draft={name:'Original',instructions:'Original instructions'};
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};

test('an unchanged acknowledged draft closes once',()=>{
  const editor=new LibraryEditor();editor.open(draft);const op=editor.begin();
  assert.equal(editor.acknowledge(op,{id:'saved'}),'closed');assert.equal(editor.form,null);
  assert.equal(editor.acknowledge(op,{id:'saved'}),null);assert.equal(editor.finish(op),true);assert.equal(editor.finish(op),false);
});
test('a create acknowledgement keeps every newer field and only adds its id',()=>{
  const editor=new LibraryEditor();editor.open({...draft,enabled:false});const op=editor.begin();
  editor.edit({name:'Newer',instructions:'Newer instructions',enabled:true});
  assert.equal(editor.acknowledge(op,{id:'saved',name:'Server normalized',instructions:'Original instructions',enabled:false}),'edited');
  assert.deepEqual(editor.form,{name:'Newer',instructions:'Newer instructions',enabled:true,id:'saved'});
  assert.deepEqual(op.form,{...draft,enabled:false});assert.equal(editor.finish(op),true);
  const next=editor.begin();assert.equal(next.form.id,'saved');assert.equal(editor.acknowledge(next,{id:'saved'}),'closed');
});
test('equal-text retyping is still a newer revision',()=>{
  const editor=new LibraryEditor();editor.open(draft);const op=editor.begin();
  editor.edit({instructions:'Other'});editor.edit({instructions:draft.instructions});
  assert.equal(editor.acknowledge(op,{id:'saved'}),'edited');assert.deepEqual(editor.form,{...draft,id:'saved'});
});
for(const kind of ['same item','different item','new blank draft','closed editor'])test('a replacement visit owns its state: '+kind,()=>{
  const editor=new LibraryEditor();editor.open({...draft,id:'first'});const op=editor.begin();
  const replacement=kind==='closed editor'?null:kind==='new blank draft'?{name:'',instructions:''}:{...draft,id:kind==='same item'?'first':'second'};
  editor.open(replacement);assert.equal(editor.owns(op),false);assert.equal(editor.acknowledge(op,{id:'old-result'}),null);
  assert.deepEqual(editor.form,replacement);assert.equal(editor.begin(),null,'another visit remains visibly busy until original operation ends');
  assert.equal(editor.finish(op),true);assert.ok(editor.begin());
});
test('submission locks synchronously and an old completion cannot release a newer lock',()=>{
  const editor=new LibraryEditor();editor.open(draft);const first=editor.begin();assert.equal(editor.begin(),null);
  assert.equal(editor.finish(first),true);const next=editor.begin();assert.equal(editor.finish(first),false);assert.equal(editor.pending,next);
});
test('disposal retires writes and refreshes without releasing a subsequent lifetime',()=>{
  const editor=new LibraryEditor();editor.open(draft);const old=editor.begin();editor.dispose();
  editor.open(draft);const next=editor.begin();assert.equal(editor.current(old),false);assert.equal(editor.owns(old),false);
  assert.equal(editor.acknowledge(old,{id:'retired'}),null);assert.equal(editor.finish(old),false);assert.equal(editor.pending,next);assert.deepEqual(editor.form,draft);
});
test('source objects and submitted snapshots cannot be changed by later field edits',()=>{
  const editor=new LibraryEditor(),original={...draft};editor.open(original);original.name='External alias';const op=editor.begin();editor.edit({name:'Later'});
  assert.equal(op.form.name,'Original');assert.equal(editor.form.name,'Later');
});
test('editing without an open draft cannot recreate a retired editor',()=>{
  const editor=new LibraryEditor();assert.equal(editor.edit({name:'Late event'}),null);editor.open(draft);editor.open();assert.equal(editor.edit({name:'Late event'}),null);
});

for(const kind of ['project','prompt','schedule'])test('actual Workbench acknowledgement updates the retained '+kind+' instead of creating another',async()=>{
  const editor=new LibraryEditor(),gate=deferred();let held=true,writes=0;
  const store={state:{projects:[],prompts:[],schedules:[]},save:async()=>{writes++;if(held)await gate.promise;}};
  const work=new Workbench({store,execute:async()=>{throw Error('No model requests');}});
  const inputs={project:draft,prompt:{name:'Original',shortcut:'synthetic',text:'Original text'},schedule:{name:'Original',prompt:'Original prompt',provider:'codex',frequency:'daily',time:'09:00',delivery:'desktop',enabled:false}};
  const methods={project:'saveProject',prompt:'savePrompt',schedule:'saveSchedule'},collections={project:'projects',prompt:'prompts',schedule:'schedules'};
  editor.open(inputs[kind]);const op=editor.begin(),pending=work[methods[kind]](op.form);
  editor.edit({name:'Newer'});gate.resolve();const saved=await pending;editor.acknowledge(op,saved);editor.finish(op);
  held=false;const update=editor.begin();await work[methods[kind]](update.form);
  assert.equal(store.state[collections[kind]].length,1);assert.equal(store.state[collections[kind]][0].name,'Newer');assert.equal(writes,2);
});
test('a rejected actual Workbench write retains the draft and makes no automatic retry or rollback claim',async()=>{
  const editor=new LibraryEditor();editor.open(draft);const op=editor.begin();let writes=0;
  const store={state:{projects:[]},save:async()=>{writes++;throw Error('Synthetic write refusal');}};
  const work=new Workbench({store});await assert.rejects(work.saveProject(op.form),/Synthetic write refusal/);
  assert.deepEqual(editor.form,draft);assert.equal(store.state.projects.length,1,'production state mutation may precede failed acknowledgement');assert.equal(writes,1);assert.equal(editor.finish(op),true);
});

test('a finished operation cannot acknowledge or error a later save in the same visit',()=>{
  const editor=new LibraryEditor();editor.open(draft);const old=editor.begin();editor.finish(old);editor.edit({name:'Newer'});const next=editor.begin();
  assert.equal(editor.owns(old),false);assert.equal(editor.acknowledge(old,{id:'retired'}),null);assert.equal(editor.pending,next);assert.equal(editor.form.id,undefined);
});
