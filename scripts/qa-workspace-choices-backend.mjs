// Synthetic IPC fixture; folder actions, storage, Workbench and validation are real.
import path from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import {AsyncLocalStorage} from 'node:async_hooks';
import {Store} from '../desktop/store.mjs';
import {Workbench} from '../desktop/workbench.mjs';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {WorkspaceChoices} from '../desktop/workspace-choices.mjs';
import {isNativeProvider,PROVIDER_CATALOG} from '../desktop/provider-catalog.mjs';
import {samePath} from '../desktop/app-paths.mjs';
import {windowChat,windowLibrary} from '../desktop/chat-window-view.mjs';
import {readLibrary} from '../desktop/state-journal.mjs';

export async function workspaceChoicesBackend({root,emit}) {
  const profile=path.join(root,'data'),folders=Object.fromEntries(['first','second','third'].map(name=>[name,path.join(root,'project-'+name)]));
  for(const folder of Object.values(folders)){await mkdir(folder,{recursive:true});for(const file of ['one.txt','two.txt'])await writeFile(path.join(folder,file),'Synthetic '+file);}
  const store=new Store(profile,{workspace:folders.first,journal:true,journalAgeMs:Infinity,journalBytes:Infinity});await store.init();
  Object.assign(store.state.settings,{provider:'codex',model:'auto',autoTitle:false,chatMemorySummaries:false,appearance:{motion:'reduced',companionEnabled:false},decisionLayer:{enabled:false}});
  const active=new Map(),calls=[],dialogs=[],providers={workspace:folders.first},toolContext=new AsyncLocalStorage(),terminals={busy:false,hasRunning:()=>false};
  const workbench=new Workbench({store,emit,execute:async()=>{throw Error('No model requests in this fixture');}});
  let project=await workbench.saveProject({name:'Folder choice project',instructions:'Synthetic folder qualification'}),plan=null,paused=null;
  const chat=store.create('codex');chat.projectId=project.id;chat.title='Synthetic project chat';chat.titleSource='manual';
  const tools=new WorkspaceTools({dataDir:profile,getSettings:()=>({...store.state.settings,workspace:toolContext.getStore()?.workspace||store.state.settings.workspace}),approve:async()=>{throw Error('No tool execution in this fixture');}});
  const gate=async stage=>{if(plan?.pauseAt===stage){let release;const promise=new Promise(resolve=>release=resolve);paused={stage,release};await promise;paused=null;}};
  const dialog={
    async showOpenDialog(_window,options){if(!plan)throw Error('No synthetic dialog plan');dialogs.push({stage:'open',title:options.title,defaultPath:options.defaultPath});await gate('open');return {canceled:!!plan.cancel,filePaths:plan.files?plan.files.map(file=>path.join(folders[plan.folder||'first'],file)):[folders[plan.folder||'second']]};},
    async showMessageBox(_window,options){dialogs.push({stage:'trust',message:options.message});await gate('trust');return {response:plan.decline?0:1};}
  };
  const choices=new WorkspaceChoices({store,workbench,providers,dialog,getWindow:()=>null,active,getTerminals:()=>terminals,workspaceTools:tools,toolContext,stopVoice:()=>{},isNativeProvider,samePath,emit});
  async function reset(){
    if(paused)throw Error('Finish the pending synthetic dialog first');active.clear();terminals.busy=false;plan=null;calls.length=0;dialogs.length=0;
    project=workbench.project(project.id);project.name='Folder choice project';project.instructions='Synthetic folder qualification';project.folder=folders.first;project.files=['one.txt'];
    store.state.settings.workspace=folders.first;providers.workspace=folders.first;chat.sessions={'codex:auto':'synthetic-session','api:model':'synthetic-api'};chat.codexToolFingerprint='synthetic-fingerprint';await store.save();emit({type:'state.changed'});
    return {projectId:project.id,folders};
  }
  await reset();
  const bootstrap=payload=>({settings:store.state.settings,providers:PROVIDER_CATALOG,connections:[{id:'codex',connected:true,available:true}],providerModels:{codex:[{id:'auto',label:'Default',isDefault:true}]},libraryCompact:payload.compact===true,conversations:windowLibrary(store.state.conversations,payload,active),workbench:workbench.view(),memories:[],memoryReview:{unreviewedCount:0},archive:{documents:0},activeRuns:[],queues:{},approvals:[],tools:[],usage:{},version:'synthetic',runtime:{capabilities:{localFiles:true,nativeBrowser:false,desktopControl:false}},security:{ready:true,protected:false,supported:true,needsRecovery:false}});
  async function invoke(_sender,method,payload={}){
    calls.push(method);
    switch(method){
      case 'security.status':return {ready:true,mode:'standard',protected:false,supported:true,needsRecovery:false};
      case 'bootstrap':return bootstrap(payload);
      case 'workspace.choose':return choices.chooseWorkspace();
      case 'projects.folder':return choices.chooseProjectFolder(payload.id);
      case 'projects.files':return choices.chooseProjectFiles(payload.id);
      case 'projects.removeFile':return choices.removeProjectFile(payload.id,payload.file);
      case 'projects.save':return workbench.saveProject(payload);
      case 'workbench.remove':return workbench.remove(payload.kind,payload.id);
      case 'conversations.get':return payload.window?windowChat(store.conversation(payload.id),{}):store.conversation(payload.id);
      case 'settings.save':Object.assign(store.state.settings,payload);await store.save();emit({type:'state.changed'});return store.state.settings;
      case 'features.view':return {packages:[],previews:[],warning:''};
      case 'update.status':return {supported:false};
      case 'themes.live':return [];
      case 'scratchpad.status':return {notes:[],total:0};
      case 'decision.status':return {settings:store.state.settings.decisionLayer,status:null,models:[],agent:{}};
      case 'chat.send':throw Error('Provider sends are outside this fixture');
      default:return {};
    }
  }
  return {invoke,reset,configure(value){if(paused)throw Error('Dialog already paused');plan={...value};},paused:()=>paused?.stage||null,release(){if(!paused)throw Error('No paused dialog');paused.release();},activity(){active.set(chat.id,{message:{startedAt:new Date().toISOString()}});},
    async replaceProject(){project=await workbench.saveProject({id:project.id,name:'Changed project metadata',instructions:'New synthetic instructions'});},
    async competingFolder(){const previous=plan;plan={folder:'third'};try{await choices.chooseProjectFolder(project.id);}finally{plan=previous;}},
    failNextSave(){const write=store.writeState;store.needsSnapshot=true;store.writeState=async(...args)=>{store.writeState=write;throw Error('Synthetic write failure');};},
    async snapshot(){await store.queue;return {folders,workspace:store.state.settings.workspace,providerWorkspace:providers.workspace,project:structuredClone(workbench.project(project.id)),chat:structuredClone(chat),disk:await readLibrary(profile),calls:calls.slice(),dialogs:structuredClone(dialogs)};},
    async close(){if(paused)paused.release();await store.queue;tools.close();workbench.stop();}
  };
}
