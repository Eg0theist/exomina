// Synthetic IPC for built-App recovery QA. No provider, upload or account access.
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {Store} from '../desktop/store.mjs';
import {durableReplace} from '../desktop/durable-state.mjs';
import {FollowupQueue,queuedMessageFields,persistTurnStart} from '../desktop/followup-queue.mjs';
import {windowChat,windowLibrary} from '../desktop/chat-window-view.mjs';
import {PROVIDER_CATALOG} from '../desktop/provider-catalog.mjs';

const latch=()=>{let resolve;const promise=new Promise(yes=>{resolve=yes;});return {promise,resolve};};
export async function recoveryBackend({profile,emit}) {
  const workspace=path.join(profile,'workspace');await mkdir(workspace,{recursive:true});
  const active=new Map(),calls=[],deliveries=[],ignored=[];
  const inertMethods=new Set(['window.state','window.hud','workspace.browser.owner','browser.show','app.inspection.report']);
  const files=new Map([['available',{uploadId:'available',name:'fixture.txt',kind:'file',bytes:12}]]);
  let store,queue,writeGate=null,copyGate=null,discardGate=null,rejectWrite=false,rejectDelivery=false;
  const writeState=async(file,data)=>{
    if(writeGate){const gate=writeGate;gate.started=true;await gate.promise;writeGate=null;}
    if(rejectWrite){rejectWrite=false;throw Error('Synthetic recovery save rejection');}
    await durableReplace(file,data);
  };
  const open=async()=>{
    store=new Store(profile,{workspace,writeState,journal:true});await store.init();
    queue=new FollowupQueue({getChat:id=>store.conversation(id),save:()=>store.save({recent:true}),isActive:id=>active.has(id),emit,attachment:id=>files.get(id)||null,
      send:async payload=>{
        payload.queueGuard();
        const chat=store.conversation(payload.conversationId);
        chat.messages.push({id:'saved-'+payload.queueId,role:'user',content:payload.text,...queuedMessageFields(payload)});
        await persistTurnStart(payload,{save:()=>store.save({recent:true}),sync:async()=>{}});
        if(rejectDelivery)throw Error('Synthetic delivery acknowledgement missing');
        deliveries.push({conversationId:payload.conversationId,text:payload.text});
      }});
    queue.restore(store.state.conversations);
  };
  await open();
  Object.assign(store.state.settings,{provider:'codex',model:'auto',autoTitle:false,chatMemorySummaries:false,browserEnabled:false,desktopEnabled:false,sounds:{enabled:false},appearance:{motion:'reduced',companionEnabled:false}});
  const chats={};
  for(const [id,title] of Object.entries({origin:'Recovery origin',other:'Other draft',uncertain:'Uncertain start',stop:'Stop during admission',fault:'Unconfirmed save',waiting:'Waiting return',delivery:'Delivery control'})){
    const chat=store.create('codex');chat.title=title;chat.id=id;chat.messages=[{id:id+'-user',role:'user',content:'Synthetic starting message'},{id:id+'-reply',role:'assistant',provider:'codex',content:'Synthetic saved reply'}];chats[id]=chat;
  }
  await store.save();
  const enqueue=(id,text,attachments=[])=>queue.enqueue({conversationId:id,provider:'codex',model:'auto',effort:'high',text,attachments});
  active.set('origin',{});await enqueue('origin','Queued recovery α 🧭',['available','missing']);active.delete('origin');
  active.set('uncertain',{});await enqueue('uncertain','Possibly started input');active.delete('uncertain');
  rejectDelivery=true;await queue.drain('uncertain').catch(error=>{if(error.message!=='Synthetic delivery acknowledgement missing')throw error;});rejectDelivery=false;
  await store.queue;await open(); // Actual persisted Store reopen before the first renderer bootstrap.
  for(const id of ['stop','fault','waiting','delivery'])active.set(id,{});
  await enqueue('waiting','Return this queued input',['available']);
  const drain=id=>queue.drain(id).catch(error=>emit({type:'chat.queue.error',conversationId:id,error:error.message}));
  const snapshot=payload=>({settings:store.state.settings,providers:PROVIDER_CATALOG,connections:[{id:'codex',connected:true,available:true}],providerModels:{codex:[{id:'auto',label:'Default',isDefault:true}]},libraryCompact:payload.compact===true,conversations:windowLibrary(store.state.conversations,payload,active),workbench:{projects:[],prompts:[],schedules:[]},memories:[],memoryReview:{unreviewedCount:0},archive:{documents:0},activeRuns:[...active].map(([conversationId])=>({conversationId})),queues:Object.fromEntries([...queue.keys()].map(id=>[id,queue.view(id)])),approvals:[],tools:[],usage:{},version:'synthetic',runtime:{capabilities:{localFiles:true,nativeBrowser:false,desktopControl:false}},security:{ready:true,protected:false,supported:true,needsRecovery:false}});
  async function invoke(_caller,method,payload={}){
    calls.push({method,conversationId:payload.conversationId,id:payload.id});
    switch(method){
      case 'security.status':return {ready:true,mode:'standard',protected:false,supported:true,needsRecovery:false};
      case 'bootstrap':return snapshot(payload);
      case 'conversations.get':return windowChat(store.conversation(payload.id),{running:active.has(payload.id)});
      case 'conversations.work':return {conversationId:payload.id,running:active.has(payload.id),messages:store.conversation(payload.id).messages};
      case 'settings.save':Object.assign(store.state.settings,payload);await store.save();return store.state.settings;
      case 'chat.queue.copy':{
        const result=await queue.copy(payload.conversationId,payload.id);
        if(copyGate){const gate=copyGate;gate.started=true;await gate.promise;copyGate=null;}
        return result;
      }
      case 'chat.unqueue':return queue.returnToDraft(payload.conversationId,payload.id);
      case 'chat.queue.discard':{
        const gate=discardGate;
        if(gate&&gate.conversationId===payload.conversationId&&gate.id===payload.id){
          gate.started=true;
          gate.work=(async()=>{
            await gate.promise;
            const result=await queue.remove(payload.conversationId,payload.id,{heldOnly:true});
            gate.completed=true;
            return result;
          })();
          return gate.work;
        }
        return queue.remove(payload.conversationId,payload.id,{heldOnly:true});
      }
      case 'chat.send':{
        if(payload.followupMode!=='queue')throw Error('Only explicit queued input is accepted by this synthetic adapter.');
        const result=await queue.enqueue(payload);drain(payload.conversationId);return result;
      }
      case 'chat.cancel':{
        const stopped=queue.stop(payload.conversationId);active.delete(payload.conversationId);
        await stopped;emit({type:'chat.error',conversationId:payload.conversationId,error:'Stopped.'});return {};
      }
      case 'features.view':return {packages:[],previews:[],warning:''};
      case 'update.status':return {supported:false};
      case 'themes.live':case 'themes.list':case 'memory.list':case 'memory.search':return [];
      case 'scratchpad.status':return {notes:[],total:0};
      default:if(inertMethods.has(method)){ignored.push(method);return {};}throw Error('Unexpected recovery QA method: '+method);
    }
  }
  return {invoke,files,chats,calls,deliveries,ignored,
    view:id=>queue.view(id),
    activate(id){active.set(id,{});emit({type:'state.changed'});},
    state:()=>store.state,
    gateState:()=>({writeStarted:!!writeGate?.started,copyStarted:!!copyGate?.started,discardStarted:!!discardGate?.started,discardCompleted:!!discardGate?.completed}),
    holdCopy(){copyGate=latch();},releaseCopy(){copyGate?.resolve();},
    holdDiscard(conversationId,id){discardGate={...latch(),conversationId,id};},releaseDiscard(){discardGate?.resolve();},
    holdWrite({reject=false}={}){store.needsSnapshot=true;const gate=latch();writeGate=gate;rejectWrite=reject;return gate;},
    failWrite(){store.needsSnapshot=true;rejectWrite=true;},
    async finish(id){active.delete(id);emit({type:'chat.complete',conversationId:id});await drain(id);},
    async reopen(){await store.queue;active.clear();await open();for(const id of queue.keys())await queue.drain(id);emit({type:'state.changed'});return Object.fromEntries([...queue.keys()].map(id=>[id,queue.view(id)]));},
    async close(){writeGate?.resolve();copyGate?.resolve();discardGate?.resolve();await discardGate?.work?.catch(()=>{});await Promise.allSettled([...queue.operations.values()]);await store.queue.catch(()=>{});},
  };
}
