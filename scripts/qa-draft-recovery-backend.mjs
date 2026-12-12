import {draftRecoveryMainCaller} from '../desktop/draft-recovery.mjs';
// Synthetic profile/IPC for the real production-built App. No provider calls.
import path from 'node:path';
import {Store} from '../desktop/store.mjs';
import {PROVIDER_CATALOG} from '../desktop/provider-catalog.mjs';
import {windowChat,windowLibrary} from '../desktop/chat-window-view.mjs';
import {DRAFT_CASES} from '../test/support/draft-recovery-cases.mjs';
export async function draftRecoveryBackend({profile,window,emit=()=>{},resume=false,baseline=false}){
 const store=new Store(profile,{workspace:path.join(profile,'workspace'),journal:true});await store.init();
 if(!resume){
  Object.assign(store.state.settings,{provider:'codex',model:'auto',interfaceView:'advanced',autoTitle:false,autoUpdate:false,closeToTray:false,memoryEnabled:false,chatMemoryEnabled:false,chatMemorySummaries:false,browserEnabled:false,desktopEnabled:false,attentionNotifications:false,sounds:{enabled:false},appearance:{motion:'reduced',companionEnabled:false}});
  store.state.conversations=DRAFT_CASES.map(({id,title})=>({id,title,titleSource:'manual',provider:'codex',updatedAt:'2026-01-01T00:00:00Z',messages:[{id:id+'-answer',role:'assistant',provider:'codex',content:'Synthetic draft recovery check. No AI was called.'}]}));await store.save();
 }
 const calls=[];let drafts,draftRoute;const caller={};
 if(!baseline){const {DraftRecovery,invokeDraftRecovery}=await import('../desktop/draft-recovery.mjs');drafts=await new DraftRecovery({file:path.join(profile,'draft-recovery.json'),eligible:id=>id==='new'||store.state.conversations.some(c=>c.id===id&&c.private!==true&&!c.clientScope),changed:()=>{emit({type:'drafts.changed'});emit({type:'state.changed'});}}).init();draftRoute=(method,payload)=>invokeDraftRecovery(drafts,method,payload,{caller,mainCaller:caller});}
 const bootstrap=payload=>({draftRecovery:drafts?.status(),settings:store.state.settings,providers:PROVIDER_CATALOG,connections:[{id:'codex',connected:true,available:true}],providerModels:{codex:[{id:'auto',label:'Default',isDefault:true}]},libraryCompact:payload.compact===true,conversations:windowLibrary(store.state.conversations,payload),workbench:{projects:[],tasks:[],schedules:[],running:[]},memories:[],memoryReview:{unreviewedCount:0},archive:{documents:0},activeRuns:[],queues:{},approvals:[],tools:[],usage:{},version:'synthetic',runtime:{capabilities:{localFiles:true,nativeBrowser:false,desktopControl:false}},security:{ready:true,mode:'standard',protected:false,supported:true,needsRecovery:false}});
 return {store,calls,drafts,accepts:event=>draftRecoveryMainCaller(event,window.webContents),
  async invoke(method,payload={}){
   calls.push({method,payload:structuredClone(payload)});
   if(method.startsWith('drafts.')&&drafts)return draftRoute(method,payload);
   switch(method){
    case 'security.status':return {ready:true,mode:'standard',protected:false,supported:true,needsRecovery:false};
    case 'bootstrap':return bootstrap(payload);
    case 'conversations.get':return payload.window?windowChat(store.conversation(payload.id)):store.conversation(payload.id);
    case 'conversations.work':return {conversationId:payload.id,running:false,messages:store.conversation(payload.id).messages};
    case 'chat.send':return {conversationId:payload.conversationId};
    case 'settings.save':Object.assign(store.state.settings,payload);await store.save();emit({type:'state.changed'});return store.state.settings;
    case 'window.state':return {maximized:false};
    case 'window.chat':case 'window.hud':case 'workspace.browser.owner':case 'app.inspection.report':case 'browser.status':case 'browser.select':case 'browser.show':case 'memory.quality':return {};
    case 'features.hosts':case 'workspace.window.list':case 'memory.list':case 'memory.search':case 'themes.list':case 'themes.live':return [];
    case 'notes.view':case 'scratchpad.status':return {notes:[],total:0};
    case 'features.view':return {packages:[],previews:[],warning:''};
    case 'update.status':return {supported:false};
    default:throw Error('Unapproved synthetic route: '+method);
   }
  },async close(){await drafts?.queue;await store.queue;}
 };
}
