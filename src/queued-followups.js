import {restoreDraft} from './chat-drafts.js';

export function queuedFollowupStatus(item){
  if(item.saving)return 'Saving follow-up…';
  if(item.saveUnconfirmed||item.recoveryReason==='save-uncertain')return 'Saving was not confirmed. This follow-up is held here; keep a copy before closing.';
  if(!item.recovered)return 'Queued · sends when the current reply finishes';
  if(item.uncertain)return 'This follow-up may already have started. Check the conversation before sending it again.';
  if(item.recoveryReason==='stopped')return 'Stopped follow-up · held for review. It will not send automatically.';
  return 'Recovered follow-up · held for review. It will not send automatically.';
}

/** The origin and submitted item stay fixed through navigation and delayed IPC.
 * Copies retain their durable recovery; explicit discard is a separate action.
 */
export async function returnQueuedFollowup({invoke,conversationId,item,setDrafts,setAttachments}){
  const result=await invoke(item.recovered?'chat.queue.copy':'chat.unqueue',{conversationId,id:item.id});
  if(result?.removed===false)return false;
  const source=result?.item||(item.recovered?result:item);
  if(!source||typeof source.text!=='string')throw Error('The follow-up copy could not be confirmed.');
  if(source.text)setDrafts(previous=>{
    const key=conversationId||'new',current=previous[key]||'';
    // A retained copy can be clicked again, including before an earlier reply
    // arrives. Keep one leading copy alongside the person's newer draft.
    if((item.recovered||result?.retained)&&(current===source.text||current.startsWith(source.text+'\n\n')))return previous;
    return restoreDraft(previous,key,source.text);
  });
  if(source.attachments?.length)setAttachments(previous=>({...previous,[conversationId]:[...(previous[conversationId]||[]),...source.attachments].filter((file,index,list)=>list.findIndex(other=>other.uploadId===file.uploadId)===index)}));
  // An ordinary waiting follow-up is now safely in the message box, so its held
  // copy can go. Recoveries, and items that may already have started, stay
  // until the person discards them. A failed discard only leaves the copy held.
  const row=result?.queue?.find?.(value=>value.id===item.id);
  if(!item.recovered&&result?.retained&&row&&!row.uncertain){
    try{await invoke('chat.queue.discard',{conversationId,id:item.id});}catch{}
  }
  return true;
}
