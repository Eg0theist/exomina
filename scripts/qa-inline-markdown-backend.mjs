// Run-owned synthetic backend for the production App/preload. Never uses owner data.
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {Store} from '../desktop/store.mjs';
import {PROVIDER_CATALOG} from '../desktop/provider-catalog.mjs';
import {windowChat,windowLibrary} from '../desktop/chat-window-view.mjs';
import {inlineStressText} from '../test/support/inline-markdown-cases.mjs';
export async function inlineMarkdownBackend({profile,output}){
 const workspace=path.join(output,'workspace');await mkdir(workspace,{recursive:true});
 const store=new Store(profile,{workspace});await store.init();
 Object.assign(store.state.settings,{provider:'codex',model:'auto',interfaceView:'advanced',autoTitle:false,autoUpdate:false,closeToTray:false,quickAccess:false,memoryEnabled:false,chatMemoryEnabled:false,chatMemorySummaries:false,browserEnabled:false,desktopEnabled:false,attentionNotifications:false,decisionLayer:{enabled:false},agent:{enabled:false},sounds:{enabled:false},appearance:{motion:'reduced',companionEnabled:false}});
 store.state.conversations=['brackets','backticks'].map((family,index)=>({id:'inline-'+family,title:'Inline '+family,titleSource:'manual',provider:'codex',createdAt:'2026-01-01T00:00:00Z',updatedAt:new Date(Date.UTC(2026,0,1,0,index)).toISOString(),messages:[{id:'reply-'+family,role:'assistant',provider:'codex',content:inlineStressText(family,65536)}]}));
 await store.save();const calls=[];
 return {store,calls,async invoke(method,payload={}){
  calls.push({method});
  switch(method){
   case 'security.status':return {ready:true,mode:'standard',protected:false,supported:true,needsRecovery:false};
   case 'bootstrap':return {settings:store.state.settings,providers:PROVIDER_CATALOG,connections:[{id:'codex',connected:true,available:true}],providerModels:{codex:[{id:'auto',label:'Default',isDefault:true}]},libraryCompact:payload.compact===true,conversations:windowLibrary(store.state.conversations,payload),workbench:{projects:[],tasks:[],schedules:[],running:[]},memories:[],memoryReview:{unreviewedCount:0},archive:{documents:0},activeRuns:[],queues:{},approvals:[],tools:[],usage:{},version:'synthetic',runtime:{capabilities:{localFiles:true,nativeBrowser:false,desktopControl:false}},security:{ready:true,protected:false,supported:true,needsRecovery:false}};
   case 'conversations.get':return payload.window?windowChat(store.conversation(payload.id)):store.conversation(payload.id);
   case 'conversations.work':return {conversationId:payload.id,running:false,messages:store.conversation(payload.id).messages};
   case 'window.state':return {maximized:false};
   case 'window.chat':case 'window.hud':case 'workspace.browser.owner':return {};
   case 'features.hosts':return [];
   case 'workspace.window.list':case 'memory.list':case 'memory.search':case 'themes.list':case 'themes.live':return [];
   case 'notes.view':case 'scratchpad.status':return {notes:[],total:0};
   case 'features.view':return {packages:[],previews:[],warning:''};
   case 'update.status':return {supported:false};
   case 'app.inspection.report':case 'browser.status':case 'memory.quality':case 'chat.queue.copy':return {};
   default:throw Error('Unapproved synthetic route: '+method);
  }
 },async close(){await store.queue;}};
}
