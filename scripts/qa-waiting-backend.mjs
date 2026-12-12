// Synthetic IPC adapter for qa-waiting-adoption. Imports the production services.
import {mkdir,writeFile,readFile,stat} from 'node:fs/promises';
import assert from 'node:assert/strict';
import path from 'node:path';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {Store} from '../desktop/store.mjs';
import {Scratchpad} from '../desktop/scratchpad.mjs';
import {Workbench} from '../desktop/workbench.mjs';
import {AgentTriggers} from '../desktop/agent-triggers.mjs';
import {ArchiveStore} from '../desktop/archive.mjs';
import {LibrarySearch} from '../desktop/library-search.mjs';
import {windowChat,windowLibrary,stepDetails} from '../desktop/chat-window-view.mjs';
import {PROVIDER_CATALOG} from '../desktop/provider-catalog.mjs';
import {RunActivity} from '../desktop/activity.mjs';

export async function waitingBackend({profile,emit,resume=false,observe=()=>{}}) {
  // Resume is QA-only and fail-closed: never reconstruct expected data from IDs.
  const marker=path.join(profile,'qa-waiting-fixture.json');
  const fixture=resume?JSON.parse(await readFile(marker,'utf8')):null;
  if(resume){
    assert.equal(fixture.version,1);
    for(const key of ['retiring','linked','legacy','project','trigger'])assert.equal(typeof fixture.ids[key],'string');
    assert.equal(typeof fixture.noteId,'string');
    assert.ok((await stat(path.join(profile,'state.json'))).isFile());
  }
  const workspace=path.join(profile,'workspace'),folder=path.join(workspace,'watched');
  await mkdir(folder,{recursive:true});
  const store=new Store(profile,{workspace,journal:true});
  await store.init();
  if(!resume)Object.assign(store.state.settings,{provider:'codex',model:'auto',autoTitle:false,chatMemorySummaries:false,appearance:{motion:'reduced',companionEnabled:false},decisionLayer:{enabled:false},agent:{enabled:true,dailyBudget:20}});
  const notes=new Scratchpad({store,emit,scope:()=>workspace});
  const note=resume?store.state.scratchpad.notes.find(item=>item.id===fixture.noteId):await notes.create();
  assert.ok(note,'Persisted fixture note is missing');
  if(!resume)await notes.update({...note,title:'Toolbar note',text:'Earlier saved text',allowAI:false});
  const noteSave={gate:null,started:0,completed:0};
  const active=new Map(),calls=[],executions=[],searches=[];
  let agent;
  const workbench=new Workbench({store,emit,tasksChanged:()=>agent?.refresh(),execute:async task=>{
    observe({kind:'dispatch',taskId:task.id});
    executions.push({id:task.id,projectId:task.projectId,prompt:task.prompt});
    return {conversationId:'result-'+task.id,text:'Synthetic task completed'};
  }});
  agent=new AgentTriggers({store,emit,runTask:(id,extra)=>workbench.run(id,true,extra),setTimer:(fn,ms)=>setTimeout(fn,Math.min(ms,40))});
  let ids=fixture?.ids;
  if(!resume){
  const project=await workbench.saveProject({name:'Referenced project',instructions:'Synthetic instructions'});
  const taskInput={prompt:'Inspect synthetic files',provider:'codex',model:'auto',frequency:'daily',time:'09:00',delivery:'desktop',enabled:false};
  const retiring=await workbench.saveSchedule({...taskInput,name:'Retiring task'});
  const linked=await workbench.saveSchedule({...taskInput,name:'Linked schedule',projectId:project.id});
  const legacy=await workbench.saveSchedule({...taskInput,name:'Legacy missing project',enabled:true});
  const legacyTask=store.state.schedules.find(task=>task.id===legacy.id);
  Object.assign(legacyTask,{projectId:'removed-project',runsStarted:2,last:{status:'complete',conversationId:'previous-result'}});
  const trigger=await agent.saveTrigger({name:'Watched reports',folder,taskId:retiring.id,enabled:true,filter:'*.txt'});
  store.state.conversations=[
    {id:'title-hit',title:'ORBIT title',provider:'codex',updatedAt:'2026-01-02T00:00:00Z',messages:[{id:'title-user',role:'user',content:'Title match control'}]},
    {id:'content-hit',title:'Unicode history',provider:'codex',updatedAt:'2026-01-01T00:00:00Z',messages:[{id:'content-user',role:'user',content:'Earlier content'},{id:'content-answer',role:'assistant',provider:'codex',content:'Before 🛰 orbit CAFÉ after',activity:[{id:'narration',kind:'note',status:'done',text:'NESTEDNEEDLE in visible narration'},{id:'thought',kind:'thinking',status:'done',text:'SECRET_THOUGHT'}]}]},
    {id:'archived-hit',title:'Archived record',archived:true,provider:'codex',updatedAt:'2025-01-01T00:00:00Z',messages:[{id:'archived-message',role:'user',content:'orbit in archive'}]},
    {id:'private-hit',title:'ORBIT temporary',private:true,provider:'codex',messages:[{id:'temporary-message',role:'user',content:'orbit private'}]},
    {id:'streaming',title:'Streaming control',provider:'codex',updatedAt:'2026-01-03T00:00:00Z',messages:[{id:'stream-user',role:'user',content:'Stream control'},{id:'stream-answer',role:'assistant',provider:'codex',content:''}]},
  ];
  await store.save();
  ids={retiring:retiring.id,linked:linked.id,legacy:legacy.id,project:project.id,trigger:trigger.id};
  await writeFile(marker,JSON.stringify({version:1,ids,noteId:note.id}),{flag:'wx'});
  }
  const archive=new ArchiveStore(profile);await archive.init();
  const original='\uFEFFBefore\u0000AFTER_NUL café 🛰 '+('Page content 🧭 '.repeat(1100))+' FINAL_ARCHIVE_MARKER';
  if(!resume)await archive.importDocuments([
    {provider:'chatgpt',kind:'memory',title:'NUL memory',text:'SAVED_BEFORE\u0000SAVED_AFTER café 🛰',sourceFile:'synthetic-memory.json',sourceId:'memory-source'},
    {provider:'claude',kind:'conversation',title:'Paged Unicode record',text:original,sourceFile:'synthetic-conversation.json',sourceId:'conversation-source'},
  ]);
  const gate={hold:false,waiters:[],turns:0,release(){this.hold=false;for(const resolve of this.waiters.splice(0))resolve();}};
  const search=new LibrarySearch({getConversations:()=>store.state.conversations,scheduling:{maxSteps:16,yieldTurn:async()=>{
    gate.turns++;
    if(gate.hold)await new Promise(resolve=>gate.waiters.push(resolve));
    await nextTurn();
  }}});
  const streamChat=store.conversation('streaming'),streamReply=streamChat.messages.at(-1);
  const activity=new RunActivity(streamReply,{conversationId:streamChat.id,emit});
  const emptyMethods=new Set(['app.inspection.report','window.state','workspace.window.list','scratchpad.list','notes.list','memory.search','memory.list','memory.quality','browser.status','chat.queue.copy','themes.list']);
  const bootstrap=payload=>({settings:store.state.settings,providers:PROVIDER_CATALOG,connections:[{id:'codex',connected:true,available:true}],providerModels:{codex:[{id:'auto',label:'Default',isDefault:true}]},libraryCompact:payload.compact===true,conversations:windowLibrary(store.state.conversations,payload,active),workbench:workbench.view(),memories:[],memoryReview:{unreviewedCount:0},archive:archive.summary(),activeRuns:[...active].map(([conversationId])=>({conversationId})),queues:{},approvals:[],tools:[],usage:{},version:'synthetic',runtime:{capabilities:{localFiles:true,nativeBrowser:false,desktopControl:false}},security:{ready:true,protected:false,supported:true,needsRecovery:false}});
  async function invoke(caller,method,payload={}) {
    observe({kind:'ipc',method});
    calls.push({method,payload});
    switch(method){
      case 'security.status':return {ready:true,mode:'standard',protected:false,supported:true,needsRecovery:false};
      case 'bootstrap':return bootstrap(payload);
      case 'notes.view':return notes.view();
      case 'notes.save':{
        const gate=noteSave.gate;noteSave.started++;
        try{
          if(gate){await gate.promise;if(gate.fail){store.needsSnapshot=true;const original=store.writeState;store.writeState=async()=>{store.writeState=original;throw Error('Synthetic note save failure');};}}
          return await notes.update(payload);
        }finally{noteSave.completed++;if(noteSave.gate===gate)noteSave.gate=null;}
      }
      case 'projects.save':return workbench.saveProject(payload);
      case 'schedules.save':return workbench.saveSchedule(payload);
      case 'schedules.toggle':return workbench.toggle(payload.id,payload.enabled);
      case 'schedules.run':return workbench.run(payload.id,true);
      case 'workbench.remove':return workbench.remove(payload.kind,payload.id);
      case 'decision.status':return {settings:store.state.settings.decisionLayer,status:null,models:[],agent:agent.view()};
      case 'agent.saveTrigger':return agent.saveTrigger(payload);
      case 'agent.removeTrigger':return agent.removeTrigger(payload.id);
      case 'agent.chooseFolder':return folder;
      case 'settings.save':Object.assign(store.state.settings,payload);await store.save();agent.refresh();emit({type:'state.changed'});return store.state.settings;
      case 'conversations.search':{
        const result=await search.invoke(caller,method,payload);searches.push({query:payload.query,...result});return result;
      }
      case 'conversations.search.cancel':return search.invoke(caller,method,payload);
      case 'conversations.get':return payload.window?windowChat(store.conversation(payload.id),{running:active.has(payload.id)}):store.conversation(payload.id);
      case 'conversations.step':return stepDetails(store.state.conversations,payload);
      case 'conversations.work':return {conversationId:payload.id,running:active.has(payload.id),messages:store.conversation(payload.id).messages};
      case 'conversations.rename':store.conversation(payload.id).title=payload.title;await store.save();emit({type:'state.changed'});return {};
      case 'archive.search':return archive.search(payload.query,payload.limit);
      case 'archive.read':return archive.read(payload.id,payload.offset,payload.limit);
      case 'archive.importNow':return {canceled:true};
      case 'features.view':return {packages:[],previews:[],warning:''};
      case 'update.status':return {supported:false};
      case 'themes.live':return [];
      case 'scratchpad.status':return {notes:[],total:0};
      case 'data.exportInfo':return {};
      default:if(emptyMethods.has(method))return method.endsWith('.list')||method.startsWith('memory.')?[]:{};
        return {};
    }
  }
  agent.start();
  return {store,workbench,agent,archive,gate,search,calls,searches,executions,active,activity,folder,original,notes,noteSave,
    holdNoteSave(fail=false){if(noteSave.gate)throw Error('A note save is already held');let release;const promise=new Promise(resolve=>{release=resolve;});noteSave.gate={promise,release,fail};},
    releaseNoteSave(){noteSave.gate?.release();},
    async reopenNote(){await store.queue;const reopened=new Store(profile,{workspace,journal:true});await reopened.init();return reopened.state.scratchpad.notes.find(item=>item.id===note.id);},
    ids,fixture:{version:1,ids,noteId:note.id},invoke,emit,
    async file(name){await writeFile(path.join(folder,name),'Synthetic event');},
    stream(text){
      if(!active.has('streaming')){
        active.set('streaming',{});
        emit({type:'chat.started',conversationId:'streaming',provider:'codex',messageId:streamReply.id,userMessageId:streamChat.messages[0].id,text:streamChat.messages[0].content,startedAt:streamReply.startedAt});
      }
      const delta=activity.delta(text,'stream-answer');
      emit({type:'chat.delta',conversationId:'streaming',text:delta});
    },
    async finishStream(text){
      activity.finish(text);active.delete('streaming');await store.save();
      emit({type:'chat.complete',conversationId:'streaming'});
    },
    async close(){observe({kind:'close'});gate.release();noteSave.gate?.release();notes.close();agent.stop();workbench.stop();await store.queue;archive.close();},
  };
}
