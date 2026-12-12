import test from 'node:test';
import assert from 'node:assert/strict';
import {ProviderManager} from '../desktop/providers.mjs';
import {Scratchpad,runNotePlanner} from '../desktop/scratchpad.mjs';
import {UpdateRestartGuard} from '../desktop/update-restart-guard.mjs';

const flush=()=>new Promise(setImmediate);
const target={provider:'codex',model:'auto'};
const workspace=process.cwd();

function outline(request) {
 return {text:JSON.stringify({
  overview:'Example overview',
  groups:[{
   title:'Example topic',summary:'Example summary',
   items:request.parts.map(part=>({
    sourceId:part.id,title:part.title,summary:'Example item',quote:part.text
   }))
  }]
 })};
}

async function fixture(t) {
 t.mock.timers.enable({apis:['setTimeout','Date']});
 const requests=[],cancellations=[];
 let saved,hold=false;
 const store={state:{},save:async()=>{saved=structuredClone(store.state);}};
 const runner=new ProviderManager({
  dataDir:workspace,workspace,spawnImpl:()=>assert.fail('Unexpected provider process')
 });
 runner.runOnce=async options=>{
  assert.deepEqual(options.toolDefinitions,[]);
  assert.equal(options.noTools,true);
  assert.equal(options.noPersistence,true);
  if (!hold) {
   return outline(requests.at(-1));
  }
  hold=false;
  const {promise,reject}=Promise.withResolvers();
  const {conversationId}=options;
  runner.active.set(conversationId,{provider:options.provider,reject});
  try {
   return await promise;
  } finally {
   runner.active.delete(conversationId);
  }
 };
 const cancel=runner.cancel.bind(runner);
 runner.cancel=id=>{
  cancellations.push(id);
  cancel(id);
 };
 const choose=request=>{
  requests.push(request);
  return runNotePlanner({runner,request,target,workspace});
 };
 const pad=new Scratchpad({store,choose,cancel:id=>runner.cancel(id)});
 t.after(()=>pad.close());
 const note=await pad.update({
  ...await pad.create(),title:'Example note',text:'First revision.',allowAI:true
 });
 await pad.organizer.prepare({provider:target.provider});
 await pad.organizer.pending;
 await pad.organizer.apply({id:pad.organizer.view().proposal.id});
 pad.organizer.start();
 hold=true;
 requests.length=0;
 const changed=await pad.update({...note,text:'Second revision.'});
 return {
  pad,runner,requests,cancellations,changed,
  savedOrganization:()=>saved.scratchpad.organization,
  reopen:()=>{
   pad.close();
   const reopened=new Scratchpad({
    store:{state:structuredClone(saved),save:async()=>{}},choose
   });
   reopened.organizer.start();
   t.after(()=>reopened.close());
   return reopened;
  }
 };
}

async function startAutomatic(t,f) {
 t.mock.timers.tick(5_000);
 await flush();
 assert.equal(f.requests.length,1);
 assert.equal(f.runner.active.size,1);
}

test('a native deadline retries the stale Overview and saves the latest revision',async t=>{
 const f=await fixture(t);
 const previous=f.pad.organizer.view().applied.id;
 await startAutomatic(t,f);
 t.mock.timers.tick(119_999);
 assert.equal(f.cancellations.length,0);
 t.mock.timers.tick(1);
 await f.pad.organizer.pending;
 assert.equal(f.cancellations.length,1);
 assert.equal(f.runner.requests.size,0);
 const waiting=f.pad.readOverview('synthetic-reader');
 assert.equal(waiting.refreshStatus,'waiting');
 assert.equal(waiting.refreshPending,true);
 assert.equal(waiting.stale,true);
 assert.equal(f.savedOrganization().applied.id,previous);
 assert.ok(!f.savedOrganization().pausedSignature);

 t.mock.timers.tick(29_999);
 await flush();
 assert.equal(f.requests.length,1);
 t.mock.timers.tick(1);
 await flush();
 await f.pad.organizer.pending;
 assert.equal(f.requests.length,2);
 assert.deepEqual(f.savedOrganization().applied.sources,[
  {id:f.changed.id,revision:f.changed.revision}
 ]);
 assert.equal(f.savedOrganization().undo.applied.id,previous);
 assert.ok(!f.savedOrganization().pausedSignature);
 const reopened=f.reopen();
 t.mock.timers.tick(120_000);
 assert.equal(reopened.readOverview('synthetic-reader').stale,false);
 assert.equal(f.requests.length,2);
 assert.equal(f.cancellations.length,1);
});

test('reopening during the deadline retry delay resumes from the saved stale Overview',async t=>{
 const f=await fixture(t);
 await startAutomatic(t,f);
 t.mock.timers.tick(120_000);
 await f.pad.organizer.pending;
 const reopened=f.reopen();
 t.mock.timers.tick(5_000);
 await flush();
 await reopened.organizer.pending;
 assert.equal(f.requests.length,2);
 assert.equal(reopened.readOverview('synthetic-reader').stale,false);
});

test('a manual deadline shows the correct cause and still requires an explicit retry',async t=>{
 const f=await fixture(t);
 await f.pad.organizer.refresh();
 await flush();
 assert.equal(f.runner.active.size,1);
 const previous=f.savedOrganization().applied.id;
 t.mock.timers.tick(120_000);
 await f.pad.organizer.pending;
 const view=f.pad.organizer.view();
 assert.equal(view.refreshStatus,'error');
 assert.equal(view.refreshPending,false);
 assert.match(view.error,/planning timed out/i);
 assert.equal(f.savedOrganization().applied.id,previous);
 const paused=f.reopen().organizer.view();
 assert.equal(paused.refreshStatus,'paused');
 assert.match(paused.refreshMessage,/planning timed out/i);
 t.mock.timers.tick(240_000);
 assert.equal(f.requests.length,1);
});

test('explicit Stop still persists a pause without a deadline retry',async t=>{
 const f=await fixture(t);
 await startAutomatic(t,f);
 f.pad.organizer.stop();
 await f.pad.organizer.pending;
 const reopened=f.reopen();
 t.mock.timers.tick(240_000);
 assert.equal(f.requests.length,1);
 assert.equal(f.cancellations.length,1);
 const view=reopened.organizer.view();
 assert.equal(view.refreshStatus,'paused');
 assert.match(view.refreshMessage,/Refresh stopped/);
});

test('the deadline waits for provider settlement and rejects a late success',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const guard=new UpdateRestartGuard({launch:async()=>{},finish:()=>{}});
 const {promise,resolve}=Promise.withResolvers();
 const cancellations=[];
 let startedId;
 const request={
  settings:{instructions:''},notes:[],previous:[],onStarted:id=>{startedId=id;}
 };
 const runner={run:()=>promise,cancel:id=>cancellations.push(id)};
 const running=guard.work(()=>runNotePlanner({runner,request,target,workspace}));
 const outcome=running.then(value=>({value}),error=>({error}));
 t.mock.timers.tick(120_000);
 await flush();
 assert.deepEqual(cancellations,[startedId]);
 assert.equal(guard.preparing,1);
 resolve({text:'Late response'});
 assert.equal((await outcome).error?.name,'TimeoutError');
 assert.equal(guard.preparing,0);
});

test('an early provider failure keeps its cause and clears the planner timer',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const cause=Error('Synthetic provider failure');
 const request={settings:{instructions:''},notes:[],previous:[],onStarted:()=>{}};
 const runner={
  run:async()=>{throw cause;},
  cancel:()=>assert.fail('A settled request must not be cancelled')
 };
 await assert.rejects(runNotePlanner({runner,request,target,workspace}),error=>error===cause);
 t.mock.timers.tick(120_000);
});
