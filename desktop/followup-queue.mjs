import {randomUUID} from 'node:crypto';
import {assertPlanStart} from './plan-starts.mjs';

// Only this in-process capability links a queue claim to a saved user message.
// IPC callers cannot create the symbol by supplying a queue ID.
export const QUEUED_DELIVERY=Symbol('queued follow-up delivery');
export const queuedMessageFields=payload=>payload?.queueScope===QUEUED_DELIVERY
  ?{followupQueueId:payload.queueId}:{};
export function assertQueuedDelivery(payload){if(payload?.queueScope===QUEUED_DELIVERY)payload.queueGuard();}
/** Used by the real send path: Stop can arrive during either asynchronous wait. */
export async function persistTurnStart(payload,{save,sync}){
  assertQueuedDelivery(payload);assertPlanStart(payload);await save();assertQueuedDelivery(payload);assertPlanStart(payload);
  await sync();assertQueuedDelivery(payload);assertPlanStart(payload);
}

const FIELD='queuedFollowups',MAX_ITEMS=10;
function itemPayload(value){
  if(!value||typeof value!=='object'||typeof value.text!=='string'||value.text.length>100000
    ||typeof value.provider!=='string'||!value.provider||value.provider.length>100
    ||!Array.isArray(value.attachments)||value.attachments.length>10
    ||value.attachments.some(id=>typeof id!=='string'||!id||id.length>200))throw Error('The queued follow-up is invalid.');
  const result={text:value.text.trim(),provider:value.provider,attachments:[...value.attachments]};
  if(!result.text&&!result.attachments.length)throw Error('Write a message or attach a file.');
  for(const [key,max] of [['model',200],['effort',30],['speed',40]]){
    if(value[key]!=null){if(typeof value[key]!=='string'||value[key].length>max)throw Error('The queued '+key+' is invalid.');result[key]=value[key];}
  }
  return result;
}
function itemId(value){if(typeof value!=='string'||!value||value.length>128)throw Error('Choose a valid queued follow-up ID.');return value;}
const samePayload=(a,b)=>JSON.stringify(itemPayload(a))===JSON.stringify(itemPayload(b));

/** Durable saved-chat inputs; eligibility exists only in the session that admitted them.
 * A rejected save is uncertain, so the payload stays held and is never retried here.
 * Persisted markers say what was attempted, not whether a provider executed.
 */
export class FollowupQueue {
  constructor({getChat,save,send,isActive=()=>false,emit=()=>{},attachment=()=>null,settled=()=>{}}){
    Object.assign(this,{getChat,save,send,isActive,emit,attachment,settled});
    this.queues=new Map();this.eligible=new Set();this.operations=new Map();
    this.epochs=new Map();this.reasons=new Map();this.invalid=new Set();this.unconfirmed=new Set();
  }
  restore(chats){
    this.queues.clear();this.eligible.clear();this.reasons.clear();this.invalid.clear();this.unconfirmed.clear();
    const warnings=[];
    for(const chat of chats){
      if(chat.private===true||chat[FIELD]===undefined)continue;
      try{
        const data=chat[FIELD];
        if(data?.version!==1||!Array.isArray(data.items)||data.items.length>MAX_ITEMS)throw Error();
        const seen=new Set(),items=data.items.map(value=>{
          const id=itemId(value.id);if(seen.has(id)||!['pending','starting','held'].includes(value.state)||typeof value.queuedAt!=='string'||!Number.isFinite(Date.parse(value.queuedAt)))throw Error();
          seen.add(id);return {...itemPayload(value),id,state:value.state,queuedAt:value.queuedAt};
        });
        if(items.length)this.queues.set(chat.id,items);
        for(const item of items)this.reasons.set(item,'reopened');
      }catch{this.invalid.add(chat.id);warnings.push(chat.id);}
    }
    return warnings;
  }
  values(){return this.queues.values();}
  entries(){return this.queues.entries();}
  keys(){return this.queues.keys();}
  has(id){return this.queues.has(id);}
  get(id){return this.queues.get(id);}
  // Used only for an explicitly discarded temporary chat; saved chats are removed with Store.
  forget(id){this.epochs.set(id,(this.epochs.get(id)||0)+1);for(const item of this.get(id)||[]){this.eligible.delete(item);this.reasons.delete(item);this.unconfirmed.delete(item);}this.queues.delete(id);this.invalid.delete(id);}
  get blockingCount(){return this.eligible.size+this.operations.size;}
  close() {
    if (!this.closing) {
      this.closing = Promise.allSettled(this.operations.values());
      this.eligible.clear();
    }
    return this.closing;
  }
  serialize(id,work){
    if (this.closing) {
      return Promise.reject(Error('Exomina is closing. Queued follow-ups are closed.'));
    }
    const before=this.operations.get(id)||Promise.resolve();
    const task=before.catch(()=>{}).then(work);
    this.operations.set(id,task);
    // Even an empty drain reserves the restart gate until this promise settles.
    // Notify after releasing the final operation, not while it still blocks.
    const finish=()=>{if(this.operations.get(id)===task){this.operations.delete(id);this.settled();}};
    task.then(finish,finish);return task;
  }
  setItems(id,items){
    const chat=this.getChat(id);
    if(items.length)this.queues.set(id,items);else this.queues.delete(id);
    if(chat.private!==true){if(items.length)chat[FIELD]={version:1,items:items.map(item=>({...item,attachments:[...item.attachments]}))};else delete chat[FIELD];}
    return chat;
  }
  async persist(chat){if(chat.private!==true)await this.save();}
  view(id){
    let chat;try{chat=this.getChat(id);}catch{return [];}
    return (this.get(id)||[]).map(item=>{
      const attachments=item.attachments.map(this.attachment).filter(Boolean);
      const recovered=!this.eligible.has(item);
      return {id:item.id,text:item.text,provider:item.provider,model:item.model,effort:item.effort,speed:item.speed,queuedAt:item.queuedAt,attachments,
        missingAttachments:item.attachments.filter(id=>!attachments.some(file=>file.uploadId===id)),
        recovered,uncertain:item.state==='starting',saving:this.reasons.get(item)==='saving',saveUnconfirmed:this.unconfirmed.has(item),
        messageSaved:chat.messages.some(message=>message.role==='user'&&message.followupQueueId===item.id),
        ...(recovered?{recoveryReason:this.reasons.get(item)||'interrupted'}:{})};
    });
  }
  changed(id,extra={}){this.emit({type:'chat.queue',conversationId:id,queue:this.view(id),...extra});}
  async enqueue(payload){
    const id=payload.conversationId,attempt=payload.queueId===undefined?randomUUID():itemId(payload.queueId);
    const data=itemPayload({...payload,attachments:payload.attachments||[]}),epoch=this.epochs.get(id)||0;
    return this.serialize(id,async()=>{
      const chat=this.getChat(id);
      if(this.invalid.has(id))throw Error('Saved queued follow-ups could not be read. Their original library data has been preserved.');
      const list=this.get(id)||[],existing=list.find(item=>item.id===attempt);
      if(existing){
        if(!samePayload(existing,data))throw Error('This queued attempt already contains different input.');
        if(this.unconfirmed.has(existing))throw Error('This follow-up save was not confirmed. Keep your draft or copy the held recovery before closing.');
        return {conversationId:id,queued:attempt,recovered:!this.eligible.has(existing)};
      }
      if(chat.messages.some(message=>message.role==='user'&&message.followupQueueId===attempt))return {conversationId:id,queued:attempt,messageSaved:true};
      if(list.length>=MAX_ITEMS)throw Error('Up to 10 follow-ups can wait at once. Review or remove one first.');
      const item={...data,id:attempt,state:'pending',queuedAt:new Date().toISOString()};
      this.reasons.set(item,'saving');
      this.setItems(id,[...list,item]);
      try{await this.persist(chat);}
      catch(error){this.unconfirmed.add(item);this.reasons.set(item,'save-uncertain');this.changed(id);throw error;}
      if (!this.closing && (this.epochs.get(id) || 0) === epoch) {
        this.eligible.add(item);
        this.reasons.delete(item);
      } else {
        this.reasons.set(item, this.closing ? 'interrupted' : 'stopped');
      }
      this.changed(id);return {conversationId:id,queued:attempt};
    });
  }
  async remove(id,attempt,{heldOnly=false}={}){
    return this.serialize(id,async()=>{
      const list=this.get(id)||[],item=list.find(item=>item.id===attempt);
      if(!item)return {queue:this.view(id),removed:false};
      if(heldOnly&&this.eligible.has(item))throw Error('This follow-up is still waiting to send. Return it to draft first.');
      this.eligible.delete(item);
      const chat=this.setItems(id,list.filter(value=>value!==item));
      try{await this.persist(chat);}
      catch(error){
        // Replacement may have happened. Retain the original in memory for review,
        // without rearming it or assuming that an older disk generation survived.
        this.setItems(id,list);this.reasons.set(item,'removal-uncertain');this.changed(id);throw error;
      }
      this.reasons.delete(item);this.unconfirmed.delete(item);this.changed(id);return {queue:this.view(id),removed:true,item:this.draftItem(item)};
    });
  }
  async returnToDraft(id,attempt){
    return this.serialize(id,async()=>{
      const item=(this.get(id)||[]).find(item=>item.id===attempt);
      if(!item||item.state==='held')return {removed:false,queue:this.view(id)};
      this.eligible.delete(item);
      // A stale waiting-item action after Stop must also retain the recovery.
      // Only Discard removes it. A lost reply can therefore lose no saved input.
      const uncertain=item.state==='starting';
      if(!uncertain)item.state='held';
      this.reasons.set(item,'draft-copy');const chat=this.setItems(id,this.get(id));
      try{await this.persist(chat);this.unconfirmed.delete(item);}
      catch(error){this.reasons.set(item,'draft-save-uncertain');this.changed(id);throw error;}
      this.changed(id);return {removed:true,queue:this.view(id),item:this.draftItem(item),retained:true};
    });
  }
  async copy(id,attempt){
    return this.serialize(id,()=>{
      const item=(this.get(id)||[]).find(item=>item.id===attempt);
      if(!item||this.eligible.has(item))throw Error('Choose a recovered follow-up to copy.');
      this.getChat(id);
      // Retain unavailable IDs in the draft: send-time validation must reject
      // them until the person explicitly removes or replaces the attachment.
      return {...this.draftItem(item),retained:true};
    });
  }
  draftItem(item){return {id:item.id,text:item.text,attachments:item.attachments.map(id=>this.attachment(id)||{uploadId:id,name:'Unavailable attachment',kind:'file',bytes:0,unavailable:true})};}
  async stop(id){
    if (this.closing) {
      return {held: this.get(id)?.length || 0};
    }
    this.epochs.set(id,(this.epochs.get(id)||0)+1);
    for(const item of this.get(id)||[])this.eligible.delete(item);
    return this.serialize(id,()=>{
      const items=this.get(id)||[];
      for(const item of items)if(!this.unconfirmed.has(item))this.reasons.set(item,'stopped');
      // Inputs stay saved; the person can copy and later discard each recovery.
      this.changed(id);return {held:items.length};
    });
  }
  async drain(id){
    if (this.closing) {
      return;
    }
    return this.serialize(id,async()=>{
      if(this.isActive(id))return;
      const item=(this.get(id)||[]).find(item=>this.eligible.has(item));if(!item)return;
      const epochAtClaim=this.epochs.get(id)||0;
      this.eligible.delete(item);item.state='starting';this.reasons.set(item,'starting');
      const chat=this.setItems(id,this.get(id));
      try{await this.persist(chat);}
      catch(error){this.reasons.set(item,'claim-uncertain');this.changed(id);throw error;}
      if (this.closing || this.isActive(id) || (this.epochs.get(id) || 0) !== epochAtClaim) {
        this.reasons.set(item, 'interrupted');
        this.changed(id);
        return;
      }
      const queueGuard = () => {
        if (this.closing) {
          throw Error('Exomina is closing. This queued follow-up was interrupted.');
        }
        if ((this.epochs.get(id) || 0) !== epochAtClaim) {
          throw Error('Stopped before the queued follow-up could start.');
        }
        if (this.getChat(id) !== chat) {
          throw Error('The queued follow-up no longer belongs to this chat.');
        }
      };
      try {
        await this.send({
          conversationId: id, ...item, queueId: item.id, queueScope: QUEUED_DELIVERY, queueGuard,
        });
      } catch (error) {
        this.reasons.set(item, 'start-uncertain');
        this.changed(id);
        throw error;
      }
      if (this.closing) {
        this.reasons.set(item, 'interrupted');
        this.changed(id);
        return;
      }
      const remaining=(this.get(id)||[]).filter(value=>value!==item);
      this.setItems(id,remaining);
      try{await this.persist(chat);}
      catch(error){
        this.setItems(id,[item,...remaining]);this.reasons.set(item,'cleanup-uncertain');this.changed(id);throw error;
      }
      this.reasons.delete(item);this.changed(id,{sent:item.id});
    });
  }
}
