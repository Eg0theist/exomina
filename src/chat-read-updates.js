import {conversationSummary} from '../desktop/library-view.mjs';
const unchanged=previous=>previous;
// Renderer-only ownership travels through ordinary object spreads/compaction.
// Symbol keys are excluded from JSON and IPC serialization; no saved schema.
const ownership=Symbol('chat read ownership');
const version=chat=>chat?.[ownership]||{row:0,body:0};
const own=(chat,row,body)=>({...chat,[ownership]:{row,body}});
const withBody=(row,body)=>({...row,messages:body.messages,messagesLoaded:body.messagesLoaded!==false});

/** Local delivery ownership, not a claim about remote provider freshness. */
export function createChatReadUpdates() {
 let sequence=0,revision=0,collection=null;
 const changes=new Map(),reads=new WeakMap();
 const take=token=>{const read=reads.get(token);reads.delete(token);return read;};
 return {
  read(id=null) {
   const token={};reads.set(token,{sequence:++sequence,revision,id});return token;
  },
  changed(id) {if(typeof id==='string'&&id)changes.set(id,++revision);},
  bootstrap(state,token) {
   const read=take(token);
   if(!read||read.id!==null||read.sequence<=(collection?.sequence||0))return {runs:unchanged,conversations:unchanged};
   const changed=new Set([...changes].filter(([,value])=>value>read.revision).map(([id])=>id));
   const fresh=state.conversations||[],ids=new Set(fresh.map(chat=>chat.id));
   collection={sequence:read.sequence,ids};
   // Event/collection decisions are fixed before React can replay the updater.
   // Body/row ownership is pure state: an ignored detail owns neither.
   return {
    runs(previous) {
     if(!Array.isArray(state.activeRuns))return previous;
     const next=Object.fromEntries(state.activeRuns.map(run=>[run.conversationId,{startedAt:run.startedAt}]));
     for(const id of changed){if(previous[id])next[id]=previous[id];else delete next[id];}
     return next;
    },
    conversations(previous,runs,selectedId) {
     const earlier=new Map(previous.map(chat=>[chat.id,chat]));
     const compact=fresh.some(chat=>chat.messagesLoaded===false);
     const summarize=chat=>compact&&chat.id!==selectedId?conversationSummary(chat):chat;
     return [...fresh.map(chat=>{
      const old=earlier.get(chat.id),prior=version(old);
      if(old&&changed.has(chat.id))return summarize(old);
      const row=old&&prior.row>read.sequence?old:chat;
      const keepBody=old&&(prior.body>read.sequence||runs[chat.id]&&old.messagesLoaded!==false||chat.messagesLoaded===false&&chat.id===selectedId&&old.messagesLoaded!==false);
      const next=keepBody?withBody(row,old):withBody(row,chat);
      return summarize(own(next,Math.max(prior.row,read.sequence),keepBody?prior.body:chat.messagesLoaded===false?prior.body:read.sequence));
     }),...previous.filter(chat=>!ids.has(chat.id)&&(String(chat.id).startsWith('pending-')||changed.has(chat.id)||Math.max(version(chat).row,version(chat).body)>read.sequence)).map(summarize)];
    }
   };
  },
  detail(result,token) {
   const read=take(token),id=read?.id;
   if(!read||!id||result?.id!==id||
      (collection?.sequence>read.sequence&&!collection.ids.has(id)))return unchanged;
   const staleEvent=(changes.get(id)||0)>read.revision;
   return (previous,{runs={},selectedId,compact=false,insertMissing=false,onlyMissing=false}={})=>{
    const old=previous.find(chat=>chat.id===id),prior=version(old);
    const unloaded=old?.messagesLoaded===false;
    if(staleEvent&&!unloaded)return previous;
    if(old&&(onlyMissing||runs[id]&&!unloaded)||!old&&!insertMissing||(!unloaded&&read.sequence<=prior.body))return previous;
    const row=prior.row>read.sequence?old:result;
    const keepBody=result.messagesLoaded===false&&old&&!unloaded&&id===selectedId;
    let next=own(withBody(row,keepBody?old:result),Math.max(prior.row,read.sequence),keepBody||result.messagesLoaded===false?prior.body:read.sequence);
    if(compact&&id!==selectedId)next=conversationSummary(next);
    return old?previous.map(chat=>chat.id===id?next:chat):[...previous,next];
   };
  }
 };
}

/** Invoke and decide event ownership outside React's replayable updater. */
export async function readChatDetail({api,payload,chatUpdates,runsRef,selectedRef,setData,insertMissing=false,onlyMissing=false}) {
 const token=chatUpdates.read(payload.id);
 const result=await api.invoke('conversations.get',payload);
 const clean=result&&typeof result==='object'&&'_seq'in result?(({_seq:_s,...rest})=>rest)(result):result;
 const reconcile=chatUpdates.detail(clean,token),runs=runsRef.current,selectedId=selectedRef.current;
 setData(previous=>({...previous,conversations:reconcile(previous.conversations,{runs,selectedId,compact:previous.libraryCompact,insertMissing,onlyMissing})}));
 return result;
}
