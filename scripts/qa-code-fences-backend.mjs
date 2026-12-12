// Synthetic IPC for the real App; production storage, chat views and reply saving.
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {Store} from '../desktop/store.mjs';
import {PROVIDER_CATALOG} from '../desktop/provider-catalog.mjs';
import {windowChat,windowLibrary} from '../desktop/chat-window-view.mjs';
import {saveReplyExport} from '../desktop/reply-export-files.mjs';
import {annotatedFences} from '../test/support/code-fence-fixtures.mjs';
export async function codeFenceBackend({profile, workspace, output}) {
  await mkdir(workspace, {recursive: true});
  const store=new Store(profile,{workspace});await store.init();
  Object.assign(store.state.settings,{provider:'codex',model:'auto',interfaceView:'advanced',autoTitle:false,autoUpdate:false,closeToTray:false,quickAccess:false,memoryEnabled:false,chatMemoryEnabled:false,chatMemorySummaries:false,browserEnabled:false,desktopEnabled:false,attentionNotifications:false,decisionLayer:{enabled:false},agent:{enabled:false},sounds:{enabled:false},appearance:{motion:'reduced',companionEnabled:false}});
  store.state.conversations=annotatedFences.map((fixture,index)=>({id:'fence-'+fixture.id,title:'Fixture '+fixture.id,titleSource:'manual',provider:'codex',createdAt:'2026-01-01T00:00:00Z',updatedAt:new Date(Date.UTC(2026,0,1,0,index)).toISOString(),messages:[{id:'reply-'+fixture.id,role:'assistant',provider:'codex',content:fixture.source}]}));
  await store.save();const calls=[],saved=[];
  return {calls,saved,store,async invoke(method,payload={}){
    calls.push({method,payload:structuredClone(payload)});
    switch(method){
      case 'security.status':return {ready:true,mode:'standard',protected:false,supported:true,needsRecovery:false};
      case 'bootstrap':return {settings:store.state.settings,providers:PROVIDER_CATALOG,connections:[{id:'codex',connected:true,available:true}],providerModels:{codex:[{id:'auto',label:'Default',isDefault:true}]},libraryCompact:payload.compact===true,conversations:windowLibrary(store.state.conversations,payload),workbench:{projects:[],tasks:[],schedules:[],running:[]},memories:[],memoryReview:{unreviewedCount:0},archive:{documents:0},activeRuns:[],queues:{},approvals:[],tools:[],usage:{},version:'synthetic',runtime:{capabilities:{localFiles:true,nativeBrowser:false,desktopControl:false}},security:{ready:true,protected:false,supported:true,needsRecovery:false}};
      case 'conversations.get':return payload.window?windowChat(store.conversation(payload.id)):store.conversation(payload.id);
      case 'conversations.work':return {conversationId:payload.id,running:false,messages:store.conversation(payload.id).messages};
      case 'reply.export':{
        const destination=path.join(output,'saved-'+saved.length+'.'+payload.format);
        const result=await saveReplyExport(payload,{chooseFile:async()=>({canceled:false,filePath:destination}),excludePrivate:async target=>{if(target!==output&&path.dirname(target)!==output)throw Error('Fixture path escaped');}});
        saved.push({format:payload.format,text:payload.text,path:result.path});return result;
      }
      case 'window.state':return {maximized:false};
      case 'window.chat':case 'window.hud':case 'workspace.browser.owner':return {};
      case 'features.hosts':return [];
      case 'workspace.window.list':case 'memory.list':case 'memory.search':case 'themes.list':case 'themes.live':return [];
      case 'notes.view':return {notes:[],total:0};
      case 'scratchpad.status':return {notes:[],total:0};
      case 'features.view':return {packages:[],previews:[],warning:''};
      case 'update.status':return {supported:false};
      case 'app.inspection.report':case 'browser.status':case 'memory.quality':case 'chat.queue.copy':return {};
      default:throw Error('Unapproved synthetic route: '+method);
    }
  },async close(){await store.queue;}};
}
