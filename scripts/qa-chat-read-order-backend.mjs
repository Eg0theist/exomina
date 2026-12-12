// Controlled chat snapshots/events; no provider or account access.
import {RunActivity} from '../desktop/activity.mjs';
import {waitingBackend} from './qa-waiting-backend.mjs';
export async function chatReadOrderBackend({profile,emit}) {
 const base=await waitingBackend({profile,emit,observe:event=>{
  if(event.kind==='dispatch'||event.kind==='ipc'&&event.method==='chat.send')throw Error('Unexpected synthetic work');
 }});
 Object.assign(base.store.state.settings,{interfaceView:'advanced',promptSuggestions:false});
 const calls=[],held=[];
 let nextBootstrap=false,nextDetail=false,bootstraps=0,recoveryActivity;
 async function hold(kind,value,enabled) {
  const copy=structuredClone(value);
  if(!enabled)return copy;
  let release;const gate=new Promise(resolve=>{release=resolve});
  const record={kind,release,delivered:false};held.push(record);
  await gate;record.delivered=true;return copy;
 }
 function streamRecovery(text) {
  const delta = recoveryActivity.delta(text, recoveryActivity.message.id);
  emit({type: 'chat.delta', conversationId: 'streaming', text: delta});
 }
 return {
  calls,held,base,
  status:()=>({bootstraps,held:held.map(({kind,delivered})=>({kind,delivered}))}),
  holdBootstrap(){nextBootstrap=true;emit({type:'state.changed'});},
  holdDetail(){nextDetail=true;},
  holdNextBootstrap(){nextBootstrap=true;},
  release(index){if(!held[index])throw Error('No held read');held[index].release();},
  stream(text){base.stream(text);},
  finish(text){return base.finishStream(text);},
  restart(text){
   const chat=base.store.conversation('streaming');
   const id = `recovery-${chat.messages.length}`;
   const message = {id, role: 'assistant', provider: 'codex', content: ''};
   chat.messages.push({id: `${id}-user`, role: 'user', content: 'Continue synthetic work'},
    message);
   recoveryActivity=new RunActivity(message,{conversationId:chat.id,emit});
   base.active.set(chat.id,{});
   emit({type:'chat.started',conversationId:chat.id,provider:'codex',messageId:message.id,text:'Continue synthetic work',startedAt:message.startedAt});
   streamRecovery(text);
  },
  replyBatch(batch) {
   streamRecovery(` Reply chunk ${batch} 🧭.`);
   recoveryActivity.add({id: `qa-progress-${batch}`, kind: 'status', status: 'done',
    text: `Synthetic progress ${batch}`});
   emit({type: 'qa.reply-batch', batch});
  },
  async finishRecovery(text) {
   recoveryActivity.finish(text);
   base.active.delete('streaming');
   await base.store.save();
   emit({type: 'chat.complete', conversationId: 'streaming'});
  },
  missCompletion(text){recoveryActivity.finish(text);base.active.delete('streaming');},
  refresh(){emit({type:'state.changed'});},
  reconnect(){emit({type:'transport.reconnected'});},
  renameSilent(title){base.store.conversation('streaming').title=title;},
  open(id){emit({type:'chat.open',conversationId:id});},
  async invoke(method,payload={}) {
   calls.push({method,payload});
   if(['chat.send','usage.resetCredit','notes.enqueue'].includes(method))throw Error('Provider operation forbidden');
   if(method==='bootstrap'){
    const enabled=nextBootstrap;nextBootstrap=false;
    const state=await base.invoke(null,method,payload);
    const count=++bootstraps;
    return hold('bootstrap',{...state,conversations:state.conversations.map(chat=>chat.id==='title-hit'?{...chat,title:'Read delivery '+count}:chat)},enabled);
   }
   if(method==='conversations.get'){
    const enabled=nextDetail;nextDetail=false;
    return hold('detail',await base.invoke(null,method,payload),enabled);
   }
   return base.invoke(null,method,payload);
  },
  async close(){for(const item of held)item.release();await base.close();}
 };
}
