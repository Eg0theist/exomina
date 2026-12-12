// Synthetic IPC backend: production Store and connector manager, finite local fixtures only.
import path from 'node:path';
import {once} from 'node:events';
import {Store} from '../desktop/store.mjs';
import {ExternalMcpTools,toolAlias} from '../desktop/external-mcp.mjs';
import {PROVIDER_CATALOG} from '../desktop/provider-catalog.mjs';
import {windowLibrary} from '../desktop/chat-window-view.mjs';
import {fileURLToPath} from 'node:url';

export async function mcpSessionBackend({profile,nodeExecutable,emit}){
 const store=new Store(profile,{workspace:path.join(profile,'workspace'),journal:true});await store.init();
 const fixture=fileURLToPath(new URL('../test/support/mcp-session-server.mjs',import.meta.url));
 const servers=['ended','healthy'].map(id=>({id,name:id==='ended'?'Finite session target':'Healthy session control',command:nodeExecutable,args:[fixture,'qa'],enabled:true}));
 Object.assign(store.state.settings,{provider:'codex',model:'auto',interfaceView:'advanced',autoTitle:false,autoUpdate:false,closeToTray:false,memoryEnabled:false,chatMemoryEnabled:false,browserEnabled:false,desktopEnabled:false,attentionNotifications:false,externalMcpServers:servers,decisionLayer:{enabled:false},agent:{enabled:false},sounds:{enabled:false},appearance:{motion:'reduced',companionEnabled:false}});store.state.conversations=[];await store.save();
 const calls=[],approvals=[],events=[];const manager=new ExternalMcpTools({getSettings:()=>store.state.settings,approve:input=>{approvals.push(input.title);return true;},emit:event=>{events.push({type:event.type,status:structuredClone(manager.status),names:manager.definitions.map(t=>t.name)});emit(event);}});
 await manager.refresh();
 const bootstrap=payload=>({settings:store.state.settings,providers:PROVIDER_CATALOG,connections:[],providerModels:{},libraryCompact:payload.compact===true,conversations:windowLibrary([],payload),workbench:{projects:[],tasks:[],schedules:[],running:[]},memories:[],memoryReview:{unreviewedCount:0},archive:{documents:0},activeRuns:[],queues:{},approvals:[],tools:manager.definitions.map(t=>({...t,category:'external',enabled:true})),mcpStatus:manager.status,usage:{},version:'synthetic',runtime:{capabilities:{localFiles:true,nativeBrowser:false,desktopControl:false}},security:{ready:true,mode:'standard',protected:false,supported:true,needsRecovery:false}});
 return {calls,approvals,events,manager,
  async endTarget(){const client=manager.clients.get('ended').client;const closed=once(client.child,'close');client.write({jsonrpc:'2.0',method:'fixture/stop'});await closed;return {status:manager.status,definitions:manager.definitions};},
  async callHealthy(){return manager.call(toolAlias('healthy','echo'),{text:'healthy-exact-result'});},
  snapshot(){return {status:manager.status,names:manager.definitions.map(t=>t.name),calls,approvals,events};},
  async invoke(method,payload={}){calls.push(method);switch(method){
   case 'bootstrap':return bootstrap(payload);
   case 'security.status':return {ready:true,mode:'standard',protected:false,supported:true,needsRecovery:false};
   case 'settings.save':Object.assign(store.state.settings,payload);await store.save();emit({type:'state.changed'});return store.state.settings;
   case 'window.state':return {maximized:false};
   case 'window.chat':case 'window.hud':case 'workspace.browser.owner':case 'app.inspection.report':case 'browser.status':case 'memory.quality':return {};
   case 'features.hosts':case 'workspace.window.list':case 'memory.list':case 'memory.search':case 'themes.list':case 'themes.live':return [];
   case 'notes.view':case 'scratchpad.status':return {notes:[],total:0};
   case 'features.view':return {packages:[],previews:[],warning:''};
   case 'update.status':return {supported:false};
   default:throw Error('Unapproved synthetic IPC route: '+method);
  }},async close(){await manager.close();await store.queue;}
 };
}
