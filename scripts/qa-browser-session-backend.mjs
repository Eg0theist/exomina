// Run-owned synthetic backend for the production-built App and real native browser views.
import path from 'node:path';
import {Store} from '../desktop/store.mjs';
import {EmbeddedBrowser} from '../desktop/browser.mjs';
import {BrowserChoice} from '../desktop/browser-choice.mjs';
import {PROVIDER_CATALOG} from '../desktop/provider-catalog.mjs';
import {windowChat,windowLibrary} from '../desktop/chat-window-view.mjs';

export async function browserSessionBackend({profile,window,origin,emit,resume=false}){
  const workspace=path.join(profile,'workspace'),store=new Store(profile,{workspace,journal:true});await store.init();
  const ids=['session-close','session-tool','session-background','session-keep'];
  if(!resume){
    Object.assign(store.state.settings,{provider:'codex',model:'auto',interfaceView:'advanced',autoTitle:false,autoUpdate:false,closeToTray:false,memoryEnabled:false,chatMemoryEnabled:false,chatMemorySummaries:false,browserEnabled:true,desktopEnabled:false,attentionNotifications:false,decisionLayer:{enabled:false},agent:{enabled:false},sounds:{enabled:false},appearance:{motion:'reduced',companionEnabled:false}});
    store.state.conversations = ids.map((id, i) => {
      const suffix = ['close', 'tool', 'background', 'keep'][i];
      const tabs = suffix === 'keep' ? [
        { url: origin + '/keep', title: 'Retained one' },
        { url: '', title: 'Browser' },
        { url: origin + '/keep-two', title: 'Retained two' },
      ] : [{ url: origin + '/' + suffix, title: 'Browser' }];
      const activeTab = tabs.length - 1;
      return {
        id, title: 'Session ' + suffix, titleSource: 'manual',
        provider: 'codex', updatedAt: '2026-01-01T00:00:00Z',
        messages: [{
          id: 'message-' + i, role: 'assistant', provider: 'codex',
          content: 'Synthetic browser session check.',
        }],
        browser: { ...tabs[activeTab], tabs, activeTab },
      };
    });
    await store.save();
  }else if(!ids.every(id=>store.state.conversations.some(chat=>chat.id===id)))throw Error('Missing synthetic session fixture');
  const calls=[],writes=[],approvals=[];
  const embedded=new EmbeddedBrowser({window,getSettings:()=>store.state.settings,isActive:()=>true,emit,approve:async request=>{approvals.push(request.title);return true;},getSaved:id=>store.state.conversations.find(chat=>chat.id===id)?.browser,
    saveState:async(id,state)=>{const chat=store.state.conversations.find(chat=>chat.id===id);if(chat&&JSON.stringify(chat.browser||null)!==JSON.stringify(state)){chat.browser=state;writes.push({id,state:structuredClone(state)});await store.save();}}});
  const browser=new BrowserChoice({embedded,connected:{close(){}},getSource:()=>'embedded'});
  const bootstrap=payload=>({settings:store.state.settings,providers:PROVIDER_CATALOG,connections:[{id:'codex',connected:true,available:true}],providerModels:{codex:[{id:'auto',label:'Default',isDefault:true}]},libraryCompact:payload.compact===true,conversations:windowLibrary(store.state.conversations,payload),workbench:{projects:[],tasks:[],schedules:[],running:[]},memories:[],memoryReview:{unreviewedCount:0},archive:{documents:0},activeRuns:[],queues:{},approvals:[],tools:[],usage:{},version:'synthetic',runtime:{capabilities:{localFiles:true,nativeBrowser:true,desktopControl:false}},security:{ready:true,mode:'standard',protected:false,supported:true,needsRecovery:false}});
  return {store,browser,calls,writes,approvals,
    async ready(id) {
      await embedded.page(id).restore;
      await store.queue;
      return browser.state(id);
    },
    async disk(){await store.queue;const fresh=new Store(profile,{workspace,journal:true});await fresh.init();return Object.fromEntries(fresh.state.conversations.map(chat=>[chat.id,chat.browser]));},
    async invoke(method,payload={}){
      calls.push(method);
      switch(method){
        case 'security.status':return {ready:true,mode:'standard',protected:false,supported:true,needsRecovery:false};
        case 'bootstrap':return bootstrap(payload);
        case 'conversations.get':return payload.window?windowChat(store.conversation(payload.id)):store.conversation(payload.id);
        case 'conversations.work':return {conversationId:payload.id,running:false,messages:store.conversation(payload.id).messages};
        case 'browser.show':return browser.show(!!payload.visible,payload.conversationId||null);
        case 'browser.select':return browser.select(payload.conversationId||null);
        case 'browser.state':return browser.state(payload.conversationId===undefined?browser.selectedId:payload.conversationId);
        case 'browser.navigate':return browser.navigate(payload.url,undefined,payload.conversationId===undefined?browser.selectedId:payload.conversationId);
        case 'browser.bounds':browser.setBounds(payload);return {};
        case 'browser.tab.new':case 'browser.tab.select':case 'browser.tab.close':return browser.tab(method.slice(12),payload,payload.conversationId===undefined?browser.selectedId:payload.conversationId);
        case 'browser.back':case 'browser.forward':case 'browser.reload':case 'browser.stop':return browser.command(method.slice(8),payload.conversationId===undefined?browser.selectedId:payload.conversationId);
        case 'settings.save':Object.assign(store.state.settings,payload);await store.save();emit({type:'state.changed'});return store.state.settings;
        case 'window.state':return {maximized:false};
        case 'window.chat':case 'window.hud':case 'workspace.browser.owner':case 'app.inspection.report':case 'browser.status':case 'memory.quality':case 'chat.queue.copy':return {};
        case 'features.hosts':case 'workspace.window.list':case 'memory.list':case 'memory.search':case 'themes.list':case 'themes.live':return [];
        case 'notes.view':return {notes:[],total:0};
        case 'scratchpad.status':return {notes:[],total:0};
        case 'features.view':return {packages:[],previews:[],warning:''};
        case 'update.status':return {supported:false};
        default:throw Error('Unapproved synthetic route: '+method);
      }
    },async close(){browser.close();await store.queue;}
  };
}
