// Synthetic profile and IPC for the built-App save-window qualification.
// The journal Store and Workbench run in Electron's main process.
import assert from 'node:assert/strict';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {Store} from '../desktop/store.mjs';
import {readLibrary} from '../desktop/state-journal.mjs';
import {Workbench} from '../desktop/workbench.mjs';
import {windowChat,windowLibrary} from '../desktop/chat-window-view.mjs';
import {PROVIDER_CATALOG} from '../desktop/provider-catalog.mjs';

export async function saveWindowBackend({profile,emit}) {
  const store=new Store(profile,{journal:true,journalAgeMs:Infinity,journalBytes:Infinity});
  await store.init();
  Object.assign(store.state.settings,{provider:'codex',model:'auto',autoTitle:false,chatMemorySummaries:false,appearance:{motion:'reduced',companionEnabled:false},decisionLayer:{enabled:false}});
  const workbench=new Workbench({store,emit,execute:async()=>{throw Error('No model requests in this fixture');}});
  const project=await workbench.saveProject({name:'Save workload project',instructions:'Original synthetic instructions'});
  const active=new Map(),calls=[],observations=[];
  let workload=null,sequence=0;
  const bootstrap=payload=>({settings:store.state.settings,providers:PROVIDER_CATALOG,connections:[{id:'codex',connected:true,available:true}],providerModels:{codex:[{id:'auto',label:'Default',isDefault:true}]},libraryCompact:payload.compact===true,conversations:windowLibrary(store.state.conversations,payload,active),workbench:workbench.view(),memories:[],memoryReview:{unreviewedCount:0},archive:{documents:0},activeRuns:[],queues:{},approvals:[],tools:[],usage:{},version:'synthetic',runtime:{capabilities:{localFiles:true,nativeBrowser:false,desktopControl:false}},security:{ready:true,protected:false,supported:true,needsRecovery:false}});
  async function prepare(chats,messages) {
    assert.ok(!workload||workload.done,'Previous workload must finish');
    assert.ok((chats===1&&messages===100000)||(chats===100&&messages===1000));
    store.state.conversations=Array.from({length:chats},(_,c)=>({id:'history-'+c,title:'Synthetic saved history '+c,provider:'codex',archived:true,updatedAt:'2026-01-01T00:00:00.000Z',messages:Array.from({length:messages},(_,m)=>({id:'message-'+m,role:m%2?'assistant':'user',content:'x'.repeat(128),createdAt:'2026-01-01T00:00:00.000Z'}))}));
    await store.save();await store.checkpoint();
    observations.length=0;calls.length=0;
    return {chats,messages:chats*messages};
  }
  function start() {
    assert.ok(!workload||workload.done,'No overlapping workload starts');
    const run=workload={id:++sequence,startedAt:Date.now(),done:false,rounds:[],mainTicks:0,maxMainGapMs:0};
    run.promise=(async()=>{
      let last=performance.now();
      const pulse=setInterval(()=>{const now=performance.now();run.maxMainGapMs=Math.max(run.maxMainGapMs,now-last);last=now;run.mainTicks++;},1);
      try {
        // Real saves only: no artificial storage latch or scheduler override.
        // Keep the workload bounded even if the UI journey ends early.
        while(Date.now()-run.startedAt<12000&&run.rounds.length<100) {
          const first=store.state.conversations[0];
          const round={startedAt:Date.now()};
          first.messages[0].content='Earlier history edit '+run.id+' / '+run.rounds.length;
          first.messages.at(-1).content='Recent history edit '+run.id+' / '+run.rounds.length;
          await store.save({recent:true});round.acknowledgedAt=Date.now();
          await store.queue;round.settledAt=Date.now();run.rounds.push(round);
          await nextTurn();
        }
        await store.queue;
      } catch(error) {run.error=error.stack;}
      finally {clearInterval(pulse);run.done=true;run.endedAt=Date.now();}
    })();
    return {id:run.id,startedAt:run.startedAt};
  }
  const summary=()=>workload?{id:workload.id,startedAt:workload.startedAt,endedAt:workload.endedAt,done:workload.done,error:workload.error,rounds:workload.rounds,mainTicks:workload.mainTicks,maxMainGapMs:workload.maxMainGapMs,observations:observations.slice()}:null;
  async function finish() {
    await workload.promise;assert.equal(workload.error,undefined);
    const expected=JSON.parse(JSON.stringify(store.state));
    const reopened=await readLibrary(profile);assert.deepEqual(reopened,expected);
    return {...summary(),reopened:{exact:true,chats:reopened.conversations.length,messages:reopened.conversations.reduce((n,c)=>n+c.messages.length,0),project:reopened.projects.find(p=>p.id===project.id)},calls:calls.slice()};
  }
  async function invoke(_caller,method,payload={}) {
    calls.push(method);
    switch(method) {
      case 'security.status':return {ready:true,mode:'standard',protected:false,supported:true,needsRecovery:false};
      case 'bootstrap':return bootstrap(payload);
      case 'projects.save':{
        observations.push({kind:'projectSaveEntry',value:payload.instructions,at:Date.now(),saving:store.saving,workloadId:workload?.id,workloadDone:workload?.done});
        return workbench.saveProject(payload);
      }
      case 'conversations.get':return payload.window?windowChat(store.conversation(payload.id),{}):store.conversation(payload.id);
      case 'features.view':return {packages:[],previews:[],warning:''};
      case 'update.status':return {supported:false};
      case 'themes.live':return [];
      case 'scratchpad.status':return {notes:[],total:0};
      case 'decision.status':return {settings:store.state.settings.decisionLayer,status:null,models:[],agent:{}};
      case 'qa.observe':observations.push({...payload,receivedAt:Date.now(),saving:store.saving,workloadId:workload?.id,workloadDone:workload?.done});return {};
      case 'chat.send':throw Error('Sending is outside this fixture');
      default:return {};
    }
  }
  return {store,workbench,project,prepare,start,summary,finish,invoke,async close(){await workload?.promise;await store.queue;workbench.stop();}};
}
