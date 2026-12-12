// What the window is handed when it shows a chat.
//
// Requests and results of finished tool steps are most of a long chat (51 of 80 MB in a large
// one) and are read rarely: a step shows them only after it is opened. The window therefore gets
// every step with its title, target, timing and state, and asks for one step's request and result
// when that step is opened. Nothing here changes what is stored.
import {libraryConversations} from './library-view.mjs';
import {diagnosticPayload} from './diagnostic-payload.mjs';

const INLINE=240;
const size=value=>typeof value==='string'?value.length:value==null?0:JSON.stringify(value).length;

export function windowStep(step){
  if(!step||step.kind!=='tool'||step.status==='running')return step;
  if(size(step.input)+size(step.output)+size(step.detail)<=INLINE)return step;
  const {input,output,detail,...rest}=step;
  return {...rest,deferred:true};
}
export function windowMessage(message){
  if(!Array.isArray(message?.activity)||!message.activity.length)return message;
  let changed=false;
  const activity=message.activity.map(step=>{const next=windowStep(step);if(next!==step)changed=true;return next;});
  return changed?{...message,activity}:message;
}
/** A running reply's last message stays whole: its steps are still being written. */
export function windowChat(chat,{running=false}={}){
  if(!chat||!Array.isArray(chat.messages))return chat;
  const last=chat.messages.length-1;
  return {...chat,messages:chat.messages.map((message,index)=>running&&index===last?message:windowMessage(message))};
}
/**
 * The library for a window refresh. While a reply is running the window keeps its own live copy
 * of that chat and discards a fresh one, so when it says it has the chat, only the row is sent.
 */
export function windowLibrary(conversations,payload={},active=new Map()){
  const id=payload.conversationId,held=payload.compact===true&&payload.have===true&&active.has(id);
  const list=libraryConversations(conversations,{compact:payload.compact,conversationId:held?undefined:id});
  return payload.window===true?list.map(chat=>chat.messagesLoaded===false?chat:windowChat(chat,{running:active.has(chat.id)})):list;
}
/** The request and result of one step, for a step the window opened. */
export function stepDetails(conversations,{messageId,stepId,view}={}){
  if(typeof messageId!=='string'||typeof stepId!=='string')return null;
  for(const chat of conversations||[])for(const message of chat.messages||[]){
    if(message.id!==messageId)continue;
    const step=(message.activity||[]).find(item=>item?.id===stepId);
    return step?(view==='diagnostics'?diagnosticPayload(step):{input:step.input,output:step.output,detail:step.detail}):null;
  }
  return null;
}
